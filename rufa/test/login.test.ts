import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { readFileSync } from "node:fs"
import { readdir, stat } from "node:fs/promises"
import path from "node:path"
import { arena } from "./arena"
import { root, sandbox, variants } from "./cli"
import { mock } from "./mock"

type Box = Awaited<ReturnType<typeof sandbox>>

const databaseFile = async (box: Box) => {
  const directory = path.join(box.home, ".local/share/rufa-coder")
  const name = (await readdir(directory)).find((item) => /^rufa-coder.*\.db$/.test(item))
  if (!name) throw new Error("no database")
  return path.join(directory, name)
}

/** The files in the user's folder that contain the text. */
const holding = async (box: Box, text: string) => {
  const names = await readdir(box.home, { recursive: true, withFileTypes: true })
  const files = names.filter((item) => item.isFile()).map((item) => path.join(item.parentPath, item.name))
  return files.filter((file) => readFileSync(file).includes(text)).map((file) => path.relative(box.home, file))
}

/** Runs `rufa login` and does what a browser would do with the address it prints. */
async function signIn(box: Box, env: Record<string, string>, source: boolean) {
  const child = Bun.spawn([path.join(root, "bin/rufa"), "login"], {
    cwd: box.project,
    env: box.environment(env, source),
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
  })
  let output = ""
  let opened: Promise<Response> | undefined
  const decoder = new TextDecoder()
  for await (const bytes of child.stdout) {
    output += decoder.decode(bytes, { stream: true })
    const url = Bun.stripANSI(output).match(/http:\/\/127\.0\.0\.1:\d+\/app\/cli\/connect\?\S+(?=\s)/)
    if (url && !opened) opened = fetch(url[0])
  }
  const page = await (await opened)?.text()
  return { code: await child.exited, output: Bun.stripANSI(output) + (await new Response(child.stderr).text()), page }
}

for (const { name, source } of variants)
  test(`signs in, works without any setting, shows usage and signs out (${name})`, async () => {
    await using box = await sandbox()
    await using site = await arena()
    const env = { RUFA_CODER_SITE_URL: site.url }
    const run = (args: string[], extra: Record<string, string> = {}) =>
      box.run(args, { env: { ...env, ...extra }, source })
    try {
      const before = await run(["usage"])
      expect(before.code).toBe(1)
      expect(before.stderr).toContain("rufa login")

      const login = await signIn(box, env, source)
      expect(login.output).toContain("person@example.com")
      expect(login.code).toBe(0)
      expect(site.problems).toEqual([])
      const [key] = site.keys
      expect(site.keys.size).toBe(1)
      expect(login.output + login.page).not.toContain(key)
      expect(login.page).toContain("Rufa")
      const file = await databaseFile(box)
      expect((await stat(file)).mode & 0o077).toBe(0)
      // Without a keychain the database is the only place for the key.
      expect(new Set((await holding(box, key)).map((item) => item.replace(/-wal$/, "")))).toEqual(
        new Set([path.relative(box.home, file)]),
      )

      const [answer, usage, doctor] = await Promise.all([run(["run", "hello"]), run(["usage"]), run(["doctor"])])
      expect(answer.stdout).toContain("MOCK ANSWER")
      expect(site.chat.chats().at(-1)?.authorization).toBe(`Bearer ${key}`)
      expect(usage.code).toBe(0)
      expect(usage.stdout).toContain("Test Person, person@example.com")
      expect(usage.stdout).toMatch(/5 hours\s+\S+ 34 % used, resets in 1 h (?:29|30) min/)
      expect(usage.stdout).toMatch(/week\s+\S+ 12 % used/)
      expect(doctor.stdout).toMatch(/API key\s+set \(login of person@example\.com\)/)
      expect(doctor.code).toBe(0)
      expect(usage.output + doctor.output + answer.output).not.toContain(key)

      // Signing in again leaves one login and one valid key.
      expect((await signIn(box, env, source)).code).toBe(0)
      expect(site.keys.size).toBe(1)
      const [second] = site.keys
      expect(second).not.toBe(key)
      expect(await holding(box, key)).toEqual([])

      const logout = await run(["logout"])
      expect(logout.output).toContain("Its key no longer works")
      expect(site.keys.size).toBe(0)
      expect(await holding(box, second)).toEqual([])
      using database = new Database(file, { readonly: true })
      expect(database.query("SELECT count(*) AS n FROM credential").get()).toEqual({ n: 0 })
      expect((await run(["usage"])).code).toBe(1)
      expect(site.problems).toEqual([])
    } finally {
      await run(["service", "stop"])
    }
  }, 120_000)

test("the login's key goes only to Rufa, and signing out works without the website's help", async () => {
  await using box = await sandbox()
  await using site = await arena({ revoke: false })
  await using own = mock()
  const env = { RUFA_CODER_SITE_URL: site.url }
  try {
    expect((await signIn(box, env, true)).code).toBe(0)
    const [key] = site.keys

    // A server the user runs: no key of the account, neither for the answer nor for the model list or doctor.
    const mine = await box.run(["run", "hello"], { env: { ...env, RUFA_API_BASE_URL: own.url } })
    expect(mine.stdout).toContain("MOCK ANSWER")
    await box.run(["doctor"], { env: { ...env, RUFA_API_BASE_URL: own.url } })
    expect(own.chats().length).toBeGreaterThan(0)
    expect(own.seen.filter((item) => item.authorization !== null)).toEqual([])

    // With a key for that server, the server gets that one.
    await box.run(["run", "hello"], { env: { ...env, RUFA_API_BASE_URL: own.url, RUFA_API_KEY: "own-server-key" } })
    expect(own.chats().at(-1)?.authorization).toBe("Bearer own-server-key")

    // A key removed on the website is reported as such.
    site.keys.clear()
    const usage = await box.run(["usage"], { env })
    expect(usage.stderr).toContain("no longer works")
    expect(usage.output).not.toContain(key)

    const logout = await box.run(["logout"], { env })
    expect(logout.output).toContain("/app/settings/api-keys")
    expect(logout.output).not.toContain(key)
    // The key still works on the website, so nothing of it may stay on this computer.
    expect(await holding(box, key)).toEqual([])
    expect((await box.run(["logout"], { env })).output).toContain("No Rufa login is saved")
  } finally {
    await box.run(["service", "stop"], { env })
  }
}, 120_000)
