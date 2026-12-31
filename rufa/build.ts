#!/usr/bin/env bun
/**
 * Builds the standalone `rufa` executable into `dist/rufa-coder-<os>-<arch>/`, for this machine or for another one:
 *
 *   bun run rufa/build.ts                 # this machine
 *   bun run rufa/build.ts linux-x64       # any of the targets below
 *
 * Another machine's build needs its native packages: `bun install --os="*" --cpu="*"`. It cannot be started here, so it
 * proves only that everything was packed; test it on that machine.
 *
 * `packages/cli/script/build.ts` does the work. Channel `latest` gives a release build (experimental flags off). x64 builds use
 * Bun's baseline runtime: the normal one stops with "Illegal instruction" on processors without AVX2.
 */
import { cp, mkdir, rename, rm } from "node:fs/promises"
import path from "node:path"

const targets = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "windows-x64"]
const root = path.resolve(import.meta.dir, "..")
const version = process.env.RUFA_CODER_VERSION ?? (await Bun.file(path.join(root, "rufa/VERSION")).text()).trim()
const temporary = path.join(root, "dist/.build")
const host = `${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`
const platform = process.argv[2] ?? host
if (!targets.includes(platform)) throw new Error(`Unknown target ${platform}; use ${targets.join(", ")}`)
const name = platform.endsWith("-x64") ? `${platform}-baseline` : platform

const build = Bun.spawn([process.execPath, "run", "script/build.ts", "--skip-install", `--outdir=${temporary}`], {
  cwd: path.join(root, "packages/cli"),
  env: {
    ...process.env,
    PATH: [path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(path.delimiter),
    RUFA_CODER_TARGET: name,
    RUFA_CODER_CHANNEL: "latest",
    RUFA_CODER_VERSION: version,
  },
  stdio: ["ignore", "inherit", "inherit"],
})
if ((await build.exited) !== 0) process.exit(1)

const suffix = platform.startsWith("windows") ? ".exe" : ""
const target = path.join(root, "dist", `rufa-coder-${platform}`)
await rm(target, { recursive: true, force: true })
await mkdir(target, { recursive: true })
const built = path.join(temporary, `cli-${name}`)
await rename(path.join(built, "bin", `rufa${suffix}`), path.join(target, `rufa${suffix}`))
// The licences require these to travel with every copy. `rufa licenses` prints the same.
await rename(path.join(built, "THIRD_PARTY_NOTICES"), path.join(target, "THIRD_PARTY_NOTICES"))
await cp(path.join(root, "LICENSE"), path.join(target, "LICENSE"))
await rm(temporary, { recursive: true, force: true })
console.log(`built ${path.join(target, `rufa${suffix}`)} (${version})`)
