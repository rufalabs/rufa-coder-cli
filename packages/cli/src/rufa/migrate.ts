import { Brand } from "@rufa-coder/util/brand"
import { RufaFirst } from "@rufa-coder/util/rufa-first"
import { parse, type ParseError } from "jsonc-parser"
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { RufaAccount } from "./account"

/** What was copied and what was left where it is, in words for the user. */
export interface Moved {
  readonly copied: readonly string[]
  readonly left: readonly string[]
}

const folders = [
  ["agents", "agent"],
  ["commands", "command"],
  ["skills", "skill"],
] as const
const limits = { files: 2_000, bytes: 5 * 1024 * 1024 }

/** Copies one settings file and the agents, commands and skills beside it. Nothing that is already there is replaced. */
function copy(input: { readonly from: string; readonly to: string; readonly instructions: readonly string[] }): Moved {
  const copied: string[] = []
  const left: string[] = []
  const settings = RufaFirst.settingNames.map((name) => path.join(input.from, name)).find(isFile)
  if (settings && !Brand.configNames.some((name) => existsSync(path.join(input.to, name)))) {
    const errors: ParseError[] = []
    const old: unknown = parse(readFileSync(settings, "utf8"), errors, { allowTrailingComma: true })
    const next = errors.length > 0 ? { settings: {}, left: ["the whole file: it cannot be read"] } : RufaFirst.settings(old)
    left.push(...next.left.map((name) => `${path.basename(settings)}: ${name}`))
    if (Object.keys(next.settings).length > 0) {
      mkdirSync(input.to, { recursive: true })
      const target = path.join(input.to, Brand.configNames[0]!)
      writeFileSync(target, JSON.stringify(next.settings, null, 2) + "\n", { mode: 0o600, flag: "wx" })
      copied.push(`${path.basename(settings)} → ${target}`)
    }
  }
  for (const [name, old] of folders) {
    const source = [name, old].map((item) => path.join(input.from, item)).find(isDirectory)
    const target = path.join(input.to, name)
    if (!source || existsSync(target)) continue
    const count = { files: 0 }
    copyFolder(source, target, name === "agents", left, count)
    if (count.files > 0) copied.push(`${path.basename(source)}/ → ${target}`)
  }
  for (const name of input.instructions) {
    const source = path.join(input.from, name)
    const target = path.join(input.to, name)
    if (!isFile(source) || existsSync(target)) continue
    mkdirSync(input.to, { recursive: true })
    copyFileSync(source, target, constants.COPYFILE_EXCL)
    copied.push(`${name} → ${target}`)
  }
  return { copied, left }
}

function copyFolder(from: string, to: string, agents: boolean, left: string[], count: { files: number }) {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name)
    const target = path.join(to, entry.name)
    if (entry.isDirectory()) copyFolder(source, target, agents, left, count)
    // Links are not followed: they could lead anywhere.
    if (!entry.isFile()) continue
    if (count.files >= limits.files || lstatSync(source).size > limits.bytes) {
      left.push(source)
      continue
    }
    if (agents && !RufaFirst.agentFileIsSafe(readFileSync(source, "utf8"))) {
      left.push(`${source}: it sets its own permissions`)
      continue
    }
    mkdirSync(to, { recursive: true })
    copyFileSync(source, target, constants.COPYFILE_EXCL)
    count.files++
  }
}

const isFile = (file: string) => lstatSync(file, { throwIfNoEntry: false })?.isFile() === true
const isDirectory = (file: string) => lstatSync(file, { throwIfNoEntry: false })?.isDirectory() === true

/** Once per user: the copy of `~/.config/rufa`. The saved key follows when the server starts (see `RufaPlugin`). */
export function home(input: { readonly config: string; readonly data: string; readonly from?: string }) {
  const from = input.from ?? RufaFirst.directory()
  const record = RufaFirst.record(input.data)
  if (existsSync(record) || path.resolve(from) === path.resolve(input.config)) return undefined
  const known = [...RufaFirst.settingNames, "key"].some((name) => isFile(path.join(from, name)))
  if (!known) return undefined
  const moved = copy({ from, to: input.config, instructions: ["AGENTS.md"] })
  mkdirSync(input.data, { recursive: true })
  writeFileSync(record, JSON.stringify({ settings: true }) + "\n", { mode: 0o600 })
  return { ...moved, from, key: RufaFirst.key(from) !== undefined }
}

/** On request, in a project: `rufa.json` and `.rufa/`. `RUFA.md` needs no copy, it is read as it is. */
export function project(directory: string): Moved {
  const beside = copy({ from: directory, to: directory, instructions: [] })
  const inside = isDirectory(path.join(directory, RufaFirst.projectDirectory))
    ? copy({
        from: path.join(directory, RufaFirst.projectDirectory),
        to: path.join(directory, Brand.configDirectory),
        instructions: [],
      })
    : { copied: [], left: [] }
  return { copied: [...beside.copied, ...inside.copied], left: [...beside.left, ...inside.left] }
}

/** Whether the project has settings of the first Rufa Coder that this program does not read. */
export const projectHasOld = (directory: string) =>
  !Brand.configNames.some((name) => existsSync(path.join(directory, name))) &&
  !existsSync(path.join(directory, Brand.configDirectory)) &&
  [directory, path.join(directory, RufaFirst.projectDirectory)].some((folder) =>
    RufaFirst.settingNames.some((name) => isFile(path.join(folder, name))),
  )

const lines = (items: readonly string[]) => items.map((item) => `  - ${RufaAccount.printable(item)}\n`).join("")

export function describe(moved: Moved) {
  return (
    (moved.copied.length > 0 ? `Copied:\n${lines(moved.copied)}` : "") +
    (moved.left.length > 0
      ? `Not copied, because it could act without asking you or reach other servers:\n${lines(moved.left)}`
      : "")
  )
}

/** At the start of a command. Says what happened on stderr, so that a script's output stays as it is. */
export function atStart(input: { readonly config: string; readonly data: string; readonly args: readonly string[] }) {
  if (["serve", "uninstall", "licenses"].includes(input.args[0] ?? "")) return
  if (input.args.some((arg) => ["--version", "-v", "--help", "-h"].includes(arg))) return
  try {
    const moved = home(input)
    if (!moved) return
    process.stderr.write(
      `Welcome to the new Rufa Coder. Your settings in ${moved.from} stay as they are.\n${describe(moved)}` +
        (moved.key ? "Your saved API key is taken over, too.\n" : "") +
        `Your settings are now in ${input.config}\n\n`,
    )
  } catch (error) {
    // Never a reason not to start.
    process.stderr.write(`The settings of the earlier Rufa Coder could not be copied: ${String(error).slice(0, 200)}\n`)
  }
}

export * as RufaMigrate from "./migrate"
