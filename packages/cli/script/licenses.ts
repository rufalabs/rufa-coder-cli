import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs"
import path from "node:path"
import type { BunPlugin } from "bun"

type Manifest = {
  readonly name?: string
  readonly version?: string
  readonly license?: unknown
  readonly dependencies?: Record<string, string>
  readonly optionalDependencies?: Record<string, string>
}

// FFMPEG-SOURCE says where the source of an LGPL part is, which its licence asks us to pass on.
const LICENSE_FILE = /^(licen[cs]e|copying|notice|ffmpeg-source)([-_.].*)?$/i

/** Optional peers that the bundler takes because they are installed. checkBundled names a new one. */
const bundledPeers: Record<string, readonly string[]> = { debug: ["supports-color"] }

const head = path.resolve(import.meta.dirname, "../../../rufa/notices-head.txt")

/** Licences that a closed program may not contain, or only with a look by a person. */
const forbidden: readonly [string, RegExp][] = [
  ["GPL", /GNU GENERAL PUBLIC LICENSE\s+Version/],
  ["AGPL", /GNU AFFERO GENERAL PUBLIC LICENSE\s+Version/],
  ["a licence that forbids passing it on", /All rights reserved\. Use is subject to|SEE LICENSE IN|UNLICENSED|Commons Clause|Server Side Public License|Business Source License|Elastic License/],
]

/**
 * The notices for a program: ours for the parts that are no package, then the licence text of every installed package that
 * the CLI depends on. Packages with the same text share one entry.
 */
export function thirdPartyNotices(directory: string) {
  const packages = thirdPartyLicenses(directory)
  for (const entry of packages.split(`\n${"-".repeat(80)}\n\n`))
    for (const [name, pattern] of forbidden)
      if (pattern.test(entry)) throw new Error(`${entry.split("\n\n")[0]} is under ${name}. It must not be in the program.`)
  return `${readFileSync(head, "utf8").trimEnd()}\n\n${"-".repeat(80)}\n\n${packages}`
}

/** Fails for a package whose code is in the program and whose licence is not in the notices. */
export function checkBundled(notices: string, files: Iterable<string>) {
  const missing = new Set<string>()
  for (const file of files) {
    const found = /.*[/\\]node_modules[/\\]((?:@[^/\\]+[/\\])?[^/\\]+)/.exec(file)?.[1]?.replace("\\", "/")
    if (found && !found.startsWith("@rufa-coder/") && !notices.includes(`\n${found} `)) missing.add(found)
  }
  if (missing.size > 0) throw new Error(`No licence text for: ${[...missing].toSorted().join(", ")}`)
}

export function thirdPartyLicenses(directory: string) {
  const seen = new Set<string>()
  const texts = new Map<string, string[]>()
  const queue = [realpathSync(directory)]
  for (const current of queue) {
    if (seen.has(current)) continue
    seen.add(current)
    const manifest: Manifest = JSON.parse(readFileSync(path.join(current, "package.json"), "utf8"))
    // Our own packages are covered by LICENSE.
    if (current.includes(`${path.sep}node_modules${path.sep}`)) {
      const files = readdirSync(current).filter((name) => LICENSE_FILE.test(name))
      const text = files
        .toSorted()
        .map((name) => readFileSync(path.join(current, name), "utf8").replaceAll("\r\n", "\n").trim())
        .join("\n\n")
      const key = text || `Licence: ${typeof manifest.license === "string" ? manifest.license : "see the package"}`
      texts.set(key, [...(texts.get(key) ?? []), `${manifest.name} ${manifest.version}`])
    }
    const needed = Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies })
    for (const name of [...needed, ...(bundledPeers[manifest.name ?? ""] ?? [])]) {
      const found = resolvePackage(current, name)
      if (found) queue.push(found)
    }
  }
  return [...texts]
    .map(([text, packages]) => ({ text, packages: [...new Set(packages)].toSorted() }))
    .toSorted((a, b) => (a.packages[0] < b.packages[0] ? -1 : 1))
    .map((entry) => `${entry.packages.join("\n")}\n\n${entry.text}\n`)
    .join(`\n${"-".repeat(80)}\n\n`)
}

function resolvePackage(from: string, name: string): string | undefined {
  const candidate = path.join(from, "node_modules", name)
  if (existsSync(path.join(candidate, "package.json"))) return realpathSync(candidate)
  const parent = path.dirname(from)
  return parent === from ? undefined : resolvePackage(parent, name)
}

export const licensesPlugin = (text: string): BunPlugin => ({
  name: "third-party-licenses",
  setup(build) {
    build.onLoad({ filter: /[/\\]rufa[/\\]third-party\.ts$/ }, () => ({
      loader: "js",
      contents: `export const thirdParty = ${JSON.stringify(text)}`,
    }))
  },
})

if (import.meta.main) process.stdout.write(thirdPartyNotices(path.resolve(import.meta.dirname, "..")))
