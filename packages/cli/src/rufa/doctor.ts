import { Brand } from "@rufa-coder/util/brand"
import { Rufa } from "@rufa-coder/util/rufa"
import { ProjectSettings } from "@rufa-coder/util/project-settings"
import { ProjectTrust } from "@rufa-coder/util/project-trust"
import { parse, type ParseError } from "jsonc-parser"
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { RufaAccount } from "./account"

/**
 * `rufa doctor` asks the endpoint directly instead of through the background service, so it also works when the
 * service does not. The report never holds the API key, not even its length, and every text that came from the server
 * is redacted before it is stored.
 */
export interface Input {
  readonly environment: Readonly<Record<string, string | undefined>>
  readonly directory: string
  readonly version: string
  readonly paths: { readonly config: string; readonly data: string; readonly state: string; readonly cache: string }
  /** Milliseconds for each request. */
  readonly timeout: number
  /** What `rufa login` saved, the one in use first. */
  readonly logins?: readonly RufaAccount.Login[]
}

type Source = "environment" | "config" | "default"

export interface Probe {
  readonly url: string
  readonly ok: boolean
  readonly status?: number
  readonly latencyMs: number
  readonly detail?: string
}

export interface Report {
  readonly ok: boolean
  readonly version: string
  readonly paths: Input["paths"]
  readonly configFiles: readonly string[]
  readonly endpoint: {
    readonly baseURL?: string
    readonly source?: Source
    readonly apiKey: "set" | "not set"
    readonly apiKeySource?: "login" | "environment" | "config"
    /** The account of the login in use. */
    readonly account?: string
    readonly caCert?: string
  }
  readonly model: { readonly id: string; readonly source: Source; readonly served?: boolean }
  readonly health?: Probe
  readonly models?: Probe & { readonly served: readonly { readonly id: string; readonly context?: number }[] }
  readonly problems: readonly string[]
  readonly hints: readonly string[]
}

export async function inspect(input: Input): Promise<Report> {
  const environment = Rufa.fromEnvironment(input.environment)
  const config = await readConfig(input)
  const configURL = config.baseURL === undefined ? undefined : Rufa.normalizeBaseURL(config.baseURL)
  const invalid =
    environment.invalidBaseURL ||
    (environment.baseURL === undefined && config.baseURL !== undefined && configURL === undefined)
  const baseURL = invalid ? undefined : (environment.baseURL ?? configURL ?? Rufa.defaultBaseURL)
  const saved = input.logins ?? []
  // The same order as in a session.
  const login = baseURL === undefined ? undefined : RufaAccount.keyFor(saved, baseURL, undefined)
  const apiKey = login?.key ?? environment.apiKey ?? config.apiKey
  const apiKeySource = login ? "login" : environment.apiKey ? "environment" : config.apiKey ? "config" : undefined
  const selected = selectModel(environment.model, config.model)
  const base = {
    version: input.version,
    paths: input.paths,
    configFiles: config.files,
    endpoint: {
      ...(baseURL === undefined
        ? {}
        : {
            baseURL: Rufa.displayURL(baseURL),
            source: environment.baseURL
              ? ("environment" as const)
              : configURL
                ? ("config" as const)
                : ("default" as const),
          }),
      apiKey: apiKey === undefined ? ("not set" as const) : ("set" as const),
      ...(apiKeySource === undefined ? {} : { apiKeySource: apiKeySource as "login" | "environment" | "config" }),
      ...(login?.label === undefined ? {} : { account: login.label }),
      ...(environment.caCert === undefined ? {} : { caCert: environment.caCert }),
    },
  }
  const fail = (problem: string, hints: readonly string[]): Report => ({
    ...base,
    ok: false,
    model: selected,
    problems: [...config.problems, problem],
    hints,
  })

  if (environment.invalidBaseURL)
    return fail(`${Rufa.variables.baseURL} is not an http(s) URL.`, [
      `Unset it to use ${Rufa.defaultBaseURL}, or use an OpenAI-compatible URL: ` +
        `export ${Rufa.variables.baseURL}=${Rufa.defaultBaseURL}`,
    ])
  if (baseURL === undefined)
    return fail("The rufa provider's baseURL in the config is not an http(s) URL.", [
      `Correct providers.rufa.settings.baseURL, or set ${Rufa.variables.baseURL}.`,
    ])

  const ca = environment.caCert === undefined ? undefined : await readFile(environment.caCert, "utf8").catch(() => "")
  if (ca === "")
    return fail(`Cannot read the certificate file in ${Rufa.variables.caCert}: ${environment.caCert}`, [
      "Point it at the PEM file of the server's certificate authority.",
    ])

  const request = (url: string, authorized: boolean) => probe({ url, ca, apiKey, authorized, timeout: input.timeout })
  const [health, list] = await Promise.all([
    // Without the key: servers answer /health to anyone, and some log unexpected headers. The public API has none.
    Rufa.isDefaultEndpoint(baseURL) ? undefined : request(Rufa.healthURL(baseURL), false),
    request(`${baseURL}/models`, true),
  ])
  const served = readServed(list.body)
  const listed = list.probe.ok && served !== undefined
  const current = listed ? served.find((item) => item.id === selected.id) : undefined
  const problems = [...config.problems]
  const hints: string[] = []
  if (!list.probe.ok) {
    const refused = list.probe.status === 401 && apiKey === undefined
    problems.push(
      refused
        ? "No login and no API key. The server answers, but needs one."
        : `${list.probe.url} failed: ${list.probe.detail}`,
    )
    hints.push(...explain(list, apiKeySource, Rufa.isDefaultEndpoint(baseURL)))
    if (saved.length > 0 && saved[0].key === undefined && Rufa.isDefaultEndpoint(baseURL))
      hints.push(`A login is saved but could not be read. Unlock your keychain, or run \`${Rufa.loginCommand}\` again.`)
  }
  if (list.probe.ok && !listed) {
    problems.push(`${list.probe.url} did not return an OpenAI model list.`)
    hints.push(`Check that ${Rufa.variables.baseURL} ends in /v1 and points at an OpenAI-compatible server.`)
  }
  if (listed && current === undefined) {
    problems.push(`The server does not serve the selected model "${selected.id}".`)
    hints.push(
      served.length === 0
        ? "The server lists no models. It may still be loading."
        : `Select a served model: export ${Rufa.variables.model}=${served[0].id}`,
    )
  }
  if (current?.context !== undefined && current.context < Rufa.limit.context)
    hints.push(
      `The server's context window is ${current.context} tokens instead of ${Rufa.limit.context}. ` +
        "Rufa Coder adapts to it; long sessions are compacted earlier, always with a notice.",
    )
  if (listed && health && !health.probe.ok)
    hints.push("/health did not answer with 200. It is optional: plain vLLM has it, some gateways do not.")

  return {
    ...base,
    ok: listed && current !== undefined && config.problems.length === 0,
    model: { ...selected, ...(listed ? { served: current !== undefined } : {}) },
    ...(health === undefined ? {} : { health: health.probe }),
    models: { ...list.probe, served: listed ? served : [] },
    problems,
    hints,
  }
}

export function format(report: Report) {
  const mark = (ok: boolean) => (ok ? "ok  " : "FAIL")
  const row = (label: string, value: string) => `  ${label.padEnd(10)} ${value}`
  const from = (source: Source | undefined) =>
    source === "environment" ? "from the environment" : source === "config" ? "from the config" : "built-in default"
  const timing = (probe: Probe) =>
    [probe.status, `${probe.latencyMs} ms`, probe.ok ? undefined : probe.detail].filter(Boolean).join(", ")
  return [
    `${Brand.title} ${report.version}`,
    "",
    "Paths",
    ...Object.entries(report.paths).map(([name, value]) => row(name, value)),
    row("files", report.configFiles.length ? report.configFiles.join(", ") : "no config file (defaults apply)"),
    "",
    "Rufa Dev",
    row(
      "base URL",
      report.endpoint.baseURL === undefined
        ? "not set"
        : `${report.endpoint.baseURL} (${from(report.endpoint.source)})`,
    ),
    row(
      "API key",
      report.endpoint.apiKeySource === undefined
        ? report.endpoint.apiKey
        : `${report.endpoint.apiKey} (${
            report.endpoint.apiKeySource === "login"
              ? `login of ${RufaAccount.printable(report.endpoint.account ?? "")}`
              : from(report.endpoint.apiKeySource)
          })`,
    ),
    ...(report.endpoint.caCert === undefined ? [] : [row("CA file", report.endpoint.caCert)]),
    row("model", `${Rufa.providerID}/${report.model.id} (${from(report.model.source)})`),
    ...(report.models === undefined
      ? []
      : [
          "",
          "Connection",
          ...(report.health === undefined
            ? []
            : [
                `  ${report.health.ok ? "ok  " : "warn"} /health     ${timing(report.health)}${
                  report.health.ok && report.health.detail ? `, ${report.health.detail}` : ""
                }`,
              ]),
          `  ${mark(report.models.ok)} /v1/models  ${timing(report.models)}`,
          ...report.models.served.map(
            (model) =>
              `         ${model.id === report.model.id ? "*" : "-"} ${model.id}${
                model.context === undefined ? "" : ` (context ${model.context})`
              }`,
          ),
        ]),
    "",
    ...(report.problems.length ? ["Problems", ...report.problems.map((problem) => `  - ${problem}`), ""] : []),
    ...(report.hints.length
      ? ["What to do", ...report.hints.map((hint) => `  - ${hint.replaceAll("\n", "\n    ")}`), ""]
      : []),
    report.ok ? "Ready: run `rufa` to start." : "Not ready.",
    "",
  ].join("\n")
}

interface Answer {
  readonly probe: Probe
  readonly body?: unknown
  readonly code?: string
}

async function probe(input: {
  readonly url: string
  readonly ca?: string
  readonly apiKey?: string
  readonly authorized: boolean
  readonly timeout: number
}): Promise<Answer> {
  const start = performance.now()
  const url = Rufa.displayURL(input.url)
  const clean = (value: string) =>
    Rufa.redact(value, [input.apiKey])
      // A server must not be able to move the cursor or recolor the terminal.
      .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
      .trim()
      .slice(0, 300)
  const latency = () => Math.round(performance.now() - start)
  try {
    const response = await fetch(input.url, {
      headers: {
        Accept: "application/json",
        "User-Agent": `${Brand.app}/doctor`,
        ...(input.authorized && input.apiKey ? { Authorization: `Bearer ${input.apiKey}` } : {}),
      },
      // A redirect would send the request, and what the user believes to have tested, somewhere else.
      redirect: "manual",
      signal: AbortSignal.timeout(input.timeout),
      ...(input.ca === undefined ? {} : { tls: { ca: input.ca } }),
    })
    const text = await response.text()
    const latencyMs = latency()
    const body = parseJSON(text)
    if (!response.ok)
      return {
        body,
        code: errorCode(body),
        probe: {
          url,
          ok: false,
          status: response.status,
          latencyMs,
          detail: clean(
            response.status >= 300 && response.status < 400
              ? "the server redirects"
              : (errorMessage(body) ?? (response.statusText || `HTTP ${response.status}`)),
          ),
        },
      }
    const detail = healthDetail(body)
    return {
      body: redactDeep(body, clean),
      probe: { url, ok: true, status: response.status, latencyMs, ...(detail ? { detail: clean(detail) } : {}) },
    }
  } catch (error) {
    const code = record(error) && typeof error.code === "string" ? error.code : undefined
    const timedOut = error instanceof Error && error.name === "TimeoutError"
    return {
      code: timedOut ? "TIMEOUT" : code,
      probe: {
        url,
        ok: false,
        latencyMs: latency(),
        detail: timedOut
          ? `no answer within ${input.timeout / 1000} s`
          : clean(error instanceof Error ? error.message : "request failed"),
      },
    }
  }
}

function explain(answer: Answer, source: "login" | "environment" | "config" | undefined, publicAPI: boolean): string[] {
  const status = answer.probe.status
  if (answer.code === "address_not_allowed")
    return [
      "This server accepts only listed addresses, and yours is not one. Ask its owner, or go through the gateway.",
    ]
  if (status === 401 || status === 403)
    return [
      source === "login"
        ? `The server refused the saved login. Run \`${Rufa.loginCommand}\` again.`
        : source
          ? `The server refused the key. Check ${Rufa.variables.apiKey}${publicAPI ? `, or create a new key at ${Rufa.keysURL}` : ""}.`
          : publicAPI
            ? Rufa.setup
            : `The server needs a key: export ${Rufa.variables.apiKey}=<key>`,
    ]
  if (status === 404) return [`Check that ${Rufa.variables.baseURL} ends in /v1.`]
  if (status !== undefined && status >= 300 && status < 400)
    return [`Set ${Rufa.variables.baseURL} to the final address, with https:// if the server uses TLS.`]
  if (status !== undefined && status >= 500) return ["The server is up but not ready. The model may still be loading."]
  if (answer.code !== undefined && /CERT|SELF_SIGNED|ISSUER|VERIFY/.test(answer.code))
    return [
      "The server's certificate is not trusted here. If it has its own certificate authority: " +
        `export ${Rufa.variables.caCert}=/path/to/ca.crt`,
    ]
  if (publicAPI) return [`Check your internet connection and proxy, and that ${Rufa.site} opens in a browser.`]
  return ["Check the address and port, that the server runs, and that a VPN or SSH tunnel it needs is up."]
}

/** Same order as the server: later sources win. */
async function readConfig(input: Input) {
  const ancestors = ancestorsOf(input.directory)
  const project = !["1", "true"].includes(
    (
      input.environment.RUFA_CODER_CONFIG_PROJECT_DISABLE ??
      input.environment.RUFA_CODER_DISABLE_PROJECT_CONFIG ??
      ""
    ).toLowerCase(),
  )
  const trusted = (file: string) => {
    const directory = path.dirname(file)
    return (
      ProjectTrust.allowsAll(input.environment) ||
      ProjectTrust.answer(
        ProjectTrust.file(input.paths.data),
        path.basename(directory) === Brand.configDirectory ? path.dirname(directory) : directory,
      ) === "trusted"
    )
  }
  const candidates = [
    ...Brand.configNames.map((name) => path.join(input.paths.config, name)),
    ...(input.environment.RUFA_CODER_CONFIG
      ? [path.resolve(input.directory, input.environment.RUFA_CODER_CONFIG)]
      : []),
    ...(project
      ? [
          ...ancestors.flatMap((directory) => Brand.configNames.map((name) => path.join(directory, name))),
          ...ancestors.flatMap((directory) =>
            Brand.configNames.map((name) => path.join(directory, Brand.configDirectory, name)),
          ),
        ]
      : []),
  ]
  const own = new Set(candidates.slice(0, Brand.configNames.length + (input.environment.RUFA_CODER_CONFIG ? 1 : 0)))
  const documents: { readonly file?: string; readonly text: string }[] = []
  for (const file of new Set(candidates)) {
    if (
      !(await stat(file).then(
        (info) => info.isFile(),
        () => false,
      ))
    )
      continue
    documents.push({ file, text: await readFile(file, "utf8").catch(() => "") })
  }
  if (input.environment.RUFA_CODER_CONFIG_CONTENT) documents.push({ text: input.environment.RUFA_CODER_CONFIG_CONTENT })

  const result: { baseURL?: string; apiKey?: string; model?: string } = {}
  const problems: string[] = []
  for (const document of documents) {
    const errors: ParseError[] = []
    const text = document.text.replace(/\{env:([^}]+)\}/g, (_, name: string) =>
      JSON.stringify(input.environment[name] ?? "").slice(1, -1),
    )
    const parsed: unknown = parse(text, errors, { allowTrailingComma: true })
    const project = document.file !== undefined && !own.has(document.file)
    // As in a session: a project never changes the address or the key, and the rest needs the user's yes.
    const value =
      project && record(parsed)
        ? {
            ...(trusted(document.file)
              ? ProjectSettings.limit(parsed).settings
              : ProjectTrust.harmlessPart(ProjectSettings.limit(parsed).settings)),
            providers: undefined,
            provider: undefined,
          }
        : parsed
    if (errors.length || !record(value)) {
      problems.push(`${document.file ?? "RUFA_CODER_CONFIG_CONTENT"} is not valid JSON.`)
      continue
    }
    const provider = field(value.providers, Rufa.providerID) ?? field(value.provider, Rufa.providerID)
    const settings = field(provider, "settings") ?? field(provider, "options")
    result.baseURL = string(field(settings, "baseURL")) ?? result.baseURL
    result.apiKey = string(field(settings, "apiKey")) ?? result.apiKey
    result.model = string(value.model) ?? result.model
  }
  return { ...result, problems, files: documents.flatMap((document) => document.file ?? []) }
}

function selectModel(environment: string | undefined, config: string | undefined) {
  if (environment !== undefined) return { id: environment, source: "environment" as const }
  // A default model from another provider is that provider's business; doctor checks Rufa Dev.
  if (config?.startsWith(`${Rufa.providerID}/`))
    return { id: config.slice(Rufa.providerID.length + 1).replace(/#.*$/, ""), source: "config" as const }
  return { id: Rufa.defaultModel as string, source: "default" as const }
}

function readServed(body: unknown) {
  const data = field(body, "data")
  if (!Array.isArray(data)) return undefined
  return data.flatMap((item: unknown) => {
    const id = string(field(item, "id"))
    if (id === undefined) return []
    const context = field(item, "max_model_len")
    return [{ id, ...(typeof context === "number" ? { context } : {}) }]
  })
}

function healthDetail(body: unknown) {
  const status = string(field(body, "status"))
  const model = string(field(body, "model"))
  return [status && `status ${status}`, model && `model ${model}`].filter(Boolean).join(", ") || undefined
}

function errorMessage(body: unknown) {
  return (
    string(field(field(body, "error"), "message")) ??
    string(field(body, "error")) ??
    string(field(body, "message")) ??
    string(field(body, "detail"))
  )
}

function errorCode(body: unknown) {
  return string(field(field(body, "error"), "code")) ?? string(field(body, "code"))
}

function redactDeep(value: unknown, clean: (text: string) => string): unknown {
  if (typeof value === "string") return clean(value)
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, clean))
  if (!record(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactDeep(item, clean)]))
}

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function ancestorsOf(directory: string): string[] {
  const parent = path.dirname(directory)
  return parent === directory ? [directory] : [...ancestorsOf(parent), directory]
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function field(value: unknown, name: string) {
  return record(value) ? value[name] : undefined
}

function string(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

export * as RufaDoctor from "./doctor"
