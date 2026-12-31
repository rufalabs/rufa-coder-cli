#!/usr/bin/env bun
/**
 * Runs the packages' test suites with a home directory of their own.
 *
 *   bun run rufa/tests.ts                 # all suites, one after another
 *   bun run rufa/tests.ts cli test/run    # one suite, with arguments for its test runner
 */
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

const suites = [
  "ai",
  "client",
  "codemode",
  "core",
  "cli",
  "http-recorder",
  "httpapi-codegen",
  "latex",
  "merman",
  "plugin",
  "plugin-browser",
  "protocol",
  "schema",
  "server",
  "simulation",
  "theme",
  "tui",
  "util",
]
const [only, ...args] = process.argv.slice(2)
if (only !== undefined && !suites.includes(only)) throw new Error(`Unknown suite ${only}; use ${suites.join(", ")}`)

const failed: string[] = []
for (const suite of only === undefined ? suites : [only]) {
  const home = await mkdtemp(path.join(tmpdir(), "rufa-tests-"))
  const run = Bun.spawn([process.execPath, "run", "test", ...args], {
    cwd: path.resolve(import.meta.dir, "../packages", suite),
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(RUFA_|XDG_)/.test(name))),
      HOME: home,
      PATH: [path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(path.delimiter),
      NODE_ENV: "test",
      RUFA_CODER_DISABLE_KEYCHAIN: "1",
    },
    stdio: ["ignore", "inherit", "inherit"],
  })
  if ((await run.exited) !== 0) failed.push(suite)
  await rm(home, { recursive: true, force: true })
}
if (failed.length) {
  console.error(`failed: ${failed.join(", ")}`)
  process.exit(1)
}
