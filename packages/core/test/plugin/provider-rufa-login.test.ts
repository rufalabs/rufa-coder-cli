import { Credential } from "@rufa-coder/core/credential"
import { Integration } from "@rufa-coder/core/integration"
import { Plugin } from "@rufa-coder/core/plugin"
import { PluginHost } from "@rufa-coder/core/plugin/host"
import { rufaLogin } from "@rufa-coder/core/plugin/provider/rufa-login"
import { expect } from "bun:test"
import { Effect, Schedule } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)
const integrationID = Integration.ID.make("rufa")
const methodID = Integration.MethodID.make("browser")

const issued = (key: string, email = "person@example.com") =>
  Response.json({
    api_key: key,
    key_id: "key_1",
    key_name: "Rufa CLI · test",
    key_masked: "rufa_sk_…1234",
    email,
    name: "Test Person",
    base_url: "https://rufalabs.ai/v1",
    default_model: "rufa-dev",
    models: ["rufa-dev"],
    coding: null,
  })

const fixture = Effect.gen(function* () {
  const requests: Request[] = []
  const replies: Response[] = []
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      requests.push(yield* HttpClientRequest.toWeb(request).pipe(Effect.orDie))
      const response = replies.shift()
      if (!response) throw new Error(`Unexpected request: ${request.url}`)
      return HttpClientResponse.fromWeb(request, response)
    }),
  )
  const integrations = yield* Integration.Service
  const credentials = yield* Credential.Service
  const host = yield* PluginHost.make(yield* Plugin.Service, "test")
  yield* host.integration.transform((editor) => editor.method.update(rufaLogin(http, "rufa-coder/test")))
  const status = (attemptID: Integration.AttemptID) =>
    integrations.oauth.status({ integrationID, attemptID }).pipe(
      Effect.repeat({
        until: (value) => value.status !== "pending",
        schedule: Schedule.spaced("1 millis"),
        times: 500,
      }),
    )
  const connect = Effect.gen(function* () {
    const attempt = yield* integrations.oauth.connect({ integrationID, methodID })
    const url = new URL(attempt.url)
    const callback = (params: Record<string, string>) => {
      const result = new URL(url.searchParams.get("redirect_uri") ?? "")
      result.search = new URLSearchParams({ state: url.searchParams.get("state") ?? "", ...params }).toString()
      return Effect.promise(() =>
        fetch(result).then(async (response) => [response.status, await response.text()] as const),
      )
    }
    return { attempt, url, callback }
  })
  const signIn = (reply: Response) =>
    Effect.gen(function* () {
      const login = yield* connect
      replies.push(reply)
      const page = yield* login.callback({ code: "c".repeat(43) })
      return { page, status: yield* status(login.attempt.attemptID) }
    })
  return { requests, replies, credentials, integrations, connect, status, signIn }
})

it.live("follows the sign-in contract and saves the key with the account's e-mail as its name", () =>
  Effect.gen(function* () {
    const test = yield* fixture
    const login = yield* test.connect
    const query = Object.fromEntries(login.url.searchParams)
    expect(login.url.origin + login.url.pathname).toBe("https://rufalabs.ai/app/cli/connect")
    expect(query.redirect_uri).toMatch(/^http:\/\/127\.0\.0\.1:([0-9]{4,5})\/rufa-cli\/callback$/)
    expect(query.state).toMatch(/^[A-Za-z0-9_-]{22,128}$/)
    expect(query.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(query.code_challenge_method).toBe("S256")
    expect(["mac", "windows", "linux"]).toContain(query.os)
    expect((query.name ?? "").length).toBeLessThanOrEqual(80)

    test.replies.push(issued("rufa_sk_first"))
    const [code, page] = yield* login.callback({ code: "c".repeat(43) })
    expect(code).toBe(200)
    expect(page).not.toContain("rufa_sk_first")
    expect((yield* test.status(login.attempt.attemptID)).status).toBe("complete")

    expect(test.requests.map((request) => [request.method, request.url])).toEqual([
      ["POST", "https://rufalabs.ai/v1/cli/token"],
    ])
    const body = (yield* Effect.promise(() => test.requests[0].json())) as Record<string, string>
    expect(Object.keys(body).sort()).toEqual(["code", "code_verifier", "redirect_uri"])
    expect(body.redirect_uri).toBe(query.redirect_uri)
    expect(body.code_verifier).toMatch(/^[A-Za-z0-9._~-]{43,128}$/)
    const digest = yield* Effect.promise(() =>
      crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.code_verifier)),
    )
    expect(Buffer.from(digest).toString("base64url")).toBe(query.code_challenge)

    const [saved] = yield* test.credentials.list(integrationID)
    expect(saved.label).toBe("person@example.com")
    expect(saved.value).toMatchObject({
      type: "oauth",
      access: "rufa_sk_first",
      refresh: "",
      expires: 0,
      metadata: { email: "person@example.com", keyID: "key_1", keyMasked: "rufa_sk_…1234" },
    })
  }),
)

it.live("a callback with a wrong state is refused and does not end the sign-in", () =>
  Effect.gen(function* () {
    const test = yield* fixture
    const login = yield* test.connect
    expect((yield* login.callback({ state: "x".repeat(43), code: "stolen" }))[0]).toBe(400)
    expect((yield* test.integrations.oauth.status({ integrationID, attemptID: login.attempt.attemptID })).status).toBe(
      "pending",
    )
    expect(test.requests).toHaveLength(0)
    test.replies.push(issued("rufa_sk_right"))
    expect((yield* login.callback({ code: "c".repeat(43) }))[0]).toBe(200)
    expect((yield* test.status(login.attempt.attemptID)).status).toBe("complete")
  }),
)

it.live("cancelling in the browser saves nothing and asks Rufa for nothing", () =>
  Effect.gen(function* () {
    const test = yield* fixture
    const login = yield* test.connect
    yield* login.callback({ error: "access_denied" })
    expect(yield* test.status(login.attempt.attemptID)).toMatchObject({
      status: "failed",
      message: "The sign-in was cancelled in the browser.",
    })
    expect(test.requests).toHaveLength(0)
    expect(yield* test.credentials.list(integrationID)).toHaveLength(0)
  }),
)

for (const [name, reply, expected] of [
  [
    "used code",
    () => Response.json({ error: { code: "invalid_grant", message: "Invalid code" } }, { status: 400 }),
    "expired or was used already",
  ],
  [
    "too many keys",
    () => Response.json({ error: { code: "too_many_keys", message: "Limit" } }, { status: 422 }),
    "https://rufalabs.ai/app/settings/api-keys",
  ],
  ["rate limit", () => new Response("slow down", { status: 429 }), "Wait a few minutes"],
  ["server error", () => new Response("<html>", { status: 503 }), "HTTP 503"],
  ["answer without a key", () => Response.json({ email: "a@example.com" }), "could not be read"],
] as const)
  it.live(`explains a refused exchange and sends the code only once: ${name}`, () =>
    Effect.gen(function* () {
      const test = yield* fixture
      const result = yield* test.signIn(reply())
      expect(result.status.status).toBe("failed")
      expect(result.status.status === "failed" ? result.status.message : "").toContain(expected)
      expect(test.requests).toHaveLength(1)
      expect(yield* test.credentials.list(integrationID)).toHaveLength(0)
    }),
  )

it.live("signing in again replaces the same account's key, and keeps another account", () =>
  Effect.gen(function* () {
    const test = yield* fixture
    yield* test.signIn(issued("rufa_sk_other", "other@example.com"))
    yield* test.signIn(issued("rufa_sk_old"))
    test.requests.length = 0
    const login = yield* test.connect
    test.replies.push(issued("rufa_sk_new"), Response.json({ revoked: true }))
    yield* login.callback({ code: "d".repeat(43) })
    expect((yield* test.status(login.attempt.attemptID)).status).toBe("complete")
    expect(test.requests.map((request) => [request.url, request.headers.get("authorization")])).toEqual([
      ["https://rufalabs.ai/v1/cli/token", null],
      ["https://rufalabs.ai/v1/cli/revoke", "Bearer rufa_sk_old"],
    ])
    const saved = yield* test.credentials.list(integrationID)
    expect(saved.map((item) => (item.value.type === "oauth" ? item.value.access : "")).sort()).toEqual([
      "rufa_sk_new",
      "rufa_sk_other",
    ])
  }),
)

for (const status of [200, 401, 403, 429, 500])
  it.live(`signing out asks Rufa to revoke the key and always removes it here (${status})`, () =>
    Effect.gen(function* () {
      const test = yield* fixture
      yield* test.signIn(issued("rufa_sk_gone"))
      test.replies.push(new Response(null, { status }))
      const [saved] = yield* test.credentials.list(integrationID)
      yield* test.integrations.connection.remove(saved.id)
      expect(test.requests.at(-1)?.url).toBe("https://rufalabs.ai/v1/cli/revoke")
      expect(test.requests.at(-1)?.headers.get("authorization")).toBe("Bearer rufa_sk_gone")
      expect(yield* test.credentials.list(integrationID)).toHaveLength(0)
    }),
  )
