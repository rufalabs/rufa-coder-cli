#!/usr/bin/env bun
/**
 * Packs `dist/rufa-coder-<os>-<arch>/`, of this machine or of the target in its first argument, into the archive that `scripts/install.sh` downloads:
 * `dist/release/rufa-coder-<version>-<os>-<arch>.tar.gz`.
 *
 * The same files always give the same bytes: fixed order, owner, mode and time. `tar` cannot do that the same way on
 * macOS and Linux, so the few header fields are written here.
 */
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { gzipSync } from "node:zlib"

export const archiveName = (version: string, os: string, arch: string) => `rufa-coder-${version}-${os}-${arch}.tar.gz`

/** The licences require these texts to travel with every copy. */
const members = [
  { name: "LICENSE", mode: 0o644 },
  { name: "THIRD_PARTY_NOTICES", mode: 0o644 },
]

export async function pack(directory: string) {
  const program = (await Bun.file(path.join(directory, "rufa.exe")).exists()) ? "rufa.exe" : "rufa"
  const blocks = await Promise.all(
    [...members, { name: program, mode: 0o755 }].map(async (member) => {
      const data = Buffer.from(await Bun.file(path.join(directory, member.name)).arrayBuffer())
      return [header(member.name, member.mode, data.length), data, Buffer.alloc((512 - (data.length % 512)) % 512)]
    }),
  )
  return gzipSync(Buffer.concat([...blocks.flat(), Buffer.alloc(1024)]), { level: 9 })
}

/** A POSIX ustar header. */
function header(name: string, mode: number, size: number) {
  const block = Buffer.alloc(512)
  const octal = (value: number, offset: number, length: number) =>
    block.write(`${value.toString(8).padStart(length - 1, "0")}\0`, offset, "latin1")
  block.write(name, 0, "latin1")
  octal(mode, 100, 8)
  octal(0, 108, 8) // uid
  octal(0, 116, 8) // gid
  octal(size, 124, 12)
  octal(0, 136, 12) // mtime
  block.write("        ", 148, "latin1") // the checksum counts its own field as spaces
  block.write("0", 156, "latin1") // regular file
  block.write("ustar\x0000", 257, "latin1")
  block.write(
    `${block
      .reduce((sum, byte) => sum + byte, 0)
      .toString(8)
      .padStart(6, "0")}\0 `,
    148,
    "latin1",
  )
  return block
}

if (import.meta.main) {
  const root = path.resolve(import.meta.dir, "..")
  const version = process.env.RUFA_CODER_VERSION ?? (await Bun.file(path.join(root, "rufa/VERSION")).text()).trim()
  const output = path.join(root, "dist/release")
  await mkdir(output, { recursive: true })
  const [os, arch] = (process.argv[2] ?? `${process.platform}-${process.arch}`).split("-")
  const file = path.join(output, archiveName(version, os, arch))
  await Bun.write(file, await pack(path.join(root, `dist/rufa-coder-${os}-${arch}`)))
  console.log(`packed ${file}`)
}
