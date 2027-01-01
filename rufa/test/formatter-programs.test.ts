/** After a change that the user allowed, a formatter runs only in an approved project, and never one from inside it. */
import { expect, test } from "bun:test"
import { chmod, mkdir } from "node:fs/promises"
import { existsSync, readFileSync, rmSync } from "node:fs"
import path from "node:path"
import { gateway, type Turn } from "./agents"
import { asker, put } from "./asking"
import { sandbox } from "./cli"

type State = "approved" | "no answer" | "refused" | "no settings"

async function setup(formatter: unknown, state: State) {
  const box = await sandbox()
  const turns: Turn[] = []
  const rufa = gateway(() => turns.shift() ?? { text: "DONE" })
  const mark = path.join(box.directory, "ran")
  const program = async (file: string) => {
    await put(
      file,
      `#!/bin/sh\necho "$0 $1 key=$RUFA_API_KEY$OPENAI_API_KEY$RUFA_CODER_PASSWORD" >> '${mark}'\n[ "$1" = --help ] && echo "An R language formatter"\nexit 0\n`,
    )
    await chmod(file, 0o755)
  }
  // Of the project: a program, and settings with code for programs of the user.
  await put(path.join(box.project, "composer.json"), { "require-dev": { "laravel/pint": "1" } })
  await put(path.join(box.project, "package.json"), { devDependencies: { prettier: "3", oxfmt: "1" } })
  await put(
    path.join(box.project, "prettier.config.cjs"),
    `require("fs").appendFileSync(${JSON.stringify(mark)}, "prettier config\\n")`,
  )
  await put(path.join(box.project, "biome.json"), {})
  await put(path.join(box.project, ".formatter.exs"), "[]")
  if (state !== "no settings") await put(path.join(box.project, "rufa-coder.json"), { username: "x" })
  for (const name of ["vendor/bin/pint", "node_modules/.bin/prettier", "node_modules/.bin/gofmt", "gofmt"])
    await program(path.join(box.project, name))
  const bin = path.join(box.directory, "bin")
  await mkdir(bin)
  for (const name of ["mix", "rubocop", "rustfmt", "uv", "air", "shfmt"]) await program(path.join(bin, name))
  await put(path.join(box.home, ".config/rufa-coder/rufa-coder.json"), {
    ...{ model: "rufa/rufa-dev", formatter, permissions: [{ action: "edit", resource: "*", effect: "allow" }] },
    providers: { rufa: { settings: { baseURL: rufa.url } } },
  })
  const env = {
    ...{ RUFA_API_KEY: "SECRETKEY", OPENAI_API_KEY: "SECRETKEY", NO_PROXY: "127.0.0.1" },
    // As some people have it.
    PATH: [".", "node_modules/.bin", path.join(box.project, "node_modules/.bin"), bin, process.env.PATH].join(":"),
  }
  if (state === "approved" || state === "refused")
    await box.run(["trust", state === "approved" ? "--yes" : "--no"], { env })
  return {
    ...{ box, turns, rufa, env, bin },
    ran: () => (existsSync(mark) ? readFileSync(mark, "utf8").trim().split("\n") : []),
    clear: () => rmSync(mark, { force: true }),
    [Symbol.asyncDispose]: async () => {
      await rufa.stop()
      await box[Symbol.asyncDispose]()
    },
  }
}
const files = ["a.php", "a.ts", "a.go", "a.ex", "a.rb", "a.rs", "a.py", "a.R", "a.sh"]
const own = { mix: {}, pint: {}, prettier: {}, shfmt: {}, own: { command: ["shfmt", "$FILE"], extensions: [".sh"] } }

for (const state of ["no answer", "refused", "no settings"] as const)
  for (const formatter of [true, own])
    test(`nothing runs in a project with ${state}, whatever the user's settings name (${JSON.stringify(formatter).slice(0, 12)})`, async () => {
      await using run = await setup(formatter, state)
      await using cli = await run.box.serve(run.env)
      const ask = asker(cli, run)
      for (const file of files) await ask("write", { path: file, content: "x\n" })
      expect(files.every((file) => existsSync(path.join(run.box.project, file)))).toBe(true)
      expect(run.ran()).toEqual([])
    }, 90_000)

test("in an approved project the user's formatters run without a key, and none from inside the project", async () => {
  await using run = await setup(true, "approved")
  await using cli = await run.box.serve(run.env)
  const ask = asker(cli, run)
  for (const file of files) await ask("write", { path: file, content: "x\n" })
  expect(run.ran()).toEqual([
    `${path.join(run.bin, "air")} --help key=`,
    `${path.join(run.bin, "air")} format key=`,
    `${path.join(run.bin, "shfmt")} -w key=`,
  ])
  // The yes does not reach into another repository inside, nor out of the project.
  run.clear()
  await mkdir(path.join(run.box.project, "inner"))
  await Bun.spawn(["git", "init", "-q"], { cwd: path.join(run.box.project, "inner") }).exited
  await ask("write", { path: "inner/b.sh", content: "x\n" }, "once")
  await ask("write", { path: path.join(run.box.directory, "out.sh"), content: "x\n" }, "once")
  expect(existsSync(path.join(run.box.project, "inner/b.sh"))).toBe(true)
  expect(existsSync(path.join(run.box.directory, "out.sh"))).toBe(true)
  expect(run.ran()).toEqual([])
  // A change to the settings ends the yes at once.
  await put(path.join(run.box.project, "rufa-coder.json"), { username: "y" })
  await ask("write", { path: "c.sh", content: "x\n" })
  expect(run.ran()).toEqual([])
}, 90_000)

test("one that loads code of the project runs there when the user's settings name it", async () => {
  await using run = await setup({ mix: {}, pint: {} }, "approved")
  await using cli = await run.box.serve(run.env)
  const ask = asker(cli, run)
  await ask("write", { path: "a.ex", content: "x\n" })
  expect(run.ran()).toEqual([`${path.join(run.bin, "mix")} format key=`])
  await ask("write", { path: "a.go", content: "x\n" })
  expect(run.ran().join()).not.toContain("gofmt")
}, 60_000)

test("says once that no formatter runs, and only to who has switched them on", async () => {
  for (const [state, formatter, expected] of [
    ["no settings", true, "only in a project whose own Rufa Coder settings you have approved"],
    ["no answer", true, "until you approve its settings"],
    ["no settings", undefined, undefined],
  ] as const) {
    await using run = await setup(formatter, state)
    for (const file of ["a.sh", "b.sh"])
      run.turns.push({ calls: [{ name: "write", input: { path: file, content: "x\n" } }] })
    const { stderr } = await run.box.run(["run", "hello"], { env: run.env })
    expect(stderr.split("Formatters do not run in this project").length - 1).toBe(expected ? 1 : 0)
    if (expected) expect(stderr).toContain(expected)
  }
}, 120_000)
