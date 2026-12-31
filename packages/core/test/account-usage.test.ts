import { afterEach, beforeEach, expect } from "bun:test"
import { AccountUsage } from "@rufa-coder/core/account-usage"
import { Bus } from "@rufa-coder/core/bus"
import { Credential } from "@rufa-coder/core/credential"
import { Database } from "@rufa-coder/core/database/database"
import { Integration } from "@rufa-coder/core/integration"
import { httpClient } from "@rufa-coder/util/effect/app-node-platform"
import { LayerNode } from "@rufa-coder/util/effect/layer-node"
import { Rufa } from "@rufa-coder/util/rufa"
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { TestClock } from "effect/testing"
import { testEffect } from "./lib/effect"

const environment = { ...process.env }
beforeEach(() => {
  for (const name of Object.values(Rufa.variables)) delete process.env[name]
})
afterEach(() => {
  for (const name of Object.values(Rufa.variables)) {
    delete process.env[name]
    if (environment[name] !== undefined) process.env[name] = environment[name]
  }
})

const rufa = Integration.ID.make("rufa")
const reset = "2026-12-31T14:30:00+00:00"
const body = (five: number, weekly: number) => ({
  object: "usage_summary",
  coding: {
    usage: {
      five_hour: { percent_used: five, resets_at: reset },
      weekly: { percent_used: weekly, resets_at: null },
    },
  },
})
const headers = (values: Record<string, string>) =>
  new Headers(Object.fromEntries(Object.entries(values).map(([name, value]) => [`X-Rufa-Usage-${name}`, value])))

const asked: { url: string; key: string | undefined }[] = []
let reply = () => Response.json(body(34, 12))
beforeEach(() => {
  asked.length = 0
  reply = () => Response.json(body(34, 12))
})
const http = HttpClient.make((request) =>
  Effect.sync(() => {
    asked.push({ url: request.url, key: request.headers.authorization })
    return HttpClientResponse.fromWeb(request, reply())
  }),
)
const it = testEffect(
  LayerNode.compile(LayerNode.group([AccountUsage.node, Credential.node, Bus.node, Database.node]), {
    replacements: [httpClient.replace(Layer.succeed(HttpClient.HttpClient, http))],
  }),
)

const save = Effect.fnUntraced(function* (key: string) {
  const credentials = yield* Credential.Service
  return yield* credentials.create({ integrationID: rufa, value: Credential.Key.make({ type: "key", key }) })
})

it.effect("asks Rufa at most once a minute, and takes newer numbers from answers", () =>
  Effect.gen(function* () {
    const usage = yield* AccountUsage.Service
    yield* TestClock.adjust("1 hour")
    // Without a key nobody is asked.
    expect(yield* usage.get()).toBeUndefined()
    expect(asked).toEqual([])

    yield* save("rufa_sk_one")
    const fiveHour = { percent: 34, resetsAt: Date.parse(reset) }
    expect(yield* usage.get()).toEqual({ fiveHour, weekly: { percent: 12 } })
    expect(yield* usage.get()).toEqual({ fiveHour, weekly: { percent: 12 } })
    expect(asked).toEqual([{ url: "https://rufalabs.ai/v1/usage", key: "Bearer rufa_sk_one" }])

    yield* usage.observe("rufa_sk_one", headers({ "5h-Percent": "35", "5h-Reset": reset, "Weekly-Percent": "12" }))
    expect((yield* usage.get())?.fiveHour?.percent).toBe(35)
    expect(asked).toHaveLength(1)
    // An answer that says nothing about the usage changes nothing.
    yield* usage.observe("rufa_sk_one", new Headers({ "retry-after": "5" }))
    expect((yield* usage.get())?.fiveHour?.percent).toBe(35)

    yield* TestClock.adjust("61 seconds")
    reply = () => Response.json(body(41, 13))
    expect(yield* usage.get()).toMatchObject({ fiveHour: { percent: 41 }, weekly: { percent: 13 } })
    expect(asked).toHaveLength(2)

    // No answer: the last numbers stay.
    yield* TestClock.adjust("61 seconds")
    reply = () => new Response("down", { status: 503 })
    expect((yield* usage.get())?.fiveHour?.percent).toBe(41)
    yield* TestClock.adjust("61 seconds")
    reply = () => Response.json({ coding: null })
    expect((yield* usage.get())?.fiveHour?.percent).toBe(41)
  }),
)

it.effect("never shows one account's numbers for another, or after signing out", () =>
  Effect.gen(function* () {
    const usage = yield* AccountUsage.Service
    yield* TestClock.adjust("1 hour")
    const first = yield* save("rufa_sk_one")
    expect((yield* usage.get())?.fiveHour?.percent).toBe(34)
    const second = yield* save("rufa_sk_two")
    reply = () => new Response("down", { status: 503 })
    expect(yield* usage.get()).toBeUndefined()
    expect(asked.map((item) => item.key)).toEqual(["Bearer rufa_sk_one", "Bearer rufa_sk_two"])

    yield* (yield* Credential.Service).remove(second.id)
    yield* (yield* Credential.Service).remove(first.id)
    expect(yield* usage.get()).toBeUndefined()
    expect(asked).toHaveLength(2)
  }),
)

it.effect("reads only whole numbers from 0 to 100", () =>
  Effect.sync(() => {
    const read = (percent: string) => AccountUsage.fromHeaders(headers({ "5h-Percent": percent }))?.fiveHour
    expect(read("0")).toEqual({ percent: 0 })
    expect(read("120")).toEqual({ percent: 100 })
    for (const wrong of ["", " ", "-1", "many", "NaN"]) expect(read(wrong)).toBeUndefined()
    expect(AccountUsage.fromHeaders(headers({ "5h-Percent": "7", "5h-Reset": "soon" }))).toEqual({
      fiveHour: { percent: 7 },
    })
  }),
)
