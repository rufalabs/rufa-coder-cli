/**
 * What a project brings that needs the user's yes, and whether it has it. The question, the formatters and the saved start
 * command all ask here, so that they mean the same by "approved".
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import path from "node:path"
import { parse } from "jsonc-parser"
import { Brand } from "./brand.js"
import { FSUtil } from "./fs-util.js"
import { ProjectSettings } from "./project-settings.js"
import { ProjectTrust } from "./project-trust.js"

/** `none`: nothing to approve. `waiting`: something has no yes, also when the answer was no. */
export type State = "none" | "approved" | "waiting"

export const real = (file: string) => {
  try {
    return realpathSync.native(file)
  } catch {
    return path.resolve(file)
  }
}

export function ancestors(directory: string): string[] {
  const parent = path.dirname(directory)
  return parent === directory ? [directory] : [directory, ...ancestors(parent)]
}

const hasEntries = (directory: string) => {
  try {
    return readdirSync(directory).length > 0
  } catch {
    return false
  }
}

function read(file: string): Record<string, unknown> {
  try {
    const value: unknown = parse(readFileSync(file, "utf8"), [], { allowTrailingComma: true })
    return typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : {}
  } catch {
    return {}
  }
}

const extensions = ["plugin", "plugins", "agent", "agents", "mode", "modes", "command", "commands", "skill", "skills"]

/** The settings of one directory, as the server reads them. `config` is the folder of the user's own settings. */
export function settings(directory: string, config: string) {
  const own = real(config)
  const folder = path.join(directory, Brand.configDirectory)
  const mine = real(folder) === own
  const files = [
    ...Brand.configNames.map((name) => path.join(directory, name)),
    ...(mine ? [] : Brand.configNames.map((name) => path.join(folder, name))),
  ].filter((file) => existsSync(file) && path.dirname(real(file)) !== own)
  const limited = files.map((file) => ProjectSettings.limit(read(file)))
  const contents = limited.map((item) => item.settings)
  const unused = [...new Set(limited.flatMap((item) => item.unused))]
  const folders = mine ? [] : extensions.filter((name) => hasEntries(path.join(folder, name)))
  const models = contents.flatMap(ProjectSettings.models)
  return {
    ...{ folder, files, contents, unused, folders, models },
    asks:
      folders.length > 0 ||
      unused.length > 0 ||
      models.length > 0 ||
      contents.some((content) => ProjectTrust.restricted(content).length > 0),
  }
}

/**
 * The state of a directory and everything above it. A yes only counts for the project when it was given within `root`: one
 * for a folder above says nothing about a project that was put into it.
 */
export function of(input: {
  readonly directory: string
  readonly root: string
  readonly config: string
  readonly allowed: (directory: string) => boolean
}): State {
  const root = real(input.root)
  const asking = ancestors(real(input.directory)).filter((directory) => settings(directory, input.config).asks)
  if (!asking.every(input.allowed)) return "waiting"
  return asking.some((directory) => FSUtil.contains(root, directory)) ? "approved" : "none"
}

export * as ProjectState from "./project-state.js"
