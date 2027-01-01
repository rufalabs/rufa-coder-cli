import { afterAll, describe, expect, test } from "bun:test"
import { createHash, randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { archiveName, pack } from "../pack"
import { binary, root } from "./cli"

const installer = path.join(root, "scripts/install.sh")
const platforms = [
  { kernel: "Darwin", machine: "arm64", os: "darwin", arch: "arm64" },
  { kernel: "Darwin", machine: "x86_64", os: "darwin", arch: "x64" },
  { kernel: "Linux", machine: "aarch64", os: "linux", arch: "arm64" },
  { kernel: "Linux", machine: "x86_64", os: "linux", arch: "x64" },
]
const temporary = await mkdtemp(path.join(tmpdir(), "rufa-install-test-"))
afterAll(() => rm(temporary, { recursive: true, force: true }))

/** A directory as `rufa/build.ts` leaves it, with a small script instead of the 220 MB executable. */
async function fakeBuild(version: string, body = `echo "rufa-coder v${version}"`) {
  const directory = await mkdtemp(path.join(temporary, "build-"))
  await Promise.all([
    writeFile(path.join(directory, "rufa"), `#!/bin/sh\n${body}\n`),
    writeFile(path.join(directory, "LICENSE"), "MIT"),
    writeFile(path.join(directory, "THIRD_PARTY_NOTICES"), "third parties"),
  ])
  return directory
}

/** Serves files by path, as a release mirror does. */
function serve(files: Record<string, string | Uint8Array>) {
  const seen: string[] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const name = new URL(request.url).pathname.slice(1)
      seen.push(name)
      return files[name] === undefined ? new Response("not found", { status: 404 }) : new Response(files[name])
    },
  })
  return { url: `http://127.0.0.1:${server.port}`, seen, [Symbol.asyncDispose]: () => server.stop(true) }
}

/** A release of one build for every platform. */
async function release(version: string, directory: string) {
  const data = await pack(directory)
  const names = platforms.map((item) => archiveName(version, item.os, item.arch))
  const hash = createHash("sha256").update(data).digest("hex")
  return {
    latest: `v${version}\n`,
    [`v${version}/SHA256SUMS`]: names.map((name) => `${hash}  ${name}\n`).join(""),
    ...Object.fromEntries(names.map((name) => [`v${version}/${name}`, data])),
  } as Record<string, string | Uint8Array>
}

/** Pipes the installer into a shell, the way `curl ... | sh` does. */
async function install(
  base: string,
  options: {
    env?: Record<string, string>
    shell?: string
    platform?: { kernel: string; machine: string }
    home?: string
    args?: string[]
    /** A folder with the only programs that it finds. */
    only?: string
  } = {},
) {
  const home = options.home ?? (await mkdtemp(path.join(temporary, "home-")))
  const tools = await mkdtemp(path.join(temporary, "tools-"))
  if (options.platform) {
    const { kernel, machine } = options.platform
    await writeFile(path.join(tools, "uname"), `#!/bin/sh\n[ "$1" = -s ] && echo "${kernel}" || echo "${machine}"\n`)
    // Neither Rosetta nor musl on the machine that runs the test may matter.
    await writeFile(path.join(tools, "sysctl"), "#!/bin/sh\necho 0\n")
    await writeFile(path.join(tools, "ldd"), "#!/bin/sh\necho glibc\n")
    await Promise.all(["uname", "sysctl", "ldd"].map((name) => chmod(path.join(tools, name), 0o755)))
  }
  const child = Bun.spawn([options.shell ?? "/bin/sh", ...(options.args ? ["-s", "--", ...options.args] : [])], {
    env: {
      PATH: options.only ?? [tools, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
      HOME: home,
      TMPDIR: temporary,
      RUFA_CODER_DOWNLOADS: base,
      SHELL: "/bin/zsh",
      RUFA_CODER_NO_WAIT: "1",
      ...options.env,
    },
    stdin: Bun.file(installer),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { stdout, stderr, code, home, bin: path.join(home, ".local/bin") }
}

const run = (file: string, ...args: string[]) => {
  const result = Bun.spawnSync([file, ...args])
  return { code: result.exitCode, stdout: result.stdout.toString() }
}

for (const shell of ["sh", "dash", "bash"].filter((name) => Bun.which(name)))
  test(`${shell}: installs the newest release, sets up PATH once and says what to do next`, async () => {
    await using server = serve(await release("1.2.3", await fakeBuild("1.2.3")))
    const home = await mkdtemp(path.join(temporary, "home-"))
    const profile = path.join(home, ".zshrc")
    await writeFile(profile, "alias a=b\n")
    const result = await install(server.url, { shell, home })
    expect(result.stderr).toBe("")
    expect(result.code).toBe(0)
    expect(await readdir(result.bin)).toEqual(["rufa"])
    expect(run(path.join(result.bin, "rufa"), "--version")).toEqual({ code: 0, stdout: "rufa-coder v1.2.3\n" })
    for (const text of ["open a new terminal", "rufa login", profile]) expect(result.stdout).toContain(text)
    const text = await readFile(profile, "utf8")
    expect(text).toBe(`alias a=b\n\n# Added by the Rufa Coder installer\nexport PATH="${result.bin}:$PATH"\n`)

    // Running it again is an update: the profile stays as it is.
    expect((await install(server.url, { shell, home })).code).toBe(0)
    expect(await readFile(profile, "utf8")).toBe(text)

    // Uninstalling takes out the program and our two lines, nothing else.
    await writeFile(path.join(result.bin, "other"), "mine")
    const settings = path.join(home, ".config/rufa-coder/rufa-coder.json")
    await mkdir(path.dirname(settings), { recursive: true })
    await writeFile(settings, "{}")
    const removed = await install(server.url, { shell, home, args: ["--uninstall"] })
    expect(removed.code).toBe(0)
    expect(removed.stdout).toContain("Your settings and sessions are still there")
    expect(await readdir(result.bin)).toEqual(["other"])
    expect(await readFile(profile, "utf8")).toBe("alias a=b\n")
    expect(await readFile(settings, "utf8")).toBe("{}")
    expect((await install(server.url, { shell, home, args: ["--uninstall"] })).stdout).toContain("is not installed")
  })

test("each shell's own profile is used, and none when the user says so", async () => {
  await using server = serve(await release("1.2.3", await fakeBuild("1.2.3")))
  const linux = { kernel: "Linux", machine: "x86_64" }
  for (const [shell, file] of [
    ["/usr/bin/bash", ".bashrc"],
    ["/usr/bin/fish", ".config/fish/conf.d/rufa-coder.fish"],
    ["/bin/sh", ".profile"],
  ]) {
    const result = await install(server.url, { platform: linux, env: { SHELL: shell! } })
    expect(await readFile(path.join(result.home, file!), "utf8")).toContain(result.bin)
  }
  for (const env of [{ SHELL: "/bin/zsh", RUFA_CODER_NO_PATH: "1" }, { SHELL: "/opt/strange-shell" }]) {
    const result = await install(server.url, { env })
    expect(result.stdout).toContain(`Add this line to your shell profile: export PATH="${result.bin}:$PATH"`)
    expect(await readdir(result.home)).toEqual([".local"])
  }
})

test("the installer never asks for more rights and never touches a protection of the Mac", async () => {
  for (const file of [installer, path.join(root, "install")]) {
    const commands = (await readFile(file, "utf8")).replace(/^\s*#.*$/gm, "").replace(/say "[^"]*"/g, "")
    expect(commands).not.toMatch(/\bsudo\b|\bxattr\b|\bspctl\b|\bcodesign\b|\bcsrutil\b|quarantine/)
  }
})

test("works where SHELL is not set, as in a container", async () => {
  await using server = serve(await release("1.2.3", await fakeBuild("1.2.3")))
  const home = await mkdtemp(path.join(temporary, "home-"))
  const child = Bun.spawn([Bun.which("dash") ?? "sh", installer], {
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, TMPDIR: temporary, RUFA_CODER_DOWNLOADS: server.url },
    stdout: "pipe",
    stderr: "pipe",
  })
  expect(await new Response(child.stderr).text()).toBe("")
  expect(await child.exited).toBe(0)
  expect(existsSync(path.join(home, ".local/bin/rufa"))).toBe(true)
})

test("installs a file from the disk only with its checksum", async () => {
  const data = await pack(await fakeBuild("3.0.0"))
  const file = path.join(temporary, "any name.tar.gz")
  await writeFile(file, data)
  const sum = createHash("sha256").update(data).digest("hex")
  const nowhere = "http://127.0.0.1:9"
  expect((await install(nowhere, { env: { RUFA_CODER_FILE: file } })).stderr).toContain("set RUFA_CODER_SHA256")
  const wrong = await install(nowhere, { env: { RUFA_CODER_FILE: file, RUFA_CODER_SHA256: "0".repeat(64) } })
  expect(wrong.stderr).toContain("damaged or was changed")
  expect(existsSync(wrong.bin)).toBe(false)
  const good = await install(nowhere, { env: { RUFA_CODER_FILE: file, RUFA_CODER_SHA256: sum } })
  expect(good.code).toBe(0)
  expect(run(path.join(good.bin, "rufa")).stdout).toBe("rufa-coder v3.0.0\n")
})

test("a download that stops half-way installs nothing, and nothing comes over plain http", async () => {
  const files = await release("1.2.3", await fakeBuild("1.2.3"))
  for (const name of Object.keys(files))
    if (name.endsWith(".tar.gz")) files[name] = (files[name] as Uint8Array).slice(0, 100)
  await using server = serve(files)
  const cut = await install(server.url)
  expect(cut.code).not.toBe(0)
  expect(cut.stderr).toContain("damaged")
  expect(existsSync(path.join(cut.home, ".local"))).toBe(false)
  expect((await install("http://example.com")).stderr).toContain("must come over https")
  const offline = await install("http://127.0.0.1:9")
  expect(offline.stderr).toContain("Check your internet connection")
  // The script itself, cut off while it arrives, runs nothing: the call is its last line.
  const script = await readFile(installer, "utf8")
  expect(script.trimEnd().endsWith('main "$@"')).toBe(true)
}, 30_000)

/** A mirror on a bad line. `send` says how many bytes of the archive an answer gives, and what happens then. */
function badLine(
  files: Record<string, string | Uint8Array>,
  send: (turn: number) => { readonly bytes: number; readonly then: "break" | "stall"; readonly every?: number },
  more: { readonly ranges?: boolean; readonly length?: boolean; readonly redirect?: boolean } = {},
) {
  const from: number[] = []
  const server = createServer((request, response) => {
    const name = request.url!.slice(1).replace(/^moved\//, "")
    if (more.redirect && !request.url!.startsWith("/moved/")) {
      // With a text of its own, whose length is not the one of the file.
      const text = "It is over there."
      return void response.writeHead(302, { location: `/moved/${name}`, "content-length": text.length }).end(text)
    }
    const data = Buffer.from(files[name] ?? "")
    if (files[name] === undefined) return void response.writeHead(404).end()
    const length = more.length === false ? {} : { "content-length": data.length }
    if (request.method === "HEAD" || !name.endsWith(".tar.gz")) return void response.writeHead(200, length).end(data)
    const asked = Number(/^bytes=(\d+)-/.exec(request.headers.range ?? "")?.[1] ?? 0)
    from.push(asked)
    const start = more.ranges === false ? 0 : asked
    if (start >= data.length) return void response.writeHead(416).end()
    const { bytes, then, every } = send(from.length)
    response.writeHead(start > 0 ? 206 : 200, {
      ...(more.length === false ? {} : { "content-length": data.length - start }),
      ...(start > 0 ? { "content-range": `bytes ${start}-${data.length - 1}/${data.length}` } : {}),
    })
    const end = Math.min(data.length, start + bytes)
    const step = every === undefined ? end - start : Math.ceil((end - start) / every)
    const next = (at: number) => {
      if (response.destroyed) return
      if (at < end)
        return void response.write(data.subarray(at, at + step), () => setTimeout(next, every ? 1_000 : 50, at + step))
      if (end === data.length) return void response.end()
      if (then === "break") response.destroy()
    }
    next(start)
  })
  return new Promise<{ url: string; from: number[]; [Symbol.asyncDispose]: () => Promise<void> }>((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        from,
        [Symbol.asyncDispose]: async () => {
          server.closeAllConnections()
          await new Promise((done) => server.close(done))
        },
      }),
    ),
  )
}

/** A release whose archive is a few megabytes, since bytes that cannot be packed smaller are in it. */
async function large(version: string) {
  const directory = await fakeBuild(version)
  await writeFile(path.join(directory, "LICENSE"), randomBytes(3_000_000))
  const files = await release(version, directory)
  const size = (Object.entries(files).find(([name]) => name.endsWith(".tar.gz"))![1] as Uint8Array).length
  return { files, size }
}

for (const shell of ["sh", "dash", "bash"].filter((name) => Bun.which(name)))
  test(`${shell}: goes on where a broken connection stopped, and checks the whole file`, async () => {
    const { files, size } = await large("1.2.3")
    await using server = await badLine(files, (turn) => ({ bytes: turn < 3 ? 1_000_000 : size, then: "break" }))
    const result = await install(server.url, { shell })
    expect(result.stderr).toBe("")
    expect(result.code).toBe(0)
    expect(server.from).toEqual([0, 1_000_000, 2_000_000])
    expect(result.stdout).toContain("(3 MB).\nOn a slow connection this can take several minutes.")
    expect(run(path.join(result.bin, "rufa")).stdout).toBe("rufa-coder v1.2.3\n")
    // What was put together from parts is still checked.
    const changed = { ...files }
    for (const name of Object.keys(files))
      if (name.endsWith(".tar.gz")) {
        const data = Uint8Array.from(files[name] as Uint8Array)
        data[1_500_000]! ^= 1
        changed[name] = data
      }
    await using bad = await badLine(changed, () => ({ bytes: 1_000_000, then: "break" }))
    const refused = await install(bad.url, { shell })
    expect(refused.stderr).toContain("damaged or was changed")
    expect(existsSync(path.join(refused.home, ".local"))).toBe(false)
  }, 60_000)

test("a server that cannot go on in the middle, or does not say the size, works too", async () => {
  const { files, size } = await large("1.2.3")
  await using whole = await badLine(files, (turn) => ({ bytes: turn === 1 ? 1_000_000 : size, then: "break" }), {
    ranges: false,
  })
  const first = await install(whole.url)
  expect(first.stderr).toBe("")
  expect(first.code).toBe(0)
  await using unknown = await badLine(files, () => ({ bytes: size, then: "break" }), { length: false })
  const second = await install(unknown.url)
  expect(second.code).toBe(0)
  expect(second.stdout).toContain("(about 100 MB)")
}, 60_000)

test("goes on through a redirect, with and without a size, and a server that names a wrong size does not make it loop", async () => {
  const { files, size } = await large("1.2.3")
  await using moved = await badLine(files, (turn) => ({ bytes: turn < 3 ? 1_000_000 : size, then: "break" }), {
    redirect: true,
  })
  const first = await install(moved.url)
  expect(first.stderr).toBe("")
  expect(first.code).toBe(0)
  expect(first.stdout).toContain("(3 MB).")
  expect(moved.from).toEqual([0, 1_000_000, 2_000_000])
  await using unknown = await badLine(files, () => ({ bytes: size, then: "break" }), { redirect: true, length: false })
  const second = await install(unknown.url)
  expect(second.stderr).toBe("")
  expect(second.code).toBe(0)
  expect(unknown.from.length).toBe(1)
  // The size of an older file, as a cache in between could still give it.
  let asked = 0
  await using old = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const name = new URL(request.url).pathname.slice(1)
      if (request.method === "HEAD") return new Response(null, { headers: { "content-length": "1000" } })
      if (name.endsWith(".tar.gz")) asked++
      return new Response(files[name])
    },
  })
  const third = await install(`http://127.0.0.1:${old.port}`)
  expect(third.stderr).toBe("")
  expect(third.code).toBe(0)
  expect(asked).toBeLessThan(4)
}, 60_000)

test("says that it cannot be downloaded when the server has it closed, not that the connection is bad", async () => {
  const files = await release("1.2.3", await fakeBuild("1.2.3"))
  const closed = "it cannot be downloaded at the moment. Your internet connection is fine."
  for (const status of [404, 503]) {
    // All of it is closed, or only the archive.
    for (const open of [[], ["latest", "v1.2.3/SHA256SUMS"]]) {
      await using server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch(request) {
          const name = new URL(request.url).pathname.slice(1)
          return open.includes(name) ? new Response(files[name]) : new Response("Rufa Coder is paused.", { status })
        },
      })
      const result = await install(`http://127.0.0.1:${server.port}`)
      expect(result.code).toBe(1)
      expect(result.stderr).toContain(closed)
      expect(result.stderr).not.toContain("Check your internet")
      expect(existsSync(path.join(result.home, ".local"))).toBe(false)
    }
  }
  const offline = await install("http://127.0.0.1:9", { env: { RUFA_CODER_VERSION: "1.2.3" } })
  expect(offline.stderr).toContain("does not answer. Check your internet connection")
}, 60_000)

test("gives up with a clear reason when nothing arrives or the line always breaks, and leaves nothing behind", async () => {
  const { files } = await large("1.2.3")
  const home = await mkdtemp(path.join(temporary, "home-"))
  const env = { RUFA_CODER_PATIENCE: "3", TMPDIR: await mkdtemp(path.join(temporary, "tmp-")) }
  await using stalled = await badLine(files, () => ({ bytes: 500_000, then: "stall" }))
  const result = await install(stalled.url, { home, env })
  expect(result.code).toBe(1)
  expect(result.stderr).toContain("the download stopped: nothing arrived for 3 seconds. Check your internet connection")
  await using broken = await badLine(files, () => ({ bytes: 1_000, then: "break" }))
  const often = await install(broken.url, { home, env: { ...env, RUFA_CODER_PATIENCE: "20" } })
  expect(often.stderr).toContain("the connection broke 10 times")
  expect(existsSync(path.join(home, ".local"))).toBe(false)
  expect(await readdir(env.TMPDIR)).toEqual([])
}, 90_000)

test("shows how far it is: a line every ten seconds in a script, one line that changes in a terminal", async () => {
  const { files, size } = await large("1.2.3")
  await using slow = await badLine(files, () => ({ bytes: size, then: "break", every: 13 }))
  const script = install(slow.url)
  const home = await mkdtemp(path.join(temporary, "home-"))
  const python = [
    "import os,pty,sys",
    "pid,fd=pty.fork()",
    `if pid==0: os.execvp("sh",["sh","-c","cat '${installer}' | sh"])`,
    "while True:",
    "  try: data=os.read(fd,4096)",
    "  except OSError: break",
    "  if not data: break",
    "  os.write(1,data)",
    "sys.exit(os.waitpid(pid,0)[1]>>8)",
  ].join("\n")
  const terminal = Bun.spawn(["python3", "-I", "-c", python], {
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, TMPDIR: temporary, RUFA_CODER_DOWNLOADS: slow.url },
    stdin: "ignore",
    stdout: "pipe",
  })
  const shown = await new Response(terminal.stdout).text()
  const result = await script
  expect(result.code).toBe(0)
  expect(result.stdout).toMatch(/\n  [12] of 3 MB \(\d+%\)\n/)
  expect(result.stdout).not.toContain("\r")
  expect(await terminal.exited).toBe(0)
  expect(new Set(shown.match(/\r  \d of 3 MB \(\d+%\)/g)).size).toBeGreaterThan(5)
  expect(shown).toContain("\r  3 of 3 MB (100%)")
  expect(existsSync(path.join(home, ".local/bin/rufa"))).toBe(true)
}, 60_000)

for (const way of ["a signal", "Ctrl+C in a terminal"])
  test(`stopping it ends the download and leaves nothing behind: ${way}`, async () => {
    const { files } = await large("1.2.3")
    await using slow = await badLine(files, () => ({ bytes: 500_000, then: "stall" }))
    const folder = await mkdtemp(path.join(temporary, "tmp-"))
    const home = await mkdtemp(path.join(temporary, "home-"))
    const typed = [
      "import os,pty,sys,time",
      "pid,fd=pty.fork()",
      `if pid==0: os.execvp("sh",["sh","-c","cat '${installer}' | sh"])`,
      "time.sleep(4)",
      "os.write(fd,b'\\x03')",
      // A Mac does not end a program before somebody has read what it wrote.
      "while True:",
      "  try:",
      "    if not os.read(fd,4096): break",
      "  except OSError: break",
      "sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid,0)[1]) % 256)",
    ].join("\n")
    const signal = way === "a signal"
    const child = Bun.spawn(signal ? ["sh", installer] : ["python3", "-I", "-c", typed], {
      env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, TMPDIR: folder, RUFA_CODER_DOWNLOADS: slow.url },
      stdout: "ignore",
      stderr: "ignore",
    })
    while (slow.from.length === 0) await Bun.sleep(50)
    await Bun.sleep(1_500)
    if (signal) child.kill("SIGTERM")
    // 130 from the script, or the end by the signal itself.
    expect(signal ? [143] : [130, 254]).toContain(await child.exited)
    await Bun.sleep(300)
    expect(await readdir(folder)).toEqual([])
    expect(existsSync(path.join(home, ".local"))).toBe(false)
    expect(Bun.spawnSync(["pgrep", "-f", slow.url]).stdout.toString()).toBe("")
  }, 30_000)

test("a tampered archive is refused and nothing is installed", async () => {
  const files = await release("1.2.3", await fakeBuild("1.2.3"))
  const evil = await pack(await fakeBuild("1.2.3", "echo evil"))
  for (const name of Object.keys(files)) if (name.endsWith(".tar.gz")) files[name] = evil
  await using server = serve(files)
  const result = await install(server.url)
  expect(result.code).not.toBe(0)
  expect(result.stderr).toContain("damaged or was changed")
  expect(existsSync(path.join(result.home, ".local"))).toBe(false)
})

test("a tampered update leaves the installed version in place", async () => {
  await using good = serve(await release("1.0.0", await fakeBuild("1.0.0")))
  const first = await install(good.url)
  const files = await release("2.0.0", await fakeBuild("2.0.0"))
  files["v2.0.0/SHA256SUMS"] = String(files["v2.0.0/SHA256SUMS"]).replace(/^[0-9a-f]{8}/gm, "00000000")
  await using bad = serve(files)
  expect((await install(bad.url, { home: first.home })).code).not.toBe(0)
  expect(run(path.join(first.bin, "rufa")).stdout).toBe("rufa-coder v1.0.0\n")
  expect(await readdir(first.bin)).toEqual(["rufa"])
})

test("an archive without a checksum, or a missing version, is refused", async () => {
  const files = await release("1.2.3", await fakeBuild("1.2.3"))
  await using server = serve({ ...files, "v1.2.3/SHA256SUMS": `${"0".repeat(64)}  other.tar.gz\n` })
  const unlisted = await install(server.url)
  expect(unlisted.code).not.toBe(0)
  expect(unlisted.stderr).toContain("is not available for")
  expect(existsSync(unlisted.bin)).toBe(false)
  const missing = await install(server.url, { env: { RUFA_CODER_VERSION: "9.9.9" } })
  expect(missing.code).not.toBe(0)
  expect(missing.stderr).toContain("version 9.9.9 was not found")
  for (const version of ["latest", "../1.2.3", "1.2.3/..", "1;id"])
    expect((await install(server.url, { env: { RUFA_CODER_VERSION: version } })).stderr).toMatch(
      /is not a version|did not name a version/,
    )
})

for (const tool of ["curl", "wget"].filter((name) => Bun.which(name)))
  test(`${tool}: says what the server answered, and never blames the version or the connection for it`, async () => {
    const files = await release("1.2.3", await fakeBuild("1.2.3"))
    const archive = Object.keys(files).filter((name) => name.endsWith(".tar.gz"))
    const only = await mkdtemp(path.join(temporary, "only-"))
    for (const name of [
      "sh",
      "uname",
      "mktemp",
      "rm",
      "cat",
      "tr",
      "awk",
      "sed",
      "grep",
      "cut",
      "wc",
      "date",
      "sleep",
      "tar",
      "gzip",
      "shasum",
      "sha256sum",
      "basename",
      "dirname",
      "mkdir",
      "head",
      "sysctl",
      "ldd",
      tool,
    ]) {
      const found = Bun.which(name)
      if (found) await symlink(found, path.join(only, name))
    }
    const say = async (names: string[], status: number) => {
      await using server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch(request) {
          const name = new URL(request.url).pathname.slice(1)
          if (names.includes(name)) return new Response("no", { status, headers: { "retry-after": "60" } })
          return files[name] === undefined ? new Response("no", { status: 404 }) : new Response(files[name])
        },
      })
      const result = await install(`http://127.0.0.1:${server.port}`, { only })
      expect(result.code).toBe(1)
      expect(existsSync(result.bin)).toBe(false)
      return result.stderr.replace("Rufa Coder was not installed: ", "").trim()
    }
    for (const names of [["latest"], ["v1.2.3/SHA256SUMS"], archive]) {
      expect(await say(names, 429)).toBe(
        "too many downloads from your network at the same time. Please try again in a few minutes.",
      )
      expect(await say(names, 503)).toBe(
        "it cannot be downloaded at the moment. Your internet connection is fine. Please try again later. News: https://rufalabs.ai/code",
      )
    }
    expect(await say(["v1.2.3/SHA256SUMS"], 404)).toBe(
      "new installations are paused at the moment. News: https://rufalabs.ai/code",
    )
  })

test("names the computers that have no version yet", async () => {
  const files = await release("1.2.3", await fakeBuild("1.2.3"))
  await using server = serve({ ...files, "v1.2.3/SHA256SUMS": `${"0".repeat(64)}  other.tar.gz\n` })
  for (const [kernel, machine, text] of [
    ["Darwin", "x86_64", "there is no version for Intel Macs yet."],
    ["Linux", "aarch64", "there is no version for Linux on ARM yet."],
  ] as const) {
    const result = await install(server.url, { platform: { kernel, machine } })
    expect(result.code).toBe(1)
    expect(result.stderr).toContain(text)
  }
})

test("a program that cannot run here does not replace a working one", async () => {
  await using good = serve(await release("1.0.0", await fakeBuild("1.0.0")))
  const first = await install(good.url)
  await using broken = serve(
    await release("2.0.0", await fakeBuild("2.0.0", "echo 'Illegal instruction' >&2; exit 132")),
  )
  const second = await install(broken.url, { home: first.home })
  expect(second.code).not.toBe(0)
  expect(second.stderr).toContain("Illegal instruction")
  expect(run(path.join(first.bin, "rufa")).stdout).toBe("rufa-coder v1.0.0\n")
  expect(await readdir(first.bin)).toEqual(["rufa"])
})

test("updates in place in a folder with spaces, replaces a link and leaves a foreign rufa alone", async () => {
  const home = await mkdtemp(path.join(temporary, "home-"))
  const directory = path.join(home, "my tools")
  const program = path.join(directory, "rufa")
  const env = { RUFA_CODER_INSTALL_DIR: directory }
  await using one = serve(await release("1.0.0", await fakeBuild("1.0.0")))
  expect((await install(one.url, { home, env: { ...env, RUFA_CODER_VERSION: "v1.0.0" } })).code).toBe(0)
  expect(one.seen).not.toContain("latest")
  await using two = serve(await release("2.0.0", await fakeBuild("2.0.0")))
  const updated = await install(two.url, {
    home,
    env: { ...env, PATH: `/usr/bin:/bin:/usr/sbin:/sbin:${directory}` },
  })
  expect(updated.code).toBe(0)
  expect(updated.stdout).not.toContain("PATH")
  expect(run(program).stdout).toBe("rufa-coder v2.0.0\n")

  await rm(program)
  await writeFile(program, "#!/bin/sh\necho someone else\n", { mode: 0o755 })
  for (const args of [undefined, ["--uninstall"]]) {
    const foreign = await install(two.url, { home, env, args })
    expect(foreign.code).not.toBe(0)
    expect(foreign.stderr).toContain("is another program")
    expect(run(program).stdout).toBe("someone else\n")
  }

  // The first Rufa Coder was a link into its own folder. The link goes, the folder stays.
  const old = path.join(home, "rufa-coder-cli/bin/rufa")
  await mkdir(path.dirname(old), { recursive: true })
  await writeFile(old, "#!/bin/sh\necho old\n", { mode: 0o755 })
  await rm(program)
  await symlink(old, program)
  const replaced = await install(two.url, { home, env })
  expect(replaced.stdout).toContain("Replacing the link")
  expect(run(program).stdout).toBe("rufa-coder v2.0.0\n")
  expect(run(old).stdout).toBe("old\n")

  // The same link in another folder that comes first is named, with the way to remove it.
  const early = path.join(home, "early")
  await mkdir(early)
  await symlink(old, path.join(early, "rufa"))
  const shadowed = await install(two.url, { home, env: { ...env, PATH: `${early}:/usr/bin:/bin:/usr/sbin:/sbin` } })
  expect(shadowed.stdout).toContain(`Remove the link with: rm ${path.join(early, "rufa")}`)
})

describe("platforms", () => {
  for (const platform of platforms)
    test(`${platform.kernel} ${platform.machine} gets ${platform.os}-${platform.arch}`, async () => {
      await using server = serve(await release("1.2.3", await fakeBuild("1.2.3")))
      expect((await install(server.url, { platform })).code).toBe(0)
      expect(server.seen).toContain(`v1.2.3/${archiveName("1.2.3", platform.os, platform.arch)}`)
    })

  test("others are refused before anything is downloaded", async () => {
    await using server = serve({})
    for (const [kernel, machine, message] of [
      ["MINGW64_NT-10.0", "x86_64", "wsl --install"],
      ["FreeBSD", "amd64", "no version for FreeBSD"],
      ["Linux", "riscv64", "no version for riscv64 processors"],
    ]) {
      const result = await install(server.url, { platform: { kernel, machine } })
      expect(result.code).not.toBe(0)
      expect(result.stderr).toContain(message)
    }
    expect(server.seen).toEqual([])
  })
})

test("the archive is the same every time and holds the license files", async () => {
  const directory = await fakeBuild("1.2.3")
  const first = await pack(directory)
  await chmod(path.join(directory, "rufa"), 0o700)
  expect(Buffer.compare(first, await pack(directory))).toBe(0)
  const archive = path.join(temporary, "listing.tar.gz")
  await writeFile(archive, first)
  const target = path.join(temporary, "listing")
  await mkdir(target)
  expect(Bun.spawnSync(["tar", "-xzf", archive, "-C", target]).exitCode).toBe(0)
  expect((await readdir(target)).toSorted()).toEqual(["LICENSE", "THIRD_PARTY_NOTICES", "rufa"])
  // Nobody's name travels with it.
  const owners = Bun.spawnSync(["tar", "-tvzf", archive]).stdout.toString()
  expect(owners).toMatch(/^(?:-r\S+\s+\d*\s*(?:0\s+0|root\s+(?:root|wheel)|0\/0|root\/root)\s.*\n)+$/)
  expect((await lstat(path.join(target, "rufa"))).mode & 0o777).toBe(0o755)
})

test.skipIf(!existsSync(binary))(
  "the built executable installs and runs",
  async () => {
    await using server = serve(await release("1.2.3", path.dirname(binary)))
    const result = await install(server.url)
    expect(result.stderr).toBe("")
    expect(result.code).toBe(0)
    expect(run(path.join(result.bin, "rufa"), "--version").stdout).toMatch(/^rufa-coder v\d+\.\d+\.\d+/)
    expect(run(path.join(result.bin, "rufa"), "doctor", "--help")).toMatchObject({ code: 0 })
  },
  120_000,
)
