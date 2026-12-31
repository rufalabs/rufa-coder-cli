import { define, type Context } from "@rufa-coder/plugin/effect/plugin"
import type { Entry } from "@rufa-coder/schema/config"
import { Global } from "@rufa-coder/util/global"
import { Rufa } from "@rufa-coder/util/rufa"
import { RufaFirst } from "@rufa-coder/util/rufa-first"
import { Deferred, Effect, Option, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { readFileSync, writeFileSync } from "node:fs"
import { AccountUsage } from "../../account-usage.js"
import { App } from "../../app.js"
import { Config } from "../../config.js"
import type { Credential } from "../../credential.js"
import { Integration } from "../../integration.js"
import { Model } from "../../model.js"
import type { PluginInternal } from "../internal.js"
import { activeCredential } from "./credential-settings.js"
import { rufaLogin } from "./rufa-login.js"

const Account = Schema.Struct({
  coding: Schema.Struct({
    limits: Schema.optional(Schema.NullOr(Schema.Struct({ max_context_tokens: Schema.optional(Schema.NullOr(Schema.Int)) }))),
  }),
})
const List = Schema.Struct({ data: Schema.Array(Schema.Unknown) })
const decodeServed = Schema.decodeUnknownOption(
  Schema.Struct({ id: Schema.NonEmptyString, max_model_len: Schema.optional(Schema.NullOr(Schema.Int)) }),
)
const decodeBody = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))
type Served = ReadonlyMap<string, { readonly contextWindow: number | undefined }>

// Every Location starts this plugin; the endpoint is asked once per server process and key.
const discovered = new Map<string, Served>()

/**
 * The built-in `rufa` provider: Rufa Dev behind any OpenAI-compatible endpoint, and the default model.
 *
 * Registered with the other provider plugins, so `providers.rufa` in config still overlays it. The environment has the
 * last word through `RufaEnvironmentPlugin`, which runs after config.
 */
export const RufaPlugin = define({
  id: "rufa.provider",
  effect: Effect.fn(function* (ctx) {
    const client = yield* HttpClient.HttpClient
    const http = HttpClient.filterStatusOk(client)
    const configService = yield* Config.Service
    const environment = Rufa.fromEnvironment()
    const baseURL = environment.baseURL ?? (environment.invalidBaseURL ? Rufa.invalidURL : Rufa.defaultBaseURL)
    const loaded: { served: Served } = { served: new Map() }

    yield* ctx.integration.transform((integrations) => {
      integrations.update(Rufa.providerID, (integration) => (integration.name = Rufa.providerName))
      integrations.method.update(rufaLogin(client, App.useragent(ctx.app)))
      integrations.method.update({
        integrationID: Rufa.providerID,
        method: { type: "key", label: "Rufa API key" },
        // The key stays with the server it was entered for.
        metadata: Config.Service.pipe(
          Effect.flatMap((config) => config.entries()),
          Effect.map((entries) => ({ [Rufa.addressField]: Rufa.address(currentURL(entries, environment)) })),
          Effect.provideService(Config.Service, configService),
        ),
      })
      integrations.method.update({
        integrationID: Rufa.providerID,
        method: { type: "env", names: [Rufa.variables.apiKey] },
      })
    })

    yield* ctx.provider.transform((providers) => {
      providers.update(Rufa.providerID, (provider) => {
        provider.name = Rufa.providerName
        // Listed without a key too: a server someone runs themselves often needs none.
        provider.activation = "enabled"
        provider.package = "@rufa-coder/ai/providers/openai-compatible"
        provider.settings = {
          baseURL,
          provider: Rufa.providerID,
          headerTimeout: Rufa.silence.headers,
          chunkTimeout: Rufa.silence.chunk,
        }
      })
      const names = new Map<string, string>([
        ...Rufa.models.map((model) => [model.id, model.name] as const),
        ...[...loaded.served.keys(), ...(environment.model ? [environment.model] : [])]
          .filter((id) => !Rufa.models.some((model) => model.id === id))
          .map((id) => [id, id] as const),
      ])
      for (const [id, name] of names) {
        providers.models.update(Rufa.providerID, id, (model) => {
          model.modelID = Model.ID.make(id)
          model.name = name
          model.family = Model.Family.make("rufa")
          model.capabilities = { tools: true, input: ["text", "image"], output: ["text"] }
          // `max_tokens` is understood by every vLLM release; the gateway drops request fields it does not know.
          model.compatibility = { maxTokensField: "max_tokens", reasoningField: "reasoning_content" }
          model.limit = Rufa.limits(loaded.served.get(id)?.contextWindow)
          model.variants = Rufa.efforts.map((effort) => ({
            id: Model.VariantID.make(effort),
            settings: { reasoningEffort: effort },
          }))
        })
      }
    })

    // Config's `model` is applied by a later plugin and replaces this.
    yield* ctx.model.transform((models) => models.default.set(Rufa.providerID, Rufa.defaultModel))

    // Answer with what to do before any prompt leaves the machine: the default endpoint refuses requests without a key,
    // and an invalid URL has no host to ask.
    yield* ctx.session.hook(
      "http.request",
      (event) =>
        Effect.gen(function* () {
          yield* withoutLogin(ctx, event, environment.apiKey)
          yield* knownEffort(event)
          const invalid = new URL(event.request.url).host === new URL(Rufa.invalidURL).host
          const keyless = Rufa.isDefaultEndpoint(event.request.url) && !event.request.headers.get("authorization")
          if (!invalid && !keyless) return
          event.response = Response.json(
            {
              error: {
                message: invalid
                  ? `${Rufa.variables.baseURL} is not an http(s) URL. Run \`rufa doctor\`.`
                  : `Rufa Dev needs an API key. ${Rufa.setup}`,
              },
            },
            { status: 400 },
          )
        }),
      { providerID: Rufa.providerID },
    )

    const usage = yield* AccountUsage.Service
    yield* ctx.session.hook(
      "http.response",
      (event) => {
        // Only Rufa's own address speaks for the account.
        if (!Rufa.isDefaultEndpoint(event.request.url)) return Effect.void
        const key = event.request.headers.get("authorization")?.replace(/^Bearer /i, "")
        return key ? usage.observe(key, event.response.headers) : Effect.void
      },
      { providerID: Rufa.providerID },
    )

    if (environment.invalidBaseURL) return
    // A gateway set in config replaces the default endpoint, which must then get neither a request nor that gateway's key.
    if (environment.baseURL === undefined && configuresEndpoint(yield* (yield* Config.Service).entries())) return
    const ready = yield* Deferred.make<void>()
    yield* Effect.gen(function* () {
      yield* takeOverKey(ctx, baseURL, environment.apiKey)
      const active = yield* activeCredential(ctx, Rufa.providerID)
      const apiKey = savedKey(active.credential, baseURL) ?? environment.apiKey
      if (apiKey === undefined && Rufa.isDefaultEndpoint(baseURL)) return
      const key = JSON.stringify([baseURL, apiKey])
      const served = discovered.get(key) ?? (yield* fetchServed(http, baseURL, apiKey, ctx.app))
      discovered.set(key, served)
      loaded.served = served
      yield* ctx.provider.reload()
    }).pipe(
      // The preset limits stand, and the first request reports what is wrong with the endpoint.
      Effect.catch(() => Effect.logWarning("failed to list Rufa models", { baseURL: Rufa.displayURL(baseURL) })),
      Effect.ensuring(Deferred.succeed(ready, undefined)),
      Effect.forkScoped({ startImmediately: true }),
    )
    // Usually answers in milliseconds, so the first prompt already knows the server's context window.
    yield* Deferred.await(ready).pipe(Effect.timeoutOption("1500 millis"))
  }),
} satisfies PluginInternal.InternalPlugin)

/** `RUFA_API_BASE_URL` and `RUFA_MODEL` override config, as a variable set for one command is expected to. */
export const RufaEnvironmentPlugin = define({
  id: "rufa.provider.environment",
  effect: Effect.fn(function* (ctx) {
    const environment = Rufa.fromEnvironment()
    const baseURL = environment.baseURL
    const model = environment.model
    if (baseURL !== undefined)
      yield* ctx.provider.transform((providers) =>
        providers.update(Rufa.providerID, (provider) => {
          provider.settings = { ...provider.settings, baseURL }
        }),
      )
    if (model !== undefined) yield* ctx.model.transform((models) => models.default.set(Rufa.providerID, model))
  }),
} satisfies PluginInternal.InternalPlugin)

/**
 * Once: the API key that the first Rufa Coder kept in a file becomes a saved login, so that `rufa logout` removes it like
 * any other. Only for Rufa's own address, and never again after that, also not when the user signed out.
 */
const takeOverKey = Effect.fnUntraced(function* (ctx: Context, baseURL: string, apiKey: string | undefined) {
  const record = RufaFirst.record(Global.Path.data)
  if (!Rufa.isDefaultEndpoint(baseURL) || apiKey !== undefined) return
  const done = yield* Effect.sync(() => {
    try {
      return RufaFirst.keyIsDone(readFileSync(record, "utf8"))
    } catch {
      return true // nothing was taken over from a first Rufa Coder
    }
  })
  if (done) return
  const key = RufaFirst.key()
  // Written first: if saving fails, the user signs in, and an old key never comes back by itself.
  yield* Effect.sync(() => writeFileSync(record, JSON.stringify({ settings: true, key: true }) + "\n", { mode: 0o600 }))
  if (key === undefined || (yield* ctx.integration.connection.active(Rufa.providerID)) !== undefined) return
  yield* ctx.integration.connect.key({
    integrationID: Integration.ID.make(Rufa.providerID),
    key,
    label: "Key of the earlier Rufa Coder",
  })
})

/** The saved login's key, when this address may have it (see `Rufa.mayReceive`). */
export function savedKey(credential: Credential.Value | undefined, url: string) {
  if (credential === undefined || credential.type === "external" || !Rufa.mayReceive(credential, url)) return undefined
  return secret(credential)
}

const secret = (credential: Credential.OAuth | Credential.Key) =>
  (credential.type === "key" ? credential.key : credential.access) || undefined

/** The server the user's settings name right now: the environment first, then the settings, then Rufa. */
const currentURL = (entries: readonly Entry[], environment = Rufa.fromEnvironment()) =>
  environment.baseURL ??
  entries.reduce<string>((url, entry) => {
    const configured = entry.type === "document" ? entry.info.providers?.[Rufa.providerID]?.settings?.baseURL : undefined
    return typeof configured === "string" ? configured : url
  }, Rufa.defaultBaseURL)

/** Takes the saved key out of a request to a server it is not for. */
const withoutLogin = Effect.fnUntraced(function* (
  ctx: Context,
  event: { request: Request },
  apiKey: string | undefined,
) {
  const { credential } = yield* activeCredential(ctx, Rufa.providerID)
  if (credential === undefined || credential.type === "external") return
  const saved = secret(credential)
  // The same text in RUFA_API_KEY is the user's own choice for this server.
  if (saved === undefined || saved === apiKey || Rufa.mayReceive(credential, event.request.url)) return
  const headers = new Headers(event.request.headers)
  for (const [name, value] of event.request.headers) if (value.includes(saved)) headers.delete(name)
  if (apiKey && !headers.has("authorization")) headers.set("authorization", `Bearer ${apiKey}`)
  event.request = new Request(event.request, { headers })
})

/**
 * The server refuses every effort but `low` and `high`, and with it the whole request. Rufa Coder offers only these two,
 * but a settings file can name any other, such as `medium`. It is left out then, as when no effort is chosen.
 */
const knownEffort = Effect.fnUntraced(function* (event: { request: Request }) {
  const text = yield* Effect.promise(() => event.request.clone().text())
  if (!text.includes('"reasoning_effort"')) return
  const body = Option.getOrUndefined(decodeBody(text))
  if (!body || !("reasoning_effort" in body)) return
  const effort = body.reasoning_effort
  if (Rufa.efforts.some((known) => known === effort)) return
  yield* Effect.logWarning("left out an effort that Rufa Dev does not know", { effort })
  const { reasoning_effort: _, ...rest } = body
  event.request = new Request(event.request, { body: JSON.stringify(rest) })
})

function configuresEndpoint(entries: readonly Entry[]) {
  return entries.some(
    (entry) => entry.type === "document" && entry.info.providers?.[Rufa.providerID]?.settings?.baseURL !== undefined,
  )
}

/** The models an endpoint serves, each with its context window. Rufa's own address gives the window with the account. */
const fetchServed = Effect.fnUntraced(function* (
  http: HttpClient.HttpClient,
  baseURL: string,
  apiKey: string | undefined,
  app: App.Info,
) {
  if (!Rufa.isDefaultEndpoint(baseURL)) return yield* fetchModels(http, baseURL, apiKey, app)
  const [served, contextWindow] = yield* Effect.all(
    [fetchModels(http, baseURL, apiKey, app), fetchContext(http, baseURL, apiKey, app)],
    { concurrency: "unbounded" },
  )
  return new Map([...served].map(([id, item]) => [id, { contextWindow: item.contextWindow ?? contextWindow }])) as Served
})

function fetchContext(http: HttpClient.HttpClient, baseURL: string, apiKey: string | undefined, app: App.Info) {
  return http
    .execute(
      HttpClientRequest.get(`${baseURL}/usage`).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.setHeader("User-Agent", App.useragent(app)),
        (request) => (apiKey ? HttpClientRequest.bearerToken(request, apiKey) : request),
      ),
    )
    .pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Account)),
      Effect.map((answer) => {
        const tokens = answer.coding.limits?.max_context_tokens
        return tokens && tokens > 0 ? tokens : undefined
      }),
      Effect.timeout("10 seconds"),
      // The default stands. A wrong key is reported by the first request.
      Effect.orElseSucceed(() => undefined),
    )
}

function fetchModels(http: HttpClient.HttpClient, baseURL: string, apiKey: string | undefined, app: App.Info) {
  return http
    .execute(
      HttpClientRequest.get(`${baseURL}/models`).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.setHeader("User-Agent", App.useragent(app)),
        (request) => (apiKey ? HttpClientRequest.bearerToken(request, apiKey) : request),
      ),
    )
    .pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(List)),
      Effect.map(
        (list): Served =>
          new Map(
            list.data
              .flatMap((item) => Option.toArray(decodeServed(item)))
              .filter((item) => !Rufa.isDefaultEndpoint(baseURL) || Rufa.isCodingModel(item.id))
              .map((item) => [item.id, { contextWindow: item.max_model_len ?? undefined }]),
          ),
      ),
      Effect.timeout("10 seconds"),
    )
}
