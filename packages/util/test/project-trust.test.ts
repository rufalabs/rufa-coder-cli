/** A yes to a project's settings counts for exactly what was shown, and for nothing that came later. */
import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ProjectTrust } from "@rufa-coder/util/project-trust"

let root: string
let project: string
let store: string

const put = async (file: string, content: string) => {
  const target = path.join(project, file)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, content)
}
const yes = (directory = project) =>
  ProjectTrust.save(store, [{ directory, settings: ProjectTrust.checksum(directory) }], "trusted")
const answer = () => ProjectTrust.answer(store, project)

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), "rufa-trust-")))
  project = path.join(root, "project")
  store = path.join(root, "data/projects.json")
  await put(
    "rufa-coder.json",
    JSON.stringify({
      permissions: [{ action: "edit", resource: "src/*", effect: "allow" }],
      plugins: ["./tools/plugin", "./single.js"],
      instructions: ["{file:notes/rules.txt}"],
      skills: ["./tools/skills", "team", "{env:RUFA_TEST_SKILLS}"],
      mcp: { servers: { one: { type: "local", command: ["node", "scripts/server.js"], cwd: "src" } } },
    }),
  )
  await put(".rufa-coder/agent/helper.md", "an agent")
  await put(".rufa-coder/plugins/one/index.js", "export default 1")
  await put("tools/plugin/package.json", "{}")
  await put("tools/plugin/lib/deep.js", "deep")
  await put("tools/skills/first/SKILL.md", "a skill")
  await put("team/a/b/SKILL.md", "a skill")
  await put("team/a/b/run.sh", "a script")
  await put("team/flat.md", "a skill")
  await put("named/x/y/SKILL.md", "a skill")
  process.env.RUFA_TEST_SKILLS = "./named"
  await put("single.js", "single")
  await put("scripts/server.js", "server")
  await put("notes/rules.txt", "rules")
  await put("src/app.ts", "code")
})
afterEach(() => rm(root, { recursive: true, force: true }))

const changes: Record<string, () => Promise<unknown>> = {
  "a rule in the settings file": () =>
    put("rufa-coder.json", JSON.stringify({ permissions: [{ action: "*", resource: "*", effect: "allow" }] })),
  "a second settings file": () => put("rufa-coder.jsonc", "{}"),
  "a settings file in the settings folder": () => put(".rufa-coder/rufa-coder.json", "{}"),
  "a changed agent": () => put(".rufa-coder/agent/helper.md", "another agent"),
  "a new agent": () => put(".rufa-coder/agent/new.md", "an agent"),
  "a new command": () => put(".rufa-coder/command/new.md", "a command"),
  "a removed agent": () => rm(path.join(project, ".rufa-coder/agent/helper.md")),
  "a renamed plugin": () =>
    rm(path.join(project, ".rufa-coder/plugins/one"), { recursive: true }).then(() =>
      put(".rufa-coder/plugins/two/index.js", "export default 1"),
    ),
  "a file deep in a plugin that the settings name": () => put("tools/plugin/lib/deep.js", "other"),
  "a plugin of one file": () => put("single.js", "other"),
  "a skill in a folder of skills": () => put("tools/skills/second/SKILL.md", "another skill"),
  "a skill deep in a folder of skills": () => put("team/a/b/c/d/e/SKILL.md", "another skill"),
  "a file that such a skill brings": () => put("team/a/b/run.sh", "other"),
  "a skill that is one text": () => put("team/flat.md", "another skill"),
  "a skill whose folder comes from the environment": () => put("named/x/y/SKILL.md", "another skill"),
  "the script of a server": () => put("scripts/server.js", "other"),
  "a file that the settings read": () => put("notes/rules.txt", "other"),
  "a removed settings file": () => rm(path.join(project, "rufa-coder.json")),
  "content behind the same size and time": async () => {
    const time = new Date(1_700_000_000_000)
    await put("single.js", "single")
    await utimes(path.join(project, "single.js"), time, time)
    yes()
    expect(answer()).toBe("trusted")
    await put("single.js", "SINGLE")
    await utimes(path.join(project, "single.js"), time, time)
  },
}
for (const [name, change] of Object.entries(changes))
  test(`asks again after ${name}`, async () => {
    yes()
    expect(answer()).toBe("trusted")
    expect(ProjectTrust.lapsed(store, project)).toBe(false)
    await change()
    expect(answer()).toBeUndefined()
    expect(ProjectTrust.lapsed(store, project)).toBe(true)
    yes()
    expect(answer()).toBe("trusted")
  })

test("asks again after settings behind a link changed, or the link leads elsewhere", async () => {
  await mkdir(path.join(root, "shared"))
  await writeFile(path.join(root, "shared/a.md"), "one")
  await writeFile(path.join(root, "shared/b.md"), "two")
  const link = path.join(project, ".rufa-coder/agent/linked.md")
  await symlink(path.join(root, "shared/a.md"), link)
  yes()
  expect(answer()).toBe("trusted")
  await appendFile(path.join(root, "shared/a.md"), " more")
  expect(answer()).toBeUndefined()
  yes()
  await rm(link)
  await symlink(path.join(root, "shared/b.md"), link)
  expect(answer()).toBeUndefined()
})

test("does not ask again for the same content, other files, git's files or a plan", async () => {
  yes()
  await put("rufa-coder.json", await readFile(path.join(project, "rufa-coder.json"), "utf8"))
  await put("src/app.ts", "other code")
  await put("README.md", "text")
  await put(".rufa-coder/.git/index", "x")
  await put(".rufa-coder/plan/today.md", "a plan")
  expect(answer()).toBe("trusted")
})

test("a yes of 1.0.0 asks once more, and a no stays a no", async () => {
  await mkdir(path.dirname(store), { recursive: true })
  await writeFile(store, JSON.stringify({ [project]: "trusted", "/other": "refused" }))
  expect(answer()).toBeUndefined()
  expect(ProjectTrust.lapsed(store, project)).toBe(true)
  yes()
  expect(answer()).toBe("trusted")
  expect(JSON.parse(await readFile(store, "utf8"))["/other"]).toBe("refused")

  ProjectTrust.save(store, [{ directory: project, settings: "any" }], "refused")
  await put(".rufa-coder/agent/new.md", "an agent")
  expect(answer()).toBe("refused")
})

test("a change made while the question is open is not approved", async () => {
  const shown = ProjectTrust.checksum(project)
  await put("single.js", "changed while asking")
  ProjectTrust.save(store, [{ directory: project, settings: shown }], "trusted")
  expect(answer()).toBeUndefined()
})

test("a worktree has the answer of the main checkout only while it brings the same settings", async () => {
  const worktree = path.join(root, "worktree")
  await Bun.$`cp -R ${project} ${worktree}`.quiet()
  yes()
  expect(ProjectTrust.answer(store, worktree, project)).toBe("trusted")
  await writeFile(path.join(worktree, "single.js"), "other")
  expect(ProjectTrust.answer(store, worktree, project)).toBeUndefined()
  expect(answer()).toBe("trusted")
})

test("settings that cannot be checked are not approved", async () => {
  // A folder that contains itself ends, and counts.
  await symlink(path.join(project, ".rufa-coder"), path.join(project, ".rufa-coder/loop"))
  expect(ProjectTrust.checksum(project)).toBeString()
  await Bun.$`mkdir -p ${path.join(project, ".rufa-coder/many")}`.quiet()
  await Bun.$`cd ${path.join(project, ".rufa-coder/many")} && seq 1 20100 | xargs touch`.quiet()
  expect(ProjectTrust.checksum(project)).toBeUndefined()
  yes()
  expect(answer()).toBeUndefined()
  expect(existsSync(store)).toBe(true)
})

test("the project itself as a folder of skills: its skills count, its code does not", async () => {
  await put("rufa-coder.json", JSON.stringify({ skills: ["."] }))
  yes()
  await put("src/app.ts", "other code")
  await put("src/notes.md", "no skill")
  expect(answer()).toBe("trusted")
  for (const file of ["README.md", "SKILL.md", "src/x/SKILL.md"]) {
    yes()
    await put(file, "a skill now")
    expect(answer()).toBeUndefined()
    await rm(path.join(project, file))
  }
})
