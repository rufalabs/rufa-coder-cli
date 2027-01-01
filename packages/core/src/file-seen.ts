export * as FileSeen from "./file-seen.js"

import { createHash } from "node:crypto"
import { Effect } from "effect"
import type { Files } from "./environment/index.js"
import type { SessionSchema } from "./session/schema.js"

/**
 * What each session last saw of each file, so that writing a whole file never throws away what a person or another
 * session saved since. Only this running program knows it: after a restart a file has to be read again.
 */

/** Above this only the size and the time are compared: reading a page of a huge log must not read all of it. */
const LIMIT_BYTES = 20 * 1024 * 1024
const LIMIT_ENTRIES = 20_000

const entries = new Map<string, string>()
const key = (sessionID: SessionSchema.ID, file: string) => `${sessionID}\0${file}`

export const stamp = (bytes: Uint8Array, mtimeMs: number) =>
  bytes.byteLength > LIMIT_BYTES
    ? `large:${bytes.byteLength}:${mtimeMs}`
    : createHash("sha256").update(bytes).digest("hex")

/** `file` is the key of `FileMutation.fileKey`. */
export const get = (sessionID: SessionSchema.ID, file: string) => entries.get(key(sessionID, file))

export function note(sessionID: SessionSchema.ID, file: string, value: string) {
  const id = key(sessionID, file)
  entries.delete(id)
  entries.set(id, value)
  if (entries.size > LIMIT_ENTRIES) entries.delete(entries.keys().next().value!)
}

export const forget = (sessionID: SessionSchema.ID, file: string) => void entries.delete(key(sessionID, file))

/** The stamp of a file as it is now; undefined for a folder or something that cannot be read. */
export const look = (files: Files, target: string) =>
  Effect.gen(function* () {
    const info = (yield* files.read(target, { offset: 0, length: 0 })).info
    if (info.size > LIMIT_BYTES) return `large:${info.size}:${info.mtimeMs}`
    const result = yield* files.read(target)
    return stamp(result.bytes, result.info.mtimeMs)
  }).pipe(Effect.orElseSucceed(() => undefined))
