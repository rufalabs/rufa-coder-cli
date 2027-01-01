/**
 * The start command that the user saved for a project. It belongs to one folder on this computer and the repository in it.
 * Other folders can have the same project ID, since that comes from an address which a repository writes into its own
 * settings, so the ID says nothing about whose scripts the command would start.
 */
export * as StartCommand from "./start-command.js"

import fs from "node:fs"
import path from "node:path"
import { SafeGit } from "../git/safe.js"

export interface Saved {
  /** The folder by its real path. */
  readonly directory: string
  /** Its repository: another one that is put in the same place is not the same. */
  readonly repository: string
  readonly start: string
}
/** `start` alone is from before 1.0.1, which did not keep the folder. */
export interface Stored {
  readonly start?: string
  readonly saved?: readonly Saved[]
}

const attempt = <A>(step: () => A) => {
  try {
    return step()
  } catch {
    return undefined
  }
}
const real = (directory: string) => attempt(() => fs.realpathSync.native(directory))
const identity = (folder: string) =>
  attempt(() => {
    const info = fs.statSync(folder, { bigint: true })
    return [folder, info.ino, info.birthtimeNs].join(":")
  })

/**
 * The folder that a command is saved for, when it is the top of a repository or no repository at all. For a working copy that
 * the repository made itself it is the main one.
 */
function place(directory: string) {
  const folder = real(directory)
  if (folder === undefined) return undefined
  const found = SafeGit.find(folder)
  const repository = identity(found ? found.commonDirectory : folder)
  if (repository === undefined) return undefined
  const linked = found !== undefined && isLinked(found)
  const main =
    linked && path.basename(found.commonDirectory) === ".git" ? path.dirname(found.commonDirectory) : undefined
  return { directory: main ?? found?.worktree ?? folder, repository, linked }
}

/** Whether the repository itself names this folder as one of its working copies. Any folder can say so of itself. */
const isLinked = (found: SafeGit.Place) => {
  // An entry anywhere else was not made by the repository, whatever it says.
  if (path.dirname(found.gitDirectory) !== path.join(found.commonDirectory, "worktrees")) return false
  const named = attempt(() => fs.readFileSync(path.join(found.gitDirectory, "gitdir"), "utf8").trim())
  return named !== undefined && real(path.dirname(path.resolve(found.gitDirectory, named))) === found.worktree
}

/** The one folder that is meant when nobody names it, undefined when these are different repositories or none is there. */
export function only(directories: readonly string[]) {
  const places = directories.flatMap((directory) => place(directory) ?? [])
  return new Set(places.map((item) => item.repository)).size === 1 ? places[0]!.directory : undefined
}

/** `directory` is undefined when it is not clear which folder the user means: then the command is kept but does not run. */
export function save(stored: Stored | null, directory: string | undefined, start: string): Stored | null {
  if (directory === undefined) return start ? { ...stored, start } : null
  const here = place(directory)
  const others = (stored?.saved ?? []).filter((item) => item.directory !== here?.directory)
  const saved = start && here ? [...others, { directory: here.directory, repository: here.repository, start }] : others
  // A folder that is not there cannot be told from another one later, so the command is kept but does not run.
  const loose = start && !here ? { start } : {}
  return saved.length > 0 || loose.start ? { ...loose, ...(saved.length > 0 ? { saved } : {}) } : null
}

/** What is saved for a folder, to show it. */
export function shown(stored: Stored | null, directory: string) {
  const folder = place(directory)?.directory ?? directory
  return stored?.saved?.find((item) => item.directory === folder)?.start ?? stored?.start
}

/** What may run in a new working copy of `source`, or why nothing does. */
export function of(
  stored: Stored | null,
  source: string,
): { readonly start: string } | { readonly notice: string } | undefined {
  const here = place(source)
  const found = stored?.saved?.find(
    (item) => item.repository === here?.repository && (item.directory === here.directory || here.linked),
  )
  if (found) return { start: found.start.trim() }
  if (stored?.start?.trim())
    return {
      notice:
        "The start command of this project was not run. Rufa Coder does not know which folder it is for: it was saved in an older Rufa Coder, or for several folders with the same git address. Save it again in this folder to use it.",
    }
  if (stored?.saved?.length)
    return {
      notice:
        "The start command of this project was not run. It was saved for another folder. Save it again for this one to use it here.",
    }
  return undefined
}

export const waiting = (directory: string) =>
  `The start command of this project was not run, because the project brings settings that you have not approved. To look at them, run \`rufa trust\` in ${directory}`
