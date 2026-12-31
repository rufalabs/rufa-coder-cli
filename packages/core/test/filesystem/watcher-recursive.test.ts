import { $ } from "bun"
import { describe, expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect } from "effect"
import { Watcher } from "@rufa-coder/core/filesystem/watcher"
import { FSUtil } from "@rufa-coder/util/fs-util"
import { tmpdir } from "../fixture/tmpdir"

// Windows uses @parcel/watcher for folders.
const describeRecursive = process.platform !== "win32" && !process.env.CI ? describe : describe.skip

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(check: () => boolean, what: string) {
  for (let waited = 0; !check(); waited += 10) {
    if (waited > 5_000) throw new Error(`timed out: ${what}`)
    await sleep(10)
  }
}

async function subscribe(target: string, events: Watcher.Update[], ignore: readonly string[] = []) {
  const subscription = await Effect.runPromise(
    Watcher.Native.use((native) =>
      native.subscribe({ type: "directory", target, ignore, publish: (update) => events.push(update) }),
    ).pipe(Effect.provide(Watcher.nativeLayer)),
  )
  // The stream starts on another thread.
  await sleep(200)
  return subscription
}

async function folder() {
  const tmp = await tmpdir()
  const base = await fs.realpath(tmp.path)
  const root = path.join(base, "skills")
  await fs.mkdir(root)
  return { base, root, [Symbol.asyncDispose]: () => tmp[Symbol.asyncDispose]() }
}

describeRecursive("recursive folder watch", () => {
  test("does not load @parcel/watcher", () => {
    expect(Watcher.hasNativeBinding()).toBe(true)
    expect(Object.keys(require.cache).filter((file) => file.endsWith("watcher.node"))).toEqual([])
  })

  test("reports new, changed and removed files at any depth", async () => {
    await using dir = await folder()
    const events: Watcher.Update[] = []
    const subscription = await subscribe(dir.root, events)
    const file = path.join(dir.root, "a", "b", "SKILL.md")
    const seen = (type: string) => events.some((event) => event.path === file && event.type === type)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, "one")
    await until(() => seen("update"), "created")
    await sleep(200)
    events.length = 0
    await fs.writeFile(file, "two")
    await until(() => seen("update"), "changed")
    await fs.rm(path.join(dir.root, "a"), { recursive: true })
    await until(() => seen("delete"), "removed")
    await subscription?.unsubscribe()
    await sleep(100)
    events.length = 0
    await fs.writeFile(path.join(dir.root, "late.md"), "x")
    await sleep(300)
    expect(events).toEqual([])
  })

  // On Linux each folder needs a watch of its own, so what is written before that watch exists is easily missed.
  test("reports files in many nested folders made at once, and later changes there", async () => {
    await using dir = await folder()
    const events: Watcher.Update[] = []
    const subscription = await subscribe(dir.root, events)
    const files = Array.from({ length: 40 }, (_, index) => path.join(dir.root, `${index}`, "a", "b", "SKILL.md"))
    const missing = () => files.filter((file) => !events.some((event) => event.path === file))
    await Promise.all(
      files.map(async (file) => {
        await fs.mkdir(path.dirname(file), { recursive: true })
        await fs.writeFile(file, "1")
      }),
    )
    await until(() => missing().length === 0, "new files").catch(() => {})
    expect(missing()).toEqual([])
    await sleep(200)
    events.length = 0
    await Promise.all(files.map((file) => fs.writeFile(file, "2")))
    await until(() => missing().length === 0, "changed files").catch(() => {})
    expect(missing()).toEqual([])
    await subscription?.unsubscribe()
  }, 20_000)

  test("keeps reporting changes in a renamed folder", async () => {
    await using dir = await folder()
    const events: Watcher.Update[] = []
    await fs.mkdir(path.join(dir.root, "old", "a"), { recursive: true })
    const subscription = await subscribe(dir.root, events)
    await fs.rename(path.join(dir.root, "old"), path.join(dir.root, "new"))
    await sleep(500)
    const file = path.join(dir.root, "new", "a", "SKILL.md")
    await fs.writeFile(file, "1")
    await until(() => events.some((event) => event.path === file), "file in the renamed folder")
    await subscription?.unsubscribe()
  })

  test("reports both names of a renamed file and a replaced file", async () => {
    await using dir = await folder()
    const events: Watcher.Update[] = []
    const from = path.join(dir.root, "old.md")
    const to = path.join(dir.root, "new.md")
    await fs.writeFile(from, "1")
    const subscription = await subscribe(dir.root, events)
    events.length = 0
    await fs.rename(from, to)
    await until(() => events.some((event) => event.path === from && event.type === "delete"), "old name gone")
    await until(() => events.some((event) => event.path === to && event.type === "update"), "new name there")
    // Editors save by writing a second file and moving it over the first.
    await sleep(200)
    events.length = 0
    await fs.writeFile(path.join(dir.root, "new.md.tmp"), "2")
    await fs.rename(path.join(dir.root, "new.md.tmp"), to)
    await until(() => events.some((event) => event.path === to && event.type === "update"), "replaced file")
    await subscription?.unsubscribe()
  })

  test("reports every file that a git checkout adds, changes and removes in a large folder", async () => {
    await using dir = await folder()
    const git = (command: string[]) =>
      $`git -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false ${command}`.cwd(dir.root).quiet()
    const file = (kind: string, index: number) => path.join(dir.root, `${kind}-${index % 20}`, `${index}.md`)
    const each = (kind: string, count: number, run: (file: string) => Promise<unknown>) =>
      Promise.all(Array.from({ length: count }, (_, index) => run(file(kind, index))))
    const write = (text: string) => async (target: string) => {
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, text)
    }
    await git(["init", "-q", "-b", "main"])
    await each("same", 3_000, write("1"))
    await each("changed", 500, write("1"))
    await each("removed", 500, write("1"))
    await git(["add", "-A"])
    await git(["commit", "-qm", "one"])
    await git(["checkout", "-qb", "other"])
    await each("changed", 500, write("22"))
    await each("removed", 500, (target) => fs.rm(target))
    await each("added", 500, write("1"))
    await git(["add", "-A"])
    await git(["commit", "-qm", "two"])
    await git(["checkout", "-q", "main"])

    const events: Watcher.Update[] = []
    const subscription = await subscribe(dir.root, events, FSUtil.ignoreGlobs)
    await sleep(500)
    events.length = 0
    await git(["checkout", "-q", "other"])
    const missing = () => {
      const seen = new Set(events.map((event) => `${event.type} ${event.path}`))
      return (["changed", "added", "removed"] as const).flatMap((kind) =>
        Array.from(
          { length: 500 },
          (_, index) => `${kind === "removed" ? "delete" : "update"} ${file(kind, index)}`,
        ).filter((event) => !seen.has(event)),
      )
    }
    await until(() => missing().length === 0, "all 1,500 files").catch(() => {})
    expect(missing().length).toBe(0)
    expect(events.filter((event) => event.path.includes(`${path.sep}same-`))).toEqual([])
    expect(events.filter((event) => event.path.includes(`${path.sep}.git${path.sep}`))).toEqual([])
    await subscription?.unsubscribe()
  }, 30_000)

  test("does not report files that were written before the watch began", async () => {
    await using first = await folder()
    await using second = await folder()
    // An earlier watch has started the regular look, which goes back to that moment.
    const earlier = await subscribe(first.root, [])
    await fs.writeFile(path.join(second.root, "old.md"), "1")
    await sleep(1_000)
    const events: Watcher.Update[] = []
    const subscription = await subscribe(second.root, events)
    await sleep(500)
    events.length = 0
    await sleep(6_000)
    expect(events).toEqual([])
    await subscription?.unsubscribe()
    await earlier?.unsubscribe()
  }, 15_000)

  test("skips ignored folders at the top and further down", async () => {
    await using dir = await folder()
    const events: Watcher.Update[] = []
    await fs.mkdir(path.join(dir.root, "node_modules", "x"), { recursive: true })
    await fs.mkdir(path.join(dir.root, "sub", "node_modules", "y"), { recursive: true })
    const subscription = await subscribe(dir.root, events, FSUtil.ignoreGlobs)
    events.length = 0
    await fs.writeFile(path.join(dir.root, "node_modules", "x", "i.js"), "1")
    await fs.writeFile(path.join(dir.root, "sub", "node_modules", "y", "i.js"), "1")
    await fs.writeFile(path.join(dir.root, "sub", "node_modules.md"), "1")
    await until(() => events.some((event) => event.path.endsWith("node_modules.md")), "the file that is not ignored")
    expect(events.filter((event) => event.path.endsWith("i.js"))).toEqual([])
    await subscription?.unsubscribe()
  })

  test("reports the folder itself when it goes away and comes back, and keeps watching", async () => {
    await using dir = await folder()
    const events: Watcher.Update[] = []
    const subscription = await subscribe(dir.root, events)
    await fs.rename(dir.root, path.join(dir.base, "gone"))
    await until(() => events.some((event) => event.path === dir.root && event.type === "delete"), "folder removed")
    await fs.mkdir(dir.root)
    await until(() => events.some((event) => event.path === dir.root && event.type === "create"), "folder back")
    await fs.writeFile(path.join(dir.root, "new.md"), "1")
    await until(() => events.some((event) => event.path === path.join(dir.root, "new.md")), "file in the new folder")
    await subscription?.unsubscribe()
  })

  test("reports real paths for a linked folder", async () => {
    await using dir = await folder()
    const link = path.join(dir.base, "link")
    await fs.symlink(dir.root, link)
    const events: Watcher.Update[] = []
    const subscription = await subscribe(link, events)
    await fs.writeFile(path.join(dir.root, "a.md"), "1")
    await until(() => events.some((event) => event.path === path.join(dir.root, "a.md")), "change through the link")
    await subscription?.unsubscribe()
  })

  test("ends quietly for a missing folder", async () => {
    await using dir = await folder()
    expect(await subscribe(path.join(dir.base, "missing"), [])).toBeUndefined()
  })

  test("no change gets lost while other watches open and close", async () => {
    await using dir = await folder()
    const events: Watcher.Update[] = []
    const subscription = await subscribe(dir.root, events)
    for (let index = 0; index < 8; index++) {
      const other = path.join(dir.base, `other-${index}`)
      await fs.mkdir(other)
      const file = path.join(dir.root, `${index}.md`)
      await fs.writeFile(file, "1")
      const extra = await subscribe(other, [])
      await until(() => events.some((event) => event.path === file), `change ${index}, watch opened`)
      await sleep(400)
      events.length = 0
      await fs.rm(file)
      await extra?.unsubscribe()
      await until(() => events.some((event) => event.path === file || event.path === dir.root), `removal ${index}`)
      await sleep(400)
      events.length = 0
    }
    await subscription?.unsubscribe()
  }, 20_000)

  // The case that corrupted memory in @parcel/watcher: the folder goes away and the watch is closed at that moment.
  test("closing the watch while its folder disappears is safe", async () => {
    await using dir = await folder()
    let closed = 0
    await Promise.all(
      Array.from({ length: 40 }, async (_, index) => {
        const root = path.join(dir.base, `dir-${index}`)
        await fs.mkdir(root)
        await fs.writeFile(path.join(root, "a.md"), "0")
        const gone = Promise.withResolvers<void>()
        const subscription = await Effect.runPromise(
          Watcher.Native.use((native) =>
            native.subscribe({
              type: "directory",
              target: root,
              ignore: [],
              publish: (update) => {
                if (update.path === root && update.type === "delete") gone.resolve()
              },
            }),
          ).pipe(Effect.provide(Watcher.nativeLayer)),
        )
        await sleep(300)
        await fs.rm(root, { recursive: true })
        await gone.promise
        await subscription?.unsubscribe()
        closed++
      }),
    )
    expect(closed).toBe(40)
  }, 20_000)

  test("reports a change once, also after the regular look at the files", async () => {
    await using dir = await folder()
    const events: Watcher.Update[] = []
    const subscription = await subscribe(dir.root, events)
    await sleep(500)
    const file = path.join(dir.root, "SKILL.md")
    await fs.writeFile(file, "x")
    await until(() => events.some((event) => event.path === file), "created")
    await sleep(500)
    events.length = 0
    await sleep(5_500)
    expect(events).toEqual([])
    await subscription?.unsubscribe()
  }, 15_000)

  test("finds changes, once each, when the system reports nothing at all", async () => {
    await using tmp = await tmpdir()
    const child = Bun.spawn(
      [process.execPath, "--conditions=browser", path.join(import.meta.dir, "../fixture/silent-watch.ts"), tmp.path],
      { cwd: path.join(import.meta.dir, "../.."), stderr: "inherit" },
    )
    expect(JSON.parse(await new Response(child.stdout).text())).toEqual([
      "update a.json",
      "update gone.json",
      "update skills",
      "update skills/one",
      "update skills/one/SKILL.md",
    ])
  }, 20_000)

  // Bun joins all watches into one stream. When other folders below a watched parent are very busy, macOS drops
  // changes, often without any sign: oven-sh/bun#44780.
  test("finds every change while a folder beside it is very busy", async () => {
    await using dir = await folder()
    const chain = Array.from({ length: 8 }, (_, i) =>
      path.join(dir.base, ...Array.from({ length: i + 1 }, (_, n) => `p${n}`)),
    )
    const root = path.join(chain.at(-1)!, "skills")
    const busy = path.join(chain.at(-1)!, "busy")
    await fs.mkdir(root, { recursive: true })
    const events: Watcher.Update[] = []
    const names = Array.from({ length: 24 }, (_, i) => `settings${i}.json`)
    const parents = await Promise.all(
      chain.map((target) =>
        Effect.runPromise(
          Watcher.Native.use((native) =>
            native.subscribe({ type: "entries", target, ignore: [], names, publish: (update) => events.push(update) }),
          ).pipe(Effect.provide(Watcher.nativeLayer)),
        ),
      ),
    )
    const subscription = await subscribe(root, events)
    const writers = [0, 1].map((n) =>
      Bun.spawn([
        process.execPath,
        "-e",
        `const fs=require("fs"),d=${JSON.stringify(busy + n)};fs.mkdirSync(d);const end=Date.now()+20000;for(let i=0;Date.now()<end;i++){const f=d+"/f"+(i%500);fs.writeFileSync(f+".tmp","x");fs.renameSync(f+".tmp",f)}`,
      ]),
    )
    try {
      await sleep(500)
      const files: string[] = []
      for (const [i, name] of names.entries()) {
        const file = path.join(root, `skill${i}.md`)
        await fs.writeFile(file + ".tmp", "x")
        await fs.rename(file + ".tmp", file)
        const settings = path.join(path.dirname(root), name)
        await fs.writeFile(settings, "{}")
        files.push(file, settings)
        await sleep(200)
      }
      const lost = () => files.filter((file) => !events.some((event) => event.path === file))
      for (let waited = 0; lost().length > 0 && waited < 12_000; waited += 100) await sleep(100)
      expect(lost()).toEqual([])
    } finally {
      writers.forEach((writer) => writer.kill())
      await Promise.all(writers.map((writer) => writer.exited))
      await subscription?.unsubscribe()
      await Promise.all(parents.map((parent) => parent?.unsubscribe()))
    }
  }, 30_000)
})
