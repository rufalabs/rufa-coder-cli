export * as EditBackup from "./edit-backup.js"

import { createHash, randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { Global } from "@rufa-coder/util/global"
import { Context, Effect, Schema } from "effect"
import { Environment } from "./environment/index.js"
import type { SessionMessage } from "./session/message.js"
import type { SessionSchema } from "./session/schema.js"

/**
 * Keeps what a file held before a file tool changed it, so an undo also works without Git, for files that Git ignores
 * such as `.env`, and for files outside the project.
 *
 * Undo and redo never overwrite newer work. A file is only written when it still holds what the agent, or the last undo,
 * left in it; otherwise the whole undo is refused before it writes anything.
 *
 * The copies can hold secrets: they stay on this machine, in the data directory, readable by the user only.
 */

const LIMIT_FILE_BYTES = 20 * 1024 * 1024
const LIMIT_SESSION_BYTES = 200 * 1024 * 1024
const KEEP_MS = 30 * 24 * 60 * 60 * 1000

/** The step whose tools are running. File tools outside a step keep no copies. */
export const Step = Context.Reference<
  { readonly sessionID: SessionSchema.ID; readonly messageID: SessionMessage.ID } | undefined
>("@rufa-coder/EditBackup/Step", { defaultValue: () => undefined })

/** What a path holds. Without bytes the file is too large to keep. The stamp tells two states apart. */
type State = { readonly bytes?: Uint8Array | null; readonly mode?: number; readonly stamp: string }

const ABSENT: State = { bytes: null, stamp: "absent" }

/** Noted for a file that could not be read after the change. No file has this stamp, so undo refuses to write over it. */
const UNREADABLE = "unreadable"

/** One stored earlier state. `copy` names the file with the bytes; null means that nothing was at the path. */
interface Entry {
  readonly path: string
  readonly copy: string | null
  readonly mode?: number
}

interface Record extends Entry {
  readonly at: number
  readonly messageID: SessionMessage.ID
  /** The stamp that the change left, or `UNREADABLE`. */
  readonly after: string
  /** The stamp from before the change. */
  readonly before: string
  /** The earlier state was too large to keep. */
  readonly lost?: true
}

/** What redo writes, with the stamp that undo left there. */
type RedoEntry = Entry & { readonly expect: string }

export interface Undone {
  /** Files that are now as they were before the messages. */
  readonly restored: readonly string[]
  /** Changed files that could not be brought back, because their earlier content was too large to keep. */
  readonly kept: readonly string[]
}

/** Files that hold newer work, so that nothing was written. */
export class Conflict extends Schema.TaggedError<Conflict>()("EditBackup.Conflict", {
  files: Schema.Array(Schema.String),
}) {
  override get message() {
    const names =
      this.files.slice(0, 5).join(", ") + (this.files.length > 5 ? ` and ${this.files.length - 5} more` : "")
    return `Nothing was undone or redone: ${names} changed after the agent's edit, by you, a command or another session. Undo would throw that change away.`
  }
}

const root = () => path.join(Global.Path.data, "edits")
const folder = (sessionID: string) => path.join(root(), sessionID)
const LOG = "log.jsonl"
const REDO = "redo.json"

/** Undefined for a folder or something that cannot be read. */
async function look(file: string): Promise<State | undefined> {
  try {
    const info = await fs.stat(file)
    if (!info.isFile()) return undefined
    if (info.size > LIMIT_FILE_BYTES) return { stamp: `large:${info.size}:${info.mtimeMs}` }
    const bytes = await fs.readFile(file)
    return { bytes, mode: info.mode & 0o777, stamp: createHash("sha256").update(bytes).digest("hex") }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? ABSENT : undefined
  }
}

async function save(directory: string, file: string, state: State): Promise<Entry> {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  if (!state.bytes) return { path: file, copy: null }
  const copy = randomUUID()
  const target = path.join(directory, copy)
  await fs.writeFile(target, state.bytes, { mode: 0o600 }).catch(async (cause: unknown) => {
    // Half a copy, on a full disk.
    await fs.rm(target, { force: true }).catch(() => {})
    throw cause
  })
  return { path: file, copy, mode: state.mode }
}

const load = async (directory: string, entry: Entry): Promise<State> =>
  entry.copy === null
    ? ABSENT
    : { bytes: await fs.readFile(path.join(directory, entry.copy)), mode: entry.mode, stamp: "" }

async function put(file: string, state: State) {
  if (!state.bytes) return fs.rm(file, { force: true })
  await fs.mkdir(path.dirname(file), { recursive: true })
  await Environment.replaceFile(file, state.bytes, state.mode)
}

async function size(directory: string) {
  const names = await fs.readdir(directory).catch(() => [])
  const sizes = await Promise.all(
    names.map((name) =>
      fs.stat(path.join(directory, name)).then(
        (info) => info.size,
        () => 0,
      ),
    ),
  )
  return sizes.reduce((total, item) => total + item, 0)
}

/** Finds the write that broke off, whatever wrapped it. */
function damaged(error: unknown): Environment.Damaged | undefined {
  for (let item = error, depth = 0; item instanceof Error && depth < 10; item = item.cause, depth++)
    if (item instanceof Environment.Damaged) return item
  return undefined
}

/**
 * Keeps what each of these files holds, then runs the change. The copies are complete before the change starts: when one
 * cannot be made, the change does not happen. They go away again when the change left the files as they were.
 */
export const keep =
  (targets: ReadonlyArray<Environment.Place>) =>
  <A, E, R>(change: Effect.Effect<A, E, R>): Effect.Effect<A, E | Environment.Failed, R> =>
    Effect.gen(function* () {
      const step = yield* Step
      const files = [
        ...new Set(targets.filter((item) => item.environment.id === Environment.localID).map((item) => item.absolute)),
      ]
      if (!step || files.length === 0) return yield* change
      const directory = folder(step.sessionID)
      const at = Date.now()
      const kept: { readonly file: string; readonly old: State; readonly entry: Entry; readonly lost: boolean }[] = []
      const drop = Effect.promise(async () => {
        for (const item of kept)
          if (item.entry.copy) await fs.rm(path.join(directory, item.entry.copy), { force: true }).catch(() => {})
        // Only when it is empty.
        await fs.rmdir(directory).catch(() => {})
      })
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          yield* Effect.tryPromise({
            try: async () => {
              for (const file of files) {
                const old = await look(file)
                if (!old) continue
                const lost =
                  old.bytes === undefined ||
                  (old.bytes !== null && (await size(directory)) + old.bytes.byteLength > LIMIT_SESSION_BYTES)
                // Nothing is lost where nothing was, so that needs no copy.
                const entry = lost || !old.bytes ? { path: file, copy: null } : await save(directory, file, old)
                kept.push({ file, old, entry, lost })
              }
            },
            catch: (cause) =>
              new Environment.Failed({
                path: files[0] ?? directory,
                cause: new Error(
                  `Nothing was written, because Rufa Coder could not make its copy for undo in ${directory}: ${Environment.reason(cause)}.`,
                  { cause },
                ),
              }),
          }).pipe(Effect.tapError(() => drop))
          return yield* restore(change).pipe(
            Effect.tapError((error) =>
              Effect.sync(() => {
                const broken = damaged(error)
                const copy = broken && kept.find((item) => item.file === broken.file)?.entry.copy
                if (copy) broken.copy = path.join(directory, copy)
              }),
            ),
            Effect.ensuring(
              Effect.tryPromise(async () => {
                for (const item of kept) {
                  const now = await look(item.file)
                  // A file that can no longer be read may be broken, and then this copy is the only good one.
                  if (item.old.stamp === now?.stamp) {
                    if (item.entry.copy) await fs.rm(path.join(directory, item.entry.copy), { force: true })
                    continue
                  }
                  const record: Record = {
                    ...item.entry,
                    at,
                    messageID: step.messageID,
                    before: item.old.stamp,
                    after: now?.stamp ?? UNREADABLE,
                    ...(item.lost ? { lost: true } : {}),
                  }
                  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
                  await fs.appendFile(path.join(directory, LOG), JSON.stringify(record) + "\n", { mode: 0o600 })
                }
                await fs.rmdir(directory).catch(() => {})
              }).pipe(Effect.catch((cause) => Effect.logWarning("the change was not noted for undo", { cause }))),
            ),
          )
        }),
      )
    })

async function records(sessionID: string) {
  const text = await fs.readFile(path.join(folder(sessionID), LOG), "utf8").catch(() => "")
  return text.split("\n").flatMap((line): Record[] => {
    try {
      return line ? [JSON.parse(line)] : []
    } catch {
      // The last line of a process that was ended while it wrote.
      return []
    }
  })
}

const readRedo = async (sessionID: string): Promise<RedoEntry[]> =>
  JSON.parse(await fs.readFile(path.join(folder(sessionID), REDO), "utf8").catch(() => "[]"))

async function writeRedo(sessionID: string, entries: readonly RedoEntry[]) {
  await fs.mkdir(folder(sessionID), { recursive: true, mode: 0o700 })
  await fs.writeFile(path.join(folder(sessionID), REDO), JSON.stringify(entries), { mode: 0o600 })
}

/** Writes these files and returns how to put them back. */
async function write(changes: readonly { readonly path: string; readonly now: State; readonly next: State }[]) {
  const done: { readonly path: string; readonly now: State }[] = []
  const back = async () => {
    for (const item of done.toReversed()) await put(item.path, item.now)
  }
  try {
    for (const item of changes) {
      // Written by someone else since the check of all files.
      if ((await look(item.path))?.stamp !== item.now.stamp) throw new Conflict({ files: [item.path] })
      done.push(item)
      await put(item.path, item.next)
    }
  } catch (error) {
    await back()
    throw error
  }
  return back
}

/** Takes the last undo back; refuses when a file is not as that undo left it. */
async function redoFiles(sessionID: string) {
  const directory = folder(sessionID)
  const entries = await readRedo(sessionID)
  const found = await Promise.all(entries.map(async (entry) => ({ entry, now: await look(entry.path) })))
  // Nothing is lost when the file is gone.
  const conflicts = found.filter((item) => item.now?.stamp !== item.entry.expect && item.now?.stamp !== ABSENT.stamp)
  if (conflicts.length > 0) throw new Conflict({ files: conflicts.map((item) => item.entry.path) })
  const back = await write(
    await Promise.all(
      found.map(async (item) => ({ path: item.entry.path, now: item.now!, next: await load(directory, item.entry) })),
    ),
  )
  return { back, entries }
}

const attempt = <A>(run: () => Promise<A>) =>
  Effect.uninterruptible(Effect.tryPromise({ try: run, catch: (error) => error })).pipe(
    Effect.catch((error) => (error instanceof Conflict ? Effect.fail(error) : Effect.die(error))),
  )

/** Puts the files back as they were before the given steps, and before any later step of the subagent sessions. */
export const undo = (input: {
  readonly sessionID: SessionSchema.ID
  readonly messages: ReadonlySet<SessionMessage.ID>
  readonly subagents: { readonly sessions: readonly SessionSchema.ID[]; readonly since: number }
  /** Whether an earlier undo is still open. It is taken back first. */
  readonly open: boolean
}) =>
  attempt(async (): Promise<Undone> => {
    const earlier = input.open ? await redoFiles(input.sessionID) : undefined
    const steps = [
      ...(await records(input.sessionID))
        .filter((record) => input.messages.has(record.messageID))
        .map((record) => ({ record, directory: folder(input.sessionID) })),
      ...(
        await Promise.all(
          input.subagents.sessions.map(async (id) =>
            (await records(id))
              .filter((record) => record.at >= input.subagents.since)
              .map((record) => ({ record, directory: folder(id) })),
          ),
        )
      ).flat(),
    ].toSorted((a, b) => a.record.at - b.record.at)
    const kept: string[] = []
    const conflicts: string[] = []
    const changes: { readonly path: string; readonly now: State; readonly next: State }[] = []
    for (const [file, found] of Map.groupBy(steps, (step) => step.record.path)) {
      const first = found[0]!
      const now = await look(file)
      if (now?.stamp === first.record.before) continue
      // Someone else wrote the file after the agent did, or between two of its changes.
      const newer = [...found.slice(1).map((step) => step.record.before), now?.stamp].some(
        (stamp, index) => stamp !== found[index]!.record.after && stamp !== ABSENT.stamp,
      )
      if (first.record.lost) kept.push(file)
      else if (!now || newer) conflicts.push(file)
      else if (now.bytes === undefined) kept.push(file)
      else changes.push({ path: file, now, next: await load(first.directory, first.record) })
    }
    if (conflicts.length > 0) {
      await earlier?.back()
      throw new Conflict({ files: conflicts })
    }
    // Stored before the change, so an interrupted undo can still be taken back.
    const redo: RedoEntry[] = []
    for (const item of changes)
      redo.push({
        ...(await save(folder(input.sessionID), item.path, item.now)),
        expect: item.next.bytes ? createHash("sha256").update(item.next.bytes).digest("hex") : ABSENT.stamp,
      })
    if (redo.length > 0) await writeRedo(input.sessionID, redo)
    else await fs.rm(path.join(folder(input.sessionID), REDO), { force: true })
    try {
      await write(changes)
    } catch (error) {
      await earlier?.back()
      if (earlier) await writeRedo(input.sessionID, earlier.entries)
      throw error
    }
    return { restored: changes.map((item) => item.path), kept }
  })

/** Lets redo remove these files again, which the undo brought back from a Git snapshot. */
export const alsoRestored = (sessionID: SessionSchema.ID, files: readonly string[]) =>
  Effect.promise(async () => {
    const found = await Promise.all(files.map(async (file) => ({ file, now: await look(file) })))
    const entries = found.flatMap((item): RedoEntry[] =>
      item.now && item.now.stamp !== ABSENT.stamp ? [{ path: item.file, copy: null, expect: item.now.stamp }] : [],
    )
    if (entries.length > 0) await writeRedo(sessionID, [...(await readRedo(sessionID)), ...entries])
  })

/** Takes the last undo back. */
export const redo = (sessionID: SessionSchema.ID) =>
  attempt(async () => {
    await redoFiles(sessionID)
    await fs.rm(path.join(folder(sessionID), REDO), { force: true })
  })

/** The last undo is final: a new message was sent after it. */
export const settle = (sessionID: SessionSchema.ID) =>
  Effect.promise(() => fs.rm(path.join(folder(sessionID), REDO), { force: true }))

export const remove = (sessionID: SessionSchema.ID) =>
  Effect.promise(() => fs.rm(folder(sessionID), { recursive: true, force: true }).catch(() => {}))

/** Drops the copies of sessions that changed no file for 30 days. */
export const prune = Effect.promise(async () => {
  for (const name of await fs.readdir(root()).catch(() => [])) {
    const directory = path.join(root(), name)
    const info = await fs.stat(path.join(directory, LOG)).catch(() => fs.stat(directory).catch(() => undefined))
    if (info && Date.now() - info.mtimeMs > KEEP_MS)
      await fs.rm(directory, { recursive: true, force: true }).catch(() => {})
  }
})
