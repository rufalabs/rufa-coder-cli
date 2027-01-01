import { expect, test } from "bun:test"
import { existsSync } from "fs"
import fs from "fs/promises"
import path from "path"
import { Effect } from "effect"
import { EditBackup } from "@rufa-coder/core/edit-backup"
import { Environment } from "@rufa-coder/core/environment/index"
import { localID } from "@rufa-coder/schema/environment"
import { AbsolutePath } from "@rufa-coder/core/schema"
import { SessionMessage } from "@rufa-coder/core/session/message"
import { SessionSchema } from "@rufa-coder/core/session/schema"
import { Global } from "@rufa-coder/util/global"
import { tmpdir } from "./fixture/tmpdir"

const copies = (sessionID: string) => path.join(Global.Path.data, "edits", sessionID)
const place = (file: string) => ({ absolute: AbsolutePath.make(file), environment: { id: localID } })
const step = () => ({ sessionID: SessionSchema.ID.create(), messageID: SessionMessage.ID.create() })
const change = (owner: ReturnType<typeof step> | undefined, file: string, content: string) =>
  Effect.runPromise(
    EditBackup.keep([place(file)])(Effect.promise(() => fs.writeFile(file, content))).pipe(
      Effect.provideService(EditBackup.Step, owner),
    ),
  )
const undo = (owner: ReturnType<typeof step>) =>
  Effect.runPromise(
    EditBackup.undo({
      sessionID: owner.sessionID,
      messages: new Set([owner.messageID]),
      subagents: { sessions: [], since: 0 },
      open: false,
    }),
  )

test("keeps nothing outside a step, for an unchanged file, or for a failed change", async () => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "a.txt")
  await fs.writeFile(file, "a")
  await change(undefined, file, "b")
  const owner = step()
  await change(owner, file, "b")
  await Effect.runPromise(
    EditBackup.keep([place(file)])(Effect.fail("refused")).pipe(
      Effect.provideService(EditBackup.Step, owner),
      Effect.ignore,
    ),
  )
  expect(existsSync(copies(owner.sessionID))).toBe(false)
})

test("refuses to write over newer work, before it writes anything", async () => {
  await using tmp = await tmpdir()
  const [first, second] = [path.join(tmp.path, "a.txt"), path.join(tmp.path, "b.txt")]
  await Promise.all([fs.writeFile(first, "a"), fs.writeFile(second, "a")])
  const owner = step()
  await change(owner, first, "b")
  await change(owner, second, "b")
  await fs.writeFile(second, "c")
  expect(await undo(owner).catch((error) => error)).toEqual(new EditBackup.Conflict({ files: [second] }))
  expect(await fs.readFile(first, "utf8")).toBe("b")
  expect(await fs.readFile(second, "utf8")).toBe("c")
  await fs.writeFile(second, "b")
  expect(await undo(owner)).toEqual({ restored: [first, second], kept: [] })
  expect(await fs.readFile(second, "utf8")).toBe("a")
})

test("nothing is changed when no copy can be kept", async () => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "a.txt")
  await fs.writeFile(file, "a")
  const owner = step()
  await fs.mkdir(path.dirname(copies(owner.sessionID)), { recursive: true })
  await fs.writeFile(copies(owner.sessionID), "in the way")
  expect(String(await change(owner, file, "b").catch((error) => error))).toContain("Nothing was written")
  expect(await fs.readFile(file, "utf8")).toBe("a")
  await fs.rm(copies(owner.sessionID))
})

test("a new file needs no copy, and undo removes it", async () => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "new.txt")
  const owner = step()
  await change(owner, file, "b")
  expect(await undo(owner)).toEqual({ restored: [file], kept: [] })
  expect(existsSync(file)).toBe(false)
})

test("copies go away 30 days after the last change", async () => {
  await using tmp = await tmpdir()
  const [old, recent] = [step(), step()]
  for (const owner of [old, recent]) await change(owner, path.join(tmp.path, `${owner.sessionID}.txt`), "new")
  const month = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000)
  await fs.utimes(path.join(copies(old.sessionID), "log.jsonl"), month, month)
  const broken = copies(SessionSchema.ID.create())
  await fs.mkdir(broken)
  await fs.utimes(broken, month, month)
  await Effect.runPromise(EditBackup.prune)
  expect(existsSync(broken)).toBe(false)
  expect(existsSync(copies(old.sessionID))).toBe(false)
  expect(existsSync(copies(recent.sessionID))).toBe(true)
  await Effect.runPromise(EditBackup.remove(recent.sessionID))
  expect(existsSync(copies(recent.sessionID))).toBe(false)
})

test("keeps the copy that the message names when the broken file cannot be read any more", async () => {
  if (process.platform === "win32" || process.getuid?.() === 0) return
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "a.txt")
  await fs.writeFile(file, "the person's work")
  const owner = step()
  const error = await Effect.runPromise(
    EditBackup.keep([place(file)])(
      Effect.gen(function* () {
        // Stands for a disk that no longer gives the file back.
        yield* Effect.promise(async () => {
          await fs.writeFile(file, "ha")
          await fs.chmod(file, 0o000)
        })
        return yield* Effect.fail(new Environment.Damaged(file, "the disk reported an error (EIO)"))
      }),
    ).pipe(Effect.provideService(EditBackup.Step, owner), Effect.flip),
  )
  if (!(error instanceof Environment.Damaged) || !error.copy) throw new Error(`no copy named: ${String(error)}`)
  expect(error.message).toContain(`The old text is saved in ${error.copy}.`)
  expect(await fs.readFile(error.copy, "utf8")).toBe("the person's work")

  // Undo does not guess: it writes nothing, neither while the file is unreadable nor when half a text comes back.
  expect(String(await undo(owner).catch((cause) => cause))).toContain("Nothing was undone")
  await fs.chmod(file, 0o600)
  expect(String(await undo(owner).catch((cause) => cause))).toContain("Nothing was undone")
  expect(await fs.readFile(file, "utf8")).toBe("ha")
  expect(await fs.readFile(error.copy, "utf8")).toBe("the person's work")
  // The person put the old text back by hand: nothing is left to undo, and nothing stands in the way.
  await fs.writeFile(file, "the person's work")
  expect(await undo(owner)).toEqual({ restored: [], kept: [] })
})
