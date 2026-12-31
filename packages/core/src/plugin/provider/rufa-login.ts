import type { IntegrationOAuthMethodRegistration } from "@rufa-coder/plugin/effect/integration"
import { Rufa } from "@rufa-coder/util/rufa"
import { Clock, Effect, Option, Schema } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import os from "node:os"
import { Credential } from "../../credential.js"
import { Integration } from "../../integration.js"
import { OauthLoopback } from "../../oauth/loopback.js"

const Text = Schema.optional(Schema.NullOr(Schema.String))
const Token = Schema.Struct({
  api_key: Schema.Trim.check(Schema.isPattern(/^[\x21-\x7e]+$/)),
  key_id: Schema.optional(Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))),
  key_name: Text,
  key_masked: Text,
  email: Text,
  name: Text,
})
const decodeError = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ error: Schema.Struct({ code: Text, message: Text }), detail: Schema.optional(Schema.Unknown) }),
  ),
)
const operatingSystems: Readonly<Record<string, string>> = { darwin: "mac", win32: "windows" }

/**
 * Signing in with a Rufa account: the browser asks the user, and Rufa then issues an API key for this computer. The
 * key has no expiry; it ends when the user signs out here or removes it in the account settings.
 */
export function rufaLogin(http: HttpClient.HttpClient, userAgent: string): IntegrationOAuthMethodRegistration {
  return {
    integrationID: Rufa.providerID,
    method: { id: Rufa.loginMethod, type: "oauth", label: "Sign in with your Rufa account (browser)" },
    label: (credential) => text(credential.metadata?.email) ?? text(credential.metadata?.name),
    // One sign-in per account and computer: the key of the previous one would stay valid, and an account has only 20.
    replaces: (saved, created) =>
      saved.metadata?.email !== undefined && saved.metadata.email === created.metadata?.email,
    revoke: (credential) => (credential.access ? revoke(http, credential.access, userAgent) : Effect.void),
    authorize: () =>
      Effect.gen(function* () {
        const flow = yield* OauthLoopback.codeFlow({
          provider: "Rufa",
          path: "/rufa-cli/callback",
          // Any page can call a local port. Only a callback with the right state may end the sign-in.
          ignoreStateMismatch: true,
          error: callbackError,
        })
        return {
          mode: "auto" as const,
          expiresAt: (yield* Clock.currentTimeMillis) + Rufa.loginWait,
          url: `${Rufa.site}/app/cli/connect?${new URLSearchParams([
            ["redirect_uri", flow.redirect],
            ["state", flow.state],
            ["code_challenge", flow.challenge],
            ["code_challenge_method", "S256"],
            ["os", operatingSystems[process.platform] ?? "linux"],
            ...computerName(),
          ]).toString()}`,
          instructions: "Allow access in your browser. The sign-in then finishes by itself.",
          callback: flow.callback((received) =>
            exchange(http, userAgent, { code: received.code, redirect: flow.redirect, verifier: flow.verifier }),
          ),
          submit: flow.submit,
        }
      }),
  }
}

/** Names the key in the account settings, so that the user can tell their computers apart. The browser shows it first. */
function computerName(): [string, string][] {
  const name = os
    .hostname()
    .replace(/\.(?:local|lan|home|localdomain)$/i, "")
    .replace(/[^A-Za-z0-9 _.-]+/g, "-")
    .slice(0, 60)
  return name ? [["name", name]] : []
}

function callbackError(params: URLSearchParams, state: string) {
  if (params.get("state") !== state) return "Invalid OAuth state"
  if (params.get("error") === "access_denied") {
    const reason = params.get("error_description") ?? ""
    // Only our own texts: anything in an address could have been written by somebody else.
    if (Object.hasOwn(Rufa.loginRefusals, reason))
      return `${Rufa.loginRefusals[reason]} Then run \`${Rufa.loginCommand}\` again.`
    return "The sign-in was cancelled in the browser."
  }
  if (params.has("error")) return "Rufa did not allow the sign-in."
  return params.get("code")?.trim() ? undefined : "Missing authorization code"
}

/** Sent once. Rufa takes a second use of a code for theft and then revokes the key it issued. */
function exchange(
  http: HttpClient.HttpClient,
  userAgent: string,
  input: { readonly code: string; readonly redirect: string; readonly verifier: string },
) {
  return Effect.gen(function* () {
    const request = yield* HttpClientRequest.post(`${Rufa.site}/v1/cli/token`).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.setHeader("User-Agent", userAgent),
      HttpClientRequest.bodyJson({
        code: input.code,
        code_verifier: input.verifier,
        redirect_uri: input.redirect,
      }),
    )
    const response = yield* http.execute(request)
    const body = yield* response.text
    return { status: response.status, body }
  }).pipe(
    Effect.timeout("30 seconds"),
    Effect.mapError(
      () =>
        new Error(
          `Rufa did not answer, so the sign-in is not complete. Run \`${Rufa.loginCommand}\` again. ` +
            `An API key it may have created is listed at ${Rufa.keysURL}.`,
        ),
    ),
    Effect.flatMap(({ status, body }) => {
      if (status < 200 || status >= 300) return Effect.fail(new Error(refusal(status, body, input)))
      return Schema.decodeUnknownEffect(Schema.fromJsonString(Token))(body).pipe(
        Effect.mapError(
          () => new Error("Rufa's answer to the sign-in could not be read. Update Rufa Coder and try again."),
        ),
      )
    }),
    Effect.map((token) =>
      Credential.OAuth.make({
        type: "oauth",
        methodID: Integration.MethodID.make(Rufa.loginMethod),
        access: token.api_key,
        refresh: "",
        expires: 0,
        metadata: Object.fromEntries(
          Object.entries({
            email: token.email,
            name: token.name,
            keyID: token.key_id == null ? undefined : String(token.key_id),
            keyName: token.key_name,
            keyMasked: token.key_masked,
          }).filter((entry) => entry[1] != null && entry[1] !== ""),
        ),
      }),
    ),
  )
}

function refusal(status: number, body: string, input: { readonly code: string; readonly verifier: string }) {
  const error = Option.getOrUndefined(decodeError(body))?.error
  if (error?.code === "too_many_keys")
    return `Your Rufa account has reached its limit of API keys. Remove one at ${Rufa.keysURL}, then sign in again.`
  if (error?.code === "invalid_grant" || (status === 400 && !error?.message))
    return `This sign-in has expired or was used already. Run \`${Rufa.loginCommand}\` again.`
  if (status === 429) return "Too many sign-ins in a short time. Wait a few minutes, then try again."
  const detail = error?.message
    ? Rufa.redact(error.message, [input.code, input.verifier])
        .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
        .slice(0, 300)
    : `HTTP ${status}`
  return `Rufa refused the sign-in: ${detail}`
}

/** Fails unless Rufa confirms that the key no longer works. */
function revoke(http: HttpClient.HttpClient, key: string, userAgent: string) {
  return http
    .execute(
      HttpClientRequest.post(`${Rufa.site}/v1/cli/revoke`).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.setHeader("User-Agent", userAgent),
        HttpClientRequest.bearerToken(key),
      ),
    )
    .pipe(
      Effect.timeout("10 seconds"),
      Effect.flatMap((response) =>
        Rufa.revoked(response.status)
          ? Effect.void
          : Effect.fail(new Error(`Rufa did not confirm the sign-out (HTTP ${response.status})`)),
      ),
    )
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined)
