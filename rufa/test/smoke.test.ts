import { describe, expect, test } from "bun:test"
import { readdir } from "node:fs/promises"
import { sandbox, variants } from "./cli"
import { mock } from "./mock"

for (const { name, source } of variants)
  describe(name, () => {
    test("--help and --version carry the name, also through the rufa alias", async () => {
      await using box = await sandbox()
      const [help, version, alias] = await Promise.all([
        box.run(["--help"], { source }),
        box.run(["--version"], { source }),
        box.run(["--version"], { source, command: "rufa" }),
      ])
      expect(help.code).toBe(0)
      expect(help.stdout).toContain("Rufa Coder")
      expect(help.stdout).toContain("rufa <subcommand>")
      expect(help.stdout).toContain("doctor")
      expect(version.code).toBe(0)
      expect(version.stdout).toMatch(source ? /^rufa-coder vlocal/ : /^rufa-coder v\d+\.\d+\.\d+/)
      expect(alias.stdout).toBe(version.stdout)
    }, 60_000)

    test("every usage line names the command that people type", async () => {
      await using box = await sandbox()
      for (const args of [[], ["login"], ["run"], ["service"], ["service", "restart"], ["mcp"], ["auth"], ["doctor"]]) {
        const { stdout } = await box.run([...args, "--help"], { source })
        const usage = stdout.split("USAGE\n")[1]?.split("\n")[0]?.trim()
        expect(usage).toStartWith(["rufa", ...args].join(" "))
        expect(stdout).not.toMatch(/\brufa-coder [a-z<[]/)
      }
    }, 120_000)

    test("a headless run executes a tool call and returns its result to the model", async () => {
      await using box = await sandbox()
      const command =
        'echo "TOOL-$((6*7))"; echo "key=[$RUFA_API_KEY]"; env | grep -c ^RUFA_CODER_CONFIG; echo ok > made.txt'
      await using server = mock({ key: "sk-smoke", command })
      const result = await box.run(["run", "--standalone", "--auto", "run it"], {
        source,
        env: { RUFA_API_BASE_URL: server.url, RUFA_API_KEY: "sk-smoke", RUFA_CODER_CONFIG_CONTENT: "{}" },
      })
      expect(result.code).toBe(0)
      expect(result.output).toContain("MOCK ANSWER")
      const answer = server
        .chats()
        .flatMap((chat) => chat.body.messages)
        .find((message: any) => message.role === "tool")
      expect(JSON.stringify(answer.content)).toContain("TOOL-42")
      expect(JSON.stringify(answer.content)).toContain("key=[]")
      expect(JSON.stringify(server.chats())).not.toContain('sk-smoke\\"')
      expect(await readdir(box.project)).toEqual(["made.txt"])
    }, 60_000)

    test("a command does not run without the user's permission", async () => {
      await using box = await sandbox()
      await using server = mock({ command: "echo ok > made.txt" })
      const run = (env: Record<string, string> = {}) =>
        box.run(["run", "--standalone", "run it"], { source, env: { RUFA_API_BASE_URL: server.url, ...env } })
      const refused = await run()
      expect(refused.output).toContain("permission requested: shell (echo ok > made.txt)")
      expect(await readdir(box.project)).toEqual([])

      // The user's own rules win over the default.
      const allow = { permissions: [{ action: "shell", resource: "echo *", effect: "allow" }] }
      const allowed = await run({ RUFA_CODER_CONFIG_CONTENT: JSON.stringify(allow) })
      expect(allowed.output).not.toContain("permission requested")
      expect(await readdir(box.project)).toEqual(["made.txt"])
    }, 90_000)

    test("several sessions can start at the same moment in a new home", async () => {
      await using box = await sandbox()
      await using server = mock()
      const env = { RUFA_API_BASE_URL: server.url }
      const results = await Promise.all(
        Array.from({ length: 4 }, () => box.run(["run", "--standalone", "hi"], { source, env })),
      )
      expect(results.map((result) => [result.code, result.output.includes("MOCK ANSWER")])).toEqual(
        results.map(() => [0, true]),
      )
    }, 60_000)

    test("licenses prints the texts that must travel with every copy", async () => {
      await using box = await sandbox()
      const { stdout, code } = await box.run(["licenses"], { source })
      expect(code).toBe(0)
      expect(stdout).toContain("Copyright (c) 2025 opencode")
      expect(stdout).toContain("Copyright (c) 2026 Rufa Labs")
      expect(stdout).toContain("ripgrep")
      expect(stdout).toMatch(/^solid-js \d/m)
    }, 30_000)

    test("upgrade explains how to update instead of installing something", async () => {
      await using box = await sandbox()
      const result = await box.run(["upgrade"], { source })
      expect(result.code).toBe(0)
      expect(result.output).toContain("https://rufalabs.ai/install.sh")
    }, 30_000)
  })
