import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, statSync } from "node:fs"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { session } from "./undo-session"

for (const git of [false, true])
  describe(git ? "in a git repository" : "in a folder without git", () => {
    test("undo brings back changed, ignored, new and outside files, and redo repeats the change", async () => {
      await using box = await session(
        ({ project, home }) => [
          { name: "write", input: { path: "notes.txt", content: "changed" } },
          { name: "write", input: { path: ".env", content: "KEY=lost" } },
          { name: "write", input: { path: ".env", content: "KEY=lost again" } },
          { name: "write", input: { path: "src/new.txt", content: "new" } },
          { name: "edit", input: { path: path.join(home, "outside.txt"), oldString: "before", newString: "after" } },
          { name: "write", input: { path: path.join(project, "data.sqlite"), content: "broken" } },
        ],
        git,
      )
      const files = {
        notes: path.join(box.project, "notes.txt"),
        env: path.join(box.project, ".env"),
        created: path.join(box.project, "src/new.txt"),
        outside: path.join(box.home, "outside.txt"),
        database: path.join(box.project, "data.sqlite"),
      }
      const binary = new Uint8Array([0, 255, 1, 254, 10, 13])
      await Promise.all([
        writeFile(files.notes, "original"),
        writeFile(files.env, "KEY=secret", { mode: 0o600 }),
        writeFile(files.outside, "before"),
        writeFile(files.database, binary),
      ])
      const read = async () =>
        Object.fromEntries(
          await Promise.all(
            Object.entries(files).map(async ([name, file]) => [
              name,
              existsSync(file) ? (await readFile(file)).toString("latin1") : null,
            ]),
          ),
        )
      const before = await read()
      const message = await box.run("change them")
      const after = await read()
      expect(after).toEqual({
        notes: "changed",
        env: "KEY=lost again",
        created: "new",
        outside: "after",
        database: "broken",
      })
      await box.undo(message)
      expect(await read()).toEqual(before)
      expect(statSync(files.env).mode & 0o777).toBe(0o600)
      await box.redo()
      expect(await read()).toEqual(after)
      await box.undo(message)
      expect(await read()).toEqual(before)

      // The copies can hold secrets: only the user can read them, and they go away with the session.
      const copies = path.join(box.home, ".local/share/rufa-coder/edits", box.id)
      expect(statSync(copies).mode & 0o777).toBe(0o700)
      for (const name of readdirSync(copies)) expect(statSync(path.join(copies, name)).mode & 0o777).toBe(0o600)
      await box.api("DELETE", box.base)
      expect(existsSync(copies)).toBe(false)
    }, 60_000)

    test("undo of a message brings back what its subagent changed", async () => {
      await using box = await session(
        () => (message) =>
          message.includes("CHILD TASK")
            ? [{ name: "write", input: { path: ".env", content: "by the subagent" } }]
            : !message.includes("PARENT TASK")
              ? []
              : [
                  { name: "write", input: { path: "first.txt", content: "changed" } },
                  {
                    name: "subagent",
                    input: { agent: "general", description: "change it", prompt: "CHILD TASK", background: false },
                  },
                ],
        git,
      )
      const file = path.join(box.project, ".env")
      await writeFile(file, "original")
      await writeFile(path.join(box.project, "first.txt"), "original")
      const message = await box.run("PARENT TASK")
      for (let i = 0; i < 50 && (await readFile(file, "utf8")) === "original"; i++) await Bun.sleep(100)
      expect(await readFile(file, "utf8")).toBe("by the subagent")
      // The subagent still answers after its last change, and undo waits for no one.
      await Bun.sleep(1_000)
      await box.api("POST", `/api/experimental/session/${box.id}/wait`)
      await box.undo(message)
      expect(await readFile(file, "utf8")).toBe("original")
      expect(await readFile(path.join(box.project, "first.txt"), "utf8")).toBe("original")
      await box.redo()
      expect(await readFile(file, "utf8")).toBe("by the subagent")
    }, 60_000)

    test("undo goes back message by message, and a new message after it keeps what was undone", async () => {
      const write = (content: string) => [{ name: "write", input: { path: ".env", content } }]
      await using box = await session(() => write("one"), git)
      const file = path.join(box.project, ".env")
      await writeFile(file, "zero")
      const first = await box.run("one")
      const second = await box.run("two", write("two"))
      expect(await readFile(file, "utf8")).toBe("two")
      await box.undo(second)
      expect(await readFile(file, "utf8")).toBe("one")
      await box.undo(first)
      expect(await readFile(file, "utf8")).toBe("zero")
      await box.undo(second)
      expect(await readFile(file, "utf8")).toBe("one")
      const third = await box.run("three", write("three"))
      expect(await readFile(file, "utf8")).toBe("three")
      await box.undo(third)
      expect(await readFile(file, "utf8")).toBe("one")
      await box.undo(first)
      expect(await readFile(file, "utf8")).toBe("zero")
      await rm(file)
      await mkdir(path.join(box.project, "later"))
    }, 60_000)
  })

test("undo brings back what a command deleted in a git repository, and names what else it changed", async () => {
  await using box = await session(
    () => [
      { name: "shell", input: { command: "rm notes.txt; echo lost > .env; echo new > made.txt; echo new > old.txt" } },
    ],
    true,
  )
  const file = (name: string) => path.join(box.project, name)
  await Promise.all([
    writeFile(file("notes.txt"), "original"),
    writeFile(file("old.txt"), "original"),
    writeFile(file(".env"), "KEY=secret"),
  ])
  const message = await box.run("run it")
  expect(existsSync(file("notes.txt"))).toBe(false)
  const { data } = await box.undo(message)
  expect(await readFile(file("notes.txt"), "utf8")).toBe("original")
  // It could be the user's own work, saved while the command ran.
  expect(await readFile(file("old.txt"), "utf8")).toBe("new\n")
  expect(existsSync(file("made.txt"))).toBe(true)
  expect(data.kept).toEqual(["made.txt", "old.txt"])
  // The guide says so: a command can change anything, so there is no copy of what git ignores.
  expect(await readFile(file(".env"), "utf8")).toBe("lost\n")
  await box.redo()
  expect(existsSync(file("notes.txt"))).toBe(false)
  expect(await readFile(file("old.txt"), "utf8")).toBe("new\n")
}, 60_000)
