/**
 * Rufa Dev's endpoint settings, shared by the server's built-in `rufa` provider and by `rufa doctor` so the two
 * can never disagree about which endpoint, key and model are in use. No I/O and no logging here.
 */
export const providerID = "rufa"
export const providerName = "Rufa"

/** `RUFA_API_CA_CERT` is a PEM file for endpoints with a private certificate authority. */
export const variables = {
  baseURL: "RUFA_API_BASE_URL",
  apiKey: "RUFA_API_KEY",
  model: "RUFA_MODEL",
  caCert: "RUFA_API_CA_CERT",
} as const

/** `RUFA_CODER_SITE_URL` is for tests against a server on this computer; nothing else is accepted. */
function localSite() {
  const value = typeof process === "undefined" ? undefined : process.env?.RUFA_CODER_SITE_URL?.trim()
  if (!value || !URL.canParse(value)) return undefined
  const url = new URL(value)
  return url.protocol === "http:" && url.hostname === "127.0.0.1" ? url.origin : undefined
}

/** Where people sign in, get a key and read the docs. */
export const site = localSite() ?? "https://rufalabs.ai"

/** Where people see and remove their keys, including the one a sign-in creates. */
export const keysURL = `${site}/app/settings/api-keys`

/** The browser sign-in's method ID; the key it creates may only be sent to `site`. */
export const loginMethod = "browser"
export const loginCommand = "rufa login"
/** How long `rufa login` waits for the browser: time to register, confirm the address and choose a package. */
export const loginWait = 60 * 60_000

/** Why the website could not finish a sign-in (`error_description` of the redirect), in words for the terminal. */
export const loginRefusals: Readonly<Record<string, string>> = {
  package_required: `This account has no Rufa Coder package yet. See the packages: ${site}/pricing`,
  not_open: "Rufa Coder is not open to everyone yet, and this account does not have access. Nothing was changed.",
}

/** Whether an answer to `/v1/cli/revoke` means that the key no longer works. 401: it was revoked before. */
export const revoked = (status: number) => status === 200 || status === 204 || status === 401

/** Used when neither the environment nor config names an endpoint. */
export const defaultBaseURL = `${site}/v1`

export const defaultModel = "rufa-dev"

export const models = [
  { id: "rufa-dev", name: "Rufa Dev" },
  { id: "rufa-dev-v1", name: "Rufa Dev v1" },
  { id: "rufa-dev-v2", name: "Rufa Dev v2" },
] as const

/**
 * What the system prompt tells the model about itself. The names a server gives its models can be anything, so only
 * our own are repeated.
 */
export function identity(id: string) {
  return [
    "# Your Model",
    "- Name: Rufa Coder",
    "- Made by: Rufa Labs",
    `- Provider ID: ${providerID}`,
    ...(models.some((model) => model.id === id) ? [`- Model ID: ${id}`] : []),
    "",
    "When asked which model you are or who made you, answer that you are Rufa Coder by Rufa Labs.",
  ].join("\n")
}

/** The Rufa Dev gateway's limits. The server's own `max_model_len` replaces the context; see `limits`. */
export const limit = { context: 262_144, output: 32_768 } as const

/**
 * How long the server may stay silent, in milliseconds: before it answers, and between two pieces of an answer. It
 * streams its thinking, answers a full queue within a minute, and needs at most 40 s for the first word after that, so a
 * longer silence means that the connection is dead.
 */
export const silence = { headers: 120_000, chunk: 60_000 } as const

/** How the server and its clients tell a person's yes from anything else; see `SessionConfirmation` in core. */
export const confirmation = {
  /** The form that shows the server's question. Only a reply that came from the person's own client counts. */
  form: "rufa.confirmation",
  /** What a client says when it cancels the form because nobody is there, unlike a person who closes the question. */
  noPerson: "no-person",
  /** Set by clients that work without a person, such as `rufa run`. Their prompts are not a person's answer. */
  unattendedHeader: "x-rufa-coder-unattended",
} as const

/** The form that says that a sub-agent goes round in circles. The sub-agent goes on while it is open. */
export const repeatsForm = "rufa.repeats"

/**
 * What Rufa's server takes in one request, earlier messages included. It refuses the whole request otherwise. `bytes` and
 * `total` count base64, which is a third larger than the image, so they hold for either way of counting.
 */
export const images = {
  count: 4,
  bytes: 5 * 1024 * 1024,
  total: 10 * 1024 * 1024,
  pixels: 16_000_000,
  side: 8_192,
  formats: ["image/png", "image/jpeg", "image/webp"] as readonly string[],
} as const

/** The efforts Rufa Dev was trained with; the server treats a request without one as `low`. */
export const efforts = ["low", "high"] as const

/**
 * Stands in for a `RUFA_API_BASE_URL` that is not a URL, so that a typo never sends a prompt to the default endpoint.
 * `.invalid` never resolves (RFC 2606).
 */
export const invalidURL = "http://rufa-api-base-url-not-valid.invalid/v1"

/** What to do without a key; the default endpoint always needs one. */
export const setup = [
  `Sign in with your Rufa account: \`${loginCommand}\``,
  "",
  `Or create an API key at ${keysURL} and set it:`,
  "",
  `  export ${variables.apiKey}=<your key>`,
  "",
  "Then run `rufa doctor` to check the connection.",
].join("\n")

type Environment = Readonly<Record<string, string | undefined>>

const read = (environment: Environment, name: string) => environment[name]?.trim() || undefined

/** What the environment sets. Invalid base URLs are reported rather than dropped, so nothing falls back silently. */
export function fromEnvironment(environment: Environment = process.env) {
  const baseURL = read(environment, variables.baseURL)
  return {
    baseURL: baseURL === undefined ? undefined : normalizeBaseURL(baseURL),
    invalidBaseURL: baseURL !== undefined && normalizeBaseURL(baseURL) === undefined,
    apiKey: read(environment, variables.apiKey),
    model: modelID(read(environment, variables.model)),
    caCert: read(environment, variables.caCert),
  }
}

/** Accepts `https://host`, `https://host/v1/` and a pasted `/v1/chat/completions` URL; undefined when not HTTP(S). */
export function normalizeBaseURL(value: string) {
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
  url.search = ""
  url.hash = ""
  url.pathname = url.pathname.replace(/\/(?:chat\/completions|models)?\/*$/, "").replace(/\/+$/, "") || "/v1"
  return url.toString().replace(/\/+$/, "")
}

/** True for the public Rufa API, which needs a key; a server someone runs themselves may not. */
export function isDefaultEndpoint(value: string) {
  return URL.canParse(value) && new URL(value).origin === site
}

/** What of a saved login the rule below needs; the database row and the server's credential both have it. */
export interface Saved {
  readonly type: string
  readonly metadata?: Readonly<Record<string, unknown>>
}

/** The name in a pasted key's metadata of the address it was entered for. */
export const addressField = "address"

/** The address a key is for: the scheme, host and port, never a path or a query. */
export const address = (url: string) => (URL.canParse(url) ? new URL(url).origin : undefined)

/**
 * Whether a saved login may be sent to this address. A key from Rufa (a browser sign-in, or the one taken over from the
 * first Rufa Coder) goes to Rufa and to nobody else. A pasted key goes only to the server that was set when it was
 * entered. Without a note of that server it counts as one of ours.
 */
export function mayReceive(saved: Saved, url: string) {
  const noted = saved.type === "key" ? saved.metadata?.[addressField] : undefined
  const owner = typeof noted === "string" ? noted : site
  return address(url) !== undefined && address(url) === address(owner)
}

/** The public API also lists models for speech and chat. Only these are for coding, and only these are in the plan. */
export function isCodingModel(id: string) {
  return id === defaultModel || id.startsWith(`${defaultModel}-`)
}

/** `/health` sits beside `/v1`, not below it. */
export function healthURL(baseURL: string) {
  return `${baseURL.replace(/\/v1$/, "")}/health`
}

/** `RUFA_MODEL` takes `rufa-dev-v2` as well as `rufa/rufa-dev-v2`. Other slashes belong to the model's own name. */
export function modelID(value: string | undefined) {
  return value?.replace(/^rufa\//, "") || undefined
}

/** The limits for a server's context window, larger or smaller than the default. A small one keeps room for the prompt. */
export function limits(contextWindow: number | undefined) {
  if (contextWindow === undefined) return { ...limit }
  return { context: contextWindow, output: Math.min(limit.output, Math.floor(contextWindow / 4)) }
}

/** A URL that is safe to print: no user info and no query. */
export function displayURL(value: string) {
  if (!URL.canParse(value)) return "<invalid URL>"
  const url = new URL(value)
  return `${url.protocol}//${url.username || url.password ? "<redacted>@" : ""}${url.host}${url.pathname.replace(/\/+$/, "")}`
}

/** Removes secrets from text that came from outside, such as an error body that echoes the key it refused. */
export function redact(text: string, secrets: readonly (string | undefined)[]) {
  return secrets
    .filter((secret): secret is string => Boolean(secret))
    .reduce((result, secret) => result.replaceAll(secret, "<redacted>"), text)
}

const secrets = new Set<string>([variables.apiKey, "RUFA_CODER_PASSWORD", "RUFA_CODER_SERVER_PASSWORD"])

/** Never handed to a project's settings, whatever they ask for and whether the user trusts them or not. */
export const isSecret = (name: string) => secrets.has(name.trim())

/** Removes the secrets from a child process that otherwise gets this process's environment. */
export const withoutSecrets: Readonly<Record<string, undefined>> = Object.fromEntries(
  [...secrets].map((name) => [name, undefined]),
)

const keyName = /(?:API_?KEY|ACCESS_KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL)/i

/**
 * Removes all keys, also those of other providers, from a program that Rufa Coder starts by itself: the user neither saw
 * that program nor gave it anything. `keep` is for one that needs a key for its own work.
 */
export const withoutKeys = (
  environment: Readonly<Record<string, string | undefined>> = process.env,
  keep: readonly string[] = [],
): Readonly<Record<string, undefined>> => ({
  ...Object.fromEntries(
    Object.keys(environment)
      .filter((name) => keyName.test(name) && !keep.includes(name))
      .map((name) => [name, undefined]),
  ),
  ...withoutSecrets,
})

/**
 * The environment for commands that the model or a terminal runs: without Rufa Coder's own credentials, which a command
 * could print into the conversation.
 */
export function toolEnvironment<A extends string | undefined>(environment: Readonly<Record<string, A>>) {
  return Object.fromEntries(Object.entries(environment).filter(([name]) => !secrets.has(name)))
}

export * as Rufa from "./rufa.js"
