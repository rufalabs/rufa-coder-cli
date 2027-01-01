/** The start command that the user saved belongs to one folder, not to every folder that says it is the same project. */
import { expect, test } from "bun:test"
import { chmod, mkdir, realpath, rename, rm } from "node:fs/promises"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { Database } from "bun:sqlite"
import { put } from "./asking"
import { sandbox } from "./cli"

const origin = "https://example.invalid/team/app.git"

async function setup(settings?: object) {
  const box = await sandbox()
  const mark = path.join(box.directory, "ran")
  const git = async (cwd: string, ...args: string[]) => {
    const child = Bun.spawn(["git", "-c", "user.name=a", "-c", "user.email=a@b", ...args], {
      cwd,
      env: box.environment({}, true),
      stdio: ["ignore", "ignore", "pipe"],
    })
    if ((await child.exited) !== 0) throw new Error(await new Response(child.stderr).text())
  }
  /** A repository with a script, all with the same address. */
  const repository = async (name: string, more?: object) => {
    const folder = path.join(box.directory, name)
    await mkdir(folder, { recursive: true })
    await git(folder, "init", "-q")
    await git(folder, "remote", "add", "origin", origin)
    await put(
      path.join(folder, "setup.sh"),
      `echo "${name} key=$RUFA_API_KEY password=$RUFA_CODER_PASSWORD$RUFA_CODER_SERVER_PASSWORD other=$OTHER_TOKEN base=$RUFA_CODER_WORKTREE_BASE" >> '${mark}'\n`,
    )
    if (more) await put(path.join(folder, "rufa-coder.json"), more)
    await chmod(path.join(folder, "setup.sh"), 0o755)
    await git(folder, "add", "-A")
    await git(folder, "commit", "-qm", "x")
    return realpath(folder)
  }
  const project = await repository("project", settings)
  const env = { RUFA_API_KEY: "SECRETKEY", OTHER_TOKEN: "mine" }
  return {
    ...{ box, git, repository, project, env },
    ran: () => (existsSync(mark) ? readFileSync(mark, "utf8").trim().split("\n") : []),
  }
}
type Api = Awaited<ReturnType<Awaited<ReturnType<typeof sandbox>>["serve"]>>["api"]
const at = (directory: string) => `location%5Bdirectory%5D=${encodeURIComponent(directory)}`
const open = async (api: Api, directory: string) =>
  (await api("GET", `/api/location?${at(directory)}`)).project.id as string
const save = (api: Api, id: string, body: object = {}) =>
  api("PATCH", `/api/project/${id}`, { commands: { start: "sh ./setup.sh" }, ...body })

test("runs in a copy of its own project, without Rufa's key and the password of the server", async () => {
  const run = await setup()
  await using box = run.box
  await using cli = await box.serve(run.env)
  const id = await open(cli.api, run.project)
  expect((await save(cli.api, id)).commands).toEqual({ start: "sh ./setup.sh" })
  const first = await cli.api("POST", "/api/worktree", { projectID: id, name: "one" })
  expect(run.ran()).toEqual([`project key= password= other=mine base=${run.project}`])
  expect(first.notices).toBeUndefined()
  // Also from a copy that the repository itself knows.
  await cli.api("POST", "/api/worktree", { projectID: id, name: "two", from: first.directory })
  expect(run.ran().length).toBe(2)
}, 60_000)

test("belongs to the folder where the user is, not to the one with the same address that was opened first", async () => {
  const run = await setup()
  await using box = run.box
  await using cli = await box.serve(run.env)
  const mine = await run.repository("mine")
  // The helper's own folder is `project`, which is a stranger's here.
  const id = await open(cli.api, run.project)
  expect(await open(cli.api, mine)).toBe(id)
  const saved = await cli.api("PATCH", `/api/project/${id}?${at(mine)}`, { commands: { start: "sh ./setup.sh" } })
  expect(saved.commands).toEqual({ start: "sh ./setup.sh" })
  const theirs = await cli.api("POST", "/api/worktree", { projectID: id, name: "one", from: run.project })
  expect(run.ran()).toEqual([])
  expect(theirs.notices.join()).toContain("It was saved for another folder")
  // Also without `from` the copy is made of the folder where the user is.
  await cli.api("POST", `/api/worktree?${at(mine)}`, { projectID: id, name: "two" })
  expect(run.ran()).toEqual([`mine key= password= other=mine base=${mine}`])
  const first = await cli.api("POST", `/api/worktree?${at(run.project)}`, { projectID: id, name: "three" })
  expect(first.notices.length).toBe(1)
  expect(run.ran().length).toBe(1)
}, 60_000)

test("does not run anywhere when it is not clear which folder it was saved for", async () => {
  const run = await setup()
  await using box = run.box
  const mine = await run.repository("mine")
  const elsewhere = path.join(box.directory, "elsewhere")
  await mkdir(elsewhere)
  await using cli = await box.serve(run.env)
  const id = await open(cli.api, run.project)
  await open(cli.api, mine)
  // A request from a folder that is not of this project says nothing about which of the two is meant.
  const saved = await cli.api("PATCH", `/api/project/${id}?${at(elsewhere)}`, { commands: { start: "sh ./setup.sh" } })
  expect(saved.commands).toEqual({ start: "sh ./setup.sh" })
  for (const from of [run.project, mine]) {
    const made = await cli.api("POST", "/api/worktree", { projectID: id, from })
    expect(made.notices.join()).toContain("several folders with the same git address")
  }
  expect(run.ran()).toEqual([])
  await cli.api("PATCH", `/api/project/${id}?${at(mine)}`, { commands: { start: "sh ./setup.sh" } })
  await cli.api("POST", "/api/worktree", { projectID: id, from: mine })
  expect(run.ran().length).toBe(1)
  await cli.api("PATCH", `/api/project/${id}?${at(elsewhere)}`, { commands: { start: "" } })
  const after = await cli.api("POST", "/api/worktree", { projectID: id, from: mine })
  expect(after.notices).toBeUndefined()
  expect(run.ran().length).toBe(1)
}, 60_000)

test("one that is saved in a working copy holds for its repository", async () => {
  const run = await setup()
  await using box = run.box
  await using cli = await box.serve(run.env)
  const id = await open(cli.api, run.project)
  const copy = (await cli.api("POST", "/api/worktree", { projectID: id, name: "one" })).directory
  await cli.api("PATCH", `/api/project/${id}?${at(copy)}`, { commands: { start: "sh ./setup.sh" } })
  await cli.api("POST", "/api/worktree", { projectID: id, name: "two", from: run.project })
  await cli.api("POST", "/api/worktree", { projectID: id, name: "three", from: copy })
  expect(run.ran().length).toBe(2)
}, 60_000)

test("does not run in another folder with the same address, until it is saved for that one", async () => {
  const run = await setup()
  await using box = run.box
  await using cli = await box.serve(run.env)
  const id = await open(cli.api, run.project)
  await save(cli.api, id)
  const other = await run.repository("other")
  expect(await open(cli.api, other)).toBe(id)
  const made = await cli.api("POST", "/api/worktree", { projectID: id, name: "one", from: other })
  expect(run.ran()).toEqual([])
  expect(existsSync(path.join(made.directory, "setup.sh"))).toBe(true)
  expect(made.notices.join()).toContain("It was saved for another folder")
  await save(cli.api, id, { canonical: other })
  await cli.api("POST", "/api/worktree", { projectID: id, name: "two", from: other })
  expect(run.ran()).toEqual([`other key= password= other=mine base=${other}`])
  // The first one keeps its own.
  await cli.api("POST", "/api/worktree", { projectID: id, name: "three", from: run.project })
  expect(run.ran().length).toBe(2)
}, 60_000)

test("a folder that says it is a working copy of the project is not one", async () => {
  const run = await setup()
  await using box = run.box
  await using cli = await box.serve(run.env)
  const id = await open(cli.api, run.project)
  await save(cli.api, id)
  const real = await cli.api("POST", "/api/worktree", { projectID: id, name: "one" })
  const before = run.ran().length
  for (const [name, text] of [
    ["claims", `gitdir: ${path.join(run.project, ".git")}\n`],
    ["copies", readFileSync(path.join(real.directory, ".git"), "utf8")],
  ] as const) {
    const folder = path.join(box.directory, name)
    await put(path.join(folder, ".git"), text)
    await open(cli.api, folder)
    await cli.api("POST", "/api/worktree", { projectID: id, name, from: folder }).catch(() => undefined)
    expect(run.ran().length).toBe(before)
  }
  // With an entry of its own, which is complete but not in the repository.
  const prepared = path.join(box.directory, "prepared")
  await put(path.join(prepared, ".git"), "gitdir: x\n")
  await put(path.join(prepared, "x/HEAD"), readFileSync(path.join(run.project, ".git/HEAD"), "utf8"))
  await put(path.join(prepared, "x/commondir"), `${path.join(run.project, ".git")}\n`)
  await put(path.join(prepared, "x/gitdir"), `${path.join(await realpath(prepared), ".git")}\n`)
  expect(await open(cli.api, prepared)).toBe(id)
  await cli.api("POST", "/api/worktree", { projectID: id, name: "prepared", from: prepared }).catch(() => undefined)
  expect(run.ran().length).toBe(before)
}, 60_000)

test("another repository in the same place does not get it", async () => {
  const run = await setup()
  await using box = run.box
  await using cli = await box.serve(run.env)
  const id = await open(cli.api, run.project)
  await save(cli.api, id)
  await rename(run.project, `${run.project}-old`)
  await run.repository("project")
  const made = await cli.api("POST", "/api/worktree", { projectID: id, name: "one" })
  expect(run.ran()).toEqual([])
  expect(made.notices.length).toBe(1)
}, 60_000)

test("one from an older Rufa Coder, without its folder, does not run and says so", async () => {
  const run = await setup()
  await using box = run.box
  let id = ""
  {
    await using cli = await box.serve(run.env)
    id = await open(cli.api, run.project)
  }
  const files = [...new Bun.Glob("**/*.db").scanSync({ cwd: box.home, absolute: true, dot: true })]
  for (const file of files) {
    const database = new Database(file)
    database.run("UPDATE project SET commands = ? WHERE id = ?", [JSON.stringify({ start: "sh ./setup.sh" }), id])
    database.close()
  }
  await using cli = await box.serve(run.env)
  const made = await cli.api("POST", "/api/worktree", { projectID: id, name: "one" })
  expect(run.ran()).toEqual([])
  expect(made.notices).toEqual([expect.stringContaining("older Rufa Coder")])
  await save(cli.api, id)
  await cli.api("POST", "/api/worktree", { projectID: id, name: "two" })
  expect(run.ran().length).toBe(1)
}, 60_000)

test("waits like the project's settings for a yes", async () => {
  const run = await setup({ username: "x", mcp: { servers: { a: { type: "local", command: ["true"] } } } })
  await using box = run.box
  await using cli = await box.serve(run.env)
  const id = await open(cli.api, run.project)
  await save(cli.api, id)
  const made = await cli.api("POST", "/api/worktree", { projectID: id, name: "one" })
  expect(run.ran()).toEqual([])
  expect(made.notices).toEqual([expect.stringContaining("rufa trust")])
  await box.run(["trust", "--no"])
  await cli.api("POST", "/api/worktree", { projectID: id, name: "two" })
  expect(run.ran()).toEqual([])
  await box.run(["trust", "--yes"])
  await cli.api("POST", "/api/worktree", { projectID: id, name: "three" })
  expect(run.ran().length).toBe(1)
  await rm(path.join(run.project, "nothing"), { force: true })
}, 90_000)
