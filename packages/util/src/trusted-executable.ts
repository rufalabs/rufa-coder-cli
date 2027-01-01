/**
 * Programs that Rufa Coder starts by itself. They come from the user's PATH, never from a project: not through an entry
 * such as `.` or `node_modules/.bin`, which means another folder in each project, and not through one inside the project.
 */
export * as TrustedExecutable from "./trusted-executable.js"

import { accessSync, constants, realpathSync, statSync } from "node:fs"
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

/** The PATH without entries that a project decides about. A program that is started gets this one, too. */
export function searchPath(projects: readonly string[], value = process.env.PATH ?? process.env.Path ?? "") {
  const avoid = projects.filter((item) => path.parse(item).root !== item).flatMap((item) => [item, real(item)])
  return value
    .split(path.delimiter)
    .filter((entry) => path.isAbsolute(entry))
    .filter(
      (entry) => !avoid.some((project) => FSUtil.contains(project, entry) || FSUtil.contains(project, real(entry))),
    )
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
  return [...searchPath(projects).split(path.delimiter).filter(Boolean), ...(more ? [more] : [])]
    .map((folder) => path.join(folder, name))
    .find(
      (file) =>
        isProgram(file) &&
        !projects.some((project) => path.parse(project).root !== project && FSUtil.contains(real(project), real(file))),
    )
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
