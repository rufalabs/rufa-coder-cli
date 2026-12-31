#!/usr/bin/env bun
/**
 * Runs the install, update and uninstall lines of our website exactly as they are written there, with the built files:
 *
 *   bun rufa/test/site-lines.ts <dist/release> <lines.json> <repository>
 *
 * <lines.json> is the website's resources/data/rufa-coder-install.json, <repository> a git repository with branch `main`
 * that stands in for the public one. A .curlrc and a .gitconfig in a home folder of its own lead rufalabs.ai and GitHub to
 * this computer. Everything else that is asked for fails, so nothing leaves it. Needs openssl, curl and git.
 */
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

const [release, linesFile, repository] = process.argv.slice(2).map((item) => path.resolve(item))
const lines: Record<string, string> = JSON.parse(readFileSync(linesFile, "utf8"))
const version = readFileSync(path.join(release, "latest"), "utf8").trim()
const target = `${process.platform}-${process.arch}`
const name = (item: string) => `rufa-coder-${item}-${target}.tar.gz`
const wanted = createHash("sha256").update(readFileSync(path.join(release, "..", `rufa-coder-${target}`, "rufa"))).digest("hex")
const sums = readFileSync(path.join(release, "SHA256SUMS"), "utf8")

const directory = await mkdtemp(path.join(tmpdir(), "rufa-lines-"))
const run = async (command: string[], cwd: string, env: Record<string, string>) => {
  const child = Bun.spawn(command, { cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: 300_000 })
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  return { code: await child.exited, output: out + err }
}
const base = { PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C.UTF-8", TMPDIR: directory }
await writeFile(path.join(directory, "openssl.cnf"), "[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=rufalabs.ai\n[ext]\nsubjectAltName=DNS:rufalabs.ai\nbasicConstraints=critical,CA:TRUE\n")
const made = await run(
  ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-config", "openssl.cnf", "-keyout", "key.pem", "-out", "cert.pem"],
  directory,
  base,
)
if (made.code !== 0) throw new Error(made.output)

let published = version
const asked: string[] = []
const site = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  tls: { cert: Bun.file(path.join(directory, "cert.pem")), key: Bun.file(path.join(directory, "key.pem")) },
  fetch(request) {
    const url = new URL(request.url)
    asked.push(`${request.headers.get("host")} ${url.pathname}`)
    if (url.pathname === "/install.sh") return new Response(Bun.file(path.join(release, "install.sh")))
    if (url.pathname === "/coder/download/latest") return new Response(`${published}\n`)
    if (url.pathname === `/coder/download/v${published}/SHA256SUMS`) return new Response(sums.replaceAll(`-${version}-`, `-${published}-`))
    if (url.pathname === `/coder/download/v${published}/${name(published)}`) return new Response(Bun.file(path.join(release, name(version))))
    return new Response("not found", { status: 404 })
  },
})

let done = 0
function check(what: string, ok: boolean, detail: unknown = "") {
  if (!ok) throw new Error(`FAILED: ${what}\n${String(detail).slice(0, 3_000)}`)
  done++
  console.log(`ok  ${what}`)
}

/** A customer: a home folder, a folder to work in, and the shell that the system gives them. */
async function customer(title: string) {
  const home = path.join(directory, title)
  const folder = path.join(home, "work")
  await mkdir(folder, { recursive: true })
  await writeFile(path.join(home, ".curlrc"), `connect-to = "::127.0.0.1:${site.port}"\ncacert = "${path.join(directory, "cert.pem")}"\n`)
  await writeFile(
    path.join(home, ".gitconfig"),
    `[url "file://${repository}"]\n\tinsteadOf = https://github.com/rufalabs/rufa-coder-cli.git\n[protocol]\n\tallow = never\n[protocol "file"]\n\tallow = always\n[safe]\n\tdirectory = *\n`,
  )
  const shell = process.platform === "darwin" ? "/bin/zsh" : "/bin/bash"
  const env = { ...base, HOME: home, SHELL: shell, RUFA_CODER_DISABLE_KEYCHAIN: "1" }
  return {
    program: path.join(home, ".local/bin/rufa"),
    type: (line: string) => run([shell, "-c", line], folder, env),
    newTerminal: () => run([shell, "-ic", "command -v rufa && rufa --version"], folder, env),
  }
}
type Customer = Awaited<ReturnType<typeof customer>>
const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex")

async function installs(who: Customer, line: string) {
  const result = await who.type(line)
  check(line, result.code === 0 && existsSync(who.program) && sha(who.program) === wanted, result.output)
  return result.output
}

try {
  for (const [way, install, update, uninstall] of [
    ["curl", lines.curl, lines.curl, lines.uninstall_curl],
    ["git", lines.git, lines.update_git, lines.uninstall_git],
  ]) {
    console.log(`== ${way}`)
    published = version
    const who = await customer(way)
    await installs(who, install)
    const terminal = await who.newTerminal()
    check("a new terminal finds rufa", terminal.output.includes(`${who.program}\n`) && terminal.output.includes(`rufa-coder v${version}`), terminal.output)
    if (process.platform === "darwin") {
      const marks = await run(["/usr/bin/xattr", who.program], directory, base)
      const signature = await run(["/usr/bin/codesign", "--verify", "--strict", who.program], directory, base)
      check("no mark of a browser download, valid signature", !marks.output.includes("quarantine") && signature.code === 0, marks.output + signature.output)
    }
    published = "99.0.0"
    const updated = await installs(who, update)
    check("the update line took the newer version", updated.includes("Downloading Rufa Coder 99.0.0"), updated)
    const removed = await who.type(uninstall)
    check(uninstall, removed.code === 0 && !existsSync(who.program), removed.output)
  }
  check("only rufalabs.ai was asked, and only for the installer and its files", asked.every((item) => /^rufalabs\.ai \/(install\.sh|coder\/download\/(latest|v[\d.]+\/(SHA256SUMS|rufa-coder-[\w.-]+\.tar\.gz)))$/.test(item)), asked.join("\n"))
  console.log(`\n${done} checks passed on ${target} (${version})`)
} finally {
  site.stop(true)
  await rm(directory, { recursive: true, force: true })
}
