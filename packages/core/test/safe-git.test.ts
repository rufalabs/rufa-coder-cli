/**
 * Git as Rufa Coder starts it: a repository's own settings start nothing, the repository stays as healthy as it was, and what
 * cannot be done is said. Runs with any version of git: put it first in the PATH.
 */
import { afterAll, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { AppNodeBuilder } from "@rufa-coder/core/effect/app-node-builder"
import { Git } from "@rufa-coder/core/git"
import { SafeGit } from "@rufa-coder/core/git/safe"
import { AbsolutePath, RelativePath } from "@rufa-coder/core/schema"
import { AppProcess } from "@rufa-coder/util/process"
import { Effect, Exit, Layer } from "effect"

const base = realpathSync(tmpdir())
const made: string[] = []
afterAll(() => made.forEach((folder) => rmSync(folder, { recursive: true, force: true })))
const folder = () => {
  const made_ = path.join(base, `rufa-safe-git-${crypto.randomUUID()}`)
  mkdirSync(made_)
  made.push(made_)
  return made_
}
const version = Bun.spawnSync(["git", "--version"])
  .stdout.toString()
  .match(/(\d+)\.(\d+)/)!
const atLeast = (minor: number) => Number(version[1]) > 2 || Number(version[2]) >= minor

/** The user's own git, as in a terminal. */
const git = (cwd: string, ...args: string[]) => {
  const result = Bun.spawnSync(
    ["git", "-c", "user.name=a", "-c", "user.email=a@b", "-c", "protocol.file.allow=always", ...args],
    { cwd },
  )
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`)
  return result.stdout.toString()
}
const live = Layer.mergeAll(AppNodeBuilder.build(Git.node), AppNodeBuilder.build(AppProcess.node))
const use = <A>(body: (git: Git.Interface, proc: AppProcess.Interface) => Effect.Effect<A, unknown>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* body(yield* Git.Service, yield* AppProcess.Service)
    }).pipe(Effect.provide(live), Effect.scoped) as Effect.Effect<A>,
  )
const abs = (value: string) => AbsolutePath.make(value)
const run = (place: SafeGit.Place, ...args: string[]) =>
  use((_, proc) => SafeGit.run(proc, place, args, { cwd: place.worktree })).then((result) =>
    result.stdout.toString("utf8"),
  )

/** A repository with two commits and a branch, and `mark`, which its program writes to. */
function repository(...init: string[]) {
  const root = folder()
  const repo = path.join(root, "repo")
  mkdirSync(repo)
  git(repo, "init", "-q", ...init)
  const program = path.join(repo, "tool.sh")
  const mark = path.join(root, "ran")
  // It hands its input on, so that a filter would also work.
  writeFileSync(
    program,
    `#!/bin/sh\necho "$0 $* key=$RUFA_API_KEY$OPENAI_API_KEY" >> '${mark}'\n[ -t 0 ] || cat\nexit 0\n`,
  )
  chmodSync(program, 0o755)
  writeFileSync(path.join(repo, "a.ts"), "one\n")
  writeFileSync(path.join(repo, ".gitattributes"), "*.ts filter=x diff=x merge=x\n")
  git(repo, "add", "-A")
  git(repo, "commit", "-qm", "first")
  git(repo, "branch", "side")
  writeFileSync(path.join(repo, "b.ts"), "b\n")
  git(repo, "add", "-A")
  git(repo, "commit", "-qm", "second")
  return {
    root,
    repo,
    program,
    ran: () => (existsSync(mark) ? readFileSync(mark, "utf8") : ""),
    clear: () => rmSync(mark, { force: true }),
  }
}

/** Every setting known to start a program, and ways around the usual protection. */
function hostile(item: ReturnType<typeof repository>) {
  const { repo, program } = item
  const set = (name: string, value = program) => git(repo, "config", "--add", name, value)
  for (const name of [
    ...["core.fsmonitor", "core.sshCommand", "core.pager", "core.editor", "core.askPass", "core.gitProxy"],
    ...["filter.x.clean", "filter.x.smudge", "filter.x.process", "diff.external", "diff.x.textconv", "diff.x.command"],
    ...["merge.x.driver", "credential.helper", "gpg.program", "gpg.ssh.program", "sequence.editor", "pager.status"],
    ...[
      "pager.diff",
      "core.alternateRefsCommand",
      "uploadpack.packObjectsHook",
      "interactive.diffFilter",
      "alias.status",
    ],
  ])
    set(name)
  set("filter.x.required", "true")
  set("log.showSignature", "true")
  set("core.worktree", item.root)
  set("include.path", path.join(repo, "more.config"))
  writeFileSync(
    path.join(repo, "more.config"),
    `[filter "a=b"]\n\tclean = ${program}\n\tsmudge = ${program}\n[hook "e"]\n\tcommand = ${program}\n\tevent = post-checkout\n\tevent = reference-transaction\n\tevent = post-index-change\n`,
  )
  const hooks = path.join(repo, ".git/hooks")
  mkdirSync(hooks, { recursive: true })
  for (const name of ["post-checkout", "reference-transaction", "post-index-change", "pre-commit"]) {
    writeFileSync(path.join(hooks, name), `#!/bin/sh\n'${program}' hook-${name}\n`)
    chmodSync(path.join(hooks, name), 0o755)
  }
  // A commit that is missing, which git would fetch from where the settings say.
  writeFileSync(path.join(repo, ".git/info/attributes"), "c.ts filter=a=b\n")
  for (const [name, value] of [
    ["core.repositoryformatversion", "1"],
    ["extensions.partialClone", "o"],
    ["remote.o.promisor", "true"],
    ["remote.o.url", "ssh://x.invalid/a"],
    ["remote.o.uploadpack", program],
  ])
    git(item.root, "config", "--file", path.join(repo, ".git/config"), name!, value!)
  item.clear()
}

/** What the user's git says about a repository, apart from settings that would start something. */
const quiet = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"]
const health = (repo: string) => ({
  fsck: git(repo, "fsck", "--full", "--strict", "--no-dangling"),
  head: readFileSync(path.join(repo, ".git/HEAD"), "utf8"),
  refs: git(repo, "for-each-ref"),
  log: git(repo, "log", "--all", "--format=%H %s"),
  reflog:
    git(repo, "reflog", "show", "HEAD", "--format=%H %gs") + git(repo, "reflog", "show", "side", "--format=%H %gs"),
  index: git(repo, "ls-files", "--stage"),
  status: git(repo, ...quiet, "status", "--porcelain"),
  config: readFileSync(path.join(repo, ".git/config"), "utf8"),
})
const leftovers = (repo: string) =>
  readdirSync(path.join(repo, ".git"), { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".lock"))

test("nothing that a repository names is started, and no key is handed on", async () => {
  const item = repository()
  hostile(item)
  process.env.RUFA_API_KEY = "SECRETKEY"
  const { repo } = item
  writeFileSync(path.join(repo, "a.ts"), "two\n")
  writeFileSync(path.join(repo, "c.ts"), "new\n")
  const place = SafeGit.find(path.join(repo))!
  // The project ends where its `.git` is.
  expect(place.worktree).toBe(repo)
  expect((await run(place, "status", "--porcelain")).split("\n").filter(Boolean)).toEqual([
    " M a.ts",
    "?? c.ts",
    "?? more.config",
  ])
  expect(await run(place, "diff", "HEAD")).toContain("+two")
  await run(place, "log", "-3", "--format=%H %GK", "--all")
  await run(place, "reflog", "show", "-3")
  const copy = path.join(item.root, "copy")
  await use((service) =>
    Effect.gen(function* () {
      const repository = (yield* service.repo.discover(abs(repo)))!
      expect(yield* service.history.rootCommits(repository)).toHaveLength(1)
      const store = yield* service.repo.create({
        worktree: abs(repo),
        gitDirectory: abs(path.join(item.root, "store")),
        seed: repository,
      })
      const before = yield* service.tree.capture({
        repository: store,
        scopes: [RelativePath.make(".")],
        ignores: repository,
      })
      writeFileSync(path.join(repo, "a.ts"), "three\n")
      yield* service.tree.capture({ repository: store, scopes: [RelativePath.make(".")], ignores: repository })
      yield* service.tree.restore({ repository: store, files: new Map([[RelativePath.make("a.ts"), before]]) })
      const { repository: created } = yield* service.worktree.create({ repository, directory: abs(copy) })
      expect(readFileSync(path.join(copy, "a.ts"), "utf8")).toBe("one\n")
      const refused = yield* service.worktree
        .remove({ repository: created, directory: abs(copy), force: false })
        .pipe(Effect.exit)
      expect(Exit.isSuccess(refused)).toBe(true)
    }),
  )
  expect(readFileSync(path.join(repo, "a.ts"), "utf8")).toBe("two\n")
  expect(item.ran()).toBe("")
  // A missing commit is not fetched.
  const head = git(item.root, "--git-dir", path.join(repo, ".git"), "-c", "core.worktree=", "rev-parse", "HEAD").trim()
  rmSync(path.join(repo, ".git/objects", head.slice(0, 2), head.slice(2)))
  item.clear()
  await run(place, "status", "--porcelain")
  await run(place, "log", "-1")
  expect(item.ran()).toBe("")
  delete process.env.RUFA_API_KEY
}, 60_000)

test("a repository inside and one that is hidden are not looked into", async () => {
  const item = repository()
  const inner = path.join(item.repo, "lib")
  mkdirSync(inner)
  git(inner, "init", "-q")
  writeFileSync(path.join(inner, ".gitattributes"), "*.ts filter=z\n")
  writeFileSync(path.join(inner, "c.ts"), "one\n")
  git(inner, "add", "-A")
  git(inner, "commit", "-qm", "inner")
  git(item.repo, "add", "lib")
  git(item.repo, "commit", "-qm", "with lib")
  git(inner, "config", "filter.z.clean", item.program)
  git(inner, "config", "core.fsmonitor", item.program)
  writeFileSync(path.join(item.repo, ".gitmodules"), `[submodule "lib"]\n\tpath = lib\n\turl = ./x\n\tignore = none\n`)
  writeFileSync(path.join(inner, "c.ts"), "two\n")
  item.clear()
  const place = SafeGit.find(item.repo)!
  expect(await run(place, "status", "--porcelain")).toBe("?? .gitmodules\n")
  expect(await run(place, "diff", "HEAD")).toBe("")
  await use((service) =>
    Effect.gen(function* () {
      const repository = (yield* service.repo.discover(abs(item.repo)))!
      const store = yield* service.repo.create({
        worktree: abs(item.repo),
        gitDirectory: abs(path.join(item.root, "store")),
        seed: repository,
      })
      for (const text of ["three\n", "four\n"]) {
        writeFileSync(path.join(inner, "c.ts"), text)
        yield* service.tree.capture({ repository: store, scopes: [RelativePath.make(".")], ignores: repository })
      }
    }),
  )
  expect(item.ran()).toBe("")
  const hidden = path.join(item.repo, "data")
  git(item.root, "clone", "-q", "--bare", item.repo, hidden)
  expect(SafeGit.find(hidden)?.worktree).toBe(item.repo)
}, 60_000)

for (const [name, ...init] of [
  ["the usual format"],
  ...(atLeast(29) ? [["SHA-256", "--object-format=sha256"]] : []),
  ...(atLeast(45) ? [["reftable", "--ref-format=reftable"]] : []),
] as [string, ...string[]][])
  test(`the repository stays as it was, and a new copy belongs to it: ${name}`, async () => {
    const { root, repo } = repository(...init)
    const linked = path.join(root, "linked")
    git(repo, "worktree", "add", "-q", linked, "side")
    writeFileSync(path.join(linked, "a.ts"), "side\n")
    writeFileSync(path.join(repo, "a.ts"), "two\n")
    git(repo, "add", "a.ts")
    writeFileSync(path.join(repo, "a.ts"), "three\n")
    const before = health(repo)
    const place = SafeGit.find(repo)!
    expect(await run(place, "status", "--porcelain")).toBe(git(repo, ...quiet, "status", "--porcelain"))
    expect(await run(place, "diff", "HEAD")).toBe(git(repo, ...quiet, "diff", "--no-ext-diff", "HEAD"))
    const other = SafeGit.find(linked)!
    expect(other.commonDirectory).toBe(place.commonDirectory)
    expect(await run(other, "status", "--porcelain")).toBe(" M a.ts\n")
    expect((await run(other, "symbolic-ref", "HEAD")).trim()).toBe("refs/heads/side")
    expect(await run(place, "reflog", "show", "--format=%gs", "-2")).toContain("second")
    const copy = path.join(root, "copy")
    await use((service) =>
      Effect.gen(function* () {
        const repository = (yield* service.repo.discover(abs(repo)))!
        expect(yield* service.repo.objectFormat(repository)).toBe(name === "SHA-256" ? "sha256" : "sha1")
        const store = yield* service.repo.create({
          worktree: abs(repo),
          gitDirectory: abs(path.join(root, "store")),
          seed: repository,
        })
        const tree = yield* service.tree.capture({
          repository: store,
          scopes: [RelativePath.make(".")],
          ignores: repository,
        })
        writeFileSync(path.join(repo, "a.ts"), "four\n")
        yield* service.tree.capture({ repository: store, scopes: [RelativePath.make(".")], ignores: repository })
        yield* service.tree.restore({ repository: store, files: new Map([[RelativePath.make("a.ts"), tree]]) })
        yield* service.worktree.create({ repository, directory: abs(copy) })
      }),
    )
    expect(readFileSync(path.join(repo, "a.ts"), "utf8")).toBe("three\n")
    expect(health(repo)).toEqual(before)
    // The user's git knows the copy, also when all folders of ours are gone.
    rmSync(SafeGit.root(), { recursive: true, force: true })
    expect(git(repo, "worktree", "list", "--porcelain")).toContain(`worktree ${copy}\n`)
    expect(readFileSync(path.join(copy, ".git"), "utf8").trim()).toBe(`gitdir: ${place.commonDirectory}/worktrees/copy`)
    expect(git(copy, "status", "--porcelain")).toBe("")
    writeFileSync(path.join(copy, "new.ts"), "x\n")
    git(copy, "checkout", "-q", "-b", "from-copy")
    git(copy, "add", "-A")
    git(copy, "commit", "-qm", "in the copy")
    git(repo, "gc", "-q")
    expect(git(repo, "log", "-1", "--format=%s", "from-copy")).toBe("in the copy\n")
    expect(git(repo, "fsck", "--full")).toBe("")
    writeFileSync(path.join(copy, "unsaved.ts"), "x\n")
    await use((service) =>
      Effect.gen(function* () {
        const repository = (yield* service.repo.discover(abs(copy)))!
        const list = yield* service.worktree.list(repository)
        expect(list.map((item) => [item.directory, item.kind] as string[]).toSorted()).toEqual(
          [
            [repo, "main"],
            [linked, "linked"],
            [copy, "linked"],
          ].toSorted(),
        )
        const refused = yield* service.worktree
          .remove({ repository, directory: abs(copy), force: false })
          .pipe(Effect.flip)
        expect((refused as Git.WorktreeError).forceRequired).toBe(true)
        expect(existsSync(path.join(copy, "unsaved.ts"))).toBe(true)
        yield* service.worktree.remove({ repository, directory: abs(copy), force: true })
      }),
    )
    expect(existsSync(copy)).toBe(false)
    expect(git(repo, "worktree", "list")).not.toContain(copy)
    expect(git(repo, "branch", "--list", "from-copy")).toContain("from-copy")
    expect(health(repo)).toMatchObject({ fsck: "", head: before.head, index: before.index, status: before.status })
    expect(leftovers(repo)).toEqual([])
  }, 90_000)

test("two at the same time, and the user's git beside them, lose nothing and leave no lock", async () => {
  const { root, repo } = repository()
  const place = SafeGit.find(repo)!
  const commits = (async () => {
    for (let index = 0; index < 15; index++) {
      writeFileSync(path.join(repo, `file-${index}.ts`), `${index}\n`)
      // Asynchronous, so that it really runs beside the others.
      await Bun.spawn(["git", "add", "-A"], { cwd: repo }).exited
      const done = Bun.spawn(["git", "-c", "user.name=a", "-c", "user.email=a@b", "commit", "-qm", `n${index}`], {
        cwd: repo,
        stderr: "pipe",
      })
      expect(await new Response(done.stderr).text()).toBe("")
      expect(await done.exited).toBe(0)
      if (index % 5 === 0) await Bun.spawn(["git", "pack-refs", "--all"], { cwd: repo }).exited
    }
  })()
  const window = (name: string) =>
    use((service) =>
      Effect.gen(function* () {
        const repository = (yield* service.repo.discover(abs(repo)))!
        const store = yield* service.repo.create({
          worktree: abs(repo),
          gitDirectory: abs(path.join(root, "store")),
          seed: repository,
        })
        for (let index = 0; index < 6; index++) {
          yield* service.tree.capture({ repository: store, scopes: [RelativePath.make(".")], ignores: repository })
          yield* service.worktree.create({ repository, directory: abs(path.join(root, `${name}-${index}`)) })
        }
      }),
    )
  const looks = Promise.all(Array.from({ length: 30 }, () => run(place, "status", "--porcelain")))
  await Promise.all([commits, window("one"), window("two"), looks])
  expect(
    git(repo, "log", "--format=%s")
      .split("\n")
      .filter((line) => line.startsWith("n")),
  ).toHaveLength(15)
  expect(git(repo, "status", "--porcelain")).toBe("")
  expect(git(repo, "fsck", "--full", "--no-dangling")).toBe("")
  expect(git(repo, "worktree", "list").trim().split("\n")).toHaveLength(13)
  for (const name of ["one-5", "two-5"]) expect(git(path.join(root, name), "status", "--porcelain")).toBe("")
  expect(leftovers(repo)).toEqual([])
}, 120_000)

test("sparse checkouts stay sparse, line endings stay as set, and the folders are private and gone afterwards", async () => {
  const { root, repo } = repository()
  for (const name of ["in", "out"]) {
    mkdirSync(path.join(repo, name))
    writeFileSync(path.join(repo, name, "x.txt"), "x\n")
  }
  git(repo, "add", "-A")
  git(repo, "commit", "-qm", "folders")
  git(repo, "sparse-checkout", "set", "in")
  const place = SafeGit.find(repo)!
  expect(existsSync(path.join(repo, "out"))).toBe(false)
  expect(await run(place, "status", "--porcelain")).toBe("")
  git(repo, "config", "core.autocrlf", "input")
  writeFileSync(path.join(repo, "in/x.txt"), "x\r\n")
  expect(await run(place, "diff", "--name-only", "HEAD")).toBe(git(repo, "diff", "--name-only", "HEAD"))
  const seen = await use((_, proc) =>
    SafeGit.run(proc, place, ["rev-parse", "--absolute-git-dir"], { cwd: repo }).pipe(
      Effect.map((result) => result.stdout.toString("utf8").trim()),
    ),
  )
  expect(path.dirname(seen)).toBe(realpathSync(SafeGit.root()))
  expect(statSync(SafeGit.root()).mode & 0o077).toBe(0)
  expect(existsSync(seen)).toBe(false)
  expect(readdirSync(SafeGit.root())).toEqual([])
  git(repo, "config", "remote.origin.url", "https://user:SECRETWORD@example.com/a.git")
  expect(root).not.toBe(repo)
}, 60_000)

test("what cannot be done is an error with a sentence, never an empty answer", async () => {
  const { repo } = repository()
  const config = path.join(repo, ".git/config")
  const usual = readFileSync(config, "utf8")
  const message = async () =>
    String(
      await use((_, proc) =>
        SafeGit.run(proc, SafeGit.find(repo)!, ["status"], { cwd: repo }).pipe(
          Effect.flip,
          Effect.map((error) => (error as Error).message),
        ),
      ),
    )
  writeFileSync(
    config,
    usual.replace("repositoryformatversion = 0", "repositoryformatversion = 1") + "[extensions]\n\tbrandNew = true\n",
  )
  expect(await message()).toBe("This git repository has a format that Rufa Coder does not know.")
  writeFileSync(config, usual + "[broken\n")
  expect(await message()).toContain("Git cannot read the settings of this repository")
  const empty = folder()
  expect(SafeGit.find(empty)).toBeUndefined()
}, 30_000)

test("git never comes from the project, and a version that is too old is named", async () => {
  const { root, repo } = repository()
  const fake = path.join(repo, "bin")
  mkdirSync(fake)
  for (const name of ["git", "node_modules"])
    writeFileSync(path.join(fake, name), `#!/bin/sh\necho "git version 1.8.0"\n`)
  chmodSync(path.join(fake, "git"), 0o755)
  const before = process.env.PATH
  try {
    process.env.PATH = [fake, ".", "bin", before].join(":")
    expect(SafeGit.executable([repo])).not.toContain(repo)
    expect(path.isAbsolute(SafeGit.executable([repo])!)).toBe(true)
    // One outside that the user chose.
    const old = path.join(root, "old")
    mkdirSync(old)
    writeFileSync(path.join(old, "git"), `#!/bin/sh\necho "git version 1.8.0"\n`)
    chmodSync(path.join(old, "git"), 0o755)
    process.env.PATH = old
    const other = folder()
    const error = await use((_, proc) => SafeGit.start(proc, [other], ["status"], { cwd: other }).pipe(Effect.flip))
    expect((error as Error).message).toBe("Rufa Coder needs git 2.25 or newer, and this is 1.8.")
  } finally {
    process.env.PATH = before
  }
}, 30_000)
