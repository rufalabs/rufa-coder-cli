import { describe, expect, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { Rufa } from "../../packages/util/src/rufa"
import { deflateSync } from "node:zlib"
import { sandbox } from "./cli"
import { mock } from "./mock"

describe("settings", () => {
  test("base URLs are accepted the way people paste them", () => {
    for (const value of [
      "http://host:8000",
      "http://host:8000/",
      "http://host:8000/v1",
      "http://host:8000/v1/",
      "http://host:8000/v1/models",
      "http://host:8000/v1/chat/completions",
    ])
      expect(Rufa.normalizeBaseURL(value)).toBe("http://host:8000/v1")
    expect(Rufa.normalizeBaseURL("https://gateway.example/rufa/v1")).toBe("https://gateway.example/rufa/v1")
    expect(Rufa.normalizeBaseURL("host:8000")).toBeUndefined()
    expect(Rufa.normalizeBaseURL("file:///etc/passwd")).toBeUndefined()
  })

  test("the environment is trimmed and a wrong URL is reported", () => {
    expect(
      Rufa.fromEnvironment({ RUFA_API_BASE_URL: " http://h/v1 ", RUFA_API_KEY: "k\n", RUFA_MODEL: "rufa/rufa-dev-v2" }),
    ).toMatchObject({ baseURL: "http://h/v1", apiKey: "k", model: "rufa-dev-v2", invalidBaseURL: false })
    expect(Rufa.fromEnvironment({ RUFA_API_BASE_URL: "nonsense" })).toMatchObject({ invalidBaseURL: true })
    expect(Rufa.fromEnvironment({ RUFA_API_BASE_URL: "", RUFA_MODEL: " " })).toMatchObject({
      baseURL: undefined,
      model: undefined,
      invalidBaseURL: false,
    })
  })

  test("limits follow the server, smaller or larger", () => {
    expect(Rufa.limits(undefined)).toEqual({ context: 262_144, output: 32_768 })
    expect(Rufa.limits(32_768)).toEqual({ context: 32_768, output: 8_192 })
    expect(Rufa.limits(1_048_576)).toEqual({ context: 1_048_576, output: 32_768 })
  })
})

test("rufa is registered with its presets, and nothing hosted is offered beside it", async () => {
  await using box = await sandbox()
  const result = await box.run(["models", "--standalone"])
  expect(result.stdout.trim().split("\n")).toEqual(["rufa/rufa-dev", "rufa/rufa-dev-v1", "rufa/rufa-dev-v2"])
}, 60_000)

test("the default endpoint is the public API", () => {
  expect(Rufa.defaultBaseURL).toBe("https://rufalabs.ai/v1")
  expect(Rufa.isDefaultEndpoint("https://rufalabs.ai/v1/chat/completions")).toBe(true)
  for (const other of [
    "http://rufalabs.ai/v1",
    "https://rufalabs.ai.example/v1",
    "http://127.0.0.1:8000/v1",
    "nonsense",
  ])
    expect(Rufa.isDefaultEndpoint(other)).toBe(false)
})

test("without a key a run explains where to get one, and sends nothing to the default endpoint", async () => {
  await using box = await sandbox()
  // A proxy sees every request that would leave the machine.
  const asked: string[] = []
  const proxy = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket, data) {
        asked.push(data.toString("latin1").split("\r\n")[0])
        socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n")
      },
    },
  })
  const env = { HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`, HTTP_PROXY: `http://127.0.0.1:${proxy.port}` }
  try {
    const result = await box.run(["run", "--standalone", "hello"], { env })
    expect(result.code).toBe(1)
    expect(result.output).toContain("https://rufalabs.ai")
    expect(result.output).toContain("export RUFA_API_KEY=")
    expect(result.output).toContain("rufa doctor")
    expect(asked.filter((line) => line.includes("rufalabs.ai"))).toEqual([])

    // A gateway set in config replaces the default endpoint, which must not get that gateway's key either.
    await using gateway = mock()
    const config = JSON.stringify({ providers: { rufa: { settings: { baseURL: gateway.url } } } })
    const configured = await box.run(["run", "--standalone", "hello"], {
      env: { ...env, NO_PROXY: "127.0.0.1", RUFA_API_KEY: "sk-gateway", RUFA_CODER_CONFIG_CONTENT: config },
    })
    expect(configured.output).toContain("MOCK ANSWER")
    expect(gateway.chats()[0].authorization).toBe("Bearer sk-gateway")
    expect(asked.filter((line) => line.includes("rufalabs.ai"))).toEqual([])

    // With a key it does go there, which also proves that the proxy would have seen it.
    await box.run(["run", "--standalone", "hello"], { env: { ...env, RUFA_API_KEY: "sk-test" } })
    expect(asked).toContain("CONNECT rufalabs.ai:443 HTTP/1.1")
  } finally {
    proxy.stop(true)
  }
}, 120_000)

test("an invalid RUFA_API_BASE_URL never falls back to the default endpoint", async () => {
  await using box = await sandbox()
  const result = await box.run(["run", "--standalone", "hello"], {
    env: { RUFA_API_BASE_URL: "nonsense", RUFA_API_KEY: "sk-test" },
  })
  expect(result.code).toBe(1)
  expect(result.output).toContain("RUFA_API_BASE_URL is not an http(s) URL")
}, 60_000)

test("rufa/rufa-dev is the default, with the key as bearer token and the server's limits", async () => {
  await using box = await sandbox()
  await using server = mock({ key: "sk-test", models: [{ id: "rufa-dev", max_model_len: 65_536 }] })
  const result = await box.run(["run", "--standalone", "hello"], {
    env: { RUFA_API_BASE_URL: server.url, RUFA_API_KEY: "sk-test" },
  })
  expect(result.output).toContain("MOCK ANSWER")
  expect(result.output).not.toContain("sk-test")
  const [chat] = server.chats()
  expect(chat.authorization).toBe("Bearer sk-test")
  expect(chat.userAgent).toStartWith("rufa-coder/")
  expect(chat.body).toMatchObject({ model: "rufa-dev", stream: true, max_tokens: 16_384 })
  const tools = chat.body.tools.map((tool: any) => tool.function.name)
  for (const name of ["shell", "read", "write", "edit", "grep", "glob"]) expect(tools).toContain(name)
}, 60_000)

test("RUFA_MODEL selects a preset or any other served model, and variants set the effort", async () => {
  await using box = await sandbox()
  await using server = mock()
  const env = { RUFA_API_BASE_URL: server.url }
  const model = async (args: string[], extra: Record<string, string> = {}) => {
    const count = server.chats().length
    const result = await box.run(["run", "--standalone", ...args, "hello"], { env: { ...env, ...extra } })
    expect(result.output).toContain("MOCK ANSWER")
    return server.chats()[count].body
  }
  expect((await model([], { RUFA_MODEL: "rufa/rufa-dev-v2" })).model).toBe("rufa-dev-v2")
  expect((await model([], { RUFA_MODEL: "rufa-dev-preview" })).model).toBe("rufa-dev-preview")
  // A model named for one run beats the variable.
  expect((await model(["--model", "rufa/rufa-dev-v1"], { RUFA_MODEL: "rufa-dev-v2" })).model).toBe("rufa-dev-v1")
  expect(await model(["--model", "rufa/rufa-dev#high"])).toMatchObject({ model: "rufa-dev", reasoning_effort: "high" })
}, 120_000)

test("an effort that the server refuses is never sent, wherever it was set", async () => {
  const settings = [
    { settings: { reasoningEffort: "medium" } },
    { body: { reasoning_effort: "medium" } },
    { models: { "rufa-dev": { settings: { reasoningEffort: "medium" } } } },
    { models: { "rufa-dev": { variants: [{ id: "high", settings: { reasoningEffort: "medium" } }] } } },
    { settings: { reasoningEffort: "high" } },
  ]
  const efforts = await Promise.all(
    settings.map(async (rufa, index) => {
      await using box = await sandbox()
      await using server = mock()
      await Bun.write(path.join(box.home, ".config/rufa-coder/rufa-coder.json"), JSON.stringify({ providers: { rufa } }))
      const model = index === 3 ? ["--model", "rufa/rufa-dev#high"] : []
      const result = await box.run(["run", "--standalone", ...model, "hello"], {
        env: { RUFA_API_BASE_URL: server.url },
      })
      expect(result.output).toContain("MOCK ANSWER")
      const [chat] = server.chats()
      expect(chat.body).toMatchObject({ model: "rufa-dev", stream: true })
      expect(server.chats().map((item) => item.body.reasoning_effort)).not.toContain("medium")
      return chat.body.reasoning_effort
    }),
  )
  expect(efforts).toEqual([undefined, undefined, undefined, undefined, "high"])

  await using box = await sandbox()
  await using server = mock()
  const refused = await box.run(["run", "--standalone", "--model", "rufa/rufa-dev#medium", "hello"], {
    env: { RUFA_API_BASE_URL: server.url },
  })
  expect(refused.output).toContain("Variant unavailable")
  expect(server.chats()).toEqual([])
}, 120_000)

test("config sets the endpoint, the environment overrides it, and other providers stay available", async () => {
  await using box = await sandbox()
  await using configured = mock()
  await using overriding = mock()
  const directory = path.join(box.home, ".config/rufa-coder")
  await mkdir(directory, { recursive: true })
  await writeFile(
    path.join(directory, "rufa-coder.json"),
    JSON.stringify({
      providers: {
        rufa: { settings: { baseURL: configured.url } },
        other: {
          package: "@rufa-coder/ai/providers/openai-compatible",
          settings: { baseURL: configured.url, apiKey: "other" },
          models: { "other-model": {} },
        },
      },
    }),
  )
  await box.run(["run", "--standalone", "hello"])
  expect(configured.chats()[0].body.model).toBe("rufa-dev")

  const before = configured.chats().length
  await box.run(["run", "--standalone", "hello"], { env: { RUFA_API_BASE_URL: overriding.url } })
  expect(overriding.chats()[0].body.model).toBe("rufa-dev")
  expect(configured.chats().length).toBe(before)

  await box.run(["run", "--standalone", "--model", "other/other-model", "hello"])
  expect(configured.chats()[before].body.model).toBe("other-model")
}, 120_000)

/** A valid PNG of one color. */
function png(size: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data])
    const frame = Buffer.alloc(8)
    frame.writeUInt32BE(data.length, 0)
    frame.writeUInt32BE(Bun.hash.crc32(body), 4)
    return Buffer.concat([frame.subarray(0, 4), body, frame.subarray(4)])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header.set([8, 2], 8) // 8 bits, RGB
  const pixels = Buffer.alloc(size * (1 + size * 3), 120)
  for (let row = 0; row < size; row++) pixels[row * (1 + size * 3)] = 0
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

test("an attached screenshot reaches the model as a base64 image_url", async () => {
  await using box = await sandbox()
  await using server = mock()
  const image = png(64)
  await writeFile(path.join(box.project, "shot.png"), image)
  const result = await box.run(["run", "--standalone", "--file", "shot.png", "--", "what is this?"], {
    env: { RUFA_API_BASE_URL: server.url },
  })
  expect(result.output).toContain("MOCK ANSWER")
  const parts = server
    .chats()
    .flatMap((chat) => chat.body.messages)
    .flatMap((message: any) => (Array.isArray(message.content) ? message.content : []))
  const sent = parts.find((part: any) => part.type === "image_url")
  expect(sent?.image_url.url).toBe(`data:image/png;base64,${image.toString("base64")}`)
  expect(JSON.stringify(parts)).not.toContain("does not support image input")
}, 60_000)

test("the model is told that it is Rufa Coder by Rufa Labs, and a system prompt of the user stays as it is", async () => {
  await using server = mock()
  const system = async (env: Record<string, string> = {}) => {
    await using box = await sandbox()
    const count = server.chats().length
    await box.run(["run", "--standalone", "hello"], { env: { RUFA_API_BASE_URL: server.url, ...env } })
    const chat = server
      .chats()
      .slice(count)
      .find((item) => item.body.tools?.length)
    return chat!.body.messages
      .filter((message: any) => message.role === "system")
      .map((message: any) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content)))
      .join("\n") as string
  }
  const identity = "you are Rufa Coder by Rufa Labs"
  const standard = await system()
  expect(standard).toContain(identity)
  expect(standard).toContain("- Model ID: rufa-dev")
  expect(standard).toContain("running in Rufa Coder")
  expect(standard).not.toMatch(/qwen|alibaba/i)

  // The name under which a server happens to serve the model is not its identity.
  const renamed = await system({ RUFA_MODEL: "org/Base-Model-35B" })
  expect(renamed).toContain(identity)
  expect(renamed).not.toContain("Base-Model")

  const mine = "You are a pirate.\nAnswer in rhymes, always."
  const custom = await system({
    RUFA_CODER_CONFIG_CONTENT: JSON.stringify({ agents: { build: { system: mine } } }),
  })
  expect(custom).toStartWith(mine)
}, 120_000)
