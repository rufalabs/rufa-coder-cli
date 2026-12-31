#!/usr/bin/env bun
/**
 * Fails when a file that people download holds something of the machine it was built on, or a secret:
 *
 *   bun rufa/leaks.ts <file> [<file> ...]
 *
 * It prints what kind of thing it found and where, never the text itself.
 */
import { readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { gunzipSync } from "node:zlib"

export interface Leak {
  readonly kind: string
  readonly offset: number
}

/**
 * Names that are nobody of ours: examples in texts, and the build machines of the ready-made libraries inside (Bun, the
 * file finder, the terminal and the network library), which write their own folder into their files.
 */
const examples = /^(?:me|you|user|username|name|alice|bob|jane|john|foo|bar|example|\w)$/i
const builders = /^(?:runner|hetzner)$/

const secrets: readonly [string, RegExp][] = [
  ["a Rufa key", /\brk_(?:live_|test_)?[A-Za-z0-9]{24,}/g],
  ["a Rufa key", /\brufa_sk_[A-Za-z0-9]{16,}/g],
  ["a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{60,})/g],
  ["an API key", /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{40,}/g],
  ["an AWS key", /\bAKIA[0-9A-Z]{16}\b/g],
  ["a private key", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----\s*(?:\\n)?[A-Za-z0-9+/]{40}/g],
]

/**
 * One public package carries its author's folder inside its ready-made file: the image library photon-node, in the source
 * paths of its WebAssembly. Exactly that folder is let through, and nothing else on Windows.
 */
const photon = "C:\\Users\\silvi\\.cargo\\registry\\"

export interface Machine {
  /** Folders, found anywhere. */
  readonly folders: readonly string[]
  /** Names of the user and the computer, found only as a whole word: `lena` is also in "Magdalena". */
  readonly names: readonly string[]
}

export function scan(bytes: Buffer, machine: Machine): Leak[] {
  const text = bytes.toString("latin1")
  const leaks: Leak[] = []
  for (const folder of machine.folders)
    for (let at = text.indexOf(folder); at !== -1 && leaks.length < 50; at = text.indexOf(folder, at + folder.length))
      leaks.push({ kind: "a folder of this machine", offset: at })
  for (const name of machine.names) {
    const word = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    for (const match of text.matchAll(new RegExp(`(?<![A-Za-z])${word}(?![A-Za-z])`, "gi")))
      leaks.push({ kind: "the name of this user or computer", offset: match.index })
  }
  for (const match of text.matchAll(/(?:\/Users\/|\/home\/|\\Users\\\\?)([A-Za-z0-9._-]{2,40})[/\\]/g)) {
    if (examples.test(match[1]!) || builders.test(match[1]!)) continue
    if (text.startsWith(photon, match.index - 2)) continue
    leaks.push({ kind: "a home folder", offset: match.index })
  }
  for (const [kind, pattern] of secrets)
    for (const match of text.matchAll(pattern)) leaks.push({ kind, offset: match.index })
  return leaks
}

const useful = (word: string) => word.length >= 3 && !["root", "runner"].includes(word)

export const thisMachine = (): Machine => {
  const home = os.homedir()
  return {
    folders: [home].filter((folder) => folder.length > 6),
    // The folder's own name can differ from the user's.
    names: [
      ...new Set([os.userInfo().username, path.basename(home), os.hostname().replace(/\.(?:local|lan|home)$/, "")]),
    ].filter(useful),
  }
}

if (import.meta.main) {
  const files = process.argv.slice(2)
  if (files.length === 0) throw new Error("Usage: bun rufa/leaks.ts <file> ...")
  let failed = false
  for (const file of files) {
    const bytes = readFileSync(file)
    // An archive is checked as people unpack it, with the names of the owners in its headers.
    const leaks = scan(file.endsWith(".gz") ? gunzipSync(bytes) : bytes, thisMachine())
    for (const leak of leaks.slice(0, 20)) console.error(`${path.basename(file)}: ${leak.kind} at byte ${leak.offset}`)
    if (leaks.length > 0) failed = true
    else console.log(`${path.basename(file)}: nothing of this machine and no key`)
  }
  if (failed) process.exit(1)
}
