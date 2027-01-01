import { Brand } from "@rufa-coder/util/brand"
import { ProjectSettings } from "@rufa-coder/util/project-settings"
import { ProjectState } from "@rufa-coder/util/project-state"
import { ProjectTrust } from "@rufa-coder/util/project-trust"
import { Rufa } from "@rufa-coder/util/rufa"
import { visibleAddress } from "@rufa-coder/util/visible"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { RufaAccount } from "./account"

/** Settings in one directory that need the user's yes, in words. */
export interface Found {
  readonly directory: string
  readonly files: readonly string[]
  readonly items: readonly string[]
  /** What it names on other computers. Each address needs a yes of its own. */
  readonly addresses: readonly ProjectSettings.Address[]
  /** Checksum of the settings as described here; see ProjectTrust. */
  readonly settings: string | undefined
}

/** What the projects around a directory bring: the directory itself and every one above it, as the server reads them. */
export function inspect(directory: string, config: string): Found[] {
  return ProjectState.ancestors(path.resolve(directory)).flatMap((current) => {
    // Before anything is read, so that a change in between makes the answer count for nothing, not for the new text.
    const settings = ProjectTrust.checksum(current)
    const found = ProjectState.settings(current, config)
    if (!found.asks) return []
    const { files, folder, folders, contents } = found
    const described = contents.flatMap(describe)
    const taken = described.length > 0 ? variables(contents) : []
    if (taken.length > 0) described.push(`variables of your computer that its programs get: ${taken.join(", ")}`)
    const unused = found.unused.map((item) => plain(item))
    if (unused.length > 0) described.push(ProjectSettings.explain(unused))
    const models = [...new Set([...found.models, ...inFiles(folder)])].map(short)
    if (models.length > 0) described.push(ProjectSettings.explainModels(models))
    const added = addOns(contents, folder, folders)
    if (added.length > 0) described.unshift(`Add-ons: ${added.join(", ")}. ${addOnWarning}`)
    const addresses = contents.flatMap(ProjectSettings.addresses)
    const items = [...new Set([...described, ...folders.map((name) => `${Brand.configDirectory}/${name}`)])]
    return [
      {
        directory: current,
        files: [
          ...files.map((file) => path.relative(current, file)),
          ...folders.map((name) => path.join(Brand.configDirectory, name)),
        ],
        items,
        addresses: addresses.filter((item, index) => addresses.findIndex((other) => other.url === item.url) === index),
        settings,
      },
    ]
  })
}

/** What the user has to know before the yes. The guide and the release notes say the same. */
export const addOnWarning =
  "This project brings an add-on. If you say yes, its code runs inside Rufa Coder and can see your keys, including your Rufa key."

/** The names of the plugins that the settings name or that lie in the settings folder. */
function addOns(contents: readonly Record<string, unknown>[], folder: string, folders: readonly string[]) {
  const named = contents.flatMap((settings) =>
    [settings.plugins, settings.plugin].flatMap((setting) =>
      (setting === undefined ? [] : Array.isArray(setting) ? setting : [setting]).map((item) =>
        plain(typeof item === "string" ? item : (RufaAccount.field(item, "package") ?? texts(item)[0])),
      ),
    ),
  )
  const found = ["plugin", "plugins"]
    .filter((name) => folders.includes(name))
    .flatMap((name) =>
      readdirSync(path.join(folder, name)).map((entry) => path.join(Brand.configDirectory, name, entry)),
    )
  return [...new Set([...named, ...found.map((item) => RufaAccount.printable(item, Infinity))])]
}

/** Those without an answer yet. */
export const open = (found: readonly Found[], store: string) =>
  ProjectTrust.allowsAll() ? [] : found.filter((item) => ProjectTrust.answer(store, item.directory) === undefined)

/** The addresses that the user has not answered about, for projects that they said yes to. */
export const unanswered = (found: readonly Found[], store: string) =>
  found.flatMap((item) => {
    if (!ProjectTrust.allowsAll() && ProjectTrust.answer(store, item.directory) !== "trusted") return []
    const known = ProjectTrust.addresses(store, item.directory)
    const addresses = item.addresses.filter(({ url }) => !Object.hasOwn(known, url))
    return addresses.length === 0 ? [] : [{ ...item, addresses }]
  })

/** The models that agents, modes and commands name in files of their own. */
function inFiles(folder: string) {
  const files = ["agent", "agents", "mode", "modes", "command", "commands"].flatMap((name) => {
    try {
      return readdirSync(path.join(folder, name), { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".md"))
        .map((file) => path.join(folder, name, file))
    } catch {
      return []
    }
  })
  return files.flatMap((file) => {
    try {
      const head = readFileSync(file, "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1]
      return head?.match(/^model:\s*["']?([^\s"'{]+)/m)?.[1] ?? []
    } catch {
      return []
    }
  })
}

const commandOf = (program: unknown) => {
  const command = RufaAccount.field(program, "command")
  return Array.isArray(command) ? command.join(" ") : command
}

/** One line per setting. The text comes from the project, so it must not be able to draw on the terminal. */
function describe(settings: Record<string, unknown>): string[] {
  return ProjectTrust.restricted(settings).map((name) => {
    const setting = settings[name]
    if (name === "mcp") {
      const servers = RufaAccount.field(setting, "servers") ?? setting
      return `MCP servers: ${names(servers, (server) => commandOf(server) ?? RufaAccount.field(server, "url"))}`
    }
    if (name === "formatter" || name === "lsp")
      return `${name === "lsp" ? "language servers" : "formatters"}: ${
        typeof setting === "object" ? names(setting, commandOf) : RufaAccount.printable(String(setting))
      }`
    if (name === "plugins" || name === "plugin")
      return `plugins: ${list(setting)
        .map((item) => plain(typeof item === "string" ? item : (RufaAccount.field(item, "package") ?? texts(item)[0])))
        .join(", ")}`
    // They can be fetched from another computer.
    if (["instructions", "skills", "references", "reference"].includes(name))
      return `${name}: ${texts(setting).map(plain).join(", ")}`
    if (name === "permissions" || name === "permission") return "permissions: what runs without a question"
    if (name === "shell") return `shell: ${short(setting)}`
    if (name === "model") return `model: ${short(typeof setting === "string" ? setting : JSON.stringify(setting))}`
    return RufaAccount.printable(name)
  })
}

/** Names of the variables that the project's own programs on this computer get. Never those with the Rufa key. */
function variables(contents: readonly unknown[]) {
  const text = contents.map((value) => JSON.stringify(value) ?? "").join("\n")
  const names = [...text.matchAll(/\{env:([^}]+)\}/g)].map((match) => match[1]!)
  return [...new Set(names)].filter((name) => !Rufa.isSecret(name)).map(short)
}

const texts = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : typeof value === "object" && value !== null
      ? Object.values(value).flatMap(texts).slice(0, 10)
      : []
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value.slice(0, 10) : [value])
/** Of an address also the letters that look like others are written out; a folder may have any name. */
const plain = (value: unknown) =>
  typeof value === "string" && /:\/\/|@|^[^./~][^/]*\.[^/]+\//.test(value)
    ? visibleAddress(RufaAccount.printable(value))
    : short(value)
const short = (value: unknown) => RufaAccount.printable(typeof value === "string" ? value : "?").slice(0, 100)

/** All of them and each in full, since they start by themselves. */
function names(value: unknown, detail: (item: unknown) => unknown) {
  if (typeof value !== "object" || value === null) return "?"
  return Object.entries(value)
    .map(([name, item]) => {
      const more = detail(item)
      return typeof more === "string" ? `${short(name)} (${RufaAccount.printable(more, Infinity)})` : short(name)
    })
    .join(", ")
}

export * as RufaProject from "./project"
