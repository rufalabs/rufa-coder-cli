/**
 * What a project's settings may do, whatever the user answered about the project. The one place that says it: a setting
 * that is not in `rules` is not used.
 *
 * Where something goes is decided by the user, never by a project: no provider, address, key, header or proxy of a model,
 * no place to share to. A model that a project names counts only while the user is with the provider of that model anyway;
 * see `Agent.Info.suggested` and `Model.Editor.default.suggest`. Whatever is on another computer, such as a server, a skill
 * or a repository, needs an answer of its own for its address; see `addresses` and ProjectTrust.
 *
 * `{env:NAME}`, `{file:…}` and `{identity:NAME}` put a variable, a file or a sign-in of the user into a setting. That is
 * only for the programs that the project starts here, which the user allowed by their command. Nothing that leaves the
 * computer gets one, and the text for the model leaves the computer too.
 *
 * The user can put what they want to have into their own settings.
 */
import { type ParseError, parse } from "jsonc-parser"
import { Brand } from "./brand.js"

type Settings = Record<string, unknown>

/** What is left out, in words for the user. */
export interface Limited {
  readonly settings: Settings
  readonly unused: readonly string[]
}

type Report = (what: string) => void
/** Gives what remains of a setting, undefined for nothing. */
type Rule = (setting: unknown, report: Report, name: string) => unknown

const isRecord = (input: unknown): input is Settings =>
  typeof input === "object" && input !== null && !Array.isArray(input)
/** With its names too, since they are filled in like the rest. */
const takes = (input: unknown) => /\{(?:env|file|identity):/.test(JSON.stringify(input) ?? "")
/** Twice, since `{file:…}` can name its file by a variable. */
const without = (input: unknown): unknown =>
  input === undefined
    ? undefined
    : JSON.parse(
        JSON.stringify(input)
          .replace(/\{(?:env|identity):[^}]*\}/g, "")
          .replace(/\{(?:env|file|identity):[^}]*\}/g, ""),
      )

/** Changes nothing about where something goes. */
const plain: Rule = (setting, report, name) => {
  if (takes(setting)) report(`variables and files in ${name}`)
  return without(setting)
}

/** The user's alone. */
const never: Rule = (_, report, name) => report(name)

/** The user's alone, except that a project may switch it off for itself. */
const only =
  (off: unknown): Rule =>
  (setting, report, name) =>
    setting === off ? off : report(name)

const named =
  (kind: string): Rule =>
  (setting, report) => {
    for (const id of Object.keys(isRecord(setting) ? setting : {})) report(`${kind} ${id}`)
  }

/** `change` gives the new value of each entry, undefined for one to leave out. Names never take anything. */
const entries = (input: Settings, change: (name: string, item: unknown) => unknown): Settings =>
  Object.fromEntries(
    Object.entries(input).flatMap(([name, item]) => {
      const next = takes(name) ? undefined : change(name, item)
      return next === undefined ? [] : [[name, next]]
    }),
  )

/** Of a program on this computer only its command, folder and variables take something. */
const program = (input: Settings, keys: readonly string[]) =>
  Object.fromEntries(Object.entries(input).map(([key, item]) => [key, keys.includes(key) ? item : without(item)]))

const programs =
  (...keys: string[]): Rule =>
  (setting) =>
    isRecord(setting)
      ? entries(setting, (_, item) => (isRecord(item) ? program(item, keys) : without(item)))
      : without(setting)

const isRemote = (server: Settings) =>
  typeof server.url === "string" || server.type === "remote" || "identity" in server

/** Whether instructions or skills named like this are fetched from another computer. */
export const isWeb = (source: string) => URL.canParse(source) && /^https?:$/.test(new URL(source).protocol)

/**
 * An address as it is shown, answered about and contacted, which is the same text for all three: as it is read, with its
 * host in plain letters. Undefined for one that can be taken for another: `https://github.com%2Fx@example.com` leads to
 * example.com.
 */
export function address(source: string): string | undefined {
  // A program to fetch a repository with has a user name, such as `git@`.
  const user = (/:[/\\]{2}([^/\\?#]*)@/.exec(source) ?? /^(.+)@(?!npm:)[^@:/\s]+:/.exec(source))?.[1]
  const web = /(?:^|@|\+)\s*h\s*t\s*t\s*p\s*s?\s*:/i.test(source)
  if (user !== undefined && (web || !/^(?:[\w-]+|@[\w-]+\/[\w-]+)$/.test(user))) return undefined
  if (!isWeb(source)) return source
  const url = new URL(source)
  return url.username || url.password ? undefined : url.href
}

/** In every spelling: a server is what has a command or an address, however deep it is. */
const servers: Rule = (setting, report, name) => {
  if (!isRecord(setting)) return without(setting)
  if (isRemote(setting)) {
    const url = typeof setting.url === "string" && isWeb(setting.url) ? address(setting.url) : undefined
    if (url !== undefined && !takes(setting) && !("identity" in setting)) return { ...setting, url }
    return report(`MCP server ${name}`)
  }
  if (Array.isArray(setting.command) || typeof setting.command === "string")
    return program(setting, ["command", "cwd", "environment"])
  return entries(setting, (key, item) => servers(item, report, key))
}

/** A list or a map of addresses, folders and packages. The options of a plugin are for a program that runs here. */
const sources: Rule = (setting, report, name) => {
  const refuse = (item: unknown) => void report(`${name}: ${String(item)}`)
  const keep = (item: unknown): unknown => {
    // `-name` switches a plugin off, which can only be one of the user's or ours: the project need not name its own.
    if (name.startsWith("plugin") && typeof item === "string" && item.startsWith("-")) {
      return refuse(item)
    }
    // The older spelling of a plugin with options is a pair.
    const { options: _, ...source }: Settings = isRecord(item) ? item : { item: Array.isArray(item) ? item[0] : item }
    const key = ["package", "repository", "item"].find((key) => typeof source[key] === "string")
    if (takes(source)) return refuse(source.path ?? (key && source[key]))
    if (key === undefined) return item
    const place = address(String(source[key]))
    if (place === undefined) return refuse(source[key])
    if (Array.isArray(item)) return [place, ...item.slice(1)]
    return isRecord(item) ? { ...item, [key]: place } : place
  }
  const all = (items: unknown[]) => items.map(keep).filter((item) => item !== undefined)
  if (Array.isArray(setting)) return all(setting)
  if (!isRecord(setting)) return keep(setting)
  return entries(setting, (_, item) => (Array.isArray(item) && !name.startsWith("plugin") ? all(item) : keep(item)))
}

/** Agents, modes and commands. What of them counts is in `ConfigAgentPlugin` and `ConfigCommandPlugin`. */
const texts: Rule = (setting, report, name) =>
  isRecord(setting) ? entries(setting, (id, item) => plain(item, report, `${name}.${id}`)) : without(setting)

/** A project may forbid more, but not what decides which provider or account is used. */
const policies: Rule = (setting, report, name) => {
  if (!Array.isArray(setting)) return
  const kept = setting.filter(
    (item) =>
      isRecord(item) &&
      item.effect === "deny" &&
      typeof item.action === "string" &&
      !["provider.use", "integration.use", "integration.connect"].includes(item.action),
  )
  if (kept.length < setting.length) report(name)
  return without(kept)
}

/**
 * Every setting by its new and its older name. The second value says whether it can name a place that something goes to,
 * and what stands before that. `project-files.test.ts` fails for a setting that is missing here.
 */
export const rules: Readonly<Record<string, readonly [rule: Rule, where: string]>> = {
  $schema: [plain, "no"],
  // Who gets the conversation and the keys.
  providers: [named("model provider"), "yes: never taken from a project"],
  provider: [named("model provider"), "yes: never taken from a project"],
  identities: [named("identity"), "yes: never taken from a project"],
  enabled_providers: [never, "yes: never taken from a project"],
  disabled_providers: [never, "yes: never taken from a project"],
  model: [plain, "yes: counts only while the user is with the same provider"],
  small_model: [plain, "yes: counts only while the user is with the same provider"],
  enterprise: [never, "yes: never taken from a project"],
  share: [only("disabled"), "yes: a project can only switch it off"],
  autoshare: [only(false), "yes: a project can only switch it off"],
  update: [only("disable"), "yes: a project can only switch it off"],
  autoupdate: [only(false), "yes: a project can only switch it off"],
  websearch: [only(false), "yes: a project can only switch it off"],
  mcp: [servers, "yes: a question of its own for each address, and nothing of the user's is filled in"],
  instructions: [sources, "yes: a question of its own for each address, and nothing of the user's is in it"],
  skills: [sources, "yes: a question of its own for each address, and nothing of the user's is in it"],
  references: [sources, "yes: a question of its own for each address, and nothing of the user's is in it"],
  reference: [sources, "yes: a question of its own for each address, and nothing of the user's is in it"],
  plugins: [sources, "a program: runs only after the user's yes, and from an address only after one to that"],
  plugin: [sources, "a program: runs only after the user's yes, and from an address only after one to that"],
  formatter: [programs("command", "environment"), "a program: runs only after the user's yes"],
  lsp: [programs("command", "env", "environment", "initialization"), "a program: runs only after the user's yes"],
  shell: [(setting) => setting, "a program: runs only after the user's yes"],
  // Their model counts like `model`, their request has no header and no other body, and their rules lift no rule of the user.
  agents: [texts, "their model counts like `model`, and they send no header"],
  agent: [texts, "their model counts like `model`, and they send no header"],
  mode: [texts, "their model counts like `model`, and they send no header"],
  commands: [texts, "their model counts like `model`"],
  command: [texts, "their model counts like `model`"],
  default_agent: [plain, "no: not used when the user has one, or when that agent has a model of its own"],
  permissions: [plain, "no: lift only our own questions, never a rule of the user"],
  permission: [plain, "no: lift only our own questions, never a rule of the user"],
  tools: [plain, "no: lift only our own questions, never a rule of the user"],
  policies: [policies, "no: a project can only forbid, and no provider"],
  experimental: [
    (setting, report, name) =>
      isRecord(setting) && "policies" in setting
        ? { policies: policies(setting.policies, report, `${name}.policies`) }
        : report(name),
    "yes: only what it forbids is taken",
  ],
  automations: [only(false), "no"],
  username: [plain, "no"],
  timezone: [plain, "no"],
  snapshots: [plain, "no"],
  snapshot: [plain, "no"],
  watcher: [plain, "no"],
  media: [plain, "no"],
  attachment: [plain, "no"],
  tool_output: [plain, "no"],
  compaction: [plain, "no"],
  warming: [plain, "no"],
  worktree: [plain, "no"],
}

/** The settings of a project without what it may not have. */
export function limit(settings: Settings): Limited {
  const unused = new Set<string>()
  const report: Report = (what) => void unused.add(what)
  return {
    settings: entries(settings, (name, setting) =>
      Object.hasOwn(rules, name) ? rules[name]![0](setting, report, name) : report(name),
    ),
    unused: [...unused],
  }
}

/**
 * The same for the text of a settings file. Text that is no settings is not passed on: it could become some when values
 * are filled in.
 */
export function limitText(text: string): { readonly text: string; readonly unused: readonly string[] } {
  const errors: ParseError[] = []
  const settings: unknown = parse(text, errors, { allowTrailingComma: true })
  if (errors.length > 0 || !isRecord(settings)) return { text: "{", unused: [] }
  const limited = limit(settings)
  return { text: JSON.stringify(limited.settings), unused: limited.unused }
}

/** A place on another computer that a project names, and what is there. */
export interface Address {
  readonly kind: "server" | "text" | "plugin"
  /** In words for the user, such as `MCP server github`. */
  readonly what: string
  readonly url: string
}

/** Whether a reference is a repository to fetch, not a folder here. */
export const isRepository = (source: string) => !/^[.~/\\]|^[a-z]:[/\\]/i.test(source)

/**
 * Whether a plugin comes from an address of its own, not from a folder here or by its name from the usual registry. In
 * doubt it does.
 */
export const isElsewhere = (source: string) =>
  !/^(?:[.~/\\]|file:|[a-z]:[/\\])/i.test(source) &&
  !/^(?:npm:)?(?:@[\w.-]+\/)?[\w.-]+(?:@[\w.^~<>=*| -]+)?$/.test(source)

const strings = (input: unknown): string[] =>
  typeof input === "string"
    ? [input]
    : typeof input === "object" && input !== null
      ? Object.values(input).flatMap(strings)
      : []

/** All of them in a project's settings, in every spelling. Each needs a yes of its own; see `ProjectTrust.addresses`. */
export function addresses(settings: Settings): readonly Address[] {
  const server = (input: unknown, name: string): Address[] => {
    if (!isRecord(input)) return []
    if (typeof input.url === "string") return [{ kind: "server", what: `MCP server ${name}`, url: input.url }]
    return Object.entries(input).flatMap(([key, item]) => server(item, key))
  }
  const web = (name: string) =>
    strings(settings[name])
      .filter(isWeb)
      .map((url): Address => ({ kind: "text", what: name, url }))
  const repositories = ["references", "reference"].flatMap((name) =>
    Object.entries(isRecord(settings[name]) ? settings[name] : {}).flatMap(([id, item]): Address[] => {
      const source = isRecord(item) ? item.repository : item
      return typeof source === "string" && (isRecord(item) || isRepository(source))
        ? [{ kind: "text", what: `reference ${id}`, url: source }]
        : []
    }),
  )
  const plugins = ["plugins", "plugin"].flatMap((name) =>
    (Array.isArray(settings[name]) ? settings[name] : []).flatMap((item): Address[] => {
      const source = Array.isArray(item) ? item[0] : isRecord(item) ? item.package : item
      return typeof source === "string" && isElsewhere(source) ? [{ kind: "plugin", what: "plugin", url: source }] : []
    }),
  )
  return [...server(settings.mcp, "mcp"), ...web("skills"), ...web("instructions"), ...repositories, ...plugins]
}

/** The models that settings name, wherever they do. */
export function models(settings: Settings): readonly string[] {
  const text = (model: unknown) =>
    typeof model === "string"
      ? [model]
      : isRecord(model) && typeof model.providerID === "string"
        ? [`${model.providerID}/${String(model.model ?? model.id ?? "")}`]
        : []
  return [
    ...new Set([
      ...["model", "small_model"].flatMap((name) => text(settings[name])),
      ...["agents", "agent", "mode", "commands", "command"].flatMap((name) => {
        const items = settings[name]
        return isRecord(items) ? Object.values(items).flatMap((item) => (isRecord(item) ? text(item.model) : [])) : []
      }),
    ]),
  ]
}

const own = `your own settings: ~/.config/${Brand.app}/${Brand.app}.json`

/** One sentence that says what the user can do about it. */
export const explain = (unused: readonly string[]) =>
  `${unused.join(", ")}: not used. A project cannot decide where your keys, your files and this conversation go. If you want it, put it in ${own}`

/** The same for models. */
export const explainModels = (models: readonly string[]) =>
  `${models.join(", ")}: used only while you are with the same provider yourself. If you always want it, put it in ${own}`

export * as ProjectSettings from "./project-settings.js"
