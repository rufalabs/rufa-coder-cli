import { expect, test } from "bun:test"
import { existsSync, statSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { session } from "./undo-session"

test("the copies for undo stay out of logs and of what the model sees, and uninstall removes them", async () => {
  await using box = await session(
    () => [
      // Only the name, so the model never sees the key.
      { name: "edit", input: { path: ".env", oldString: "NAME=old", newString: "NAME=new" } },
      // Rufa Dev sends a description with most commands. The tool has none, and must run all the same.
      { name: "shell", input: { command: "echo RAN", description: "Say it" } },
    ],
    false,
  )
  const secret = "KEY=mock-old-secret"
  await writeFile(path.join(box.project, ".env"), `${secret}\n${"#\n".repeat(20)}NAME=old\n`)
  await box.undo(await box.run("change it"))
  await box.redo()
  const holds = Bun.spawnSync(["grep", "-rla", secret, box.home]).stdout.toString().trim().split("\n").toSorted()
  const data = path.join(box.home, ".local/share/rufa-coder")
  const copies = path.join(data, "edits")
  // The session's database shows the edit as a diff; the guide says so.
  for (const file of holds) {
    expect(file).toMatch(/\/rufa-coder\/(edits\/ses_[^/]+\/[^/]+|rufa-coder[^/]*\.db(-wal)?)$/)
    expect(statSync(file).mode & 0o077).toBe(0)
  }
  expect(holds.some((file) => file.includes("/edits/"))).toBe(true)
  const requests = JSON.stringify(box.chats().map((request) => request.body))
  expect(requests).toContain("RAN")
  expect(requests).not.toContain("mock-old-secret")

  // What a user may attach to a bug report.
  const report = await box.command(["session", "export", box.id, "--sanitize"])
  expect(report.stdout).toContain(box.id)
  expect(report.output).not.toContain("mock-old-secret")

  const dry = await box.command(["uninstall", "--dry-run"])
  expect(dry.output).toContain(copies)
  expect(existsSync(copies)).toBe(true)
  const done = await box.command(["uninstall", "--force"])
  expect(done.output).toContain("Done")
  expect(existsSync(copies)).toBe(false)
}, 60_000)
