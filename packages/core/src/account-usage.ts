export * as AccountUsage from "./account-usage.js"

import { AccountUsage } from "@rufa-coder/schema/account-usage"
import type { Entry } from "@rufa-coder/schema/config"
import { makeGlobalNode } from "@rufa-coder/util/effect/app-node"
import { httpClient } from "@rufa-coder/util/effect/app-node-platform"
import { Rufa } from "@rufa-coder/util/rufa"
import { Clock, Context, Effect, Equal, Layer, Schema, Semaphore } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { App } from "./app.js"
import { Bus } from "./bus.js"
import { Credential } from "./credential.js"
import { Integration } from "./integration.js"

export type Info = AccountUsage.Info
export type Window = AccountUsage.Window
export const Event = AccountUsage.Event

/** The least time between two questions to Rufa. */
const interval = 60_000

export interface Interface {
  /** What is known about the account in use. Asks Rufa when the last question is more than a minute ago. */
  readonly get: () => Effect.Effect<Info | undefined>
  /** Takes over what an answer of the model says about the account whose key the request carried. */
  readonly observe: (key: string, headers: Headers) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@rufa-coder/AccountUsage") {}

const Period = Schema.Struct({
  percent_used: Schema.Finite,
  resets_at: Schema.optional(Schema.NullOr(Schema.String)),
})
const Answer = Schema.Struct({
  coding: Schema.Struct({
    usage: Schema.Struct({
      five_hour: Schema.optional(Schema.NullOr(Period)),
      weekly: Schema.optional(Schema.NullOr(Period)),
    }),
  }),
})

function window(percent: number, reset: string | null | undefined): Window | undefined {
  if (!Number.isFinite(percent) || percent < 0) return undefined
  const resetsAt = reset ? Date.parse(reset) : NaN
  return {
    percent: Math.min(100, Math.round(percent)),
    ...(Number.isFinite(resetsAt) && resetsAt > 0 ? { resetsAt } : {}),
  }
}

/** The usage in the headers of an answer; undefined when it has none, such as a refusal by the model's own server. */
export function fromHeaders(headers: Headers): Info | undefined {
  const read = (name: string) => {
    const percent = headers.get(`x-rufa-usage-${name}-percent`)?.trim()
    return percent ? window(Number(percent), headers.get(`x-rufa-usage-${name}-reset`)) : undefined
  }
  const fiveHour = read("5h")
  const weekly = read("weekly")
  return fiveHour || weekly ? { ...(fiveHour ? { fiveHour } : {}), ...(weekly ? { weekly } : {}) } : undefined
}

/** Whether the settings leave the `rufa` provider at Rufa's own address. */
export function applies(entries: readonly Entry[], environment = Rufa.fromEnvironment()) {
  if (environment.invalidBaseURL) return false
  if (environment.baseURL !== undefined) return Rufa.isDefaultEndpoint(environment.baseURL)
  const configured = entries.flatMap((entry) => {
    const url = entry.type === "document" ? entry.info.providers?.[Rufa.providerID]?.settings?.baseURL : undefined
    return typeof url === "string" ? [url] : []
  })
  return configured.every(Rufa.isDefaultEndpoint)
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
    const credentials = yield* Credential.Service
    const bus = yield* Bus.Service
    const app = yield* App.Service
    const lock = yield* Semaphore.make(1)
    const state: { key?: string; info?: Info; asked: number } = { asked: 0 }

    const active = Effect.fnUntraced(function* () {
      // The selected credential is the last one.
      const saved = (yield* credentials.list(Integration.ID.make(Rufa.providerID))).at(-1)?.value
      // A key for another server is not shown to Rufa either.
      const own = saved !== undefined && Rufa.mayReceive(saved, Rufa.defaultBaseURL)
      const key = !own ? undefined : saved.type === "key" ? saved.key : saved.type === "oauth" ? saved.access : undefined
      return key || Rufa.fromEnvironment().apiKey
    })
    const change = Effect.fnUntraced(function* (key: string | undefined, info: Info | undefined) {
      const changed = !Equal.equals(state.info, info)
      state.key = key
      state.info = info
      if (changed) yield* bus.publish(Event.Updated, { usage: info ?? null }, { global: true })
    })
    const ask = (key: string) =>
      http
        .execute(
          HttpClientRequest.get(`${Rufa.defaultBaseURL}/usage`).pipe(
            HttpClientRequest.acceptJson,
            HttpClientRequest.setHeader("User-Agent", App.useragent(app)),
            HttpClientRequest.bearerToken(key),
          ),
        )
        .pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(Answer)),
          Effect.map(({ coding }): Info | undefined => {
            const read = (period: typeof Period.Type | null | undefined) =>
              period ? window(period.percent_used, period.resets_at) : undefined
            const fiveHour = read(coding.usage.five_hour)
            const weekly = read(coding.usage.weekly)
            return fiveHour || weekly ? { ...(fiveHour ? { fiveHour } : {}), ...(weekly ? { weekly } : {}) } : undefined
          }),
          Effect.timeout("10 seconds"),
          // The line is a help and no more: without an answer the last value stays.
          Effect.catch(() => Effect.logInfo("no usage from Rufa").pipe(Effect.as(state.info))),
        )

    return Service.of({
      get: () =>
        lock.withPermit(
          Effect.gen(function* () {
            const key = yield* active()
            // The numbers of another account must not stay.
            if (key !== state.key) {
              state.asked = 0
              yield* change(key, undefined)
            }
            if (key === undefined) return undefined
            const now = yield* Clock.currentTimeMillis
            if (now - state.asked >= interval) {
              state.asked = now
              const info = yield* ask(key)
              if (state.key === key) yield* change(key, info)
            }
            return state.info
          }),
        ),
      observe: Effect.fnUntraced(function* (key, headers) {
        const info = fromHeaders(headers)
        if (!info) return
        if (key !== state.key) state.asked = 0
        yield* change(key, info)
      }),
    })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [httpClient, Credential.node, Bus.node, App.node],
})
