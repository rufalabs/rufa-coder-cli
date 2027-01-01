export * as PatchTool from "./patch.js"

import { isUtf8 } from "node:buffer"
import type { Context } from "@rufa-coder/plugin/effect/plugin"
import { ToolFailure } from "@rufa-coder/ai/effect"
import { FileDiff } from "@rufa-coder/schema/file-diff"
import { Effect, Result, Schema } from "effect"
import { Bom } from "@rufa-coder/util/bom"
import { Flag } from "../../flag.js"
import { toolFailure } from "../runtime.js"
import { Environment } from "../../environment/index.js"
import { Formatter } from "../../formatter.js"
import { FileMutation } from "../../file-mutation.js"
import { FileSeen } from "../../file-seen.js"
import { FileWrite } from "../../file-write.js"
import { FileAccess } from "../../file-access.js"
import { Patch } from "@rufa-coder/util/patch"
import { Permission } from "../../permission.js"
import DESCRIPTION from "../patch.txt"
import GRAMMAR from "../patch-grammar.txt"
import { fileDiff } from "./file-diff.js"

export const name = "patch"

export const Input = Schema.Struct({
  patchText: Schema.String.annotate({
    description: "The full patch text describing add, update, and delete operations",
  }),
})

export const Output = Schema.Record(Schema.String, Schema.Never)

type Prepared =
  | (Extract<Patch.Hunk, { readonly type: "add" }> & {
      readonly target: FileAccess.Target
      readonly content: string
      /** Add overwrites an existing target, so approval and results must show it as modified. */
      readonly existed: boolean
      readonly before: string
      readonly after: string
    })
  | (Extract<Patch.Hunk, { readonly type: "delete" }> & {
      readonly target: FileAccess.Target
      readonly before: string
      readonly after: string
    })
  | (Extract<Patch.Hunk, { readonly type: "update" }> & {
      readonly target: FileAccess.Target
      readonly content: string
      readonly before: string
      readonly after: string
      readonly moveTarget?: FileAccess.Target
    })

export const Plugin = {
  id: "rufa-coder.tool.patch",
  effect: Effect.fn("PatchTool.Plugin")(function* (ctx: Context) {
    const access = yield* FileAccess.Service
    const fileMutation = yield* FileMutation.Service
    const formatter = yield* Formatter.Service
    const permission = yield* Permission.Service
    const flags = yield* Flag.Service

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          options: flags.current().full_codemode.enabled
            ? {
                codemode: {
                  pinned: true,
                  description:
                    "Apply multi-file edits inside `*** Begin Patch` ... `*** End Patch`. Start each operation with `*** Add File: <path>` (every content line prefixed with `+`), `*** Delete File: <path>`, or `*** Update File: <path>` (optional `*** Move to: <path>`, then `@@ [context]` hunks with space/`-`/`+` line prefixes).",
                },
                permission: "edit",
              }
            : { codemode: false, permission: "edit" },
          description: DESCRIPTION,
          input: Input,
          freeform: { type: "lark", grammar: GRAMMAR },
          output: Output,
          execute: (input, context) => {
            const completed: string[] = []
            const parsed = Patch.parse(input.patchText)
            // Each typed path is located from its text, so one that names a machine means the file on that machine.
            const lockTargets = Result.isSuccess(parsed)
              ? parsed.success.flatMap((hunk) => [
                  hunk.path,
                  ...(hunk.type === "update" && hunk.movePath ? [hunk.movePath] : []),
                ])
              : []
            const fail = (operation: string, error: unknown) => {
              return new ToolFailure({
                message: `${operation}: ${errorMessage(error)}${completed.length ? `. Completed before failure: ${completed.join(", ")}` : ""}`,
              })
            }
            return Effect.gen(function* () {
              if (!input.patchText) return yield* new ToolFailure({ message: "patchText is required" })
              const hunks = yield* Effect.fromResult(parsed).pipe(
                Effect.mapError((error) => new ToolFailure({ message: `patch verification failed: ${error.message}` })),
              )
              if (hunks.length === 0) {
                return yield* new ToolFailure({ message: "patch rejected: empty patch" })
              }
              // Resolved once, so that a folder outside the project is asked about once.
              const resolved = new Map<string, FileAccess.Target>()
              const resolveTarget = Effect.fnUntraced(function* (value: string, compares = false) {
                const known = resolved.get(value)
                if (known) return known
                const target = yield* access.resolve({ path: value, kind: "file" })
                yield* access.authorizeExternal([target], context, {
                  // As in FileWrite.target.
                  later: !compares || FileSeen.get(context.sessionID, FileMutation.fileKey(target)) !== undefined,
                })
                resolved.set(value, target)
                return target
              })
              const replaces = (state: FileMutation.FileState, options?: { readonly removes?: boolean }) =>
                FileWrite.assertSeen(context.sessionID, state, options).pipe(
                  Effect.mapError((error) => new ToolFailure({ message: error.message })),
                )
              return yield* fileMutation.change({
                sessionID: context.sessionID,
                targets: lockTargets,
                prepare: () =>
                  Effect.gen(function* () {
                    const prepared: Prepared[] = []
                    const updates = new Map<string, { target: FileAccess.Target; content: string | null }>()
                    // Every file as it is on the disk, to compare it with again before anything is written.
                    const states = new Map<string, FileMutation.FileState>()
                    const look = Effect.fnUntraced(function* (target: FileAccess.Target) {
                      const state = states.get(FileAccess.key(target)) ?? (yield* FileMutation.look(target))
                      states.set(FileAccess.key(target), state)
                      return state
                    })
                    for (const hunk of hunks) {
                      yield* Effect.gen(function* () {
                        const target = yield* resolveTarget(hunk.path, hunk.type === "update")
                        const file = FileAccess.key(target)
                        if (hunk.type === "add") {
                          const previous = updates.get(file)
                          const existing =
                            previous !== undefined
                              ? previous.content === null
                                ? undefined
                                : Bom.split(previous.content).text
                              : yield* look(target).pipe(
                                  Effect.mapError(
                                    (error) =>
                                      new ToolFailure({
                                        message: `patch verification failed: Failed to read ${target.resource}: ${errorMessage(error)}`,
                                      }),
                                  ),
                                  Effect.tap((state) => replaces(state)),
                                  Effect.map((state) => state.bytes && Bom.decodeBytes(state.bytes).text),
                                )
                          prepared.push({
                            ...hunk,
                            target,
                            content: hunk.contents,
                            existed: existing !== undefined,
                            before: existing ?? "",
                            after: Bom.split(hunk.contents).text,
                          })
                          updates.set(file, { target, content: hunk.contents })
                          return
                        }
                        if (hunk.type === "delete") {
                          const previous = updates.get(file)?.content
                          if (previous === null) {
                            return yield* new ToolFailure({
                              message: `patch verification failed: Failed to delete ${target.resource}: file does not exist`,
                            })
                          }
                          const before =
                            previous !== undefined
                              ? Bom.split(previous).text
                              : yield* look(target).pipe(
                                  Effect.filterOrFail(
                                    (state) => state.bytes !== undefined,
                                    () => new Environment.NotFound({ path: target.absolute }),
                                  ),
                                  Effect.mapError(
                                    (error) =>
                                      new ToolFailure({
                                        message: `patch verification failed: Failed to delete ${target.resource}: ${errorMessage(error)}`,
                                      }),
                                  ),
                                  Effect.tap((state) => replaces(state, { removes: true })),
                                  Effect.map((state) => Bom.decodeBytes(state.bytes ?? new Uint8Array()).text),
                                )
                          prepared.push({ ...hunk, target, before, after: "" })
                          updates.set(file, { target, content: null })
                          return
                        }
                        const previous = updates.get(file)?.content
                        if (previous === null) {
                          return yield* new ToolFailure({
                            message: `patch verification failed: Failed to read file to update ${target.absolute}: file does not exist`,
                          })
                        }
                        const original =
                          previous ??
                          (yield* Effect.gen(function* () {
                            const content = yield* look(target).pipe(
                              Effect.flatMap(
                                (
                                  state,
                                ): Effect.Effect<
                                  { readonly text: string; readonly bom: boolean },
                                  Environment.NotFound | FileMutation.InvalidUtf8Error
                                > =>
                                  state.bytes === undefined
                                    ? Effect.fail(new Environment.NotFound({ path: target.absolute }))
                                    : isUtf8(state.bytes)
                                      ? Effect.succeed(Bom.decodeBytes(state.bytes))
                                      : Effect.fail(new FileMutation.InvalidUtf8Error({ path: target.absolute })),
                              ),
                              Effect.mapError(
                                (error) =>
                                  new ToolFailure({
                                    message: `patch verification failed: Failed to read file to update ${target.absolute}: ${errorMessage(error)}`,
                                  }),
                              ),
                            )
                            return Bom.join(content.text, content.bom)
                          }))
                        const before = Bom.split(original).text
                        const update = yield* Effect.try({
                          try: () => Patch.derive(hunk.path, hunk.chunks, original),
                          catch: (error) =>
                            new ToolFailure({ message: `patch verification failed: ${errorMessage(error)}` }),
                        })
                        const move = hunk.movePath ? yield* resolveTarget(hunk.movePath) : undefined
                        const moveTarget = move && FileAccess.key(move) !== file ? move : undefined
                        // A move replaces a whole file at its new name.
                        if (moveTarget && !updates.has(FileAccess.key(moveTarget)))
                          yield* look(moveTarget).pipe(
                            Effect.mapError(
                              (error) =>
                                new ToolFailure({
                                  message: `patch verification failed: Failed to read ${moveTarget.resource}: ${errorMessage(error)}`,
                                }),
                            ),
                            // Another case of the same name can be the same file, and then nothing is replaced.
                            Effect.tap((state) =>
                              state.bytes !== undefined &&
                              moveTarget.absolute.toLowerCase() === target.absolute.toLowerCase() &&
                              Buffer.compare(state.bytes, states.get(file)?.bytes ?? new Uint8Array()) === 0
                                ? Effect.void
                                : replaces(state),
                            ),
                          )
                        const next = Patch.joinBom(update.content, update.bom)
                        prepared.push({
                          ...hunk,
                          target,
                          content: next,
                          before,
                          after: update.content,
                          moveTarget,
                        })
                        if (moveTarget) {
                          updates.set(file, { target, content: null })
                          updates.set(FileAccess.key(moveTarget), { target: moveTarget, content: next })
                        } else {
                          updates.set(file, { target, content: next })
                        }
                      }).pipe(Effect.mapError(toolFailure(`Unable to prepare patch at ${hunk.path}`)))
                    }
                    return { files: [...states.values()], value: { prepared, updates, states } }
                  }),
                approve: ({ prepared }, asked) =>
                  Effect.gen(function* () {
                    const patchFiles = prepared.map((change) => patchFile(change))
                    const targets = prepared.flatMap((change) => [
                      change.target,
                      ...(change.type === "update" && change.moveTarget ? [change.moveTarget] : []),
                    ])
                    yield* FileWrite.authorize(
                      permission,
                      access,
                      targets,
                      context,
                      {
                        filepath: targets.map((target) => target.resource).join(", "),
                        diff: patchFiles.map((file) => `${file.patch}\n`).join(""),
                        files: patchFiles,
                      },
                      asked,
                    )
                  }),
                write: ({ prepared, updates, states }) =>
                  Effect.gen(function* () {
                    yield* Effect.forEach(
                      prepared,
                      (change) =>
                        Effect.gen(function* () {
                          const moveTarget = change.type === "update" ? change.moveTarget : undefined
                          const target = moveTarget ?? change.target
                          // On macOS and Windows a move that only changes case targets the same file, so the new name already
                          // exists, and writing it then removing the old one would delete the file. Such a move writes in
                          // place and renames. Symlinks keep the write-and-remove path, which leaves their target alone.
                          // The same path in another environment is another file, so a move there is never a rename.
                          const recased =
                            moveTarget !== undefined &&
                            moveTarget.environment.id === change.target.environment.id &&
                            moveTarget.absolute.toLowerCase() === change.target.absolute.toLowerCase() &&
                            (yield* change.target.environment.files.stat(change.target.absolute).pipe(
                              Effect.map((info) => info.type === "file"),
                              Effect.orElseSucceed(() => false),
                            )) &&
                            (yield* moveTarget.environment.files.stat(moveTarget.absolute).pipe(
                              Effect.as(true),
                              Effect.orElseSucceed(() => false),
                            ))
                          if (change.type === "delete")
                            yield* change.target.environment.files
                              .remove(change.target.absolute)
                              .pipe(
                                Effect.mapError((error) => fail(`Failed to delete ${change.target.resource}`, error)),
                              )
                          if (change.type !== "delete") {
                            const written = recased ? change.target : target
                            yield* written.environment.files
                              .write(written.absolute, new TextEncoder().encode(change.content))
                              .pipe(Effect.mapError((error) => fail(`Failed to write ${target.resource}`, error)))
                          }
                          if (moveTarget && recased)
                            yield* change.target.environment.files
                              .move(change.target.absolute, moveTarget.absolute)
                              .pipe(
                                Effect.mapError((error) => fail(`Failed to rename ${change.target.resource}`, error)),
                              )
                          if (moveTarget && !recased)
                            yield* change.target.environment.files
                              .remove(change.target.absolute)
                              .pipe(
                                Effect.mapError((error) =>
                                  fail(
                                    `Wrote ${moveTarget.resource} but failed to remove ${change.target.resource}`,
                                    error,
                                  ),
                                ),
                              )
                          completed.push(target.resource)
                        }),
                      { discard: true },
                    )
                    const formatted = new Map<string, string>()
                    // What the program left in each file, for the next write. A save by somebody else right after it, which
                    // the read below may find, is not that.
                    const left = new Map<string, { readonly text: string; readonly bom: boolean }>()
                    // Files whose whole text came from the patch.
                    const whole = new Set(
                      prepared.flatMap((change) =>
                        change.type === "add"
                          ? [FileAccess.key(change.target)]
                          : change.type === "update" && change.moveTarget
                            ? [FileAccess.key(change.moveTarget)]
                            : [],
                      ),
                    )
                    yield* Effect.forEach(
                      [...updates.values()].flatMap(({ target, content }) =>
                        content === null ? [] : [{ target, content }],
                      ),
                      ({ target, content }) =>
                        Effect.gen(function* () {
                          const current = yield* FileMutation.readText(target.environment.files, target.absolute).pipe(
                            Effect.mapError((error) => fail(`Failed to read ${target.absolute}`, error)),
                          )
                          const changed = yield* FileWrite.format(formatter, target, current.bom).pipe(
                            Effect.mapError((error) => fail(`Failed to sync ${target.absolute}`, error)),
                          )
                          left.set(FileAccess.key(target), {
                            text: changed ?? Bom.split(content).text,
                            bom: current.bom,
                          })
                          formatted.set(FileAccess.key(target), changed ?? current.text)
                        }),
                      { discard: true },
                    )
                    for (const state of states.values()) {
                      const key = FileAccess.key(state.target)
                      const after = left.get(key)
                      if (after) FileWrite.wrote(context.sessionID, state, after, whole.has(key))
                      else FileSeen.forget(context.sessionID, state.file)
                    }
                    const files = prepared.map((change) => {
                      if (change.type === "delete") return patchFile(change)
                      const target = change.type === "update" && change.moveTarget ? change.moveTarget : change.target
                      return patchFile(change, formatted.get(FileAccess.key(target)))
                    })
                    return {
                      // The multi-file patch contract intentionally leaves structured output empty.
                      output: {},
                      content: [
                        "Success. Updated the following files:",
                        ...files.map(
                          (file) =>
                            `${file.status === "added" ? "A" : file.status === "deleted" ? "D" : "M"} ${file.file}`,
                        ),
                      ].join("\n"),
                      metadata: { files },
                    }
                  }),
              })
            }).pipe(Effect.mapError(toolFailure("Unable to apply patch")))
          },
        }),
      )
      .pipe(Effect.orDie)
  }),
}

function errorMessage(error: unknown) {
  if (error instanceof Environment.NotFound) return "file does not exist"
  if (error instanceof Environment.WrongKind)
    return error.actual === "directory" ? "path is a directory" : `path is ${error.actual}`
  if (error instanceof Environment.Failed) return errorMessage(error.cause)
  return error instanceof Error ? error.message : String(error)
}

function patchFile(change: Prepared, after = change.after): typeof FileDiff.Info.Type {
  const target = (change.type === "update" ? change.moveTarget : undefined)?.resource ?? change.target.resource
  const diff = fileDiff(
    change.target.absolute,
    change.before,
    after,
    change.type === "add" && !change.existed ? "added" : change.type === "delete" ? "deleted" : "modified",
  )
  return {
    ...diff,
    file: target,
    // A deleted file's patch is the only record of its text once it is gone, so keep its indentation.
    patch: change.type === "delete" ? diff.patch : trimDiff(diff.patch),
  }
}

function trimDiff(diff: string) {
  const lines = diff.split("\n")
  const content = lines.filter(
    (line) =>
      (line.startsWith("+") || line.startsWith("-") || line.startsWith(" ")) &&
      !line.startsWith("---") &&
      !line.startsWith("+++"),
  )
  if (content.length === 0) return diff
  const indent = content.reduce((result, line) => {
    const value = line.slice(1)
    if (value.trim().length === 0) return result
    return Math.min(result, value.match(/^(\s*)/)?.[1].length ?? result)
  }, Infinity)
  if (indent === Infinity || indent === 0) return diff
  return lines
    .map((line) => {
      if (
        (line.startsWith("+") || line.startsWith("-") || line.startsWith(" ")) &&
        !line.startsWith("---") &&
        !line.startsWith("+++")
      ) {
        return line[0] + line.slice(1 + indent)
      }
      return line
    })
    .join("\n")
}
