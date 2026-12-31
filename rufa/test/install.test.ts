import { afterAll, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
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
  const child = Bun.spawn([options.shell ?? "sh", ...(options.args ? ["-s", "--", ...options.args] : [])], {
    env: {
      PATH: [tools, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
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
