/** What people are told to type must exist: the command is `rufa`. `rufa-coder` is a name for files, folders and servers. */
import { expect, test } from "bun:test"
import path from "node:path"
import { binary, root, sandbox, variants } from "./cli"
import { mock } from "./mock"

/** `rufa-coder` followed by an option, a subcommand or a placeholder. `rufa-coder v1.0.0` is the version line. */
const wrong = /(?<![\w./@~-])rufa-coder (?!v\d|vlocal)(?:-{1,2}\w|[a-z][a-z-]+|[<[])/g
const clean = (text: string) => Bun.stripANSI(text).match(wrong) ?? []
const key = { RUFA_API_KEY: "rk_test_names" }

test("the pattern finds a wrong command and leaves right names alone", () => {
  for (const text of ["Run rufa-coder login", "Continue  rufa-coder -s ses_1", "`rufa-coder <subcommand>`", "rufa-coder mini -s x"])
    expect(clean(text)).toHaveLength(1)
  for (const text of ["rufa-coder v1.0.0", "~/.config/rufa-coder and x", "rufa-coder/1.0.0", "Run rufa login", "rufa-coder.json is"])
    expect(clean(text)).toEqual([])
})

for (const { name, source } of variants) {
  test(`every command's help names rufa (${name})`, async () => {
    await using box = await sandbox()
    const help = async (args: string[]) => (await box.run([...args, "--help"], { source })).stdout
    const names = (text: string) =>
      [...(text.split("SUBCOMMANDS\n")[1]?.split("\n\n")[0] ?? "").matchAll(/^ {2}([a-z][a-z-]*)/gm)].map((item) => item[1]!)
    let level: string[][] = [[]]
    let seen = 0
    while (level.length > 0) {
      const next: string[][] = []
      for (let at = 0; at < level.length; at += 6)
        await Promise.all(
          level.slice(at, at + 6).map(async (args) => {
            const text = await help(args)
            const usage = text.split("USAGE\n")[1]?.split("\n")[0]?.trim() ?? ""
            expect({ args, usage: `${usage} `.startsWith(`${["rufa", ...args].join(" ")} `), wrong: clean(text) }).toEqual({ args, usage: true, wrong: [] })
            seen++
            next.push(...names(text).map((item) => [...args, item]))
          }),
        )
      level = next
    }
    expect(seen).toBeGreaterThan(30)
  }, 120_000)

  test(`errors, hints and completions name rufa (${name})`, async () => {
    await using box = await sandbox()
    const runs: [string[], Record<string, string>][] = [
      [["bogus"], {}], [["run", "--standalone", "hi"], {}], [["usage"], {}], [["logout"], {}], [["doctor"], {}], [["upgrade"], {}],
      [["mcp", "list"], {}], [["mcp", "auth"], {}], [["auth", "list"], {}], [["stats"], {}], [["session", "list"], {}], [["trust"], {}], [["migrate"], {}],
      [["service", "status"], {}], [["models"], {}], [["--completions", "bash"], {}], [["--completions", "zsh"], {}], [["--completions", "fish"], {}],
      [["uninstall", "--dry-run"], {}],
    ]
    // The website is a closed port of this computer, so nothing leaves it.
    const env = { RUFA_CODER_SITE_URL: "http://127.0.0.1:9" }
    for (let at = 0; at < runs.length; at += 5)
      await Promise.all(
        runs.slice(at, at + 5).map(async ([args, extra]) => {
          const { output } = await box.run(args, { source, env: { ...env, ...extra } })
          expect(output.length).toBeGreaterThan(0)
          expect({ args, wrong: clean(output) }).toEqual({ args, wrong: [] })
        }),
      )
    for (const shell of ["bash", "zsh", "fish"]) {
      const { stdout } = await box.run(["--completions", shell], { source, env })
      expect(stdout).toMatch(/(#compdef|complete -F \w+|complete -c) rufa(?![\w-])/)
      expect(stdout).not.toMatch(/(#compdef|complete .*) rufa-coder\b/)
    }
    await box.run(["service", "stop"], { source, env })
  }, 120_000)

  // The real shells of this computer, in a terminal of their own, with the script where its own text says to put it.
  for (const shell of ["bash", "zsh", "fish"] as const)
    test.skipIf(!Bun.which(shell))(`the Tab key completes rufa in ${shell} (${name})`, async () => {
      await using box = await sandbox()
      const { stdout, code } = await box.run(["--completions", shell], { source })
      expect(code).toBe(0)
      const file = path.join(box.home, { bash: "completions.bash", zsh: "completions/_rufa", fish: ".config/fish/completions/rufa.fish" }[shell])
      await Bun.write(file, stdout)
      await Bun.write(path.join(box.home, ".bashrc"), `. "${file}"\nPS1='ready> '\n`)
      await Bun.write(path.join(box.home, ".zshrc"), `fpath=("${path.dirname(file)}" $fpath)\nautoload -Uz compinit && compinit -u -d "$HOME/dump"\nPS1='ready> '\n`)
      await Bun.write(path.join(box.home, ".config/fish/config.fish"), "set -g fish_greeting\nfunction fish_prompt; echo -n 'ready> '; end\n")
      let screen = ""
      const child = Bun.spawn(
        [Bun.which(shell)!, ...{ bash: ["--noprofile", "--rcfile", path.join(box.home, ".bashrc"), "-i"], zsh: ["-d", "-i"], fish: ["-i"] }[shell]],
        {
          cwd: box.project,
          env: { ...box.environment({ TERM: "xterm-256color", ZDOTDIR: box.home, BASH_SILENCE_DEPRECATION_WARNING: "1" }, source) },
          terminal: { cols: 120, rows: 40, data: (_, data) => void (screen += Buffer.from(data).toString("utf8")) },
        },
      )
      const until = async (text: string) => {
        for (const end = Date.now() + 15_000; !Bun.stripANSI(screen).includes(text); await Bun.sleep(50))
          if (Date.now() > end) throw new Error(`waited for "${text}":\n${JSON.stringify(Bun.stripANSI(screen).slice(-800))}`)
      }
      try {
        await until("ready> ")
        // A command, a command below a command, and an option. `echo` shows the finished line without running it.
        for (const [typed, word] of [["rufa licen", "licenses"], ["rufa mcp lis", "list"], ["rufa run --contin", "--continue"]] as const) {
          screen = ""
          child.terminal!.write(typed)
          await Bun.sleep(300)
          // For the first word zsh lists the match on the first Tab and fills it in on the second.
          for (let tab = 0; tab < (shell === "zsh" && typed === "rufa licen" ? 2 : 1); tab++) {
            child.terminal!.write("\t")
            await Bun.sleep(700)
          }
          // To the start of the line, `echo` and a mark before it, and Enter.
          child.terminal!.write("\x01echo done: \r")
          await until(`\ndone: ${typed.slice(0, typed.lastIndexOf(" "))} ${word}`)
        }
      } finally {
        child.kill("SIGKILL")
      }
    }, 60_000)

  for (const mini of [false, true])
    test(`the end of a session says how to go on, with a command that exists (${mini ? "mini, " : ""}${name})`, async () => {
      await using box = await sandbox()
      await using server = mock({ key: key.RUFA_API_KEY })
      let screen = ""
      const child = Bun.spawn(
        [source ? path.join(root, "bin/rufa") : binary, ...(mini ? ["mini"] : []), "--standalone", "--prompt", "hello"],
        {
          cwd: box.project,
          env: { ...box.environment({ ...key, RUFA_API_BASE_URL: server.url, RUFA_CODER_TRUST_PROJECT: "1", TERM: "xterm-256color" }, source) },
          terminal: { cols: 120, rows: 40, data: (_, data) => void (screen += Buffer.from(data).toString("utf8")) },
        },
      )
      const until = async (what: string, ready: () => boolean) => {
        for (const end = Date.now() + 40_000; !ready(); await Bun.sleep(100))
          if (Date.now() > end) throw new Error(`waited for ${what}:\n${Bun.stripANSI(screen).slice(-1_500)}`)
      }
      await until("the answer", () => Bun.stripANSI(screen).includes("MOCK ANSWER"))
      await Bun.sleep(500)
      child.terminal!.write("/exit")
      await Bun.sleep(700)
      child.terminal!.write("\r")
      await until("the end", () => child.exitCode !== null)
      const text = Bun.stripANSI(screen)
      expect(clean(text)).toEqual([])
      expect(text).toMatch(mini ? /rufa mini -s ses_\w+/ : /rufa -s ses_\w+/)
    }, 90_000)
}
