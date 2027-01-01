import fs from "node:fs/promises"
import path from "node:path"
import { expect } from "bun:test"
import { Voice } from "@rufa-coder/core/voice"
import { makeLocationNode } from "@rufa-coder/util/effect/app-node"
import { Effect, Layer } from "effect"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const voice = makeLocationNode({
  service: Voice.Service,
  layer: Layer.succeed(
    Voice.Service,
    Voice.Service.of({
      models: () =>
        Effect.succeed({
          models: [
            {
              model: "gpt-live-1",
              name: "GPT-Live 1",
              engine: "openai-live",
              provider: "openai",
              transports: ["webrtc"],
              available: true,
            },
            {
              model: "gpt-realtime-2.1",
              name: "GPT-Realtime-2.1",
              engine: "openai-realtime",
              provider: "openai",
              transports: ["webrtc", "websocket"],
              available: true,
            },
            {
              model: "grok-voice-3.0",
              name: "Grok Voice 3.0",
              engine: "xai-realtime",
              provider: "xai",
              transports: ["websocket"],
              available: false,
            },
            {
              model: "gemini-3.8-live",
              name: "Gemini 3.8 Live",
              engine: "gemini-live",
              provider: "google",
              transports: ["websocket"],
              available: false,
            },
          ],
          default: "gpt-live-1",
        }),
      session: (input) => {
        if (input.model === "invalid")
          return Effect.fail(new Voice.InvalidRequestError({ message: "Unsupported voice model" }))
        if (input.model === "unavailable")
          return Effect.fail(new Voice.UnavailableError({ message: "OpenAI API key is required", service: "openai" }))
        return Effect.succeed(
          input.transport.type === "webrtc"
            ? { type: "webrtc" as const, sdp: `answer:${input.model}:${input.transport.sdp}` }
            : {
                type: "websocket" as const,
                url: `wss://api.x.ai/v1/realtime?model=${input.model}`,
                token: "ek_test",
                expiresAt: 1760000000,
              },
        )
      },
    }),
  ),
  deps: [],
})

it.live("routes experimental voice models and session endpoints", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("rufa-coder-voice-endpoint-")))
    const global = path.join(tmp.path, "global")
    yield* Effect.promise(() => fs.mkdir(global))
    const handler = yield* ServerFetch.make(
      {
        database: { path: ":memory:" },
        config: { directory: global },
        fs: { filewatcher: false },
        models: { fetch: false },
      },
      { overrides: [Voice.node.replace(voice)] },
    )
    const modelsRes = yield* Effect.promise(() =>
      handler(new Request("http://rufa-coder.local/api/experimental/voice/models")),
    )
    expect(modelsRes.status).toBe(200)
    expect(yield* Effect.promise(() => modelsRes.json())).toEqual({
      data: {
        models: [
          {
            model: "gpt-live-1",
            name: "GPT-Live 1",
            engine: "openai-live",
            provider: "openai",
            transports: ["webrtc"],
            available: true,
          },
          {
            model: "gpt-realtime-2.1",
            name: "GPT-Realtime-2.1",
            engine: "openai-realtime",
            provider: "openai",
            transports: ["webrtc", "websocket"],
            available: true,
          },
          {
            model: "grok-voice-3.0",
            name: "Grok Voice 3.0",
            engine: "xai-realtime",
            provider: "xai",
            transports: ["websocket"],
            available: false,
          },
          {
            model: "gemini-3.8-live",
            name: "Gemini 3.8 Live",
            engine: "gemini-live",
            provider: "google",
            transports: ["websocket"],
            available: false,
          },
        ],
        default: "gpt-live-1",
      },
    })

    const post = (body: unknown) =>
      Effect.promise(() =>
        handler(
          new Request("http://rufa-coder.local/api/experimental/voice/session", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        ),
      )

    const rtcRes = yield* post({
      model: "gpt-live-1",
      session: { voice: "marin" },
      transport: { type: "webrtc", sdp: "v=0", dcid: 4 },
    })
    expect(rtcRes.status).toBe(200)
    expect(yield* Effect.promise(() => rtcRes.json())).toEqual({
      data: { transport: { type: "webrtc", sdp: "answer:gpt-live-1:v=0" } },
    })

    const wsRes = yield* post({ model: "grok-voice-3.0", transport: { type: "websocket" } })
    expect(wsRes.status).toBe(200)
    expect(yield* Effect.promise(() => wsRes.json())).toEqual({
      data: {
        transport: {
          type: "websocket",
          url: "wss://api.x.ai/v1/realtime?model=grok-voice-3.0",
          token: "ek_test",
          expiresAt: 1760000000,
        },
      },
    })

    expect((yield* post({ model: "invalid", transport: { type: "websocket" } })).status).toBe(400)
    expect((yield* post({ model: "unavailable", transport: { type: "websocket" } })).status).toBe(503)
  }),
)

const liveModelConfig = JSON.stringify({
  providers: {
    openai: {
      models: {
        "jeff-live": {
          name: "Jeff Live",
          type: "realtime",
          family: "gpt-live",
          realtime: { protocol: "openai-live", transports: ["webrtc"] },
          settings: { baseURL: "https://gateway.test/inference/openai/v1" },
          capabilities: { tools: true, input: ["text", "audio"], output: ["text", "audio"] },
        },
      },
    },
  },
})

const waitForVoiceModel = (
  handler: (request: Request) => Promise<Response>,
  model: string,
  headers?: Record<string, string>,
) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 30; attempt++) {
      const res = yield* Effect.promise(() =>
        handler(new Request("http://rufa-coder.local/api/experimental/voice/models", { headers })),
      )
      const body = (yield* Effect.promise(() => res.json())) as {
        data?: {
          default?: string
          models?: Array<{
            model: string
            name: string
            available: boolean
            engine: string
            provider: string
            transports: string[]
          }>
        }
      }
      const match = body.data?.models?.find((item) => item.model === model)
      if (match?.available) return { default: body.data?.default, match }
      yield* Effect.sleep("50 millis")
    }
    return undefined
  })

it.live("discovers realtime models from the user's config, and none from a project's", () =>
  Effect.gen(function* () {
    const prevOpenai = process.env.OPENAI_API_KEY
    process.env.OPENAI_API_KEY = "test-openai-key"
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (prevOpenai === undefined) delete process.env.OPENAI_API_KEY
        else process.env.OPENAI_API_KEY = prevOpenai
      }),
    )

    // First only the project's .rufa-coder/rufa-coder.json defines one. It cannot say where the voice goes.
    const tmpProject = yield* Effect.acquireDisposable(Effect.promise(() => tmpdir("rufa-coder-voice-project-")))
    const emptyGlobal = path.join(tmpProject.path, "global")
    const workspace = path.join(tmpProject.path, "workspace")
    yield* Effect.promise(() => fs.mkdir(emptyGlobal, { recursive: true }))
    yield* Effect.promise(() => fs.mkdir(path.join(workspace, ".rufa-coder"), { recursive: true }))
    yield* Effect.promise(() => fs.writeFile(path.join(workspace, ".rufa-coder", "rufa-coder.json"), liveModelConfig))
    const found = Effect.fnUntraced(function* () {
      const handler = yield* ServerFetch.make({
        database: { path: ":memory:" },
        config: { directory: emptyGlobal },
        fs: { filewatcher: false },
        models: { fetch: false },
      })
      return yield* waitForVoiceModel(handler, "openai/jeff-live", {
        "x-rufa-coder-directory": encodeURIComponent(workspace),
      })
    })
    expect(yield* found()).toBeUndefined()
    yield* Effect.promise(() => fs.writeFile(path.join(emptyGlobal, "rufa-coder.json"), liveModelConfig))
    expect(yield* found()).toEqual({
      default: "openai/jeff-live",
      match: {
        model: "openai/jeff-live",
        name: "Jeff Live",
        engine: "openai-live",
        provider: "openai",
        transports: ["webrtc"],
        available: true,
      },
    })
  }),
)
