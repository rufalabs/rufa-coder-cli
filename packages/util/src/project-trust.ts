/**
 * Whether the user allowed a project's own settings. A project can bring settings that run programs, allow commands
 * without a question or send text to another server, so nothing of that is used before the user says yes. The server, the
 * interface and the commands share the answers through one file in the data directory.
 *
 * A yes counts for the settings that were shown: it is kept with a checksum of them, and when anything of them changes,
 * for example after `git pull`, the project has no answer again. A no stays a no. Not in the checksum: files that a plugin
 * or a script loads by itself from elsewhere in the project.
 *
 * An answer belongs to the directory that holds the settings, by its real path. It does not reach into directories
 * below: a repository cloned into a trusted project is a stranger's project again.
 */
import { createHash } from "node:crypto"
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
  type Stats,
} from "node:fs"
import os from "node:os"
import path from "node:path"
import { parse } from "jsonc-parser"
import { Brand } from "./brand.js"
import { FSUtil } from "./fs-util.js"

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

/** What is at a path, undefined when nothing can be there. Any other failure means that it cannot be checked. */
const info = (file: string) => {
  try {
    return statSync(file)
  } catch (cause) {
    if (["ENOENT", "ENOTDIR", "ENAMETOOLONG"].includes((cause as NodeJS.ErrnoException).code ?? "")) return undefined
    throw cause
  }
}

/** More than this is not checked, and what cannot be checked is not used. */
const LIMIT = { files: 20_000, bytes: 256 * 1024 * 1024, looked: 200_000 }

/** Checksums of files by what changes with their content, since the server compares them often. */
const digests = new Map<string, string>()

function digest(file: string, found: Stats) {
  const key = [file, found.dev, found.ino, found.size, found.mtimeMs, found.ctimeMs].join("\0")
  const known = digests.get(key)
  if (known) return known
  const value = createHash("sha256").update(readFileSync(file)).digest("hex")
  if (digests.size > 2 * LIMIT.files) digests.clear()
  digests.set(key, value)
  return value
}

/** Files and folders that a settings file names, as written there: local plugins, scripts of servers, `{file:…}`. */
function named(text: string) {
  const strings = [...text.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].flatMap((match) => {
    try {
      return [String(JSON.parse(match[0]))]
    } catch {
      return []
    }
  })
  return [
    ...new Set(
      strings
        .flatMap((value) => [
          value,
          ...value.split(/\s+/),
          ...[...value.matchAll(/\{file:([^}]+)\}/g)].map((m) => m[1]!),
        ])
        .map((value) => value.replace(/^file:(?:\/\/)?/, ""))
        .filter((value) => value !== "" && value.length < 1_000 && !value.includes("\0")),
    ),
  ]
}

/** The folders of skills that a settings file names, with what it takes from the environment or from a file filled in. */
function skillFolders(text: string, base: string) {
  const strings = (value: unknown): string[] =>
    typeof value === "string"
      ? [value]
      : typeof value === "object" && value !== null
        ? Object.values(value).flatMap(strings)
        : []
  const content = (file: string) => (info(file)?.isFile() ? readFileSync(file, "utf8").trim() : "")
  const settings: unknown = parse(text, [], { allowTrailingComma: true })
  if (typeof settings !== "object" || settings === null || !("skills" in settings)) return []
  return strings(settings.skills)
    .map((value) =>
      value
        .replace(/\{env:([^}]+)\}/g, (_, name: string) => process.env[name] ?? "")
        .replace(/\{file:([^}]+)\}/g, (_, file: string) => content(path.resolve(base, file))),
    )
    .map((value) => FSUtil.expandHome(value, os.homedir()))
}

/**
 * The checksum of everything that a directory's settings bring: its settings files, its whole settings folder, and the
 * files that these name. Undefined when they cannot be checked, which counts as changed.
 */
export function checksum(directory: string): string | undefined {
  const hash = createHash("sha256")
  const seen = new Set<string>()
  const left = { ...LIMIT }
  const add = (label: string, file: string, folders: boolean) => {
    const found = info(file)
    if (!found || (found.isDirectory() && !folders)) return
    hash.update(
      JSON.stringify([label, found.isDirectory() ? "folder" : found.isFile() ? digested(file, found) : "other"]),
    )
    if (!found.isDirectory()) return
    // A link back to a folder above would never end.
    const actual = real(file)
    if (seen.has(actual)) return
    seen.add(actual)
    for (const name of readdirSync(file).toSorted()) {
      // Written by git, the Finder and plan mode, and never read as settings.
      if (name === ".git" || name === ".DS_Store" || `${label}/${name}` === `${Brand.configDirectory}/plan`) continue
      if (left.files-- <= 0) throw new Error("too many files")
      add(`${label}/${name}`, path.join(file, name), true)
    }
  }
  // Finds what `SkillScan` in core finds: a SKILL.md down to six folders below, and any text directly in the folder.
  const addSkills = (label: string, root: string) => {
    const queue = [{ folder: root, depth: 0 }]
    const visited = new Set<string>()
    for (const { folder, depth } of queue) {
      if (!info(folder)?.isDirectory() || visited.has(real(folder))) continue
      visited.add(real(folder))
      const names = readdirSync(folder)
        .filter((name) => !name.startsWith(".") && !FSUtil.ignoredDirectories.includes(name))
        .toSorted()
      left.looked -= names.length
      if (left.looked < 0) throw new Error("too many files")
      const at = (name: string) => path.join(folder, name)
      const called = (name: string) => `${label}/${path.relative(root, at(name))}`
      if (names.includes("SKILL.md") && info(at("SKILL.md"))?.isFile()) {
        // With all that the skill brings, unless that is the whole project.
        if (inside(folder, directory)) add(called("SKILL.md"), at("SKILL.md"), false)
        else add(called("."), folder, true)
        continue
      }
      if (depth === 0) for (const name of names) if (name.endsWith(".md")) add(called(name), at(name), false)
      if (depth < 6) queue.push(...names.map((name) => ({ folder: at(name), depth: depth + 1 })))
    }
  }
  const digested = (file: string, found: Stats) => {
    left.bytes -= found.size
    if (left.bytes < 0) throw new Error("too much to check")
    return digest(file, found)
  }
  try {
    const folder = path.join(directory, Brand.configDirectory)
    add(Brand.configDirectory, folder, true)
    for (const [base, name] of [directory, folder].flatMap((base) =>
      Brand.configNames.map((name): [string, string] => [base, name]),
    )) {
      const file = path.join(base, name)
      if (!info(file)?.isFile()) continue
      add(path.relative(directory, file), file, false)
      const text = readFileSync(file, "utf8")
      for (const value of skillFolders(text, base))
        for (const target of new Set([path.resolve(base, value), path.resolve(directory, value)]))
          if (!path.isAbsolute(value) || inside(directory, target) || inside(real(directory), target))
            addSkills(`skills ${value}`, target)
      for (const value of named(text))
        for (const from of new Set([base, directory])) {
          const target = path.resolve(from, value)
          // A program such as `/usr/bin/node` is the computer's, not the project's.
          if (path.isAbsolute(value) && !inside(directory, target)) continue
          // Of a folder only plugins and skills count: a server's working folder can be the whole project.
          add(`names ${value}`, target, !inside(target, directory) && isExtension(target))
        }
    }
    return hash.digest("hex")
  } catch {
    return undefined
  }
}

const inside = (parent: string, child: string) => {
  const relative = path.relative(parent, child)
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

/** A plugin, a skill, or a folder with skills in it. */
const isExtension = (directory: string) => {
  if (!info(directory)?.isDirectory()) return false
  const has = (...names: string[]) => info(path.join(directory, ...names))?.isFile() === true
  return (
    ["package.json", "SKILL.md", "index.ts", "index.js"].some((name) => has(name)) ||
    readdirSync(directory).some((name) => has(name, "SKILL.md"))
  )
}

type Entry =
  | "refused"
  | "trusted"
  | { readonly trusted: string; readonly addresses?: Readonly<Record<string, boolean>> }

function entries(store: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(readFileSync(store, "utf8"))
    return typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : {}
  } catch {
    // A file that cannot be read counts as no answers.
    return {}
  }
}

const approved = (entry: unknown) =>
  typeof entry === "object" && entry !== null && "trusted" in entry && typeof entry.trusted === "string"
    ? entry.trusted
    : undefined

/**
 * The answer that still counts. `as` is the directory that was asked about, when it is not the same one: a worktree has
 * the answer of its main checkout while it brings the same settings.
 */
export function answer(store: string, directory: string, as: string = directory): Answer | undefined {
  const entry = entries(store)[real(as)]
  if (entry === "refused") return "refused"
  const known = approved(entry)
  return known !== undefined && known === checksum(directory) ? "trusted" : undefined
}

/**
 * The user's answers about the places on other computers that the settings name, by their address. They end with the yes
 * to the settings, and `allowsAll` gives none.
 */
export function addresses(store: string, directory: string, as: string = directory): Readonly<Record<string, boolean>> {
  if (answer(store, directory, as) !== "trusted") return {}
  const entry = entries(store)[real(as)]
  const known = typeof entry === "object" && entry !== null && "addresses" in entry ? entry.addresses : undefined
  return typeof known === "object" && known !== null
    ? Object.fromEntries(Object.entries(known).filter(([, value]) => typeof value === "boolean"))
    : {}
}

/** Whether there was a yes that no longer counts, also one from 1.0.0, which kept no checksum. */
export const lapsed = (store: string, directory: string) => {
  const entry = entries(store)[real(directory)]
  return (entry === "trusted" || approved(entry) !== undefined) && answer(store, directory) === undefined
}

/** `settings` is the checksum of what was shown, so that a change made while the question was open is not approved. */
export function save(
  store: string,
  directories: readonly {
    readonly directory: string
    readonly settings: string | undefined
    readonly addresses?: Readonly<Record<string, boolean>>
  }[],
  value: Answer,
) {
  const next = new Map(Object.entries(entries(store)))
  for (const { directory, settings, addresses } of directories) {
    const entry: Entry | undefined =
      value === "refused"
        ? value
        : settings === undefined
          ? undefined
          : { trusted: settings, ...(addresses ? { addresses } : {}) }
    if (entry === undefined) next.delete(real(directory))
    else next.set(real(directory), entry)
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
