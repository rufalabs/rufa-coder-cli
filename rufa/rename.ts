#!/usr/bin/env bun
/**
 * Turns the ML team's program (product name in two words, command `rufa-` + `code`) into Rufa Coder, command `rufa`.
 * Run it on a clean checkout of a newer version of theirs and commit the result by itself:
 *
 *   bun rufa/rename.ts && bun install && bun run --cwd packages/core generate
 *
 * Running it twice changes nothing. Everything that is not a plain rename is a commit of its own.
 */
import { execFileSync } from "node:child_process"
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"

const root = path.resolve(import.meta.dir, "..")
const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean)
const id = ["rufa", "code"].join("-")

const commands =
  "acp|api|auth|debug|doctor|drive|licenses|login|logout|mcp|mini|models|plugin|reload|run|serve|service|session|stats|" +
  "trust|uninstall|update|upgrade|usage"

const rules: [RegExp, string][] = [
  [/rufalabs\/rufa-dev-cli/g, "rufalabs/rufa-coder-cli"],
  [new RegExp(`Rufa C${"ode"}(?![a-z])`, "g"), "Rufa Coder"],
  // The command, as people type it.
  [new RegExp(`(?<![@\\w./-])${id} (?=(?:${commands})\\b(?!')|--?[a-z]|<subcommand)`, "g"), "rufa "],
  [new RegExp(`bin/${id}(?![\\w-])`, "g"), "bin/rufa"],
  // Names on disk, in packages, addresses and headers.
  [new RegExp(`${id}(?!r)`, "g"), `${id}r`],
  [/RUFA_CODE(?!R)/g, "RUFA_CODER"],
  [/rufa_code(?!r)/g, "rufa_coder"],
  [/RufaCode(?!r)/g, "RufaCoder"],
  [/rufaCode(?!r)/g, "rufaCoder"],
]

let changed = 0
for (const file of files) {
  if (file === "rufa/rename.ts") continue
  const from = path.join(root, file)
  // The short name of the command was a link to the long one; the program itself takes its place.
  if (!existsSync(from) || lstatSync(from).isSymbolicLink()) continue
  const bytes = readFileSync(from)
  if (!bytes.includes(0)) {
    const text = bytes.toString("utf8")
    const next = rules.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text)
    if (next !== text) {
      writeFileSync(from, next)
      changed++
    }
  }
  const name = file.replace(new RegExp(`bin/${id}$`), "bin/rufa").replaceAll(new RegExp(`${id}(?!r)`, "g"), `${id}r`)
  if (name === file) continue
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
  renameSync(from, path.join(root, name))
}
console.log(`${changed} files changed`)
