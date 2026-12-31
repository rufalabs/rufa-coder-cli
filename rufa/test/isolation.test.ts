import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { Brand as ClientBrand } from "../../packages/client/src/brand"
import { RufaEnvironment } from "../../packages/cli/src/rufa/environment"
import { Brand } from "../../packages/util/src/brand"
import { Rufa } from "../../packages/util/src/rufa"
import { sandbox } from "./cli"
import { mock } from "./mock"

const freePort = () => {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() })
  const port = server.port
  void server.stop(true)
  return String(port)
}

test("the names on disk and on the network are the same in every package", () => {
  expect(Brand.app).toBe("rufa-coder")
  expect(ClientBrand.app).toBe(Brand.app)
  expect(ClientBrand.command).toBe(Brand.command)
  expect(Brand.configNames).toEqual(["rufa-coder.json", "rufa-coder.jsonc"])
  expect(Brand.configDirectory).toBe(".rufa-coder")
})

test("the environment is tidied once, before anything reads it", () => {
  const environment: Record<string, string | undefined> = {
    RUFA_CODER_CONFIG_DIR: "/rufa",
    RUFA_API_KEY: " key\n",
    RUFA_API_CA_CERT: "/ca.crt",
  }
  RufaEnvironment.apply(environment)
  expect(environment).toEqual({
    RUFA_CODER_CONFIG_DIR: "/rufa",
    RUFA_API_KEY: "key",
    RUFA_API_CA_CERT: "/ca.crt",
    NODE_EXTRA_CA_CERTS: "/ca.crt",
  })
})

test("commands run by tools see neither the API key nor internal secrets", () => {
  expect(
    Rufa.toolEnvironment({
      PATH: "/bin",
      RUFA_API_KEY: "secret",
      RUFA_API_BASE_URL: "http://x/v1",
      RUFA_CODER_PASSWORD: "secret",
    }),
  ).toEqual({ PATH: "/bin", RUFA_API_BASE_URL: "http://x/v1" })
})

test("a session writes only to its own directories and leaves the project alone", async () => {
  await using box = await sandbox()
  await using server = mock()
  const result = await box.run(["run", "--standalone", "hello"], { env: { RUFA_API_BASE_URL: server.url } })
  expect(result.output).toContain("MOCK ANSWER")
  expect(result.code).toBe(0)
  expect(server.chats()[0].body.model).toBe("rufa-dev")
  expect(await readdir(box.project)).toEqual([])
  expect((await readdir(box.home)).toSorted()).toEqual([".cache", ".config", ".local"])
  for (const parent of [".config", ".local/share", ".local/state", ".cache"])
    expect(await readdir(path.join(box.home, parent))).toEqual(["rufa-coder"])
}, 60_000)

test("RUFA_CODER_*_DIR moves every directory", async () => {
  await using box = await sandbox()
  const names = ["config", "data", "state", "cache"]
  const env = Object.fromEntries(
    names.map((name) => [`RUFA_CODER_${name.toUpperCase()}_DIR`, path.join(box.directory, "moved", name)]),
  )
  const result = await box.run(["doctor", "--json"], { env })
  const { paths } = JSON.parse(result.stdout)
  expect(paths).toEqual(Object.fromEntries(names.map((name) => [name, path.join(box.directory, "moved", name)])))
  expect(existsSync(path.join(box.home, ".config"))).toBe(false)
  expect(existsSync(path.join(box.home, ".local"))).toBe(false)
}, 30_000)

test("the background service is Rufa Coder's own and follows a changed endpoint", async () => {
  await using box = await sandbox()
  await using first = mock()
  await using second = mock()
  const run = (args: string[], url: string) => box.run(args, { env: { RUFA_API_BASE_URL: url } })
  const service = async () =>
    JSON.parse(await readFile(path.join(box.home, ".local/state/rufa-coder/service-source.json"), "utf8")).pid
  const port = freePort()
  expect((await run(["service", "set", "port", port], first.url)).code).toBe(0)
  try {
    expect((await run(["service", "start"], first.url)).code).toBe(0)
    expect((await run(["service", "status"], first.url)).stdout).toContain(`:${port}`)
    const pid = await service()
    expect((await run(["run", "one"], first.url)).output).toContain("MOCK ANSWER")

    // A one-off run with another endpoint uses it and leaves the service alone.
    expect((await run(["run", "two"], second.url)).output).toContain("MOCK ANSWER")
    expect(second.chats().length).toBeGreaterThanOrEqual(1)
    expect(await service()).toBe(pid)

    expect((await run(["models"], first.url)).output).not.toContain("Restarting")
    expect((await run(["models"], second.url)).output).toContain("RUFA_* settings changed")
    expect(await service()).not.toBe(pid)
    const count = first.chats().length
    expect((await run(["run", "three"], second.url)).output).toContain("MOCK ANSWER")
    expect(first.chats().length).toBe(count)
  } finally {
    await run(["service", "stop"], first.url)
  }
  expect((await run(["service", "status"], first.url)).stdout.trim()).toBe("stopped")
}, 120_000)
