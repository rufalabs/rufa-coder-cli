import { createHash, randomBytes } from "node:crypto"
import { mock, type MockOptions } from "./mock"

/** The `coding` part of both answers, with the fields and types that Rufa sends. */
export const coding = (changes: Record<string, unknown> = {}) => ({
  enabled: true,
  model: "rufa-dev",
  aliases: ["rufa-dev"],
  plan: "pro_trial",
  plan_name: "Pro (14-day free trial)",
  status: "trialing",
  paid: false,
  card_required: false,
  trial: {
    days_total: 14,
    days_remaining: 11,
    started_at: "2026-12-28T10:00:00+00:00",
    ends_at: "2027-01-11T10:00:00+00:00",
    starts_on_first_use: false,
  },
  renewal_url: "https://rufalabs.ai/app/billing",
  upgrade_url: "https://rufalabs.ai/app/billing",
  limits: { five_hour_tokens: 2_000_000, weekly_tokens: 20_000_000, concurrent_streams: 4, priority: "high" },
  unit: "weighted_tokens",
  usage: {
    five_hour: {
      percent_used: 34,
      resets_at: new Date(Date.now() + 90 * 60_000).toISOString(),
      warning: null,
      used: 680_000,
      limit: 2_000_000,
      remaining: 1_320_000,
      percent: 34,
    },
    weekly: {
      percent_used: 12,
      resets_at: null,
      warning: null,
      used: 2_400_000,
      limit: 20_000_000,
      remaining: 17_600_000,
      percent: 12,
    },
    warning: null,
    top: { five_hour: [{ kind: "api_key", name: "Another key", percent: 100 }], weekly: [] },
    active_streams: 0,
    concurrent_limit: 4,
  },
  ...changes,
})

/**
 * Stands in for the Rufa website's sign-in, strict about its published contract: the browser page, the one-time
 * exchange, the account, its usage and the sign-out. `revoke: false` is a website that refuses to revoke this key.
 */
export async function arena(
  options: {
    revoke?: boolean
    email?: string
    usageHeaders?: Record<string, string>
    /** Web search: what GET says (default: there is search), and what POST answers. Without it the website has none. */
    search?: { about?: number | "false"; status?: number; results?: readonly object[] }
    call?: MockOptions["call"]
  } = {},
) {
  const search = options.search && { ...options.search }
  const chat = mock(options.call ? { call: options.call } : {})
  const upstream = chat.url.replace(/\/v1$/, "")
  const codes = new Map<string, { challenge: string; redirect: string; key?: string }>()
  const keys = new Set<string>()
  const problems: string[] = []
  const calls: { path: string; method: string; authorization: string | null; body?: unknown }[] = []
  const failure = (status: number, code: string, message: string) =>
    Response.json({ error: { message, type: "error", code, request_id: "req_test" }, detail: message }, { status })
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url)
      const authorization = request.headers.get("authorization")
      const call = { path: url.pathname, method: request.method, authorization, body: undefined as unknown }
      calls.push(call)
      if (url.pathname === "/app/cli/connect") {
        const value = (name: string) => url.searchParams.get(name) ?? ""
        const port = Number(
          value("redirect_uri").match(/^http:\/\/127\.0\.0\.1:([0-9]{4,5})\/rufa-cli\/callback$/)?.[1],
        )
        if (!(port >= 1024 && port <= 65535)) problems.push(`redirect_uri ${value("redirect_uri")}`)
        if (!/^[A-Za-z0-9_-]{22,128}$/.test(value("state"))) problems.push("state")
        if (!/^[A-Za-z0-9_-]{43}$/.test(value("code_challenge"))) problems.push("code_challenge")
        if (value("code_challenge_method") !== "S256") problems.push("code_challenge_method")
        if (!["mac", "windows", "linux"].includes(value("os"))) problems.push("os")
        if (value("name").length > 80) problems.push("name")
        const code = randomBytes(32).toString("base64url")
        codes.set(code, { challenge: value("code_challenge"), redirect: value("redirect_uri") })
        const back = new URL(value("redirect_uri"))
        back.search = new URLSearchParams({ code, state: value("state") }).toString()
        return Response.redirect(back.toString(), 302)
      }
      if (url.pathname === "/v1/cli/token") {
        const body: any = await request.json()
        const entry = codes.get(body.code)
        if (entry?.key) {
          problems.push("a code was used twice")
          keys.delete(entry.key)
        }
        const challenge = createHash("sha256").update(String(body.code_verifier)).digest("base64url")
        if (!entry || entry.key || entry.redirect !== body.redirect_uri || entry.challenge !== challenge)
          return failure(400, "invalid_grant", "Invalid code")
        entry.key = `rufa-${randomBytes(12).toString("hex")}`
        keys.add(entry.key)
        return Response.json({
          api_key: entry.key,
          key_id: 7,
          key_name: "Rufa CLI · test",
          key_masked: "rufa-…test",
          email: options.email ?? "person@example.com",
          name: "Test Person",
          base_url: `${url.origin}/v1`,
          default_model: "rufa-dev",
          models: ["rufa-dev"],
          coding: { plan: "Pro" },
        })
      }
      if (url.pathname === "/v1/cli/revoke" && options.revoke === false)
        return failure(403, "not_cli_key", "This key was not created by a CLI sign-in")
      const key = authorization?.replace(/^Bearer /, "") ?? ""
      if (!keys.has(key)) return failure(401, "invalid_api_key", `Incorrect API key provided: ${key}`)
      if (url.pathname === "/v1/cli/revoke") {
        if (request.method !== "POST" || (await request.text()) !== "") problems.push("revoke")
        keys.delete(key)
        return Response.json(
          { revoked: true, key_id: "7", key_masked: "rufa-…test" },
          { headers: { "cache-control": "no-store" } },
        )
      }
      const email = options.email ?? "person@example.com"
      if (url.pathname === "/v1/cli/whoami")
        return Response.json({
          object: "cli_identity",
          email,
          name: "Test Person",
          key: { id: "key_01test", name: "Rufa CLI · test", masked: "rufa_sk_••••test", permissions: ["all"] },
          base_url: `${url.origin}/v1`,
          default_model: "rufa-dev",
          models: ["rufa-dev"],
          coding: coding(),
        })
      if (url.pathname === "/v1/search") {
        if (!search) return failure(404, "not_found", "Unknown endpoint")
        if (request.method === "GET") {
          if (typeof search.about === "number") return failure(search.about, "search_not_available", "Web search is not available.")
          return Response.json({ available: search.about !== "false", service: "outside search services" })
        }
        call.body = await request.json()
        if (search.status) return failure(search.status, "search_unavailable", "Web search is not available right now.")
        return Response.json({ results: search.results ?? [{ url: "https://bun.example/blog", title: "Bun 9" }] })
      }
      if (url.pathname === "/v1/usage")
        return Response.json({
          object: "usage_summary",
          account: { email, name: "Test Person" },
          coding: coding(),
        })
      const answer = await fetch(upstream + url.pathname, {
        method: request.method,
        headers: request.headers,
        ...(request.method === "POST" ? { body: await request.text() } : {}),
      })
      if (!url.pathname.endsWith("/chat/completions")) return answer
      const headers = new Headers(answer.headers)
      headers.delete("content-encoding")
      headers.delete("content-length")
      for (const [name, value] of Object.entries(options.usageHeaders ?? {})) headers.set(name, value)
      return new Response(answer.body, { status: answer.status, headers })
    },
  })
  return {
    url: `http://127.0.0.1:${server.port}`,
    keys,
    problems,
    calls,
    chat,
    search: search ?? {},
    [Symbol.asyncDispose]: async () => {
      await server.stop(true)
      await chat[Symbol.asyncDispose]()
    },
  }
}
