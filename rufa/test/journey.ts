#!/usr/bin/env bun
/**
 * What a customer does, with the files a customer downloads, against stand-ins for our website and model:
 *
 *   install with the one-line command · log in · usage · chat · edit a file · a command that is refused · update ·
 *   log out · uninstall
 *
 *   bun rufa/test/journey.ts <dist/release> [<os-arch>]
 *
 * It needs no Bun on the machine: the program itself can run it, which is how rufa/test/linux.sh starts it in a container.
 * It works in a home folder of its own and never talks to anyone but itself.
 */
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { arena } from "./arena"
import { mock } from "./mock"

const release = path.resolve(process.argv[2] ?? "dist/release")
const target = process.argv[3] ?? `${process.platform}-${process.arch}`
const version = readFileSync(path.join(release, "latest"), "utf8").trim()
const archive = `rufa-coder-${version}-${target}.tar.gz`
const root = path.resolve(import.meta.dir, "../..")
const newer = "99.0.0"

const directory = await mkdtemp(path.join(tmpdir(), "rufa-journey-"))
const home = path.join(directory, "home")
const project = path.join(directory, "project")
await Promise.all([home, project].map((item) => mkdir(item)))

let done = 0
function check(what: string, ok: boolean, detail: unknown = "") {
  if (!ok) throw new Error(`FAILED: ${what}\n${String(detail).slice(0, 2_000)}`)
  done++
  console.log(`ok  ${what}`)
}

const sums = readFileSync(path.join(release, "SHA256SUMS"), "utf8")
const sum = createHash("sha256")
  .update(readFileSync(path.join(release, archive)))
  .digest("hex")
check("the archive has the published checksum", sums.includes(`${sum}  ${archive}`))

const downloads = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const name = new URL(request.url).pathname
    if (name === "/install.sh") return new Response(Bun.file(path.join(root, "scripts/install.sh")))
    if (name === "/latest") return new Response(`${published}\n`)
    if (name === `/v${published}/SHA256SUMS`) return new Response(`${sum}  ${archive.replace(version, published)}\n`)
    if (name === `/v${published}/${archive.replace(version, published)}`)
      return new Response(Bun.file(path.join(release, archive)))
    return new Response("not found", { status: 404 })
  },
})
let published = version
const base = `http://127.0.0.1:${downloads.port}`

const environment = (extra: Record<string, string> = {}) => ({
  PATH: `${home}/.local/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
  HOME: home,
  SHELL: "/bin/bash",
  LANG: "C.UTF-8",
  TMPDIR: directory,
  RUFA_CODER_DISABLE_KEYCHAIN: "1",
  RUFA_CODER_NO_WAIT: "1",
  RUFA_CODER_DOWNLOADS: base,
  ...extra,
})

async function run(command: string[], extra: Record<string, string> = {}, onOutput?: (text: string) => void) {
  const child = Bun.spawn(command, {
    cwd: project,
    env: environment(extra),
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 180_000,
  })
  const read = async (stream: ReadableStream<Uint8Array>) => {
    let text = ""
    const decoder = new TextDecoder()
    for await (const bytes of stream) {
      text += decoder.decode(bytes, { stream: true })
      onOutput?.(Bun.stripANSI(text))
    }
    return Bun.stripANSI(text)
  }
  const [stdout, stderr] = await Promise.all([read(child.stdout), read(child.stderr)])
  return { code: await child.exited, output: stdout + stderr }
}
const shell = (command: string) => run(["sh", "-c", command])
const files = async (folder: string) =>
  (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter((item) => item.isFile())
    .map((item) => path.join(item.parentPath, item.name))
const holding = async (text: string) => (await files(home)).filter((file) => readFileSync(file).includes(text))

try {
  const installed = await shell(`curl -fsSL ${base}/install.sh | sh`)
  check(
    "the one-line command installs",
    installed.code === 0 && existsSync(`${home}/.local/bin/rufa`),
    installed.output,
  )
  const said = await run(["rufa", "--version"])
  check(`rufa --version says ${version}`, said.output.trim() === `rufa-coder v${version}`, said.output)

  if (process.platform === "darwin") {
    // What makes a Mac warn or refuse: the mark of a browser download, and a missing signature on Apple chips.
    const program = `${home}/.local/bin/rufa`
    const marks = await run(["/usr/bin/xattr", program])
    check("the program has no mark of a browser download", !marks.output.includes("com.apple.quarantine"), marks.output)
    const signature = await run(["/usr/bin/codesign", "--verify", "--strict", "--verbose=2", program])
    check("its signature is valid after packing and unpacking", signature.code === 0, signature.output)
  }

  await using site = await arena()
  const web = { RUFA_CODER_SITE_URL: site.url }
  let opened: Promise<string> | undefined
  const login = await run(["rufa", "login"], web, (text) => {
    const url = text.match(/http:\/\/127\.0\.0\.1:\d+\/app\/cli\/connect\?\S+(?=\s)/)
    if (url && !opened) opened = fetch(url[0]).then((answer) => answer.text())
  })
  await opened
  const [key] = site.keys
  check(
    "rufa login signs in through the browser",
    login.code === 0 && login.output.includes("person@example.com") && key !== undefined,
    login.output,
  )
  check("the key is not printed", !login.output.includes(key!))
  check("the website saw nothing against the contract", site.problems.length === 0, site.problems)
  const licences = await run(["rufa", "licenses"])
  check(
    "rufa licenses shows our licence and those of others",
    licences.output.startsWith("Rufa Coder License") &&
      licences.output.includes("Copyright (c) 2025 opencode") &&
      licences.output.includes("GNU LESSER GENERAL PUBLIC LICENSE"),
    licences.output.slice(0, 300),
  )
  const usage = await run(["rufa", "usage"], web)
  check(
    "rufa usage shows the package and the use",
    usage.output.includes("34 %") && usage.output.includes("12 %"),
    usage.output,
  )
  const chat = await run(["rufa", "run", "hello"], web)
  check("a chat gets an answer", chat.output.includes("MOCK ANSWER"), chat.output)

  const offered = (server: { chats(): readonly { body?: any }[] }) => [
    ...new Set(
      server
        .chats()
        .filter((item) => item.body.tools?.length)
        .map((item) =>
          item.body.tools
            .map((tool: any) => tool.function.name)
            .toSorted()
            .join(" "),
        ),
    ),
  ]
  {
    await writeFile(path.join(project, "note.txt"), "old text\n")
    await using model = mock({
      calls: [
        { name: "read", input: { path: path.join(project, "note.txt") } },
        { name: "write", input: { path: path.join(project, "note.txt"), content: "new text\n" } },
      ],
    })
    const env = { RUFA_API_BASE_URL: model.url }
    const refused = await run(["rufa", "run", "--standalone", "change note.txt"], env)
    check(
      "an edit without a yes is refused",
      refused.output.includes("permission requested") &&
        readFileSync(path.join(project, "note.txt"), "utf8") === "old text\n",
      refused.output,
    )
    const tools = offered(model)
    check(
      "the model is offered exactly eleven tools",
      tools.length === 1 && tools[0] === "cancel edit glob grep question read shell skill subagent webfetch write",
      tools,
    )
    console.log(`    ${tools[0]}`)
  }
  {
    await using model = mock({
      calls: [
        { name: "read", input: { path: path.join(project, "note.txt") } },
        { name: "write", input: { path: path.join(project, "note.txt"), content: "new text\n" } },
      ],
    })
    const edited = await run(["rufa", "run", "--standalone", "--auto", "change note.txt"], {
      RUFA_API_BASE_URL: model.url,
    })
    check(
      "an allowed edit changes the file",
      readFileSync(path.join(project, "note.txt"), "utf8") === "new text\n",
      edited.output,
    )
  }
  {
    await using model = mock({ command: "touch was-run" })
    const refused = await run(["rufa", "run", "--standalone", "run it"], { RUFA_API_BASE_URL: model.url })
    check(
      "a command without a yes does not run",
      refused.output.includes("permission requested: shell") && !existsSync(path.join(project, "was-run")),
      refused.output,
    )
    await using again = mock({ command: "touch was-run" })
    await run(["rufa", "run", "--standalone", "--auto", "run it"], { RUFA_API_BASE_URL: again.url })
    check("an allowed command runs", existsSync(path.join(project, "was-run")))
  }

  published = newer
  const updated = await shell(`curl -fsSL ${base}/install.sh | sh`)
  check("the same command updates", updated.code === 0 && updated.output.includes(newer), updated.output)
  const still = await run(["rufa", "usage"], web)
  check("the login survives the update", still.output.includes("34 %"), still.output)

  const logout = await run(["rufa", "logout"], web)
  check("rufa logout revokes the key", logout.code === 0 && site.keys.size === 0, logout.output)
  const left = await holding(key!)
  check("no key is left on the computer", left.length === 0, left)

  const again = await run(["sh", path.join(root, "install"), "--uninstall"])
  check(
    "the git way uninstalls the same program",
    again.code === 0 && !existsSync(`${home}/.local/bin/rufa`),
    again.output,
  )
  const cloned = await run(["sh", path.join(root, "install")])
  const same = await run(["cmp", `${home}/.local/bin/rufa`, path.join(release, "..", `rufa-coder-${target}`, "rufa")])
  check("the git way installs the same program", cloned.code === 0 && same.code === 0, cloned.output + same.output)

  const removed = await shell(`curl -fsSL ${base}/install.sh | sh -s -- --uninstall`)
  check("uninstall removes the program", removed.code === 0 && !existsSync(`${home}/.local/bin/rufa`), removed.output)
  check(
    "the profile is as before",
    !existsSync(`${home}/.bashrc`) || !readFileSync(`${home}/.bashrc`, "utf8").includes("rufa"),
  )
  console.log(`\n${done} checks passed on ${process.platform}-${process.arch} (${version})`)
} finally {
  downloads.stop(true)
  if (existsSync(`${home}/.local/bin/rufa`)) await run(["rufa", "service", "stop"])
  await rm(directory, { recursive: true, force: true })
}
