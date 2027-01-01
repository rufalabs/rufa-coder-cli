/**
 * The one way in which Rufa Coder starts git by itself.
 *
 * A repository can name programs in its settings: hooks, filters, a file watcher, converters, ssh and credential commands, and
 * with each version of git there are more. So git never reads the settings of a repository here. For each call it gets a
 * folder of our own in place of `.git`: links to the objects, branches, history and index, and a settings file that we write,
 * with the few plain values in `plain` below. Whatever else the repository sets does not exist for git. The user's own
 * settings still apply. The folder is made for the call and removed after it, so it is never out of date, and two calls share
 * nothing. Git only reads through it; what it writes, it writes to the real place, with its usual lock.
 *
 * The repository is found without git as well: its folder is the one that holds `.git`, whatever `core.worktree` says.
 */
export * as SafeGit from "./safe.js"

import { randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Global } from "@rufa-coder/util/global"
import type { AppProcess } from "@rufa-coder/util/process"
import { Rufa } from "@rufa-coder/util/rufa"
import { visible } from "@rufa-coder/util/visible"
import { Effect, Schema } from "effect"
import { ChildProcess } from "effect/process"
import { darwinDeveloperDirs, resolveGitExecutable } from "../util/git-executable.js"
import { TrustedExecutable } from "@rufa-coder/util/trusted-executable"

/** A repository that git cannot be used for safely. The message is a sentence for the user. */
export class Unusable extends Schema.TaggedError<Unusable>()("SafeGit.Unusable", { message: Schema.String }) {}

export interface Place {
  /** The folder that holds `.git`. */
  readonly worktree: string
  readonly gitDirectory: string
  /** The same, or for a linked working copy the one of the main one. */
  readonly commonDirectory: string
}

/** The oldest version that the tests ran with. */
export const oldest = [2, 25] as const

// Without waiting in between: these are a few small steps before each start of git.
const attempt = <A>(step: () => A) => {
  try {
    return step()
  } catch {
    return undefined
  }
}
const text = (file: string) => attempt(() => fs.readFileSync(file, "utf8"))
const real = (file: string) => attempt(() => fs.realpathSync.native(file))

/** The repository of a folder. A folder that looks like a repository but has no `.git` around it is none. */
export function find(start: string): Place | undefined {
  for (let folder = real(start) ?? path.resolve(start); ; folder = path.dirname(folder)) {
    const found = open(folder)
    if (found) return found
    if (path.dirname(folder) === folder) return undefined
  }
}

function open(worktree: string): Place | undefined {
  const dot = path.join(worktree, ".git")
  const info = attempt(() => fs.statSync(dot))
  if (!info) return undefined
  const named = info.isFile() ? text(dot)?.match(/^gitdir:\s*(.+?)\s*$/m)?.[1] : dot
  if (named === undefined) return undefined
  const gitDirectory = real(path.resolve(worktree, named))
  if (!gitDirectory || !fs.existsSync(path.join(gitDirectory, "HEAD"))) return undefined
  const common = text(path.join(gitDirectory, "commondir"))?.trim()
  const commonDirectory = common ? real(path.resolve(gitDirectory, common)) : gitDirectory
  if (!commonDirectory || !fs.existsSync(path.join(commonDirectory, "objects"))) return undefined
  return { worktree, gitDirectory, commonDirectory }
}

/** The settings of a repository that are only values: none names a program, a file or a place that git goes to. */
const plain = new Set([
  ...[
    "core.filemode",
    "core.ignorecase",
    "core.precomposeunicode",
    "core.symlinks",
    "core.trustctime",
    "core.checkstat",
  ],
  ...["core.autocrlf", "core.eol", "core.sparsecheckout", "core.sparsecheckoutcone", "index.sparse"],
  ...["extensions.objectformat", "extensions.refstorage"],
])
/** Changes of the format that do not matter for what is done here. Another one may mean anything. */
const harmlessFormats = new Set(["noop", "partialclone", "preciousobjects", "worktreeconfig", "relativeworktrees"])

type Entry = readonly [name: string, value: string]
const known = new Map<string, { readonly stamp: string; readonly entries: readonly Entry[] }>()

const stamp = (file: string) => {
  const info = attempt(() => fs.statSync(file, { bigint: true }))
  return info ? [info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":") : "missing"
}

/** Of a repository's own settings the plain ones and the addresses of its remotes, which are only text here. */
export const settings = Effect.fn("SafeGit.settings")(function* (proc: AppProcess.Interface, place: Place) {
  const files = [
    ...new Set([path.join(place.commonDirectory, "config"), path.join(place.gitDirectory, "config.worktree")]),
  ]
  const key = files.join("\0")
  const now = files.map(stamp).join("\0")
  const cached = known.get(key)
  if (cached?.stamp === now) return cached.entries
  const entries: Entry[] = []
  for (const file of files) {
    if (!fs.existsSync(file)) continue
    // `--file` reads this file alone: no include, and nothing of it takes effect.
    const result = yield* start(
      proc,
      [place.worktree],
      ["config", "--file", file, "--no-includes", "--null", "--list"],
      {
        cwd: path.parse(place.worktree).root,
      },
    )
    if (result.exitCode !== 0)
      return yield* new Unusable({
        message: `Git cannot read the settings of this repository: ${visible(result.stderr.toString("utf8").replace(/\s+/g, " ").trim()).slice(0, 300)}`,
      })
    for (const item of result.stdout.toString("utf8").split("\0").filter(Boolean)) {
      const at = item.indexOf("\n")
      entries.push(at === -1 ? [item, "true"] : [item.slice(0, at), item.slice(at + 1)])
    }
  }
  const format = entries.flatMap(([name]) => (name.startsWith("extensions.") ? [name.slice("extensions.".length)] : []))
  const unknown = format.find((name) => !plain.has(`extensions.${name}`) && !harmlessFormats.has(name))
  if (unknown !== undefined)
    return yield* new Unusable({ message: "This git repository has a format that Rufa Coder does not know." })
  const kept = entries.filter(([name]) => plain.has(name) || /^remote\..+\.(?:url|fetch)$/s.test(name))
  if (known.size > 500) known.clear()
  known.set(key, { stamp: now, entries: kept })
  return kept
})

/** The value of a setting, when it is one of the plain ones. */
export const setting = (entries: readonly Entry[], name: string) => entries.findLast((entry) => entry[0] === name)?.[1]

function write(entries: readonly Entry[]) {
  const quoted = (value: string) =>
    `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n").replaceAll("\t", "\\t")}"`
  const lines = entries.flatMap(([name, value]) => {
    const first = name.indexOf(".")
    const last = name.lastIndexOf(".")
    const section =
      first === last ? name.slice(0, first) : `${name.slice(0, first)} ${quoted(name.slice(first + 1, last))}`
    // A section cannot hold these, so it is none that git wrote.
    return /[\n\0]/.test(section) ? [] : [`[${section}]\n\t${name.slice(last + 1)} = ${quoted(value)}\n`]
  })
  const version = entries.some(([name]) => name.startsWith("extensions.")) ? 1 : 0
  return `[core]\n\trepositoryformatversion = ${version}\n\tbare = false\n${lines.join("")}`
}

const shared = ["objects", "refs", "packed-refs", "reftable", "shallow", "info", "logs"]
const own = [
  "index",
  "logs",
  "refs",
  "reftable",
  "info",
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "rebase-merge",
]

/**
 * The content of a large file (Git LFS) on this computer. Only a real file within the repository's own store counts: a project
 * can bring a link there, and then a working copy would get the content of any file of the user.
 */
export function large(commonDirectory: string, oid: string): string | undefined {
  const file = path.join(commonDirectory, "lfs", "objects", oid.slice(0, 2), oid.slice(2, 4), oid)
  return /^[0-9a-f]{64}$/.test(oid) &&
    real(file) === path.join(real(commonDirectory) ?? commonDirectory, path.relative(commonDirectory, file))
    ? file
    : undefined
}

/** Where the folders are: only the user can look into it. */
export const root = () => path.join(Global.Path.tmp, "git")

function build(place: Place, entries: readonly Entry[], more: readonly string[], oids: readonly string[]) {
  const folder = path.join(root(), randomUUID())
  const link = (from: string, names: readonly string[], to: string) => {
    const wanted = new Set(names)
    for (const name of fs.readdirSync(from))
      if (wanted.has(name) || name.startsWith("sharedindex."))
        fs.symlinkSync(path.join(from, name), path.join(to, name))
  }
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  // Only a link to `refs/…` may be HEAD, so it is copied.
  const head = (from: string, to: string) =>
    fs.writeFileSync(path.join(to, "HEAD"), fs.readFileSync(path.join(from, "HEAD")), { mode: 0o600 })
  head(place.gitDirectory, folder)
  const linked = place.gitDirectory !== place.commonDirectory
  const common = linked ? path.join(folder, "common") : folder
  if (linked) {
    fs.mkdirSync(common, { mode: 0o700 })
    fs.writeFileSync(path.join(folder, "commondir"), "common\n")
    attempt(() => head(place.commonDirectory, common))
    link(place.gitDirectory, own, folder)
  }
  link(place.commonDirectory, linked ? [...shared, ...more] : [...shared, ...own, ...more], common)
  // What git-lfs writes stays in this folder. It sees of the repository only the content that is asked for here.
  for (const oid of oids) {
    const file = large(place.commonDirectory, oid)
    if (file === undefined) continue
    const to = path.join(common, "lfs", "objects", oid.slice(0, 2), oid.slice(2, 4))
    fs.mkdirSync(to, { recursive: true, mode: 0o700 })
    attempt(() => fs.symlinkSync(file, path.join(to, oid)))
  }
  fs.writeFileSync(path.join(common, "config"), write(entries), { mode: 0o600 })
  return folder
}

/** Removes folders of calls that were cut off, for example when the computer was switched off. */
export function sweep(now = Date.now()) {
  for (const name of attempt(() => fs.readdirSync(root())) ?? []) {
    const folder = path.join(root(), name)
    const info = attempt(() => fs.lstatSync(folder))
    if (info && now - info.mtimeMs > 24 * 60 * 60_000)
      attempt(() => fs.rmSync(folder, { recursive: true, force: true }))
  }
}

/** Settings of ours that count more than the user's: nothing starts by itself, and nothing waits for a person. */
const fixed = [
  "--no-optional-locks",
  ...["core.hooksPath=/dev/null", "core.fsmonitor=false", "log.showSignature=false", "submodule.recurse=false"],
  ...["core.longpaths=true", "core.quotepath=false", "gc.auto=0", "maintenance.auto=false"],
  // Large files: a project names the server they come from, so none is asked, not even the usual one. This is no address at
  // all, and it counts more than what `.lfsconfig` says. What is on this computer already is still used.
  ...["lfs.url=none://", "lfs.pushurl=none://", "lfs.standalonetransferagent=", "lfs.locksverify=false"],
].flatMap((item) => (item.startsWith("--") ? [item] : ["-c", item]))

/** What could lead git to another repository or start something, by its name. */
const removed = Object.fromEntries(
  [
    ...[
      "DIR",
      "WORK_TREE",
      "COMMON_DIR",
      "INDEX_FILE",
      "OBJECT_DIRECTORY",
      "ALTERNATE_OBJECT_DIRECTORIES",
      "NAMESPACE",
    ],
    ...[
      "CONFIG",
      "CONFIG_PARAMETERS",
      "CONFIG_COUNT",
      "EXTERNAL_DIFF",
      "DIFF_OPTS",
      "EXEC_PATH",
      "TEMPLATE_DIR",
      "PREFIX",
    ],
    ...["EDITOR", "SEQUENCE_EDITOR", "PAGER", "ATTR_SOURCE", "GRAFT_FILE", "SHALLOW_FILE", "REPLACE_REF_BASE"],
  ].map((name) => [`GIT_${name}`, undefined]),
)

const executables = new Map<string, string | undefined>()
/** The user's git; see TrustedExecutable. */
export function executable(projects: readonly string[]) {
  const key = TrustedExecutable.searchPath(projects)
  if (!executables.has(key)) {
    const found = TrustedExecutable.find("git", projects)
    // On a Mac the usual one only looks for the real one, which is faster to start directly. Always with its full path.
    const direct =
      found && process.platform === "darwin"
        ? resolveGitExecutable("darwin", found, { developerDirs: darwinDeveloperDirs() })
        : found
    executables.set(key, direct && path.isAbsolute(direct) ? direct : found)
  }
  return executables.get(key)
}

export interface Options {
  readonly cwd: string
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly stdin?: string | Uint8Array | undefined
  readonly maxOutputBytes?: number | undefined
}

const versions = new Map<string, readonly number[] | undefined>()

/** Starts git without a repository. Only for this file and for folders that Rufa Coder made itself. */
export const start = Effect.fnUntraced(function* (
  proc: AppProcess.Interface,
  projects: readonly string[],
  args: readonly string[],
  options: Options,
) {
  const program = executable(projects)
  if (program === undefined) return yield* new Unusable({ message: "Git is not installed on this computer." })
  const environment = {
    ...removed,
    ...Rufa.withoutKeys(process.env),
    PATH: TrustedExecutable.searchPath(projects),
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_LAZY_FETCH: "1",
    // One that is not here stays the small file that stands for it.
    GIT_LFS_SKIP_DOWNLOAD_ERRORS: "1",
    GIT_ALLOW_PROTOCOL: TrustedExecutable.git.protocols,
    ...options.env,
  }
  const run = (rest: readonly string[], cwd: string) =>
    proc.run(
      ChildProcess.make(program, [...rest], {
        cwd,
        env: environment,
        extendEnv: true,
        ...(options.stdin === undefined ? { stdin: "ignore" as const } : {}),
      }),
      { ...(options.stdin === undefined ? {} : { stdin: options.stdin }), maxOutputBytes: options.maxOutputBytes },
    )
  if (!versions.has(program)) {
    const said = yield* run(["--version"], path.parse(options.cwd).root).pipe(Effect.option)
    const found = said._tag === "Some" ? said.value.stdout.toString("utf8").match(/(\d+)\.(\d+)/) : null
    versions.set(program, found ? [Number(found[1]), Number(found[2])] : undefined)
  }
  const version = versions.get(program)
  if (!version || version[0]! < oldest[0] || (version[0] === oldest[0] && version[1]! < oldest[1]))
    return yield* new Unusable({
      message: `Rufa Coder needs git ${oldest.join(".")} or newer${version ? `, and this is ${version.join(".")}` : ""}.`,
    })
  return yield* run([...fixed, ...outside(args)], options.cwd)
})

/**
 * A repository inside is never looked into: git would start a second git there, which reads its settings. An option, since a
 * project's `.gitmodules` counts more than a setting.
 */
const outside = (args: readonly string[]) => {
  const at = args.findIndex((item) => ["status", "diff", "diff-files", "diff-index"].includes(item))
  return at === -1 ? args : [...args.slice(0, at + 1), "--ignore-submodules=dirty", ...args.slice(at + 1)]
}

/** Runs a command for a repository; see above. `more` names further parts of it that the command needs. */
export const run = Effect.fn("SafeGit.run")(function* (
  proc: AppProcess.Interface,
  place: Place,
  args: readonly string[],
  options: Options & {
    readonly more?: readonly string[]
    readonly entries?: readonly Entry[]
    /** Large files whose content the command needs; see `large`. */
    readonly large?: readonly string[]
  },
) {
  const entries = [...(yield* settings(proc, place)), ...(options.entries ?? [])]
  return yield* Effect.acquireUseRelease(
    Effect.try({
      try: () => build(place, entries, options.more ?? [], options.large ?? []),
      catch: () => new Unusable({ message: "Rufa Coder cannot open this git repository." }),
    }),
    (folder) =>
      start(proc, [place.worktree], args, {
        ...options,
        env: { GIT_DIR: folder, GIT_WORK_TREE: place.worktree, ...options.env },
      }),
    (folder) => Effect.sync(() => void attempt(() => fs.rmSync(folder, { recursive: true, force: true }))),
  )
})
