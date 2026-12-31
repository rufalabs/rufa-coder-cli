import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { session } from "./undo-session"

const write = (file: string, content: string) => ({ name: "write", input: { path: file, content } })
const refused = (run: Promise<unknown>) =>
  run.then(
    () => "not refused",
    (error: Error) => error.message,
  )

for (const git of [false, true])
  describe(git ? "in a git repository" : "in a folder without git", () => {
    test("undo is refused as a whole when the user changed a file after the agent", async () => {
      await using box = await session(() => [write("a.txt", "agent"), write("b.txt", "agent")], git)
      const [a, b] = ["a.txt", "b.txt"].map((name) => path.join(box.project, name)) as [string, string]
      await Promise.all([writeFile(a, "before"), writeFile(b, "before")])
      const message = await box.run("change them")
      await writeFile(b, "agent and then the user")
      const answer = await refused(box.undo(message))
      expect(await readFile(b, "utf8")).toBe("agent and then the user")
      expect(await readFile(a, "utf8")).toBe("agent")
      expect(answer).toContain("409")
      expect(answer).toContain("Nothing was undone")
      expect(answer).toContain("b.txt")
      // It works again once the file is as the agent left it.
      await writeFile(b, "agent")
      await box.undo(message)
      expect(await readFile(a, "utf8")).toBe("before")
      expect(await readFile(b, "utf8")).toBe("before")
    }, 60_000)

    test("undo is refused when the user changed a file between two changes of the agent", async () => {
      await using box = await session(
        () => [
          write("a.txt", "agent"),
          { name: "shell", input: { command: "touch ready; while [ -e ready ]; do sleep 0.1; done" } },
          { name: "edit", input: { path: "a.txt", oldString: "agent", newString: "agent again" } },
        ],
        git,
      )
      const file = path.join(box.project, "a.txt")
      await writeFile(file, "before")
      const running = box.run("change it")
      const ready = path.join(box.project, "ready")
      for (let i = 0; i < 200 && !existsSync(ready); i++) await Bun.sleep(100)
      await writeFile(file, "agent\nthe user")
      await rm(ready)
      const message = await running
      expect(await readFile(file, "utf8")).toBe("agent again\nthe user")
      const answer = await refused(box.undo(message))
      expect(await readFile(file, "utf8")).toBe("agent again\nthe user")
      expect(answer).toContain("Nothing was undone")
    }, 60_000)

    test("undo leaves a file alone that the user wrote while a command ran", async () => {
      await using box = await session(
        () => [{ name: "shell", input: { command: "touch ready; while [ -e ready ]; do sleep 0.1; done" } }],
        git,
      )
      const [changed, created] = ["a.txt", "new.txt"].map((name) => path.join(box.project, name)) as [string, string]
      await writeFile(changed, "before")
      const running = box.run("run it")
      const ready = path.join(box.project, "ready")
      for (let i = 0; i < 200 && !existsSync(ready); i++) await Bun.sleep(100)
      await writeFile(changed, "the user")
      await writeFile(created, "the user")
      await rm(ready)
      await box.undo(await running)
      expect(await readFile(changed, "utf8")).toBe("the user")
      expect(existsSync(created) && (await readFile(created, "utf8"))).toBe("the user")
    }, 60_000)

    test("undo brings back a file that the user deleted or renamed, and keeps the renamed one", async () => {
      await using box = await session(() => [write("a.txt", "agent"), write("b.txt", "agent")], git)
      const file = (name: string) => path.join(box.project, name)
      await Promise.all([writeFile(file("a.txt"), "before"), writeFile(file("b.txt"), "before")])
      const message = await box.run("change them")
      await rm(file("a.txt"))
      await rename(file("b.txt"), file("c.txt"))
      await writeFile(file("c.txt"), "the user")
      await box.undo(message)
      expect(await readFile(file("a.txt"), "utf8")).toBe("before")
      expect(await readFile(file("b.txt"), "utf8")).toBe("before")
      expect(await readFile(file("c.txt"), "utf8")).toBe("the user")
      await box.redo()
      expect(existsSync(file("a.txt"))).toBe(false)
      expect(await readFile(file("c.txt"), "utf8")).toBe("the user")
    }, 60_000)

    test("undo keeps newer binary content, and names a file that is too large for a copy", async () => {
      await using box = await session(() => [write("image.bin", "agent"), write("large.bin", "agent")], git)
      const file = (name: string) => path.join(box.project, name)
      const newer = new Uint8Array([0, 255, 254, 0, 10])
      await writeFile(file("image.bin"), new Uint8Array([0, 1, 2]))
      await writeFile(file("large.bin"), new Uint8Array(21 * 1024 * 1024))
      const message = await box.run("change them")
      await writeFile(file("image.bin"), newer)
      expect(await refused(box.undo(message))).toContain("image.bin")
      expect(new Uint8Array(await readFile(file("image.bin")))).toEqual(newer)
      await writeFile(file("image.bin"), "agent")
      const { data } = await box.undo(message)
      expect(new Uint8Array(await readFile(file("image.bin")))).toEqual(new Uint8Array([0, 1, 2]))
      expect(await readFile(file("large.bin"), "utf8")).toBe("agent")
      expect(data.kept.map((name: string) => path.basename(name))).toEqual(["large.bin"])
    }, 60_000)

    test("undo in one session never takes back what another one did in the same folder", async () => {
      await using box = await session(() => [write("a.txt", "first session")], git)
      const file = path.join(box.project, "a.txt")
      await writeFile(file, "before")
      const first = await box.run("change it")
      const other = await box.another()
      const second = await other.run("change it", [write("a.txt", "second session")])
      expect(await refused(box.undo(first))).toContain("Nothing was undone")
      expect(await readFile(file, "utf8")).toBe("second session")
      await other.undo(second)
      expect(await readFile(file, "utf8")).toBe("first session")
      await box.undo(first)
      expect(await readFile(file, "utf8")).toBe("before")
      // And the other session's redo does not come over that.
      expect(await refused(other.redo())).toContain("a.txt")
      expect(await readFile(file, "utf8")).toBe("before")
    }, 60_000)

    test("undo and redo are refused while the session or a subagent works", async () => {
      const wait = { name: "shell", input: { command: "touch ready; while [ -e ready ]; do sleep 0.1; done" } }
      await using box = await session(
        () => (message) =>
          message.includes("CHILD TASK")
            ? [wait, write("a.txt", "subagent")]
            : message.includes("WITH SUBAGENT")
              ? [
                  write("a.txt", "agent"),
                  { name: "subagent", input: { agent: "general", description: "change it", prompt: "CHILD TASK" } },
                ]
              : message.includes("ALONE")
                ? [write("a.txt", "agent"), wait]
                : [],
        git,
      )
      const [file, ready] = ["a.txt", "ready"].map((name) => path.join(box.project, name)) as [string, string]
      for (const text of ["ALONE", "WITH SUBAGENT"]) {
        await writeFile(file, "before")
        const running = box.run(text)
        for (let i = 0; i < 200 && !existsSync(ready); i++) await Bun.sleep(100)
        if (text === "WITH SUBAGENT") await running
        const message = (await box.api("GET", `${box.base}/message`)).data.find((item: any) => item.text === text).id
        const answer = await refused(box.undo(message))
        await rm(ready)
        await running
        expect(answer).toContain("409")
        expect(await readFile(file, "utf8")).toBe("agent")
        for (let i = 0; i < 50 && text === "WITH SUBAGENT" && (await readFile(file, "utf8")) === "agent"; i++)
          await Bun.sleep(100)
        await Bun.sleep(1_000)
        await box.api("POST", `/api/experimental/session/${box.id}/wait`)
        await box.undo(message)
        expect(await readFile(file, "utf8")).toBe("before")
      }
    }, 90_000)

    test("redo and a further undo are refused when the user changed a file after the undo", async () => {
      await using box = await session(() => [write("a.txt", "one")], git)
      const file = path.join(box.project, "a.txt")
      await writeFile(file, "zero")
      const first = await box.run("one")
      const second = await box.run("two", [write("a.txt", "two")])
      await box.undo(second)
      await writeFile(file, "the user")
      expect(await refused(box.redo())).toContain("a.txt")
      expect(await readFile(file, "utf8")).toBe("the user")
      expect(await refused(box.undo(first))).toContain("a.txt")
      expect(await readFile(file, "utf8")).toBe("the user")
    }, 60_000)
  })
