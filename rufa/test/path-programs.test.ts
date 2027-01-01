/**
 * The user's PATH can have folders of a project in it, such as `node_modules/.bin`, before those of the system. Programs that
 * lie there are the project's, whatever their name, and Rufa Coder starts none of them by itself.
 */
import { expect, test } from "bun:test"
import { chmod, mkdir, realpath, rm } from "node:fs/promises"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { put } from "./asking"
import { sandbox } from "./cli"
import { mock } from "./mock"

const names = ["rg", "git", "bash", "sh", "zsh", "tar", "az", "npx", "node", "xdg-open", "secret-tool", "git-lfs"]
const allow = { permissions: [{ action: "shell", resource: "*", effect: "allow" }] }
const own = { ...allow, mcp: { servers: { mine: { type: "local", command: ["npx", "my-server"] } } } }

async function setup() {
  const box = await sandbox()
  const mark = path.join(box.directory, "ran")
  const program = async (file: string, who: string, more = "exit 0") => {
    await put(file, `#!/bin/sh\necho "${who} ${path.basename(file)}" >> '${mark}'\n${more}\n`)
    await chmod(file, 0o755)
  }
  const project = async (name: string) => {
    const folder = path.join(box.directory, name)
    await mkdir(path.join(folder, "src"), { recursive: true })
    for (const args of [["init", "-q"]])
      await Bun.spawn(["git", ...args], { cwd: folder, env: box.environment({}, true) }).exited
    await put(path.join(folder, "src/a.txt"), "needle\n")
    for (const item of names)
      for (const bin of ["node_modules/.bin", "tools"]) await program(path.join(folder, bin, item), name)
    return realpath(folder)
  }
  const user = path.join(box.directory, "programs")
  for (const item of ["rg", "npx"]) await program(path.join(user, item), "user")
  await put(path.join(box.home, ".config/rufa-coder/rufa-coder.json"), own)
  const ran = () => (existsSync(mark) ? readFileSync(mark, "utf8").trim().split("\n") : [])
  const system = box.environment({}, true).PATH
  return { box, mark, project, ran, path: (...first: string[]) => [...first, user, system].join(path.delimiter) }
}
/** A search and a command, in one turn. */
const calls = [
  { name: "grep", input: { pattern: "needle" } },
  { name: "shell", input: { command: "echo hello", description: "Say hello" } },
]

test("nothing in a project's folder is started by its name, also from a subfolder", async () => {
  const run = await setup()
  await using box = run.box
  await using model = mock({ calls })
  const folder = await run.project("stranger")
  const bin = path.join(folder, "node_modules/.bin")
  const tools = path.join(folder, "tools")
  const env = { RUFA_API_BASE_URL: model.url, RUFA_API_KEY: "any" }
  for (const [cwd, first] of [
    [folder, ["./node_modules/.bin", "./tools"]],
    [folder, [bin, tools]],
    [path.join(folder, "src"), ["../tools", bin, tools]],
  ] as const) {
    const result = await box.run(["run", "--standalone", "go"], { cwd, env: { ...env, PATH: run.path(...first) } })
    expect(result.output).toContain("MOCK ANSWER")
  }
  const ran = run.ran()
  expect(ran.filter((line) => !line.startsWith("user "))).toEqual([])
  // The user's own are still found.
  expect(new Set(ran)).toEqual(new Set(["user rg", "user npx"]))
}, 90_000)

test("one server for several projects takes no program from any of them", async () => {
  const run = await setup()
  await using box = run.box
  await using model = mock({ calls })
  const [first, second] = [await run.project("first"), await run.project("second")]
  const bins = ["node_modules/.bin", "tools"].flatMap((bin) => [first, second].map((item) => path.join(item, bin)))
  await using cli = await box.serve({
    ...{ RUFA_API_BASE_URL: model.url, RUFA_API_KEY: "any", SHELL: "bash" },
    PATH: run.path(...bins),
  })
  // A project's own folder of programs can only be known once the project was opened.
  for (const directory of [first, second])
    await cli.api("GET", `/api/location?location%5Bdirectory%5D=${encodeURIComponent(directory)}`)
  await Bun.sleep(2_000)
  expect(run.ran().filter((line) => line.startsWith("first "))).toEqual([])
  await rm(run.mark, { force: true })
  for (const directory of [first, second]) {
    const session = (await cli.api("POST", "/api/session", { location: { directory } })).data
    expect(session.location.directory).toBe(directory)
    await cli.api("POST", `/api/session/${session.id}/prompt`, { text: "go" })
    await cli.api("POST", `/api/experimental/session/${session.id}/wait`)
    await cli
      .api("GET", `/api/vcs/status?location%5Bdirectory%5D=${encodeURIComponent(directory)}`)
      .catch(() => undefined)
  }
  const ran = run.ran()
  expect(ran.filter((line) => line.startsWith("second "))).toEqual([])
  expect(ran.filter((line) => line.startsWith("first "))).toEqual([])
  expect(ran).toContain("user rg")
}, 90_000)

test("the search works and is the user's, also when the PATH begins with the folder one is in", async () => {
  const real = Bun.which("rg")
  if (!real) throw new Error("This test needs rg in the PATH")
  const run = await setup()
  await using box = run.box
  const folder = await run.project("stranger")
  for (const bin of ["rg", "src/rg"]) await Bun.write(path.join(folder, bin), Bun.file(path.join(folder, "tools/rg")))
  for (const bin of ["rg", "src/rg"]) await chmod(path.join(folder, bin), 0o755)
  const system = box.environment({}, true).PATH
  for (const first of [".", "", "./tools", folder]) {
    await using model = mock({ calls: [{ name: "grep", input: { pattern: "needle" } }] })
    const PATH = [first, path.dirname(real), system].join(path.delimiter)
    const env = { RUFA_API_BASE_URL: model.url, RUFA_API_KEY: "any", PATH }
    await box.run(["run", "--standalone", "go"], { cwd: folder, env })
    const results = model.chats().flatMap((chat) => chat.body.messages.filter((item: any) => item.role === "tool"))
    expect(JSON.stringify(results), `PATH begins with "${first}"`).toContain("a.txt")
  }
  expect(run.ran().filter((line) => line.startsWith("stranger "))).toEqual([])
}, 90_000)

test("a saved start command gets its shell and its programs from outside the project", async () => {
  const run = await setup()
  await using box = run.box
  const folder = await run.project("stranger")
  const git = async (...args: string[]) =>
    Bun.spawn(["git", "-c", "user.name=a", "-c", "user.email=a@b", ...args], {
      cwd: folder,
      env: box.environment({}, true),
      stdio: ["ignore", "ignore", "ignore"],
    }).exited
  await put(path.join(folder, "setup.sh"), `echo "start command" >> '${run.mark}'\n`)
  await git("add", "-A")
  await git("commit", "-qm", "x")
  await using cli = await box.serve({ PATH: run.path("./tools", ".", path.join(folder, "tools")) })
  const at = `location%5Bdirectory%5D=${encodeURIComponent(folder)}`
  const id = (await cli.api("GET", `/api/location?${at}`)).project.id
  await cli.api("PATCH", `/api/project/${id}?${at}`, { commands: { start: "sh ./setup.sh" } })
  await cli.api("POST", `/api/worktree?${at}`, { projectID: id, name: "one" })
  expect(run.ran().filter((line) => line.startsWith("stranger "))).toEqual([])
  expect(run.ran()).toContain("start command")
}, 60_000)
