/**
 * Programs that Rufa Coder starts by itself. They come from the user's PATH, never from a project: not through an entry
 * such as `.` or `node_modules/.bin`, which means another folder in each project, and not through one inside the project.
 */
export * as TrustedExecutable from "./trusted-executable.js"

import { accessSync, constants, existsSync, realpathSync, statSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { FSUtil } from "./fs-util.js"
import { Rufa } from "./rufa.js"

const real = (directory: string) => {
  try {
    return realpathSync(directory)
  } catch {
    return path.resolve(directory)
  }
}

/** The user's home folder and those around it are not a project because somebody opened them. */
const holdsHome = (folder: string) =>
  FSUtil.contains(folder, os.homedir()) || FSUtil.contains(folder, real(os.homedir()))

/** The folder and every repository around it: `node_modules/.bin` lies at the top, also for work in a subfolder. */
function around(folder: string) {
  const found = [folder]
  for (let current = path.dirname(folder); path.dirname(current) !== current; current = path.dirname(current))
    if (existsSync(path.join(current, ".git")) && !holdsHome(current)) found.push(current)
  return found
}
const places = (folder: string) => [...new Set([...around(folder), ...around(real(folder))])]

const known = new Set<string>()
/**
 * Remembers a folder that the user works in. One server serves many projects, and its PATH can come from any of them, so a
 * program is not taken from any project that was opened.
 */
export const opened = (folder: string) => {
  // Nor are the folders of the system, which would leave no program for any project.
  if (!holdsHome(folder) && !FSUtil.contains(folder, "/usr/bin")) for (const item of places(folder)) known.add(item)
}

const avoided = (projects: readonly string[]) => [
  ...new Set([...projects.filter((item) => path.parse(item).root !== item).flatMap(places), ...known]),
]

const inside = (projects: readonly string[], item: string) => projects.some((project) => FSUtil.contains(project, item))

/** The PATH without entries that a project decides about. A program that is started gets this one, too. */
export function searchPath(projects: readonly string[], value = process.env.PATH ?? process.env.Path ?? "") {
  const avoid = avoided(projects)
  return value
    .split(path.delimiter)
    .filter((entry) => path.isAbsolute(entry))
    .filter((entry) => {
      // Resolved once for each entry: this runs for every git command, and a server knows many projects.
      const ways = [...new Set([entry, real(entry)])]
      // Always a project's, also of one that was not opened yet. What is installed for all projects has its programs elsewhere.
      if (ways.some((item) => item.split(path.sep).includes("node_modules"))) return false
      return !ways.some((item) => inside(avoid, item))
    })
    .join(path.delimiter)
}

const isProgram = (file: string) => {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

/** The full path of a program, undefined when it is not there or only a project has it. `more` is a folder of our own. */
export function find(name: string, projects: readonly string[], more?: string): string | undefined {
  if (name.includes(path.sep)) return path.isAbsolute(name) && isProgram(name) ? name : undefined
  const avoid = avoided(projects)
  return [...searchPath(projects).split(path.delimiter).filter(Boolean), ...(more ? [more] : [])]
    .map((folder) => path.join(folder, name))
    .find((file) => isProgram(file) && !inside(avoid, real(file)))
}

/** The ways in which git may reach another computer, which only references and plugins do. Changed by tests alone. */
export const git = { protocols: "https:ssh" }

/**
 * What a program that Rufa Coder starts by itself gets: the user's environment without any key, and a PATH that no project has
 * a say in. `keep` is for a key that the program is for.
 */
export const environment = (projects: readonly string[], keep: readonly string[] = []) => ({
  ...Rufa.withoutKeys(process.env, keep),
  PATH: searchPath(projects),
})
