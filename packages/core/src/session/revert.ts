export * as SessionRevert from "./revert.js"

import { and, asc, eq, gt, inArray } from "drizzle-orm"
import { DateTime, Effect } from "effect"
import fs from "node:fs/promises"
import path from "node:path"
import { Database } from "../database/database.js"
import { Bus } from "../bus.js"
import { EditBackup } from "../edit-backup.js"
import { Instance } from "../instance/service.js"
import { Location } from "../location.js"
import { RelativePath } from "../schema.js"
import { Snapshot } from "../snapshot.js"
import { SessionEvent } from "./event.js"
import { MessageNotFoundError } from "./error.js"
import { SessionMessage } from "./message.js"
import { SessionSchema } from "./schema.js"
import { SessionHistory } from "./history.js"
import { SessionMessageTable, SessionTable } from "./sql.js"

interface BoundaryInput {
  readonly sessionID: SessionSchema.ID
  readonly messageID: SessionMessage.ID
  readonly files?: boolean
}

export const stage = Effect.fn("SessionRevert.stage")(function* (input: {
  session: SessionSchema.Info
  messageID: SessionMessage.ID
  files?: boolean
  /** Runs after validating `messageID` and before capturing or restoring files. */
  beforeRestore?: Effect.Effect<void>
}) {
  const instances = yield* Instance.Service
  const database = yield* Database.Service
  const bus = yield* Bus.Service

  return yield* Effect.gen(function* () {
    const revertFiles = input.files !== false
    const next = yield* plan(database.db, {
      sessionID: input.session.id,
      messageID: input.messageID,
      files: revertFiles,
    })
    if (input.beforeRestore !== undefined) yield* input.beforeRestore
    if (!revertFiles) {
      if (input.session.revert) yield* EditBackup.redo(input.session.id)
      const revert = { messageID: input.messageID, files: [] } satisfies SessionSchema.Info["revert"]
      yield* bus.publish(SessionEvent.RevertEvent.Staged, { sessionID: input.session.id, revert })
      return revert
    }
    const snapshot = yield* Snapshot.Service
    const original = yield* snapshot.capture()
    const edits = yield* undoEdits(database.db, {
      sessionID: input.session.id,
      messageID: input.messageID,
      open: input.session.revert !== undefined,
    })
    const left = yield* undoCommands(input.session.id, next, new Set([...edits.restored, ...edits.kept])).pipe(
      // Half an undo would be worse than none.
      Effect.tapError(() => EditBackup.redo(input.session.id).pipe(Effect.ignore)),
    )
    const files = original
      ? yield* snapshot.diff({
          from: original,
          to: (yield* snapshot.capture()) ?? original,
          paths: Array.from(next.keys()),
        })
      : []
    const kept = [...edits.kept, ...left]
    const revert = {
      messageID: input.messageID,
      snapshot: original,
      files,
      ...(kept.length > 0 ? { kept } : {}),
    } satisfies SessionSchema.Info["revert"]
    yield* bus.publish(SessionEvent.RevertEvent.Staged, {
      sessionID: input.session.id,
      revert,
    })
    return revert
  }).pipe(instances.provide(input.session))
})

export const clear = Effect.fn("SessionRevert.clear")(function* (session: SessionSchema.Info) {
  const instances = yield* Instance.Service
  const bus = yield* Bus.Service
  yield* Effect.gen(function* () {
    if (!session.revert) return
    yield* EditBackup.redo(session.id)
    yield* bus.publish(SessionEvent.RevertEvent.Cleared, {
      sessionID: session.id,
    })
  }).pipe(instances.provide(session))
})

export const commit = Effect.fn("SessionRevert.commit")(function* (bus: Bus.Interface, session: SessionSchema.Info) {
  if (!session.revert) return
  yield* EditBackup.settle(session.id)
  yield* bus.publish(SessionEvent.RevertEvent.Committed, {
    sessionID: session.id,
    to: session.revert.messageID,
  })
})

/** The sessions of all subagents below this one. */
export const subagents = Effect.fnUntraced(function* (db: Database.Interface["db"], sessionID: SessionSchema.ID) {
  const sessions: SessionSchema.ID[] = []
  for (let parents = [sessionID]; parents.length > 0; ) {
    parents = (yield* db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(inArray(SessionTable.parent_id, parents))
      .all()
      .pipe(Effect.orDie)).map((row) => row.id)
    sessions.push(...parents)
  }
  return sessions
})

/** Puts back every file that the agent's file tools changed, subagents included. */
const undoEdits = Effect.fn("SessionRevert.undoEdits")(function* (
  db: Database.Interface["db"],
  input: BoundaryInput & { readonly open: boolean },
) {
  const steps = (yield* after(db, input)).flatMap((row) => {
    const message = SessionHistory.decodeMessageRowSync(row)
    return message.type === "assistant" ? [message] : []
  })
  return yield* EditBackup.undo({
    sessionID: input.sessionID,
    messages: new Set(steps.map((message) => message.id)),
    subagents: {
      sessions: steps.length > 0 ? yield* subagents(db, input.sessionID) : [],
      since: steps[0] ? DateTime.toEpochMillis(steps[0].time.created) : 0,
    },
    open: input.open,
  })
})

/**
 * Handles what changed during the steps without a file tool: by a command, but maybe by the user or another session, and
 * nothing tells them apart. So a file that is gone comes back, and a file that is there stays as it is and is named.
 */
const undoCommands = Effect.fn("SessionRevert.undoCommands")(function* (
  sessionID: SessionSchema.ID,
  plan: ReadonlyMap<RelativePath, Snapshot.ID>,
  edited: ReadonlySet<string>,
) {
  if (plan.size === 0) return []
  const snapshot = yield* Snapshot.Service
  const project = (yield* Location.Service).project.directory
  const real = yield* Effect.promise(() => fs.realpath(project).catch(() => project))
  const gone = new Map<RelativePath, Snapshot.ID>()
  const present = new Map<Snapshot.ID, RelativePath[]>()
  for (const [file, tree] of plan) {
    if (edited.has(path.join(project, file)) || edited.has(path.join(real, file))) continue
    const missing = yield* Effect.promise(() =>
      fs.lstat(path.join(project, file)).then(
        () => false,
        (error) => error.code === "ENOENT",
      ),
    )
    if (missing) gone.set(file, tree)
    else present.set(tree, [...(present.get(tree) ?? []), file])
  }
  if (gone.size > 0) {
    yield* snapshot.restore({ files: gone })
    yield* EditBackup.alsoRestored(
      sessionID,
      [...gone.keys()].map((file) => path.join(project, file)),
    )
  }
  const now = present.size > 0 ? yield* snapshot.capture() : undefined
  if (!now) return []
  return (yield* Effect.forEach(present, ([from, paths]) => snapshot.diff({ from, to: now, paths }))).flatMap((files) =>
    files.map((file) => file.file),
  )
})

const plan = Effect.fn("SessionRevert.plan")(function* (db: Database.Interface["db"], input: BoundaryInput) {
  const rows = yield* after(db, input)
  if (input.files === false) return new Map<RelativePath, Snapshot.ID>()
  const files = new Map<RelativePath, Snapshot.ID>()
  for (const row of rows) {
    const message = SessionHistory.decodeMessageRowSync(row)
    if (message.type !== "assistant" || !message.snapshot?.start) continue
    for (const file of message.snapshot.files ?? []) if (!files.has(file)) files.set(file, message.snapshot.start)
  }
  return files
})

/** The assistant messages after the boundary, oldest first. */
const after = Effect.fnUntraced(function* (db: Database.Interface["db"], input: BoundaryInput) {
  const boundary = yield* db
    .select({ seq: SessionMessageTable.seq })
    .from(SessionMessageTable)
    .where(and(eq(SessionMessageTable.session_id, input.sessionID), eq(SessionMessageTable.id, input.messageID)))
    .get()
    .pipe(Effect.orDie)
  if (!boundary) return yield* new MessageNotFoundError(input)
  return yield* db
    .select()
    .from(SessionMessageTable)
    .where(
      and(
        eq(SessionMessageTable.session_id, input.sessionID),
        eq(SessionMessageTable.type, "assistant"),
        gt(SessionMessageTable.seq, boundary.seq),
      ),
    )
    .orderBy(asc(SessionMessageTable.seq))
    .all()
    .pipe(Effect.orDie)
})
