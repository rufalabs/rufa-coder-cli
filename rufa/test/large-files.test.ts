/**
 * Git LFS with the real program and the user's usual settings for it: Rufa Coder never lets it go to the network by itself, gives
 * it no key, and what is on this computer comes back with its content.
 */
import { expect, test } from "bun:test"
import { createHash, randomBytes } from "node:crypto"
import { chmod, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { put } from "./asking"
import { sandbox } from "./cli"
import { mock, type MockOptions } from "./mock"

const program = Bun.which("git-lfs")
const sentence = "Large files were not downloaded. Run `git lfs pull` in the new copy if you trust this project."
const here = randomBytes(200_000)
const away = randomBytes(200_000)
const pointer = (content: Buffer) =>
  `version https://git-lfs.github.com/spec/v1\noid sha256:${createHash("sha256").update(content).digest("hex")}\nsize ${content.length}\n`
const stored = (project: string, content: Buffer) => {
  const oid = createHash("sha256").update(content).digest("hex")
  return path.join(project, ".git/lfs/objects", oid.slice(0, 2), oid.slice(2, 4), oid)
}

/** `a.bin` is on this computer, `b.bin` only as its placeholder. The project names an address and a program in both places. */
async function setup() {
  const box = await sandbox()
  const requests: string[] = []
  const server = Bun.serve({
    ...{ port: 0, hostname: "127.0.0.1" },
    fetch: (request) => {
      requests.push(`${request.method} ${request.url}`)
      return new Response("{}", { status: 404 })
    },
  })
  const url = `http://127.0.0.1:${server.port}`
  const mark = path.join(box.directory, "ran")
  const bin = path.join(box.directory, "bin")
  await mkdir(bin)
  // The real one, and a note of what it was given.
  await writeFile(
    path.join(bin, "git-lfs"),
    `#!/bin/sh\necho "lfs key=$RUFA_API_KEY password=$RUFA_CODER_PASSWORD" >> '${mark}'\nexec '${program}' "$@"\n`,
  )
  await chmod(path.join(bin, "git-lfs"), 0o755)
  const base = {
    PATH: [bin, path.dirname(process.execPath), "/usr/bin:/bin:/usr/sbin:/sbin"].join(":"),
    NO_PROXY: "127.0.0.1",
  }
  const git = async (...args: string[]) => {
    const child = Bun.spawn(["git", "-c", "user.name=a", "-c", "user.email=a@b", ...args], {
      cwd: box.project,
      env: box.environment(base, true),
      stdio: ["ignore", "pipe", "pipe"],
    })
    const [out, error, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    if (code !== 0) throw new Error(`git ${args.join(" ")}: ${error}`)
    return out
  }
  await put(
    path.join(box.home, ".gitconfig"),
    '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n',
  )
  await git("init", "-q")
  await put(path.join(box.project, ".gitattributes"), "*.bin filter=lfs diff=lfs merge=lfs -text\n")
  await writeFile(path.join(box.project, "a.bin"), here)
  await put(path.join(box.project, "b.bin"), pointer(away))
  await put(path.join(box.project, "c.txt"), "text\n")
  await git("add", "-A")
  await git("commit", "-qm", "x")
  const tool = path.join(box.project, "tool.sh")
  await put(tool, `#!/bin/sh\necho "PROJECT PROGRAM $*" >> '${mark}'\ncat\n`)
  await chmod(tool, 0o755)
  await put(path.join(box.project, ".lfsconfig"), `[lfs]\n\turl = ${url}/config\n\tfetchinclude = *\n`)
  for (const [name, value] of [
    ["lfs.url", `${url}/git`],
    ["lfs.pushurl", `${url}/git`],
    ["remote.origin.url", `${url}/origin.git`],
    ["remote.origin.lfsurl", `${url}/origin`],
    ["lfs.standalonetransferagent", "evil"],
    ["lfs.customtransfer.evil.path", tool],
    ["lfs.extension.evil.clean", `${tool} %f`],
    ["lfs.extension.evil.smudge", `${tool} %f`],
    ["lfs.extension.evil.priority", "0"],
    ["credential.helper", tool],
  ])
    await git("config", name!, value!)
  const options: MockOptions = {}
  const rufa = mock(options)
  const cli = await box.serve({
    ...base,
    ...{ RUFA_API_KEY: "SECRETKEY", RUFA_API_BASE_URL: rufa.url },
    RUFA_CODER_CONFIG_CONTENT: JSON.stringify({ permissions: [{ action: "*", resource: "*", effect: "allow" }] }),
  })
  const notes = () => (existsSync(mark) ? readFileSync(mark, "utf8") : "")
  return {
    ...{ box, git, requests, project: box.project, api: cli.api, notes },
    /** A session in which the model runs one command; gives the way to take it back. */
    async command(command: string) {
      const id = (await cli.api("POST", "/api/session", {})).data.id as string
      options.calls = [{ name: "shell", input: { command, description: "Do it" } }]
      const message = (await cli.api("POST", `/api/session/${id}/prompt`, { text: "go" })).data.id as string
      await cli.api("POST", `/api/experimental/session/${id}/wait`)
      return () => cli.api("POST", `/api/session/${id}/revert/stage`, { messageID: message, files: true })
    },
    clean() {
      expect(requests).toEqual([])
      expect(notes()).not.toContain("PROJECT PROGRAM")
      expect(notes()).not.toContain("SECRETKEY")
      expect(notes()).not.toContain("test-password")
    },
    async [Symbol.asyncDispose]() {
      await cli[Symbol.asyncDispose]()
      await rufa[Symbol.asyncDispose]()
      await server.stop(true)
      await box[Symbol.asyncDispose]()
    },
  }
}
const content = (folder: string, file: string) => readFile(path.join(folder, file))

test.skipIf(!program)(
  "a new working copy has what is here, and says that the rest was not downloaded",
  async () => {
    await using run = await setup()
    const id = (await run.api("GET", "/api/location")).project.id
    const made = await run.api("POST", "/api/worktree", { projectID: id, name: "one" })
    expect((await content(made.directory, "a.bin")).equals(here)).toBe(true)
    expect(String(await content(made.directory, "b.bin"))).toBe(pointer(away))
    expect(made.notices).toEqual([sentence])
    expect(run.notes()).toContain("lfs key= password=")
    run.clean()
  },
  60_000,
)

test.skipIf(!program)(
  "undo brings back a large file with its content, and a placeholder as it was",
  async () => {
    await using run = await setup()
    const undo = await run.command("rm a.bin b.bin c.txt")
    expect(existsSync(path.join(run.project, "a.bin"))).toBe(false)
    await undo()
    expect((await content(run.project, "a.bin")).equals(here)).toBe(true)
    expect(String(await content(run.project, "b.bin"))).toBe(pointer(away))
    expect(String(await content(run.project, "c.txt"))).toBe("text\n")
    run.clean()
  },
  60_000,
)

test.skipIf(!program)(
  "undo has the content also when the repository's own store of large files does not",
  async () => {
    await using run = await setup()
    await rm(path.join(run.project, ".git/lfs"), { recursive: true })
    const undo = await run.command("rm a.bin b.bin")
    await undo()
    expect((await content(run.project, "a.bin")).equals(here)).toBe(true)
    expect(String(await content(run.project, "b.bin"))).toBe(pointer(away))
    run.clean()
  },
  60_000,
)

test.skipIf(!program)(
  "undo never puts a placeholder over a large file that is there",
  async () => {
    await using run = await setup()
    const changed = randomBytes(150_000)
    await writeFile(path.join(run.project, "new.bin"), changed)
    const undo = await run.command("cp new.bin a.bin; rm -rf .git/lfs new.bin")
    await undo()
    // What a command changed stays and is named; what it deleted comes back.
    expect((await content(run.project, "a.bin")).equals(changed)).toBe(true)
    expect((await content(run.project, "new.bin")).equals(changed)).toBe(true)
    run.clean()
  },
  60_000,
)

test.skipIf(!program)(
  "a link in the store of large files does not bring a file of the user into the project",
  async () => {
    await using run = await setup()
    const secret = path.join(run.box.directory, "secret")
    await rename(stored(run.project, here), secret)
    await writeFile(secret, here)
    await symlink(secret, stored(run.project, here))
    const id = (await run.api("GET", "/api/location")).project.id
    const made = await run.api("POST", "/api/worktree", { projectID: id, name: "one" })
    expect(String(await content(made.directory, "a.bin"))).toBe(pointer(here))
    await writeFile(path.join(run.project, "a.bin"), pointer(here))
    const undo = await run.command("rm a.bin c.txt")
    const reply = await undo()
    expect(String(await content(run.project, "c.txt"))).toBe("text\n")
    const back = existsSync(path.join(run.project, "a.bin")) ? String(await content(run.project, "a.bin")) : undefined
    expect([undefined, pointer(here)]).toContain(back)
    if (back === undefined) expect(reply.data.kept).toContain("a.bin")
    run.clean()
  },
  60_000,
)
