// Runs in its own process: fs.watch never reports anything here, as when macOS drops changes.
import { mock } from "bun:test"
import * as real from "node:fs"
import path from "node:path"
import { Effect } from "effect"

const silent = { on: () => silent, close: () => {} }
mock.module("node:fs", () => ({ ...real, watch: () => silent }))
const { Watcher } = await import("@rufa-coder/core/filesystem/watcher")

const base = real.realpathSync(process.argv[2])
const root = path.join(base, "skills")
real.mkdirSync(root)
real.writeFileSync(path.join(base, "gone.json"), "{}")
const seen: string[] = []
const publish = (update: { path: string; type: string }) =>
  void seen.push(`${update.type} ${path.relative(base, update.path)}`)
await Effect.runPromise(
  Effect.gen(function* () {
    const native = yield* Watcher.Native
    yield* native.subscribe({ type: "directory", target: root, ignore: ["node_modules"], publish })
    yield* native.subscribe({
      type: "entries",
      target: base,
      ignore: [],
      names: ["a.json", "gone.json", "same.json"],
      publish,
    })
  }).pipe(Effect.provide(Watcher.nativeLayer)),
)
await Bun.sleep(600)
seen.length = 0
real.mkdirSync(path.join(root, "node_modules"))
real.writeFileSync(path.join(root, "node_modules", "x.js"), "")
real.mkdirSync(path.join(root, "one"))
real.writeFileSync(path.join(root, "one", "SKILL.md"), "x")
real.writeFileSync(path.join(base, "a.json"), "{}")
real.rmSync(path.join(base, "gone.json"))
await Bun.sleep(11_000)
console.log(JSON.stringify(seen.toSorted()))
process.exit(0)
