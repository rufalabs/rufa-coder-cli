/**
 * The first Rufa Coder (installed with git and Bun) kept its settings in `~/.config/rufa` and `rufa.json`. This program
 * has a folder of its own, `~/.config/rufa-coder`, and takes over a copy. It never changes, moves or deletes anything in
 * the old place: people keep other files there.
 *
 * What would let the agent act without a question, load code, or send text to another server is not copied; the user is
 * told and can add it again.
 */
import { lstatSync, readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

export const directory = (environment: Readonly<Record<string, string | undefined>> = process.env) =>
  path.join(environment.XDG_CONFIG_HOME || path.join(environment.HOME || os.homedir(), ".config"), "rufa")

export const settingNames = ["rufa.json", "rufa.jsonc"] as const
export const projectDirectory = ".rufa"

export const keyFile = (from = directory()) => path.join(from, "key")

/** The saved API key: only from a real, small file that holds one key and nothing else. */
export function key(from = directory()): string | undefined {
  const file = keyFile(from)
  try {
    const info = lstatSync(file)
    if (!info.isFile() || info.size > 4_096) return undefined
    const text = readFileSync(file, "utf8").trim()
    return /^[\x21-\x7e]{8,512}$/.test(text) ? text : undefined
  } catch {
    return undefined
  }
}

/** Remembers what was taken over, so that it happens once and a signed-out key does not come back. */
export const record = (data: string) => path.join(data, "first-rufa-coder.json")

export const keyIsDone = (text: string) => {
  try {
    return (JSON.parse(text) as { key?: unknown }).key === true
  } catch {
    return true
  }
}

const kept = new Set([
  "timezone",
  "shell",
  "username",
  "instructions",
  "commands",
  "compaction",
  "tool_output",
  "snapshots",
  "watcher",
  "references",
  "skills",
  "mcp",
  "formatter",
  "lsp",
])

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value)

/** Rules that forbid or ask stay. A rule that allows something without a question does not. */
function rules(value: unknown, left: string[], name: string) {
  if (!Array.isArray(value)) {
    left.push(name)
    return undefined
  }
  const safe = value.filter((rule) => isObject(rule) && (rule.effect === "deny" || rule.effect === "ask"))
  if (safe.length !== value.length) left.push(`${name} that allow something without asking`)
  return safe.length > 0 ? safe : undefined
}

export function settings(old: unknown): { readonly settings: Json; readonly left: readonly string[] } {
  const next: Json = {}
  const left: string[] = []
  if (!isObject(old)) return { settings: next, left: ["the whole file: it is not a settings file"] }
  for (const [name, value] of Object.entries(old)) {
    if (name === "$schema") continue
    if (kept.has(name)) next[name] = value
    else if (name === "model" && typeof value === "string" && value.startsWith("rufa/")) next.model = value
    else if (name === "permissions") {
      const safe = rules(value, left, "permissions")
      if (safe) next.permissions = safe
    } else if (name === "agents" && isObject(value)) {
      next.agents = Object.fromEntries(
        Object.entries(value).map(([id, agent]) => {
          if (!isObject(agent)) return [id, agent]
          const { permissions, model: _model, request: _request, ...rest } = agent
          const safe = permissions === undefined ? undefined : rules(permissions, left, `permissions of agent ${id}`)
          return [id, { ...rest, ...(safe ? { permissions: safe } : {}) }]
        }),
      )
    } else left.push(name)
  }
  return { settings: next, left }
}

/** An agent file that sets its own permissions or tools is not copied: it could allow what the user would be asked about. */
export const agentFileIsSafe = (text: string) => {
  const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ""
  return !/^\s*["']?(?:permissions?|tools|model|request)["']?\s*:/m.test(header)
}

export * as RufaFirst from "./rufa-first.js"
