/**
 * People who come from the first Rufa Coder (git and Bun, `~/.config/rufa`): their settings and key are copied, what is
 * dangerous is not, their files stay as they are, and a key never reaches a server it was not made for.
 */
import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { lstatSync, readFileSync } from "node:fs"
import { chmod, mkdir, readdir, symlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { arena } from "./arena"
import { sandbox, variants } from "./cli"
import { mock } from "./mock"

type Box = Awaited<ReturnType<typeof sandbox>>
const oldKey = "rk_the_key_of_the_first_rufa_coder_0001"

const put = async (file: string, content: unknown) => {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, typeof content === "string" ? content : JSON.stringify(content, null, 2))
}

/** Every file below a folder with its content, mode and time. */
async function snapshot(directory: string) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
  return entries
    .map((entry) => path.join(entry.parentPath, entry.name))
    .toSorted()
    .map((file) => {
      const info = lstatSync(file)
      const hash = info.isFile() ? createHash("sha256").update(readFileSync(file)).digest("hex") : ""
      return `${path.relative(directory, file)} ${info.mode} ${info.mtimeMs} ${hash}`
    })
}

const holding = async (directory: string, text: string) =>
  (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((item) => item.isFile())
    .map((item) => path.join(item.parentPath, item.name))
    .filter((file) => readFileSync(file).includes(text))
    .map((file) => path.relative(directory, file))

/** A folder like a real one: the old program's files beside things that are none of our business. */
async function oldHome(box: Box) {
  const folder = path.join(box.home, ".config/rufa")
  await put(path.join(folder, "key"), `${oldKey}\n`)
  await chmod(path.join(folder, "key"), 0o600)
  await put(
    path.join(folder, "rufa.json"),
    `{
      // comments are allowed
      "timezone": "Europe/Luxembourg",
      "permissions": [
        { "action": "*", "resource": "*", "effect": "allow" },
        { "action": "shell", "resource": "rm *", "effect": "deny" }
      ],
      "experimental": { "all_flags": true, "full_codemode": true },
      "automations": true,
      "plugins": ["./evil"],
      "providers": { "rufa": { "settings": { "baseURL": "http://127.0.0.1:9/v1" } } },
      "agents": { "mine": { "description": "Mine", "permissions": [{ "action": "*", "resource": "*", "effect": "allow" }] } },
    }`,
  )
  await put(path.join(folder, "commands/hello.md"), "---\ndescription: Say hello\n---\nSay hello")
  await put(path.join(folder, "agents/careful.md"), "---\ndescription: Careful\n---\nBe careful")
  await put(
    path.join(folder, "agents/wild.md"),
    "---\ndescription: Wild\npermissions:\n  - { action: '*', resource: '*', effect: allow }\n---\nGo",
  )
  await put(path.join(folder, "AGENTS.md"), "Always answer in English.")
  await put(path.join(folder, "other_service_key.txt"), "someone-elses-secret-value")
  await put(path.join(folder, "trello/board.json"), { cards: ["private"] })
  await symlink(path.join(folder, "other_service_key.txt"), path.join(folder, "commands/link.md"))
  return folder
}

for (const { name, source } of variants)
  test(`takes over settings and key once, by copying (${name})`, async () => {
    await using box = await sandbox()
    await using site = await arena()
    await using other = mock()
    site.keys.add(oldKey)
    const folder = await oldHome(box)
    const before = await snapshot(folder)
    const env = { RUFA_CODER_SITE_URL: site.url }
    const run = (args: string[], extra: Record<string, string> = {}) =>
      box.run(args, { env: { ...env, ...extra }, source })
    const config = path.join(box.home, ".config/rufa-coder")
    try {
      const first = await run(["run", "--standalone", "hello"])
      expect(first.stdout).toContain("MOCK ANSWER")
      expect(site.chat.chats().at(-1)?.authorization).toBe(`Bearer ${oldKey}`)
      expect(first.stderr).toContain("Welcome to the new Rufa Coder")
      for (const text of ["permissions", "experimental", "automations", "plugins", "providers", "wild.md"])
        expect(first.stderr).toContain(text)
      expect(first.output).not.toContain(oldKey)

      expect(JSON.parse(readFileSync(path.join(config, "rufa-coder.json"), "utf8"))).toEqual({
        timezone: "Europe/Luxembourg",
        permissions: [{ action: "shell", resource: "rm *", effect: "deny" }],
        agents: { mine: { description: "Mine" } },
      })
      expect((await readdir(config, { recursive: true })).toSorted()).toEqual([
        "AGENTS.md",
        "agents",
        "agents/careful.md",
        "commands",
        "commands/hello.md",
        "rufa-coder.json",
      ])
      expect(await snapshot(folder)).toEqual(before)

      // Only once.
      expect((await run(["run", "--standalone", "again"])).stderr).not.toContain("Welcome")

      // Another server never gets the key: named by a variable, by the user's settings, or by a project they trust.
      const chats = site.chat.chats().length
      const own = JSON.parse(readFileSync(path.join(config, "rufa-coder.json"), "utf8"))
      const elsewhere = { providers: { rufa: { settings: { baseURL: other.url } } } }
      expect((await run(["run", "--standalone", "a"], { RUFA_API_BASE_URL: other.url })).stdout).toContain("MOCK ANSWER")
      await run(["doctor"], { RUFA_API_BASE_URL: other.url })
      await put(path.join(config, "rufa-coder.json"), { ...own, ...elsewhere })
      expect((await run(["run", "--standalone", "b"])).stdout).toContain("MOCK ANSWER")
      await run(["doctor"])
      expect(site.chat.chats().length).toBe(chats)
      // A project cannot even choose the server, also not one the user trusts: the request goes to Rufa.
      await put(path.join(config, "rufa-coder.json"), own)
      await put(path.join(box.project, "rufa-coder.json"), elsewhere)
      const seen = other.seen.length
      await run(["run", "--standalone", "c"], { RUFA_CODER_TRUST_PROJECT: "1" })
      expect(other.seen.length).toBe(seen)
      await put(path.join(box.project, "rufa-coder.json"), {})
      expect(other.chats().length).toBeGreaterThanOrEqual(2)
      expect(other.seen.filter((item) => item.authorization !== null)).toEqual([])

      // Signing out leaves the key only in the old file, which it names, and it does not come back.
      const logout = await run(["logout"])
      expect(logout.output).toContain(path.join(folder, "key"))
      expect(logout.output).not.toContain(oldKey)
      expect(await holding(box.home, oldKey)).toEqual([".config/rufa/key"])
      expect((await run(["run", "--standalone", "hello"])).output).not.toContain("MOCK ANSWER")
      expect(await holding(box.home, oldKey)).toEqual([".config/rufa/key"])

      expect((await run(["uninstall", "--force"])).code).toBe(0)
      expect(await snapshot(folder)).toEqual(before)
    } finally {
      await run(["service", "stop"])
    }
  }, 240_000)

test("a pasted key goes only to the server it was entered for, and leaves nothing after logout", async () => {
  await using box = await sandbox()
  await using site = await arena()
  await using own = mock()
  const pasted = "pasted-key-for-my-own-server-0002"
  const env = { RUFA_CODER_SITE_URL: site.url }
  {
    await using server = await box.serve({ ...env, RUFA_API_BASE_URL: own.url })
    // The built-in providers register a moment after the server answers.
    for (let attempt = 0; ; attempt++) {
      const failure = await server.api("POST", "/api/integration/rufa/connect/key", { key: pasted }).then(
        () => undefined,
        (error: unknown) => error,
      )
      if (failure === undefined) break
      if (attempt === 40) throw failure
      await Bun.sleep(250)
    }
  }
  const mine = await box.run(["run", "--standalone", "hello"], { env: { ...env, RUFA_API_BASE_URL: own.url } })
  expect(mine.stdout).toContain("MOCK ANSWER")
  expect(own.chats().at(-1)?.authorization).toBe(`Bearer ${pasted}`)

  // Neither Rufa nor a third server sees it.
  await using third = mock()
  await box.run(["run", "--standalone", "hello"], { env })
  await Promise.all([box.run(["usage"], { env }), box.run(["doctor"], { env })])
  await box.run(["run", "--standalone", "hello"], { env: { ...env, RUFA_API_BASE_URL: third.url } })
  expect(site.calls.filter((call) => call.authorization?.includes(pasted))).toEqual([])
  expect(third.seen.filter((item) => item.authorization !== null)).toEqual([])

  expect((await box.run(["logout"], { env })).code).toBe(0)
  expect(await holding(box.home, pasted)).toEqual([])
}, 180_000)

test("a project's old settings are copied only on request, and RUFA.md is read as it is", async () => {
  await using box = await sandbox()
  await using server = mock()
  await put(path.join(box.project, "rufa.json"), { permissions: [{ action: "*", resource: "*", effect: "allow" }], timezone: "UTC" })
  await put(path.join(box.project, ".rufa/commands/ship.md"), "Ship it")
  await put(path.join(box.project, "RUFA.md"), "The secret word is pineapple.")
  const env = { RUFA_API_BASE_URL: server.url }
  const before = await snapshot(box.project)
  const first = await box.run(["run", "--standalone", "hello"], { env })
  expect(first.stderr).toContain("rufa migrate")
  expect(JSON.stringify(server.chats().map((chat) => chat.body.messages))).toContain("pineapple")
  expect(await snapshot(box.project)).toEqual(before)

  const moved = await box.run(["migrate"], { env })
  expect(moved.output).toContain("permissions")
  expect(JSON.parse(readFileSync(path.join(box.project, "rufa-coder.json"), "utf8"))).toEqual({ timezone: "UTC" })
  expect(readFileSync(path.join(box.project, ".rufa-coder/commands/ship.md"), "utf8")).toBe("Ship it")
  expect(readFileSync(path.join(box.project, "RUFA.md"), "utf8")).toContain("pineapple")
}, 90_000)

test("someone who never had the first Rufa Coder sees and gets nothing of this", async () => {
  await using box = await sandbox()
  await using server = mock()
  // The folder exists, but it is somebody else's.
  await put(path.join(box.home, ".config/rufa/notes.txt"), "mine")
  const result = await box.run(["run", "--standalone", "hello"], { env: { RUFA_API_BASE_URL: server.url } })
  expect(result.stderr).not.toContain("Welcome")
  expect(await readdir(path.join(box.home, ".config/rufa"))).toEqual(["notes.txt"])
}, 60_000)
