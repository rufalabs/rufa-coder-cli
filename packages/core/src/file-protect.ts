export * as FileProtect from "./file-protect.js"

import { Brand } from "@rufa-coder/util/brand"
import { FSUtil } from "@rufa-coder/util/fs-util"
import type path from "path"

/** Why an edit needs its own approval: the file is outside the project, or it can run commands or change what may run. */
export type Reason = "outside" | "settings"

const shellProfiles = new Set([
  ".zshrc",
  ".zprofile",
  ".zshenv",
  ".zlogin",
  ".zlogout",
  ".bashrc",
  ".bash_profile",
  ".bash_login",
  ".bash_logout",
  ".bash_aliases",
  ".profile",
  ".kshrc",
  ".cshrc",
  ".tcshrc",
  ".login",
  "microsoft.powershell_profile.ps1",
  "profile.ps1",
])
const settingFiles = new Set([".gitconfig", ".hgrc", ...Brand.configNames])
/** Directories whose whole contents count, wherever they are in a project. */
const settingDirectories = new Set([".git", ".ssh", ".hg", Brand.configDirectory])
/** Directories below `.config` whose whole contents count, for a project that is a home directory. */
const configDirectories = new Set(["fish", "git", "autostart", "systemd", "rufa-coder", "rufa"])

/** Windows drops trailing dots and spaces from names, and most macOS and Windows disks ignore case. */
const normalize = (segment: string) => segment.replace(/[. ]+$/, "").toLowerCase()

/** Whether a path inside the project, written relative to it, names git, SSH, shell or Rufa Coder settings. */
export function isSetting(relative: string) {
  const segments = relative.split(/[\\/]/).map(normalize)
  const last = segments.at(-1) ?? ""
  if (shellProfiles.has(last) || settingFiles.has(last)) return true
  return segments.some(
    (segment, index) =>
      settingDirectories.has(segment) ||
      segment === "git~1" ||
      (segment === ".config" && configDirectories.has(segments[index + 1] ?? "")) ||
      (segment === "library" && ["launchagents", "launchdaemons"].includes(segments[index + 1] ?? "")),
  )
}

export interface Roots {
  /** The project and the directory the session started in, never the directory the agent changed to. */
  readonly project: readonly string[]
  /** Places the agent may always write, such as its own temporary directory. */
  readonly free: readonly string[]
  readonly rules: path.PlatformPath
}

/** Judges one absolute path. A file reached through a link has two of them, and the stricter answer counts. */
export function reason(file: string, roots: Roots): Reason | undefined {
  if (roots.free.some((root) => FSUtil.contains(root, file, roots.rules))) return undefined
  const inside = roots.project.filter(
    (root) => root !== roots.rules.parse(root).root && FSUtil.contains(root, file, roots.rules),
  )
  if (inside.length === 0) return "outside"
  if (inside.some((root) => isSetting(roots.rules.relative(root, file)))) return "settings"
  return undefined
}
