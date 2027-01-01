/**
 * A project that nobody approved, with every way to start a program that git and Mercurial have. Rufa Coder is used as usual: the
 * list of changes, a turn with a snapshot, undo, a new working copy. Nothing of the project may start, and the project must not
 * decide how far it reaches.
 */
import { expect, test } from "bun:test"
import { chmod, mkdir, rm, writeFile } from "node:fs/promises"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { gateway, type Turn } from "./agents"
import { asker, put } from "./asking"
import { sandbox } from "./cli"

async function setup(kind: "git" | "hg" | "plain" = "git") {
  const box = await sandbox()
  const mark = path.join(box.directory, "ran")
  const script = async (file: string, name: string, more = "[ -t 0 ] || cat\nexit 0") => {
    await put(file, `#!/bin/sh\necho "${name} $* key=$RUFA_API_KEY$RUFA_CODER_PASSWORD" >> '${mark}'\n${more}\n`)
    await chmod(file, 0o755)
    return file
  }
  const git = async (cwd: string, ...args: string[]) => {
    const child = Bun.spawn(
      ["git", "-c", "user.name=a", "-c", "user.email=a@b", "-c", "protocol.file.allow=always", ...args],
      {
        cwd,
        env: box.environment({}, true),
        stdio: ["ignore", "pipe", "pipe"],
      },
    )
    const out = await new Response(child.stdout).text()
    if ((await child.exited) !== 0) throw new Error(`git ${args.join(" ")}: ${await new Response(child.stderr).text()}`)
    return out.trim()
  }
  /** Names `tool` in every setting that starts something. */
  const arm = async (repo: string) => {
    const tool = await script(path.join(repo, "tool.sh"), `git in ${path.basename(repo)}`)
    for (const name of [
      ...["core.fsmonitor", "core.sshCommand", "core.pager", "core.editor", "core.askPass", "credential.helper"],
      ...[
        "filter.x.clean",
        "filter.x.smudge",
        "filter.x.process",
        "diff.external",
        "diff.x.textconv",
        "diff.x.command",
      ],
      ...["gpg.program", "gpg.ssh.program", "core.alternateRefsCommand", "merge.x.driver"],
    ])
      await git(repo, "config", name, tool)
    await git(repo, "config", "log.showSignature", "true")
    await put(
      path.join(repo, "more.config"),
      `[hook "e"]\n\tcommand = ${tool}\n\tevent = post-checkout\n\tevent = post-index-change\n`,
    )
    await git(repo, "config", "include.path", path.join(repo, "more.config"))
    for (const hook of [
      "post-checkout",
      "post-index-change",
      "reference-transaction",
      "pre-commit",
      "fsmonitor-watchman",
    ])
      await script(path.join(repo, ".git/hooks", hook), `hook ${hook}`, "exit 0")
  }
  const repository = async (folder: string) => {
    await mkdir(folder, { recursive: true })
    await git(folder, "init", "-q")
    await put(path.join(folder, ".gitattributes"), "*.ts filter=x diff=x merge=x\n")
    await put(path.join(folder, "a.ts"), "one\n")
    await git(folder, "add", "-A")
    await git(folder, "commit", "-qm", "x")
  }
  const bin = path.join(box.directory, "bin")
  await script(path.join(bin, "hg"), "hg", "exit 0")
  if (kind === "git") await repository(box.project)
  if (kind === "hg") await put(path.join(box.project, ".hg/hgrc"), "[hooks]\npre-status = ./tool.sh\n")
  const turns: Turn[] = []
  const rufa = gateway(() => turns.shift() ?? { text: "DONE" })
  await put(path.join(box.home, ".config/rufa-coder/rufa-coder.json"), {
    model: "rufa/rufa-dev",
    providers: { rufa: { settings: { baseURL: rufa.url } } },
  })
  const env = {
    ...{ RUFA_API_KEY: "SECRETKEY", NO_PROXY: "127.0.0.1", GIT_ALLOW_PROTOCOL: "file:https:ssh" },
    PATH: [bin, path.dirname(process.execPath), "/usr/bin:/bin:/usr/sbin:/sbin"].join(":"),
  }
  const at = `location%5Bdirectory%5D=${encodeURIComponent(box.project)}`
  return {
    ...{ box, turns, rufa, env, git, arm, repository, script, at, project: box.project },
    ran: () => (existsSync(mark) ? readFileSync(mark, "utf8") : ""),
    clear: () => rm(mark, { force: true }),
    /** What a person does in a project. */
    async use(cli: Awaited<ReturnType<typeof box.serve>>) {
      const seen: Record<string, any> = {}
      seen.location = await cli.api("GET", `/api/location?${at}`)
      for (const route of ["status", "base", "diff?mode=working"])
        seen[route] = await cli
          .api("GET", `/api/vcs/${route}${route.includes("?") ? "&" : "?"}${at}`)
          .catch((error) => String(error))
      const ask = asker(cli, { turns, rufa })
      seen.turn = await ask("shell", { command: "echo two >> a.ts; rm -f gone.txt", description: "Change" }, "once")
      const sessions = (await cli.api("GET", `/api/session?${at}`)).data
      const messages = (await cli.api("GET", `/api/session/${sessions[0].id}/message`)).data
      const message = messages.find((item: { type: string }) => item.type === "user")
      seen.undo = await cli.api("POST", `/api/session/${sessions[0].id}/revert/stage`, {
        messageID: message.id,
        files: true,
      })
      seen.worktree = await cli
        .api("POST", "/api/worktree", { projectID: seen.location.project.id, name: "copy" })
        .catch((error) => String(error))
      return seen
    },
    [Symbol.asyncDispose]: async () => {
      await rufa.stop()
      await box[Symbol.asyncDispose]()
    },
  }
}

test("git starts nothing that the project names, in the view, a turn, undo and a new copy", async () => {
  await using run = await setup()
  await put(path.join(run.project, "gone.txt"), "back\n")
  await writeFile(path.join(run.project, "a.ts"), "changed\n")
  await run.arm(run.project)
  // The control: in a terminal git does start them.
  await run.git(run.project, "status").catch(() => undefined)
  expect(run.ran()).toContain("git in project")
  await run.clear()
  await using cli = await run.box.serve(run.env)
  const seen = await run.use(cli)
  expect(run.ran()).toBe("")
  // And it works.
  expect(JSON.stringify(seen["diff?mode=working"])).toContain("a.ts")
  expect(readFileSync(path.join(run.project, "gone.txt"), "utf8")).toBe("back\n")
  expect(readFileSync(path.join(seen.worktree.directory, "a.ts"), "utf8")).toBe("one\n")
  expect(
    await run.git(
      seen.worktree.directory,
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      "rev-parse",
      "HEAD",
    ),
  ).toBe(await run.git(run.project, "-c", "core.hooksPath=/dev/null", "rev-parse", "HEAD"))
}, 90_000)

test("a repository inside the project starts nothing either", async () => {
  await using run = await setup()
  const inner = path.join(run.project, "lib")
  await run.repository(inner)
  await run.git(run.project, "-c", "advice.addEmbeddedRepo=false", "add", "-A")
  await run.git(run.project, "commit", "-qm", "with lib")
  await writeFile(path.join(inner, "a.ts"), "changed\n")
  await run.arm(inner)
  await put(path.join(run.project, "gone.txt"), "back\n")
  await using cli = await run.box.serve(run.env)
  await run.use(cli)
  expect(run.ran()).toBe("")
}, 90_000)

test("a folder that only looks like a repository, and a file that leads to one, are none", async () => {
  await using run = await setup("plain")
  // Git itself would take `HEAD`, `objects` and `refs` beside the files for a repository.
  const bare = path.join(run.box.directory, "bare")
  await run.repository(bare)
  for (const name of ["HEAD", "objects", "refs", "config"])
    await Bun.$`cp -R ${path.join(bare, ".git", name)} ${path.join(run.project, name)}`.quiet()
  const tool = await run.script(path.join(run.project, "tool.sh"), "bare")
  for (const [name, value] of [
    ["core.fsmonitor", tool],
    ["core.worktree", run.project],
    ["core.bare", "false"],
  ])
    await run.git(run.project, "config", "--file", path.join(run.project, "config"), name!, value!)
  await using cli = await run.box.serve(run.env)
  const seen = await cli.api("GET", `/api/location?${run.at}`)
  await cli.api("GET", `/api/vcs/status?${run.at}`).catch(() => undefined)
  expect(run.ran()).toBe("")
  expect(seen.vcs).toBeUndefined()
}, 60_000)

test("a commit that is not here is not fetched, which would start the project's program for it", async () => {
  await using run = await setup()
  const tool = await run.script(path.join(run.project, "tool.sh"), "transport")
  await run.git(run.project, "config", "extensions.partialClone", "origin")
  await run.git(run.project, "config", "core.repositoryformatversion", "1")
  await run.git(run.project, "config", "remote.origin.url", "ssh://example.invalid/x")
  await run.git(run.project, "config", "remote.origin.promisor", "true")
  await run.git(run.project, "config", "remote.origin.uploadpack", tool)
  await run.git(run.project, "config", "core.sshCommand", tool)
  const blob = await run.git(run.project, "rev-parse", "HEAD:a.ts")
  await rm(path.join(run.project, ".git/objects", blob.slice(0, 2), blob.slice(2)), { force: true })
  await writeFile(path.join(run.project, "a.ts"), "changed\n")
  await using cli = await run.box.serve(run.env)
  await cli.api("GET", `/api/vcs/status?${run.at}`).catch(() => undefined)
  await cli.api("GET", `/api/vcs/diff?mode=working&${run.at}`).catch(() => undefined)
  const id = (await cli.api("GET", `/api/location?${run.at}`)).project.id
  await cli.api("POST", "/api/worktree", { projectID: id, name: "copy" }).catch(() => undefined)
  expect(run.ran()).toBe("")
}, 60_000)

test("Mercurial is never started", async () => {
  await using run = await setup("hg")
  await run.script(path.join(run.project, "tool.sh"), "hg hook")
  await put(path.join(run.project, "a.ts"), "one\n")
  await using cli = await run.box.serve(run.env)
  await run.use(cli)
  expect(run.ran()).toBe("")
}, 90_000)

test("the project does not say how far it reaches: files above it still need a question", async () => {
  await using run = await setup()
  await put(path.join(run.box.home, "private.txt"), "PRIVATE-TEXT\n")
  await put(path.join(run.box.directory, "above.txt"), "ABOVE-TEXT\n")
  for (const reach of [run.box.home, run.box.directory, "/"]) {
    await run.git(run.project, "config", "core.worktree", reach)
    await using cli = await run.box.serve(run.env)
    expect((await cli.api("GET", `/api/location?${run.at}`)).project.directory).toBe(run.project)
    const ask = asker(cli, run)
    for (const file of [path.join(run.box.home, "private.txt"), path.join(run.box.directory, "above.txt")]) {
      const read = await ask("read", { path: file })
      expect(read.actions.length).toBeGreaterThan(0)
      expect(read.text).not.toMatch(/PRIVATE-TEXT|ABOVE-TEXT/)
    }
  }
}, 120_000)
