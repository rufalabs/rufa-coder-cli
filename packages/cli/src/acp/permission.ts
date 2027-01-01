import type { PermissionOption, SessionUpdate } from "@agentclientprotocol/sdk"
import type { RufaCoderClient, RufaCoderEvent } from "@rufa-coder/client/effect"
import { FileDiff } from "@rufa-coder/schema/file-diff"
import type { Permission } from "@rufa-coder/schema/permission"
import type { Session } from "@rufa-coder/schema/session"
import { permissionPresentation } from "@rufa-coder/tui/util/permission"
import { Patch } from "@rufa-coder/util/patch"
import { Wildcard } from "@rufa-coder/util/wildcard"
import { applyPatch, parsePatch, reversePatch, structuredPatch, type StructuredPatch } from "diff"
import { Effect, Option, Schema } from "effect"
import { ACPChild } from "./child"
import { ACPClient } from "./client"
import type { ACPConnection } from "./connection"
import {
  absolutePath,
  canonicalName,
  filePath,
  patchHunks,
  pendingToolCall,
  stringValue,
  toLocations,
  type DiffSource,
  type ToolInput,
} from "./tool"

type PermissionEvent = Extract<RufaCoderEvent, { type: "permission.asked" }>
type Tool = { readonly id: string; readonly name: string; readonly input: ToolInput }
type Preview = ReturnType<typeof diff>

/** What "Always allow" covers, by session. It is never saved, so a new session and a restart ask again. */
export type Allowed = Map<string, { readonly action: string; readonly pattern: string }[]>

type Input = {
  readonly allowed: Allowed
  readonly client: RufaCoderClient
  readonly connection: ACPConnection.Interface
  readonly event: PermissionEvent
  readonly sessionID: Session.ID
  readonly clientSessionID: string
  readonly cwd: string
  readonly tool?: Tool
  readonly child?: ACPChild.Session
}

const options: PermissionOption[] = [
  { optionId: "once", kind: "allow_once", name: "Allow once" },
  { optionId: "always", kind: "allow_always", name: "Always allow in this session" },
  { optionId: "reject", kind: "reject_once", name: "Reject" },
]

const decodeFiles = Schema.decodeUnknownOption(Schema.Array(FileDiff.Info))

export const ask = Effect.fnUntraced(function* (input: Input) {
  const known = input.allowed.get(input.clientSessionID) ?? []
  const { action, resources, save, message, metadata } = input.event.data
  // Something about this very request has to be said, so an earlier answer does not settle it.
  const told = message !== undefined || metadata?.notice !== undefined || metadata?.required === true
  const covered = (resource: string) =>
    known.some((item) => item.action === action && Wildcard.match(resource, item.pattern))
  if (save?.length && !told && resources.every(covered)) return "once" as const
  const toolName = input.tool?.name ?? input.event.data.action
  const given = input.tool?.input ?? input.event.data.metadata ?? {}
  // The agent may have changed the directory, so the session's own is not where the command runs.
  const folder = input.event.data.action === "shell" ? stringValue(input.event.data.metadata?.folder) : undefined
  const toolInput = folder && !given.cwd && !given.workdir ? { ...given, cwd: folder } : given
  const previews = yield* permissionPreviews(toolName, toolInput, input.event.data.metadata, input.cwd).pipe(
    Effect.orElseSucceed((): Preview[] => []),
  )
  const title = externalTitle(input.event.data.metadata) ?? permissionTitle(toolName, toolInput, previews)
  // A plugin's permission hook can explain why it asks; show that reason above any previews.
  const content = [
    ...[message, stringValue(metadata?.notice), reach(input.event.data, toolInput)].flatMap((text) =>
      text ? [{ type: "content" as const, content: { type: "text" as const, text } }] : [],
    ),
    ...previews,
  ]
  const toolCall = pendingToolCall({
    toolCallId: ACPChild.toolCallID(input.child, input.tool?.id ?? input.event.data.id),
    toolName,
    state: { input: toolInput, title: title ? ACPChild.prefixTitle(input.child, title) : input.child?.title },
    cwd: input.cwd,
  })
  const result = yield* input.connection.requestPermission({
    sessionId: input.clientSessionID,
    toolCall: {
      ...toolCall,
      name: input.tool?.name,
      rawInput: input.tool ? toolCall.rawInput : undefined,
      locations: permissionLocations(toolName, toolInput, input.event.data, input.cwd),
      ...(content.length > 0 ? { content } : {}),
      ...(input.child ? { _meta: ACPChild.meta(input.child) } : {}),
    },
    options: save?.length ? options : options.filter((o) => o.kind !== "allow_always"),
  })
  const selected = result.outcome.outcome === "selected" ? result.outcome.optionId : undefined
  // The server would save an "always" for the whole project and for good, which is more than a session.
  if (selected === "always" && save?.length)
    input.allowed.set(input.clientSessionID, [...known, ...save.map((pattern) => ({ action, pattern }))])
  return selected === "once" || selected === "always" ? ("once" as const) : ("reject" as const)
})

/**
 * What the call itself does not show: the whole command and its folder, and the files really reached, which a path
 * through a link hides.
 */
function reach(data: PermissionEvent["data"], toolInput: ToolInput) {
  if (stringValue(data.metadata?.server) || stringValue(data.metadata?.plugin)) return undefined
  const shown = permissionPresentation({ ...data, input: toolInput })
  if (data.action === "shell") return stringValue(data.metadata?.folder) ? shown.lines.join("\n") : undefined
  if (data.action === "external_directory" || data.action === "protected_edit")
    return [shown.title, ...shown.lines].join("\n")
  return data.action === "read" && data.resources.length > 1 ? shown.lines.join("\n") : undefined
}

export function respond(input: Input, decision: Permission.Reply) {
  return input.client.permission.reply({ sessionID: input.sessionID, requestID: input.event.data.id, decision }).pipe(
    Effect.catchTag("PermissionNotFoundError", () => Effect.void),
    Effect.catch(ACPClient.classify),
  )
}

export const withCompletedDiffs = Effect.fnUntraced(function* (
  update: SessionUpdate,
  source: DiffSource | undefined,
  cwd: string,
) {
  if (!source || update.sessionUpdate !== "tool_call_update") return update
  // A script lists each change it made, some without a diff, and the same file more than once; rebuilding them from the
  // file on disk would show its final text for every change.
  if (canonicalName(source.toolName) === "execute") return update
  const hunks = canonicalName(source.toolName) === "patch" ? patchHunks(source.input) : []
  const diffs = yield* Effect.forEach(
    Option.getOrElse(decodeFiles(source.metadata?.files), () => []),
    (file) =>
      Effect.gen(function* () {
        const path = absolutePath(file.file, cwd)
        const newText = file.status === "deleted" ? "" : yield* Effect.tryPromise(() => Bun.file(path).text())
        if (file.status === "added") return [diff(path, null, newText)]
        // A file name with a newline breaks the patch header, and `parsePatch` throws on it.
        const recorded = (yield* Effect.try(() => parsePatch(file.patch)))[0]
        if (!recorded) return []
        const oldText = yield* Effect.try(() => applyPatch(newText, reversePatch(recorded)))
        if (oldText !== false) return [diff(path, oldText, newText)]
        // Core trims indentation from patch-tool diffs, so rebuild those from its hunks and keep them if the ranges agree.
        const hunk = hunks.find(
          (item) => item.type === "update" && absolutePath(item.movePath ?? item.path, cwd) === path,
        )
        if (hunk?.type !== "update" || hunk.chunks.some((chunk) => !chunk.oldLines.length || !chunk.newLines.length))
          return []
        const chunks = hunk.chunks.map((chunk) => ({ ...chunk, oldLines: chunk.newLines, newLines: chunk.oldLines }))
        const rebuilt = (yield* Effect.try(() => Patch.derive(hunk.path, chunks, newText))).content
        return ranges(yield* Effect.try(() => structuredPatch(path, path, rebuilt, newText))) === ranges(recorded)
          ? [diff(path, rebuilt, newText)]
          : []
      }).pipe(Effect.orElseSucceed((): Preview[] => [])),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((items) => items.flat()))
  return diffs.length === 0 ? update : { ...update, content: [...(update.content ?? []), ...diffs] }
})

function ranges(patch: StructuredPatch) {
  return patch.hunks.map((hunk) => `${hunk.oldStart},${hunk.oldLines},${hunk.newStart},${hunk.newLines}`).join(" ")
}

// Core trims the patch tool's diffs for display, which breaks `applyPatch`, so its previews come from its own hunks.
const permissionPreviews = Effect.fnUntraced(function* (
  toolName: string,
  input: ToolInput,
  metadata: ToolInput | undefined,
  cwd: string,
) {
  if (canonicalName(toolName) === "patch") return yield* patchPreviews(input, cwd)
  const files = Option.getOrElse(decodeFiles(metadata?.files), () => [])
  const previews = yield* Effect.forEach(
    files,
    (file) =>
      Effect.gen(function* () {
        const path = absolutePath(file.file, cwd)
        const oldText = file.status === "added" ? null : yield* Effect.tryPromise(() => Bun.file(path).text())
        const newText = yield* Effect.try(() => applyPatch(oldText ?? "", file.patch))
        return newText === false ? [] : [diff(path, oldText, newText)]
      }),
    { concurrency: "unbounded" },
  )
  return previews.flat()
})

function patchPreviews(input: ToolInput, cwd: string) {
  return Effect.forEach(
    patchHunks(input),
    (hunk) =>
      Effect.gen(function* () {
        const path = absolutePath(hunk.path, cwd)
        if (hunk.type === "add") return diff(path, null, hunk.contents)
        const oldText = yield* Effect.tryPromise(() => Bun.file(path).text())
        if (hunk.type === "delete") return diff(path, oldText, "")
        const derived = yield* Effect.try(() => Patch.derive(hunk.path, hunk.chunks, oldText))
        return diff(hunk.movePath ? absolutePath(hunk.movePath, cwd) : path, oldText, derived.content)
      }),
    { concurrency: "unbounded" },
  )
}

function diff(path: string, oldText: string | null, newText: string) {
  return { type: "diff" as const, path, oldText, newText }
}

/** Names the server or plugin too: a tool of the same name elsewhere is another tool. */
function externalTitle(metadata: PermissionEvent["data"]["metadata"]) {
  const tool = stringValue(metadata?.tool)
  const server = stringValue(metadata?.server)
  const plugin = stringValue(metadata?.plugin)
  if (!tool || (!server && !plugin)) return undefined
  return `${JSON.stringify(tool)} of ${server ? "MCP server" : "plugin"} ${JSON.stringify(server ?? plugin)}`
}

function permissionTitle(toolName: string, input: ToolInput, previews: ReadonlyArray<Preview>) {
  if (previews.length > 1) return `${previews.length} files`
  switch (canonicalName(toolName)) {
    case "external_directory":
      return stringValue(input.description) ?? stringValue(input.command) ?? stringValue(input.parentDir)
    case "webfetch":
    case "local_address":
      return stringValue(input.url)
    case "websearch":
      return stringValue(input.query)
    case "grep":
    case "glob":
      return stringValue(input.pattern)
    case "read":
    case "edit":
    case "write":
    case "patch":
      return filePath(input) ?? previews[0]?.path
    default:
      return undefined
  }
}

function permissionLocations(toolName: string, input: ToolInput, ask: PermissionEvent["data"], cwd: string) {
  const locations = toLocations(toolName, input, cwd)
  if (locations.length > 0 || !PathActions.has(ask.action)) return locations
  const paths = ask.resources.flatMap((resource) => {
    const path = resource.endsWith("/*") ? resource.slice(0, -2) : resource
    return path && !/[*?]/.test(path) ? [absolutePath(path, cwd)] : []
  })
  return Array.from(new Set(paths), (path) => ({ path }))
}

const PathActions = new Set(["read", "edit", "protected_edit", "external_directory"])

export * as ACPPermission from "./permission"
