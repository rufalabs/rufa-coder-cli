import { afterAll, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { NativeArch } from "../../script/native-arch"
import { pack } from "../pack"
import { root } from "./cli"

const temporary = await mkdtemp(path.join(tmpdir(), "rufa-build-test-"))
afterAll(() => rm(temporary, { recursive: true, force: true }))

test("a target that does not exist is refused before anything is built or removed", async () => {
  const child = Bun.spawn([process.execPath, path.join(root, "rufa/build.ts"), "linux-riscv"], {
    stdio: ["ignore", "ignore", "pipe"],
  })
  expect(await new Response(child.stderr).text()).toContain(
    "darwin-arm64, darwin-x64, linux-arm64, linux-x64, windows-x64",
  )
  expect(await child.exited).toBe(1)
})

test("a Windows archive holds rufa.exe", async () => {
  const names = ["LICENSE", "THIRD_PARTY_NOTICES", "rufa.exe"]
  await Promise.all(names.map((name) => writeFile(path.join(temporary, name), name)))
  const archive = path.join(temporary, "windows.tar.gz")
  await writeFile(archive, await pack(temporary))
  const listed = Bun.spawnSync(["tar", "-tzf", archive]).stdout.toString().trim().split("\n")
  expect(listed.toSorted()).toEqual(names)
})

const dist = path.join(root, "dist")
const built = existsSync(dist) ? (await readdir(dist)).filter((name) => /^rufa-coder-\w+-\w+$/.test(name)) : []
for (const name of built)
  test(`${name} holds native code for its own machine only`, async () => {
    const file = path.join(dist, name, name.includes("windows") ? "rufa.exe" : "rufa")
    const format = name.includes("windows") ? "PE" : name.includes("linux") ? "ELF" : "Mach-O"
    const images = NativeArch.images(Buffer.from(await Bun.file(file).arrayBuffer()))
    // The program itself, and at least the terminal, file search and pty libraries.
    expect(images.length).toBeGreaterThan(3)
    expect(images.filter((image) => image.format !== format)).toEqual([])
    await NativeArch.verify(file, name.endsWith("-x64") ? "x64" : "arm64")
  }, 60_000)
