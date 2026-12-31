import { afterEach, expect, test } from "bun:test"
import { tmpdir } from "node:os"
import { safeWatch } from "../../src/util/watch"

const names = [
  "RUFA_CODER_FILEWATCHER_DISABLE",
  "RUFA_CODER_DISABLE_FILEWATCHER",
  "RUFA_CODER_EXPERIMENTAL_DISABLE_FILEWATCHER",
] as const
const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]))

afterEach(() => {
  names.forEach((name) => {
    if (saved[name] === undefined) delete process.env[name]
    else process.env[name] = saved[name]
  })
})

test.each(names)("%s disables watching", (name) => {
  names.forEach((other) => delete process.env[other])
  process.env[name] = "true"
  expect(safeWatch(tmpdir(), () => {})).toBeUndefined()
})

test("watches when no disable switch is set", () => {
  names.forEach((name) => delete process.env[name])
  const watcher = safeWatch(tmpdir(), () => {})
  expect(watcher).toBeDefined()
  watcher?.close()
})
