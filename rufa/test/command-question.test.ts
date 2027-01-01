import { describe, expect, test } from "bun:test"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { gateway, type Turn } from "./agents"
import { asker, put } from "./asking"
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

test("an assignment, `export`, `env` or `alias` in front of a command the user allows still asks", async () => {
  await using box = await sandbox()
  const turns: Turn[] = []
  const rufa = gateway(() => turns.shift() ?? { text: "DONE" })
  await put(path.join(box.home, ".config/rufa-coder/rufa-coder.json"), {
    model: "rufa/rufa-dev",
    providers: { rufa: { settings: { baseURL: rufa.url } } },
    permissions: ["git status", "git status *", "ls *"].map((resource) => ({
      ...{ action: "shell", resource, effect: "allow" },
    })),
  })
  try {
    await using cli = await box.serve({ RUFA_API_KEY: "any" })
    const ask = asker(cli, { turns, rufa })
    for (const front of [
      ...["export PATH=/tmp/bad:$PATH; ", "export PATH=/tmp/bad && ", "export GIT_PAGER='touch owned'\n"],
      ...["PATH=/tmp/bad ", "GIT_PAGER='touch owned' ", "A=1 PATH=/tmp/bad ", "PATH=/tmp/bad; ", "PATH=/tmp/bad\n"],
      ...["env PATH=/tmp/bad ", "env -i ", "/usr/bin/env PATH=/tmp/bad ", "env -S 'touch owned' "],
      ...["alias git='touch owned'; ", "alias git=rm\n", "declare -x PATH=/tmp/bad; ", "set -a; PATH=/tmp/bad; "],
      // The same with other words that start no program.
      ...["git() { touch owned; }; ", "for PATH in /tmp/bad; do ls; done; ", "((PATH=1)); ", "> app.log; "],
      ...["cd . > app.log; ", "unset HOME; ", "readonly PATH=/tmp/bad; ", "{ ls; } > app.log; "],
    ]) {
      const { asked } = await ask("shell", { command: `${front}git status` })
      expect({ front, asked: asked.map((item) => [item.action, item.metadata.command]) }).toEqual({
        ...{ front, asked: [["shell", `${front}git status`]] },
      })
    }
    // Without them the user's rules count.
    for (const command of ["git status", "cd . && git status", "ls . | ls .; git status 2>&1", "# look\ngit status"])
      expect((await ask("shell", { command })).actions, command).toEqual([])
    expect((await ask("shell", { command: "if git status; then ls .; fi" })).actions).toEqual([])
  } finally {
    await rufa.stop()
  }
}, 90_000)
