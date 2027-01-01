export * as ProjectFile from "./project-file.js"

import { Brand } from "@rufa-coder/util/brand"
import { FSUtil } from "@rufa-coder/util/fs-util"
import { containsDirectory } from "@rufa-coder/util/path"
import { Effect } from "effect"
import path from "path"
import { InstructionDiscovery } from "./instruction-discovery.js"
import { PermissionPolicy } from "./permission/policy.js"

interface Place {
  readonly files: { readonly realpath?: (file: string) => Effect.Effect<string, unknown> }
  readonly path: path.PlatformPath
}

/**
 * Whether a file may be used without a question. Instructions, agents, commands and skills go to the model like that,
 * and `{file:…}` in settings can go anywhere, while a project decides itself what it names and where its links lead. So
 * a file in the project counts only when reading it needs no question, and one outside that a link leads to only when it
 * is an instruction or skill file. `named` is for what the project's own settings name: nothing outside it then.
 */
export const usable = Effect.fnUntraced(function* (place: Place, target: string, root: string, named = false) {
  const { files, path: rules } = place
  const resolve = (value: string) =>
    files.realpath ? files.realpath(value).pipe(Effect.orElseSucceed(() => value)) : Effect.succeed(value)
  const real = yield* resolve(target)
  const project = yield* resolve(root)
  const inside = containsDirectory(root, target) || containsDirectory(project, target)
  // What lies outside, and no project named, is the user's own.
  if (!inside && !named) return true
  if (containsDirectory(project, real) && ![target, real].some(PermissionPolicy.isSecretFile)) return true
  const name = rules.basename(real)
  if (inside && (InstructionDiscovery.isFilename(name) || name.toLowerCase() === "skill.md")) return true
  yield* Effect.logWarning("file of the project skipped: it can hold secrets or is outside the project", {
    path: target,
  })
  return false
})

/** The same for files on this computer, by its own file system. */
export const local = (fs: FSUtil.Interface, target: string, root: string, named?: boolean) =>
  usable({ files: { realpath: (file) => fs.realPath(file) }, path }, target, root, named)

/** The folder that a project's settings belong to, for the folder that they are in. */
export const owner = (settings: string) =>
  path.basename(settings) === Brand.configDirectory ? path.dirname(settings) : settings

/** The folder that they may take files from: the project, or their own when they are above it or there is no project. */
export function root(project: string, settings: string) {
  const folder = owner(settings)
  return path.parse(project).root !== project && FSUtil.contains(project, folder) ? project : folder
}
