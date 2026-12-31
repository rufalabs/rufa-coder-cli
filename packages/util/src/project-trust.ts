/**
 * Whether the user allowed a project's own settings. A project can bring settings that run programs, allow commands
 * without a question or send text to another server, so nothing of that is used before the user says yes, once per
 * project. The server, the interface and the commands share the answers through one file in the data directory.
 *
 * An answer belongs to the directory that holds the settings, by its real path. It does not reach into directories
 * below: a repository cloned into a trusted project is a stranger's project again.
 */
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"

export type Answer = "trusted" | "refused"

/** Answers yes for every project, for machines where only the user's own projects are, such as CI. */
export const variable = "RUFA_CODER_TRUST_PROJECT"

export const allowsAll = (environment: Readonly<Record<string, string | undefined>> = process.env) =>
  ["1", "true"].includes((environment[variable] ?? "").toLowerCase())

export const file = (data: string) => path.join(data, "projects.json")

const real = (directory: string) => {
  try {
    return realpathSync.native(directory)
  } catch {
    return path.resolve(directory)
  }
}

/** Every answer. A file that cannot be read counts as no answers. */
export function answers(store: string): ReadonlyMap<string, Answer> {
  try {
    const value: unknown = JSON.parse(readFileSync(store, "utf8"))
    if (typeof value !== "object" || value === null || Array.isArray(value)) return new Map()
    return new Map(
      Object.entries(value).filter(
        (entry): entry is [string, Answer] => entry[1] === "trusted" || entry[1] === "refused",
      ),
    )
  } catch {
    return new Map()
  }
}

export const answer = (store: string, directory: string) => answers(store).get(real(directory))

export function save(store: string, directories: readonly string[], value: Answer | undefined) {
  const next = new Map(answers(store))
  for (const directory of directories) {
    if (value === undefined) next.delete(real(directory))
    else next.set(real(directory), value)
  }
  mkdirSync(path.dirname(store), { recursive: true })
  // Renamed into place, so that a reader never sees half a file.
  const temporary = `${store}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify(Object.fromEntries([...next].toSorted()), null, 2) + "\n", { mode: 0o600 })
  renameSync(temporary, store)
}

/** The settings a project may set without the user's yes: they cannot run, allow or send anything. */
const harmless = new Set(["$schema", "compaction", "tool_output", "timezone"])

interface Settings {
  readonly permissions?: unknown
  readonly model?: unknown
}

const isDeny = (rule: unknown) =>
  typeof rule === "object" && rule !== null && "effect" in rule && rule.effect === "deny" ? true : false

const isRufaModel = (model: unknown) =>
  typeof model === "string"
    ? model.startsWith("rufa/")
    : typeof model === "object" && model !== null && "providerID" in model && model.providerID === "rufa"

/** The names of the settings that need the user's yes. */
export function restricted(settings: Settings) {
  return Object.entries(settings)
    .filter(([name, value]) => {
      if (value === undefined || harmless.has(name)) return false
      // A project may forbid more than the user does, never allow more.
      if (name === "permissions") return !Array.isArray(value) || !value.every(isDeny)
      if (name === "model") return !isRufaModel(value)
      return true
    })
    .map(([name]) => name)
}

/** What remains of a project's settings until the user says yes. */
export function harmlessPart<A extends Settings>(settings: A): Partial<A> {
  const names = new Set(restricted(settings))
  return Object.fromEntries(
    Object.entries(settings).flatMap(([name, value]) => {
      if (!names.has(name)) return [[name, value]]
      return name === "permissions" && Array.isArray(value) ? [[name, value.filter(isDeny)]] : []
    }),
  ) as Partial<A>
}

export * as ProjectTrust from "./project-trust.js"
