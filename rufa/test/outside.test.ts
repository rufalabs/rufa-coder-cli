/** What the agent may read without a question: the project, without the files that hold secrets, and nothing else. */
import { expect, test } from "bun:test"
import { mkdir, symlink } from "node:fs/promises"
import path from "node:path"
import { gateway, type Turn } from "./agents"
import { asker, put } from "./asking"
import { sandbox } from "./cli"

const secret = (name: string) => `SECRET of ${name}\n`
const env = { RUFA_API_KEY: "any" }

async function setup(more: object = {}) {
  const box = await sandbox()
  const other = path.join(box.directory, "other")
  const config = path.join(box.home, ".config/rufa-coder")
  for (const file of [
    ...["src/app.ts", "src/id_generator.py", "src/credentials.ts", ".env.example", ".env", "src/prod.env"],
    ...["server.key", "deep/.npmrc", "id_rsa", "deep/credentials"],
  ])
    await put(path.join(box.project, file), secret(file))
  await put(path.join(other, "notes.txt"), secret("notes.txt"))
  await put(path.join(config, "skills/own/more.md"), secret("more.md"))
  await symlink(other, path.join(config, "skills/own/link"))
  await symlink(other, path.join(box.project, "linked"))
  await symlink(path.join(box.project, ".env"), path.join(box.project, "settings.txt"))
  const turns: Turn[] = []
  const rufa = gateway(() => turns.shift() ?? { text: "DONE" })
  await put(path.join(config, "rufa-coder.json"), {
    model: "rufa/rufa-dev",
    providers: { rufa: { settings: { baseURL: rufa.url } } },
    ...more,
  })
  return {
    box,
    other,
    config,
    rufa,
    turns,
    /** What the last tool gave the model. */
    given: () => JSON.stringify(rufa.requests.at(-1)?.messages.at(-1) ?? ""),
    [Symbol.asyncDispose]: async () => {
      await rufa.stop()
      await box[Symbol.asyncDispose]()
    },
  }
}

test("reading, searching and listing outside the project asks each time, also through a link; the project stays quiet", async () => {
  await using run = await setup()
  await using cli = await run.box.serve(env)
  const ask = asker(cli, run)

  const outside = ["external_directory"]
  for (const [name, input, actions] of [
    ["read", { path: path.join(run.other, "notes.txt") }, outside],
    ["read", { path: "../other/notes.txt" }, outside],
    ["read", { path: run.other }, outside],
    ["read", { path: "linked/notes.txt" }, outside],
    ["glob", { pattern: "*", path: run.other }, outside],
    ["glob", { pattern: "*", path: "linked" }, outside],
    ["grep", { pattern: "SECRET", path: run.other }, outside],
    ["grep", { pattern: "SECRET", path: "linked" }, outside],
    ["read", { path: path.join(run.config, "rufa-coder.json") }, outside],
    ["read", { path: path.join(run.config, "skills/own/link/notes.txt") }, outside],
    // A file with secrets, by its own name, by a link and as the one file to search.
    ["read", { path: ".env" }, ["read"]],
    ["read", { path: "settings.txt" }, ["read"]],
    ["read", { path: "server.key" }, ["read"]],
    ["read", { path: "deep/credentials" }, ["read"]],
    ["grep", { pattern: "SECRET", path: ".env" }, ["read"]],
    ["grep", { pattern: "SECRET", path: "settings.txt" }, ["read"]],
  ] as const) {
    const label = `${name} ${JSON.stringify(input)}`
    const result = await ask(name, input)
    expect(result.actions, label).toEqual([...actions])
    expect(result.asked[0].save, label).toBeUndefined()
    expect(result.text, label).not.toContain("SECRET of")
  }
  expect((await ask("read", { path: ".ENV" })).text).not.toContain("SECRET of")

  // Each time, also after a yes and after an "always" of an older window.
  for (const decision of ["once", "always", "once"]) {
    const result = await ask("read", { path: path.join(run.other, "notes.txt") }, decision)
    expect(result.actions).toEqual(outside)
    expect(result.asked[0].metadata.paths).toEqual([path.join(run.other, "notes.txt")])
    expect(result.text).toContain("SECRET of notes.txt")
  }

  for (const [name, input, found] of [
    ["read", { path: "src/app.ts" }, "SECRET of src/app.ts"],
    ["read", { path: "src/id_generator.py" }, "SECRET of src/id_generator.py"],
    ["read", { path: ".env.example" }, "SECRET of .env.example"],
    ["read", { path: path.join(run.config, "skills/own/more.md") }, "SECRET of more.md"],
    ["glob", { pattern: "**/*.ts" }, "app.ts"],
  ] as const) {
    const result = await ask(name, input)
    expect(result.actions, JSON.stringify(input)).toEqual([])
    expect(result.text, JSON.stringify(input)).toContain(found)
  }

  // A search finds ordinary files and leaves out those with secrets.
  for (const input of [{}, { include: "*" }, { include: ".env" }, { path: "deep" }]) {
    const result = await ask("grep", { pattern: "SECRET of", ...input })
    expect(result.actions).toEqual([])
    for (const file of [".env", "src/prod.env", "server.key", "deep/.npmrc", "id_rsa", "deep/credentials"])
      expect(result.text, JSON.stringify(input)).not.toContain(`SECRET of ${file}\\`)
    if (!("include" in input && input.include === ".env") && !("path" in input))
      for (const file of ["src/app.ts", "src/id_generator.py", "src/credentials.ts", ".env.example"])
        expect(result.text, JSON.stringify(input)).toContain(`SECRET of ${file}`)
  }
}, 120_000)

test("without a person nothing outside is read, unless the user's own settings allow it; a project's cannot", async () => {
  const allow = { permissions: [{ action: "external_directory", resource: "*", effect: "allow" }] }
  const read = async (own: object, project?: object) => {
    await using run = await setup(own)
    if (project) {
      await put(path.join(run.box.project, "rufa-coder.json"), project)
      expect((await run.box.run(["trust", "--yes"], { env })).output).toContain("Allowed")
    }
    run.turns.push({ calls: [{ name: "read", input: { path: path.join(run.other, "notes.txt") } }] })
    const result = await run.box.run(["run", "hello"], { env })
    return { output: result.output, text: JSON.stringify(run.rufa.requests.map((request) => request.messages)) }
  }
  for (const project of [undefined, allow, { permission: "allow" }]) {
    const refused = await read({}, project)
    expect(refused.output).toContain("permission requested: external_directory")
    expect(refused.output).toContain("nobody can answer here")
    expect(refused.text).not.toContain("SECRET of")
  }
  expect((await read(allow)).text).toContain("SECRET of notes.txt")
}, 120_000)

test("a link of the project brings no other file in as instructions; a link to an instruction file still works", async () => {
  const text = async (target: string, own: object = {}, link = "AGENTS.md") => {
    await using run = await setup(own)
    const { home, project } = run.box
    await put(path.join(home, "keys/key.txt"), "SECRET of a key")
    await put(path.join(home, "keys/AGENTS.md"), "SHARED rules")
    await put(path.join(project, ".env"), "SECRET of .env")
    await put(path.join(project, "docs/ours.md"), "SHARED rules")
    await mkdir(path.dirname(path.join(project, link)), { recursive: true })
    await symlink(path.join(target.startsWith("keys/") ? home : project, target), path.join(project, link))
    await run.box.run(["run", "hello"], { env })
    expect(run.rufa.requests.length).toBeGreaterThan(0)
    return JSON.stringify(run.rufa.requests.map((request) => request.messages))
  }
  expect(await text("keys/key.txt")).not.toContain("SECRET of")
  expect(await text(".env")).not.toContain("SECRET of")
  expect(await text("keys/key.txt", {}, "CLAUDE.md")).not.toContain("SECRET of")
  expect(await text("keys/key.txt", { instructions: ["docs/rules.md"] }, "docs/rules.md")).not.toContain("SECRET of")
  expect(await text("keys/AGENTS.md")).toContain("SHARED rules")
  expect(await text("docs/ours.md")).toContain("SHARED rules")
  expect(await text("docs/ours.md", { instructions: ["docs/rules.md"] }, "docs/rules.md")).toContain("SHARED rules")
}, 120_000)
