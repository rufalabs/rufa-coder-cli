import { expect, test } from "bun:test"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { session } from "./undo-session"

test("undo takes back what the file tools changed in a repository inside, and names what a command changed there", async () => {
  await using work = await session(() => [], true)
  const inner = path.join(work.project, "lib")
  const git = (...args: string[]) =>
    Bun.spawn(["git", "-c", "user.name=a", "-c", "user.email=a@b", ...args], {
      cwd: inner,
      stdio: ["ignore", "ignore", "ignore"],
    }).exited
  await mkdir(inner)
  await writeFile(path.join(inner, "tool.txt"), "before\n")
  await writeFile(path.join(inner, "command.txt"), "before\n")
  await writeFile(path.join(inner, "same.txt"), "before\n")
  for (const args of [
    ["init", "-q"],
    ["add", "-A"],
    ["commit", "-qm", "x"],
  ])
    await git(...args)
  await Bun.sleep(1_100)
  const open = work
  const message = await open.run("go", [
    { name: "write", input: { path: path.join(inner, "tool.txt"), content: "after\n" } },
    { name: "shell", input: { command: "echo after > lib/command.txt", description: "Change it" } },
  ])
  const revert = (await open.undo(message)).data
  expect(await readFile(path.join(inner, "tool.txt"), "utf8")).toBe("before\n")
  expect(await readFile(path.join(inner, "command.txt"), "utf8")).toBe("after\n")
  expect(revert.kept).toEqual(["lib/command.txt"])
}, 60_000)
