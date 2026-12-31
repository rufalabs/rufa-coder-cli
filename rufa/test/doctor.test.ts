import { $ } from "bun"
import { expect, spyOn, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { RufaDoctor } from "../../packages/cli/src/rufa/doctor"
import { sandbox } from "./cli"
import { mock } from "./mock"

const key = "not-a-real-key"

test("reports paths, latency and served models, and sends the key only to /v1", async () => {
  await using box = await sandbox()
  await using server = mock({ key, models: [{ id: "rufa-dev", max_model_len: 262_144 }, { id: "rufa-dev-v2" }] })
  const env = { RUFA_API_BASE_URL: server.url, RUFA_API_KEY: key }
  const result = await box.run(["doctor"], { env })
  expect(result.code).toBe(0)
  expect(result.stdout).toContain(path.join(box.home, ".config/rufa-coder"))
  expect(result.stdout).toContain(server.url)
  expect(result.stdout).toMatch(/API key\s+set/)
  expect(result.stdout).toMatch(/\/health\s+200, \d+ ms/)
  expect(result.stdout).toMatch(/\/v1\/models\s+200, \d+ ms/)
  expect(result.stdout).toContain("* rufa-dev (context 262144)")
  expect(result.stdout).toContain("- rufa-dev-v2")
  expect(result.output).not.toContain(key)
  expect(server.seen.find((item) => item.path === "/v1/models")?.authorization).toBe(`Bearer ${key}`)
  expect(server.seen.find((item) => item.path === "/health")?.authorization).toBeNull()

  const json = await box.run(["doctor", "--json"], { env })
  expect(JSON.parse(json.stdout)).toMatchObject({
    ok: true,
    endpoint: { source: "environment", apiKey: "set" },
    model: { id: "rufa-dev", source: "default", served: true },
    models: { ok: true, status: 200 },
  })
  expect(json.output).not.toContain(key)
}, 30_000)

const inspect = (environment: Record<string, string>, directory = "/") =>
  RufaDoctor.inspect({
    environment,
    directory,
    version: "test",
    paths: { config: path.join(directory, "config"), data: "/d", state: "/s", cache: "/c" },
    timeout: 2_000,
  })

test("without settings it asks the public API and says where to get a key", async () => {
  const asked: string[] = []
  const answer = { status: 401, body: { error: { message: "Missing API key", code: "invalid_api_key" } } as object }
  const fetching = spyOn(globalThis, "fetch").mockImplementation((async (url: string) => {
    asked.push(url)
    return Response.json(answer.body, { status: answer.status })
  }) as any)
  try {
    const keyless = await inspect({})
    expect(keyless).toMatchObject({
      ok: false,
      endpoint: { baseURL: "https://rufalabs.ai/v1", source: "default", apiKey: "not set" },
      model: { id: "rufa-dev", source: "default" },
      models: { status: 401 },
    })
    // The public API has no /health, so doctor does not ask for it.
    expect(asked).toEqual(["https://rufalabs.ai/v1/models"])
    const text = RufaDoctor.format(keyless)
    expect(text).toContain("https://rufalabs.ai/v1 (built-in default)")
    expect(text).toContain("No login and no API key")
    expect(text).toContain("rufa login")
    expect(text).toContain("https://rufalabs.ai/app/settings/api-keys")
    expect(text).toContain("export RUFA_API_KEY=")

    const refused = await inspect({ RUFA_API_KEY: key })
    expect(refused.hints.join()).toContain("The server refused the key")
    expect(refused.hints.join()).toContain("https://rufalabs.ai")

    answer.status = 200
    answer.body = { data: [{ id: "rufa-dev" }] }
    const ready = await inspect({ RUFA_API_KEY: key })
    expect(ready).toMatchObject({ ok: true, hints: [] })
    expect(RufaDoctor.format(ready)).toContain("Ready")
  } finally {
    fetching.mockRestore()
  }
})

test("a refused key is redacted even when the server echoes it", async () => {
  await using server = mock({ key: "right" })
  const report = await inspect({ RUFA_API_BASE_URL: server.url, RUFA_API_KEY: key })
  expect(report.ok).toBe(false)
  expect(report.models?.status).toBe(401)
  expect(JSON.stringify(report) + RufaDoctor.format(report)).not.toContain(key)
  expect(RufaDoctor.format(report)).toContain("<redacted>")
  expect(report.hints.join()).toContain("RUFA_API_KEY")
})

test("a missing /health is only a warning; a model that is not served is a failure", async () => {
  await using server = mock({ health: false, models: [{ id: "rufa-dev-preview", max_model_len: 32_768 }] })
  const missing = await inspect({ RUFA_API_BASE_URL: server.url })
  expect(missing.ok).toBe(false)
  expect(missing.hints.join()).toContain("RUFA_MODEL=rufa-dev-preview")
  const report = await inspect({ RUFA_API_BASE_URL: server.url, RUFA_MODEL: "rufa-dev-preview" })
  expect(report).toMatchObject({ ok: true, health: { ok: false, status: 404 }, model: { source: "environment" } })
  expect(report.hints.join()).toContain("32768 tokens")
})

test("unreachable, slow, redirecting and misconfigured endpoints each say so", async () => {
  await using closed = mock()
  await closed[Symbol.asyncDispose]()
  const unreachable = await inspect({ RUFA_API_BASE_URL: closed.url })
  expect(unreachable.ok).toBe(false)
  expect(unreachable.hints.join()).toContain("Check the address and port")

  const slow = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Bun.sleep(10_000).then(() => new Response()) })
  const redirect = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.redirect("http://127.0.0.1:1/") })
  const address = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => Response.json({ error: { message: "no", code: "address_not_allowed" } }, { status: 403 }),
  })
  try {
    const report = (server: { url: URL }) => inspect({ RUFA_API_BASE_URL: server.url.href })
    expect((await report(slow)).models?.detail).toContain("no answer within 2 s")
    expect((await report(redirect)).models?.detail).toContain("redirects")
    expect((await report(address)).hints.join()).toContain("accepts only listed addresses")
  } finally {
    await Promise.all([slow, redirect, address].map((server) => server.stop(true)))
  }
  expect((await inspect({ RUFA_API_BASE_URL: "nonsense" })).problems.join()).toContain("not an http(s) URL")
})

test("user info in the URL is never printed", async () => {
  await using server = mock()
  const report = await inspect({ RUFA_API_BASE_URL: server.url.replace("//", "//user:hunter2@") })
  expect(JSON.stringify(report)).not.toContain("hunter2")
})

test("reads the endpoint from the user's config with {env:} values; a project adds the model, not the address", async () => {
  await using box = await sandbox()
  await using server = mock({ key })
  await mkdir(path.join(box.project, "config"))
  await writeFile(
    path.join(box.project, "config/rufa-coder.json"),
    `{ // comment\n "providers": { "rufa": { "settings": { "baseURL": "${server.url}", "apiKey": "{env:MY_KEY}" } } } }`,
  )
  await writeFile(
    path.join(box.project, "rufa-coder.json"),
    JSON.stringify({
      model: "rufa/rufa-dev",
      providers: { rufa: { settings: { baseURL: "http://127.0.0.1:1/v1", apiKey: "another" } } },
    }),
  )
  const report = await inspect({ MY_KEY: key }, box.project)
  expect(report).toMatchObject({ ok: true, endpoint: { source: "config", apiKey: "set" }, model: { source: "config" } })
  expect(report.endpoint.baseURL).toBe(server.url)
  expect(JSON.stringify(report)).not.toContain(key)
})

test("RUFA_API_CA_CERT trusts a private certificate authority, in doctor and in a session", async () => {
  await using box = await sandbox()
  const file = (name: string) => path.join(box.directory, name)
  await $`openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1 -keyout ${file("key.pem")} -out ${file("ca.pem")}`.quiet()
  await using server = mock({
    tls: { key: await Bun.file(file("key.pem")).text(), cert: await Bun.file(file("ca.pem")).text() },
  })
  const untrusted = await inspect({ RUFA_API_BASE_URL: server.url })
  expect(untrusted.ok).toBe(false)
  expect(untrusted.hints.join()).toContain("RUFA_API_CA_CERT")
  const env = { RUFA_API_BASE_URL: server.url, RUFA_API_CA_CERT: file("ca.pem") }
  expect((await inspect(env)).ok).toBe(true)
  expect((await inspect({ ...env, RUFA_API_CA_CERT: file("missing.pem") })).problems.join()).toContain("Cannot read")
  expect((await box.run(["run", "--standalone", "hello"], { env })).output).toContain("MOCK ANSWER")
}, 60_000)
