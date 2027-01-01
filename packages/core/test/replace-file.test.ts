/** A write that fails leaves the old file as it was, and a write that works changes nothing but the text. */
import { expect, test } from "bun:test"
import { existsSync } from "fs"
import fs from "fs/promises"
import path from "path"
import { Environment } from "@rufa-coder/core/environment/index"
import { type Handle, NotWritten, replaceBytes } from "@rufa-coder/core/environment/replace"
import { tmpdir } from "./fixture/tmpdir"

const bytes = (text: string) => new TextEncoder().encode(text)
const full = () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" })
const posix = process.platform === "win32" ? test.skip : test

/** A real open file whose writes work, except where `fails` says so. */
async function broken(file: string, next: string, fails: (step: string, count: number) => boolean) {
  const handle = await fs.open(file, "r+")
  const counts: Record<string, number> = {}
  const step = <A>(name: string, run: () => Promise<A>) => {
    counts[name] = (counts[name] ?? 0) + 1
    return fails(name, counts[name]) ? Promise.reject(full()) : run()
  }
  const wrapped = {
    read: (...args: Parameters<Handle["read"]>) => handle.read(...args),
    // Two bytes at a time, so that a failure leaves half of the new text in the file.
    write: (data: Uint8Array, offset: number, length: number, position: number) =>
      step("write", () => handle.write(data, offset, Math.min(2, length), position)),
    truncate: (size: number) => step("truncate", () => handle.truncate(size)),
    sync: () => step("sync", () => handle.sync()),
  } as unknown as Handle
  const size = (await handle.stat()).size
  return replaceBytes(file, wrapped, size, bytes(next))
    .then(
      () => undefined,
      (error: unknown) => error,
    )
    .finally(() => handle.close())
}

test("a write that breaks off at any step leaves the old text, whatever the new length", async () => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "a.txt")
  for (const next of ["longer than it was", "same length", "short", ""])
    for (const [name, most] of [
      ["write", 9],
      ["sync", 1],
      ["truncate", 1],
    ] as const)
      for (let at = 1; at <= most; at++) {
        await fs.writeFile(file, "0123456789!")
        const error = await broken(file, next, (step, count) => step === name && count === at)
        const now = await fs.readFile(file, "utf8")
        expect(now).toBe(error ? "0123456789!" : next)
        if (error) expect(error).toBeInstanceOf(NotWritten)
        if (error) expect(String(error)).toContain("a.txt could not be written: the disk is full (ENOSPC). Nothing was")
      }
})

test("says so when the old text cannot be put back either", async () => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "a.txt")
  await fs.writeFile(file, "0123456789!")
  const error = await broken(file, "abcdefghijk", (step, count) => step === "write" && count > 1)
  expect(error).toBeInstanceOf(Environment.Damaged)
  expect(String(error)).toContain("There is no copy of the old text")
  ;(error as Environment.Damaged).copy = "/copies/1"
  expect(String(error)).toContain("The old text is saved in /copies/1.")
})

test("says that nothing was changed only when the disk confirms that the old text is back", async () => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "a.txt")
  for (const next of ["abcdefghijk", "longer than it was", "short"]) {
    await fs.writeFile(file, "0123456789!")
    // A network disk or a quota may report the full disk only when the bytes are to be stored for good.
    const error = await broken(file, next, (step) => step === "sync")
    expect(error).toBeInstanceOf(Environment.Damaged)
    expect(String(error)).not.toContain("Nothing was changed")
  }
})

posix("a real limit of the system stops the write: the old text stays, and no half new file is left", async () => {
  await using tmp = await tmpdir()
  const [old, fresh] = [path.join(tmp.path, "old.txt"), path.join(tmp.path, "fresh.txt")]
  await fs.writeFile(old, "the old text\n")
  const script = path.join(tmp.path, "run.ts")
  await fs.writeFile(
    script,
    `import { replaceFile } from ${JSON.stringify(path.resolve(import.meta.dir, "../src/environment/replace.ts"))}
for (const file of ${JSON.stringify([old, fresh])})
  await replaceFile(file, new Uint8Array(400_000).fill(120)).then(() => console.log("written"), (error) => console.log(error.message))`,
  )
  // Files of this process may grow to 100 KB. Without the trap the system ends the process instead of refusing.
  const child = Bun.spawn(
    ["/bin/bash", "-c", `trap '' XFSZ; ulimit -f 200; exec "$0" "$1"`, process.execPath, script],
    {
      env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" },
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  const said = await new Response(child.stdout).text()
  expect(said).toContain(
    "old.txt could not be written: the file is too large for this disk (EFBIG). Nothing was changed.",
  )
  expect(said).toContain("fresh.txt could not be written")
  expect(await fs.readFile(old, "utf8")).toBe("the old text\n")
  expect(existsSync(fresh)).toBe(false)
})

posix("keeps rights, owner, hard links and symbolic links", async () => {
  await using tmp = await tmpdir()
  const [file, hard, link] = ["run.sh", "hard.sh", "link.sh"].map((name) => path.join(tmp.path, name))
  await fs.writeFile(file!, "#!/bin/sh\necho old\n")
  await fs.chmod(file!, 0o750)
  await fs.link(file!, hard!)
  await fs.symlink("run.sh", link!)
  const before = await fs.stat(file!)
  for (const [through, text] of [
    [file!, "#!/bin/sh\necho new and longer\n"],
    [link!, "#!/bin/sh\n"],
  ] as const) {
    await Environment.replaceFile(through, bytes(text))
    const after = await fs.stat(file!)
    expect([after.mode, after.uid, after.gid, after.ino, after.nlink]).toEqual([
      before.mode,
      before.uid,
      before.gid,
      before.ino,
      2,
    ])
    expect(await fs.readFile(hard!, "utf8")).toBe(text)
    expect((await fs.lstat(link!)).isSymbolicLink()).toBe(true)
    expect(await fs.readlink(link!)).toBe("run.sh")
  }
})

posix(
  "writes in a folder where nobody may create files, and says so when the file itself may not be written",
  async () => {
    await using tmp = await tmpdir()
    const folder = path.join(tmp.path, "closed")
    await fs.mkdir(folder)
    await fs.writeFile(path.join(folder, "open.txt"), "old")
    await fs.writeFile(path.join(folder, "locked.txt"), "old", { mode: 0o444 })
    await fs.chmod(folder, 0o555)
    try {
      await Environment.replaceFile(path.join(folder, "open.txt"), bytes("new"))
      expect(await fs.readFile(path.join(folder, "open.txt"), "utf8")).toBe("new")
      if (process.getuid?.() !== 0) {
        const error = await Environment.replaceFile(path.join(folder, "locked.txt"), bytes("new")).catch(
          (cause) => cause,
        )
        expect(String(error)).toContain("you have no right to write there (EACCES). Nothing was changed.")
        expect(await fs.readFile(path.join(folder, "locked.txt"), "utf8")).toBe("old")
      }
    } finally {
      await fs.chmod(folder, 0o755)
    }
  },
)

test("writes exactly the bytes, creates a new file with its rights, and leaves one alone that appeared", async () => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "a.bin")
  const all = Uint8Array.from({ length: 70_000 }, (_, index) => index % 256)
  await Environment.replaceFile(file, all, 0o600)
  if (process.platform !== "win32") expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
  expect(Buffer.compare(await fs.readFile(file), all)).toBe(0)
  for (const text of ["\uFEFFa\r\nb\r\n", "a\nb", "ünï – 漢字\r\n", ""]) {
    await Environment.replaceFile(file, bytes(text))
    expect(Buffer.compare(await fs.readFile(file), bytes(text))).toBe(0)
  }
  if (process.platform === "win32") return
  // A link to a file that is not there yet creates that file.
  await fs.symlink("later.txt", path.join(tmp.path, "link.txt"))
  await Environment.replaceFile(path.join(tmp.path, "link.txt"), bytes("x"))
  expect(await fs.readFile(path.join(tmp.path, "later.txt"), "utf8")).toBe("x")
})
