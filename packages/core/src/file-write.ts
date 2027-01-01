export * as FileWrite from "./file-write.js"

import { makeLocationNode } from "@rufa-coder/util/effect/app-node"
import type { FileDiff } from "@rufa-coder/schema/file-diff"
import { Bom } from "@rufa-coder/util/bom"
import { Context, Effect, Layer, Schema } from "effect"
import { Environment } from "./environment/index.js"
import { FileAccess } from "./file-access.js"
import { FileMutation } from "./file-mutation.js"
import { FileSeen } from "./file-seen.js"
import { Formatter } from "./formatter.js"
import { Permission } from "./permission.js"
import type { SessionErrors } from "./session/error.js"
import type { SessionSchema } from "./session/schema.js"
import { fileDiff } from "./tool/plugin/file-diff.js"

export interface WriteInput {
  readonly path: string
  readonly content: string
}

export interface Written extends FileMutation.TextWriteResult {
  /** The file text after a formatter ran on it. */
  readonly formatted?: string
}

/** The file is not what this session last saw, so replacing all of it would throw away what is in it. */
export class StaleError extends Schema.TaggedError<StaleError>()("FileWrite.StaleError", {
  resource: Schema.String,
  kind: Schema.Literals(["changed", "unread", "deleted"]),
}) {
  override get message() {
    if (this.kind === "deleted")
      return `${this.resource} was deleted since this session last read it. Nothing was written, so it stays deleted. Write it again only if it should come back.`
    if (this.kind === "changed")
      return `${this.resource} changed since this session last read it. Nothing was written, so that change is still there. Read the file again, keep what is new in it, and then write.`
    return `${this.resource} exists already, and this session has not read it as it is now. Nothing was written. Read the file first, and then write.`
  }
}

/** Refuses to replace or remove a whole file that is not what the session last saw. */
export const assertSeen = Effect.fn("FileWrite.assertSeen")(function* (
  sessionID: SessionSchema.ID,
  state: FileMutation.FileState,
  options?: {
    /** The file goes away: that needs no earlier read, only that nothing changed since one. */
    readonly removes?: boolean
  },
) {
  const known = FileSeen.get(sessionID, state.file)
  if (state.bytes === undefined) {
    if (known === undefined) return
    // Said once. The next write is meant.
    FileSeen.forget(sessionID, state.file)
    return yield* new StaleError({ resource: state.target.resource, kind: "deleted" })
  }
  if (known === FileSeen.stamp(state.bytes, state.mtimeMs)) return
  if (known === undefined && options?.removes) return
  return yield* new StaleError({ resource: state.target.resource, kind: known === undefined ? "unread" : "changed" })
})

/**
 * Remembers what the program left in a file as seen. After a change of a part this holds only when the session knew the
 * rest: otherwise it would never have to read what somebody else wrote there.
 */
export function wrote(
  sessionID: SessionSchema.ID,
  before: FileMutation.FileState,
  after: { readonly text: string; readonly bom: boolean },
  whole: boolean,
) {
  if (
    !whole &&
    before.bytes !== undefined &&
    FileSeen.get(sessionID, before.file) !== FileSeen.stamp(before.bytes, before.mtimeMs)
  )
    return
  FileSeen.note(sessionID, before.file, FileSeen.stamp(new TextEncoder().encode(Bom.join(after.text, after.bom)), 0))
}

export interface Interface {
  /** Resolve a file to write and obtain external-directory approval. */
  readonly target: (
    file: string,
    context: FileAccess.Invocation,
    options?: {
      /** The tool tells whether a text is in the file before it asks about the change. */
      readonly compares?: boolean
    },
  ) => Effect.Effect<FileAccess.Target, Environment.Failed | Permission.Error | SessionErrors.NotFoundError>
  /** Request edit approval for resolved targets, showing the changes when they are known. */
  readonly authorize: (
    target: FileAccess.Target | ReadonlyArray<FileAccess.Target>,
    context: FileAccess.Invocation,
    preview?:
      | FileDiff.Info
      | { readonly filepath: string; readonly diff: string; readonly files: ReadonlyArray<FileDiff.Info> },
    asked?: FileMutation.Asked,
  ) => Effect.Effect<void, Permission.Error | SessionErrors.NotFoundError>
  /** Write approved text, keeping an existing UTF-8 BOM, then format the file. */
  readonly commit: (
    target: FileAccess.Target,
    content: string,
  ) => Effect.Effect<Written, Environment.NotFound | Environment.WrongKind | Environment.Failed>
  /** Resolve, approve, write and format a whole file. */
  readonly write: (
    input: WriteInput,
    context: FileAccess.Invocation,
  ) => Effect.Effect<
    Written & { readonly diff: FileDiff.Info },
    | StaleError
    | Environment.NotFound
    | Environment.WrongKind
    | Environment.Failed
    | Permission.Error
    | SessionErrors.NotFoundError
  >
}

export class Service extends Context.Service<Service, Interface>()("@rufa-coder/FileWrite") {}

export const authorize = Effect.fn("FileWrite.authorize")(function* (
  permission: Permission.Interface,
  access: Pick<FileAccess.Interface, "authorizeProtected">,
  target: FileAccess.Target | ReadonlyArray<FileAccess.Target>,
  context: FileAccess.Invocation,
  preview?: Parameters<Interface["authorize"]>[2],
  asked?: FileMutation.Asked,
) {
  const targets = "resource" in target ? [target] : target
  // A new object for each request, so permission.evaluate hooks mutating the preview cannot alter a caller's diff.
  const metadata = () => {
    const shown = preview === undefined ? undefined : "files" in preview ? preview : { files: [{ ...preview }] }
    if (!asked?.changed && !asked?.alsoWaiting.length) return shown
    return {
      ...shown,
      ...(asked.changed
        ? {
            notice:
              "The file changed while the last question was open, so nothing was written. This is the new difference.",
          }
        : {}),
      ...(asked.alsoWaiting.length ? { alsoWaiting: [...asked.alsoWaiting] } : {}),
    }
  }
  const request = {
    action: "edit",
    resources: [...new Set(targets.map((target) => target.resource))],
    // Nothing outside the project is allowed for more than this once.
    save: targets.some((target) => target.externalDirectory) ? undefined : [...new Set(targets.map(FileAccess.always))],
    ...Permission.invocation(context),
  }
  const options = { aliases: FileAccess.aliases(targets) }
  // An edit that the rules refuse has nothing to ask about.
  yield* permission.assertNotDenied({ ...request, metadata: metadata() }, options)
  // The user has just said yes to this very change; asking again as an ordinary edit would add nothing.
  if (yield* access.authorizeProtected(targets, context, { metadata: metadata() })) return
  yield* permission.assert({ ...request, metadata: metadata() }, options)
})

export const format = Effect.fn("FileWrite.format")(function* (
  formatter: Formatter.Interface,
  target: FileAccess.Target,
  bom: boolean,
) {
  if (!(yield* formatter.file(target))) return undefined
  return yield* FileMutation.syncTextBom(target.environment.files, target.absolute, bom)
})

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const access = yield* FileAccess.Service
    const fileMutation = yield* FileMutation.Service
    const formatter = yield* Formatter.Service
    const permission = yield* Permission.Service

    const target: Interface["target"] = Effect.fn("FileWrite.target")(function* (file, context, options) {
      const target = yield* access.resolve({ path: file, kind: "file" })
      // The question about the change itself follows, unless what is compared was never read here: whether a text is in a
      // file outside the project is already an answer about its content.
      yield* access.authorizeExternal([target], context, {
        later: !options?.compares || FileSeen.get(context.sessionID, FileMutation.fileKey(target)) !== undefined,
      })
      return target
    })

    const serviceAuthorize: Interface["authorize"] = (target, context, preview, asked) =>
      authorize(permission, access, target, context, preview, asked)

    const commit = Effect.fn("FileWrite.commit")(function* (target: FileAccess.Target, content: string) {
      const written = yield* fileMutation.writeTextPreservingBom({ target, content })
      const formatted = yield* format(formatter, target, written.bom)
      if (formatted === undefined) return written
      return { ...written, formatted } satisfies Written
    })

    const write = Effect.fn("FileWrite.write")(function* (input: WriteInput, context: FileAccess.Invocation) {
      const resolved = yield* target(input.path, context)
      return yield* fileMutation.change({
        sessionID: context.sessionID,
        targets: [resolved],
        prepare: () =>
          Effect.gen(function* () {
            const state = yield* FileMutation.look(resolved)
            yield* permission.assertNotDenied(
              {
                action: "edit",
                resources: [resolved.resource],
                save: [FileAccess.always(resolved)],
                ...Permission.invocation(context),
              },
              { aliases: FileAccess.aliases([resolved]) },
            )
            yield* assertSeen(context.sessionID, state)
            const before = state.bytes ? Bom.decodeBytes(state.bytes).text : ""
            const status = state.bytes ? ("modified" as const) : ("added" as const)
            const preview = fileDiff(resolved.resource, before, Bom.split(input.content).text, status)
            return { files: [state], value: { state, before, status, preview } }
          }),
        approve: ({ preview }, asked) => serviceAuthorize(resolved, context, preview, asked),
        write: ({ state, before, status, preview }) =>
          Effect.gen(function* () {
            const written: Written = yield* commit(resolved, input.content)
            const text = written.formatted ?? Bom.split(input.content).text
            wrote(context.sessionID, state, { text, bom: written.bom }, true)
            const diff =
              written.formatted === undefined ? preview : fileDiff(written.resource, before, written.formatted, status)
            return { ...written, diff }
          }),
      })
    })

    return Service.of({ target, authorize: serviceAuthorize, commit, write })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [FileAccess.node, FileMutation.node, Formatter.node, Permission.node],
})
