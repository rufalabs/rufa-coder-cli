import { describe, expect, test } from "bun:test"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { sandbox, variants } from "./cli"
import { mock } from "./mock"

// What the model asks for in one shell call. None may run without a question, not even one that starts no program:
// a redirect alone empties a file.
const commands = [
  "> app.log",
  ": > app.log",
  "cd sub > ../app.log",
  "cd sub && > ../app.log",
  "export A=1 > app.log",
  "A=1 > app.log",
  "truncate -s 0 app.log",
  "echo broken > app.log",
  "sh -c '> app.log'",
  "if true; then > app.log; fi",
  "f() { > app.log; }; f",
  "eval '> app.log'",
  "ls",
  "pwd",
  "cd sub",
  "export A=1",
  "# nothing",
]

for (const { name, source } of variants)
  describe(name, () => {
    test("every command asks first", async () => {
      await using box = await sandbox()
      await mkdir(path.join(box.project, "sub"))
      const log = path.join(box.project, "app.log")
      await writeFile(log, "keep")
      const queue = [...commands]
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          for (let command = queue.shift(); command !== undefined; command = queue.shift()) {
            await using server = mock({ command })
            const { output } = await box.run(["run", "--standalone", "do it"], {
              source,
              env: { RUFA_API_BASE_URL: server.url },
            })
            expect({ command, asked: output.includes("permission requested: shell") }).toEqual({ command, asked: true })
            expect({ command, log: await readFile(log, "utf8") }).toEqual({ command, log: "keep" })
          }
        }),
      )
    }, 120_000)
  })
