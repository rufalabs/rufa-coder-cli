import { Brand } from "@rufa-coder/util/brand"
import { ProjectTrust } from "@rufa-coder/util/project-trust"
import { parse } from "jsonc-parser"
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import path from "node:path"
import { RufaAccount } from "./account"

/** Settings in one directory that need the user's yes, in words. */
export interface Found {
  readonly directory: string
  readonly files: readonly string[]
  readonly items: readonly string[]
}

/** What the projects around a directory bring: the directory itself and every one above it, as the server reads them. */
export function inspect(directory: string, config: string): Found[] {
  const own = new Set([resolve(config)])
  return ancestors(path.resolve(directory)).flatMap((current) => {
    const folder = path.join(current, Brand.configDirectory)
    const files = [
      ...Brand.configNames.map((name) => path.join(current, name)),
      ...(own.has(resolve(folder)) ? [] : Brand.configNames.map((name) => path.join(folder, name))),
    ].filter((file) => existsSync(file) && !own.has(path.dirname(resolve(file))))
    const settings = files.flatMap((file) => describe(read(file)))
    const folders = own.has(resolve(folder))
      ? []
      : ["plugin", "plugins", "agent", "agents", "command", "commands", "skill", "skills"].filter((name) =>
          hasEntries(path.join(folder, name)),
        )
    const items = [...new Set([...settings, ...folders.map((name) => `${Brand.configDirectory}/${name}`)])]
    if (items.length === 0) return []
    return [
      {
        directory: current,
        files: [
          ...files.map((file) => path.relative(current, file)),
          ...folders.map((name) => path.join(Brand.configDirectory, name)),
        ],
        items,
      },
    ]
  })
}

/** Those without an answer yet. */
export const open = (found: readonly Found[], store: string) =>
  ProjectTrust.allowsAll() ? [] : found.filter((item) => ProjectTrust.answer(store, item.directory) === undefined)

/** One line per setting. The text comes from the project, so it must not be able to draw on the terminal. */
function describe(value: unknown): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return []
  const settings = value as Record<string, unknown>
  return ProjectTrust.restricted(settings).map((name) => {
    const setting = settings[name]
    if (name === "mcp") {
      const servers = RufaAccount.field(setting, "servers") ?? setting
      return `MCP servers: ${names(servers, (server) => {
        const command = RufaAccount.field(server, "command")
        const url = RufaAccount.field(server, "url")
        return Array.isArray(command) ? command.join(" ") : typeof command === "string" ? command : url
      })}`
    }
    if (name === "plugins" || name === "plugin")
      return `plugins: ${list(setting).map((item) => short(typeof item === "string" ? item : RufaAccount.field(item, "package")))}`
    if (name === "providers" || name === "provider") return `model providers: ${names(setting)}`
    if (name === "permissions" || name === "permission") return "permissions: what runs without a question"
    if (name === "shell") return `shell: ${short(setting)}`
    if (name === "model") return `model: ${short(typeof setting === "string" ? setting : JSON.stringify(setting))}`
    return RufaAccount.printable(name)
  })
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value.slice(0, 10) : [value])
const short = (value: unknown) => RufaAccount.printable(typeof value === "string" ? value : "?").slice(0, 100)

function names(value: unknown, detail: (item: unknown) => unknown = () => undefined) {
  if (typeof value !== "object" || value === null) return "?"
  const entries = Object.entries(value)
  const shown = entries.slice(0, 10).map(([name, item]) => {
    const more = detail(item)
    return typeof more === "string" ? `${short(name)} (${short(more)})` : short(name)
  })
  return [...shown, ...(entries.length > shown.length ? [`and ${entries.length - shown.length} more`] : [])].join(", ")
}

function read(file: string): unknown {
  try {
    return parse(readFileSync(file, "utf8"), [], { allowTrailingComma: true })
  } catch {
    return undefined
  }
}

function hasEntries(directory: string) {
  try {
    return readdirSync(directory).length > 0
  } catch {
    return false
  }
}

function resolve(file: string) {
  try {
    return realpathSync.native(file)
  } catch {
    return path.resolve(file)
  }
}

function ancestors(directory: string): string[] {
  const parent = path.dirname(directory)
  return parent === directory ? [directory] : [directory, ...ancestors(parent)]
}

export * as RufaProject from "./project"
