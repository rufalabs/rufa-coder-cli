export * as Watcher from "./watcher.js"

// @ts-ignore
import { createWrapper } from "@parcel/watcher/wrapper.js"
import type ParcelWatcher from "@parcel/watcher"
import { makeGlobalNode } from "@rufa-coder/util/effect/app-node"
import { FSUtil } from "@rufa-coder/util/fs-util"
import { Glob } from "@rufa-coder/util/glob"
import { isRecord } from "@rufa-coder/util/record"
import { Cause, Context, Deferred, Effect, Exit, FiberSet, Layer, PubSub, RcMap, Scope, Stream } from "effect"
import { lazy } from "../util/lazy.js"
import { existsSync, lstatSync, realpathSync, statSync, watch } from "node:fs"
import { lstat, readdir } from "node:fs/promises"
import path from "path"
import loadBinding from "./watcher-binding.js"

const SUBSCRIBE_TIMEOUT_MS = 10_000

// @parcel/watcher (2.6.0 included) can stop one FSEvents stream from two threads when a watched folder disappears,
// which corrupts the heap and ends the whole program: parcel-bundler/watcher#271. On macOS Bun's recursive fs.watch
// does the same job with all stream work on one thread, so the module is not even loaded there.
// On Linux the library misses files in new nested folders, and then every later change in them, as well as everything
// in a renamed folder or one that was removed and came back. Bun's watch reports all of these.
const recursiveFsWatch = process.platform !== "win32"

const watcher = lazy((): typeof ParcelWatcher | undefined => {
  if (recursiveFsWatch) return
  try {
    return createWrapper(loadBinding()) as typeof ParcelWatcher
  } catch {
    return
  }
})

function getBackend() {
  if (process.platform === "win32") return "windows"
}

export const hasNativeBinding = () => recursiveFsWatch || !!watcher()

/** Stable filesystem identity for a directory root so deleted-and-recreated roots can be detected. */
export const directoryIdentity = (target: string): Effect.Effect<string | undefined> =>
  Effect.sync(() => {
    try {
      const info = statSync(target, { bigint: true })
      const real = realpathSync(target)
      const birth = info.birthtimeNs > 0n ? `${info.birthtimeNs}` : ""
      if (info.ino !== 0n) return birth ? `${info.dev}:${info.ino}:${birth}:${real}` : `${info.dev}:${info.ino}:${real}`
      return birth ? `birth:${birth}:${real}` : undefined
    } catch {
      return undefined
    }
  })
export type Update = ParcelWatcher.Event

export type WatchInput =
  | { readonly path: string; readonly type: "file" }
  | { readonly path: string; readonly type: "entries"; readonly names: readonly string[] }
  | { readonly path: string; readonly type: "directory"; readonly ignore?: readonly string[] }

type Subscription = {
  readonly unsubscribe: () => Promise<void>
  /** Backend name for logging, e.g. "node" or "fs-events". */
  readonly backend?: string
}

type Target = {
  readonly target: string
  readonly ignore: readonly string[]
} & (
  | { readonly type: "entries"; readonly names: readonly string[] }
  | { readonly type: "file" | "directory"; readonly names?: readonly string[] }
)

export interface NativeInterface {
  readonly subscribe: (
    input: Target & {
      readonly publish: (update: Update) => void
      /** Registers cleanup that settles after an interrupted or timed-out native subscribe finishes closing. */
      readonly onPendingCleanup?: (cleanup: Promise<void>) => void
    },
  ) => Effect.Effect<Subscription | undefined>
}

/** Uses fs.watch for immediate entries, and for recursive directories fs.watch on macOS and Linux and Parcel on Windows. */
export class Native extends Context.Service<Native, NativeInterface>()("@rufa-coder/Watcher/Native") {}

export interface Interface {
  /** onReady runs after native acquisition and listener registration, when the stream is consumed. */
  readonly subscribe: (input: WatchInput, onReady?: Effect.Effect<void>) => Effect.Effect<Stream.Stream<Update>>
}

export interface Options {
  readonly enabled?: boolean
}

export class Service extends Context.Service<Service, Interface>()("@rufa-coder/Watcher") {}

interface TestInterface extends Interface {
  /** Delivers one update to every active watch whose target covers `update.path`. */
  readonly emit: (update: Update) => Effect.Effect<void>
  /** Returns every subscribe call observed so far, in order. */
  readonly subscriptions: () => Effect.Effect<readonly WatchInput[]>
}

export class Test extends Context.Service<Test, TestInterface>()("@rufa-coder/Watcher/Test") {}

export const layer = (options?: Options) =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      if (options?.enabled === false) {
        return Service.of({ subscribe: () => Effect.succeed(Stream.empty) })
      }
      const native = yield* Native

      type DirectoryHandle = {
        readonly id: string
        readonly path: string
        readonly seq: number
        readonly identity: string | undefined
        readonly closed: Deferred.Deferred<void>
        retired: boolean
        closing: boolean
        subscription: Subscription | undefined
        closePromise: Promise<void> | undefined
        readonly retire: () => Effect.Effect<void>
      }

      // Tracks directory identities and active/closing handles using only public RcMap APIs, so a
      // replaced or closing directory watch finishes unsubscribing before native.subscribe runs
      // again on the same path (@parcel/watcher deduplicates onto an open handle and goes blind).
      const identities = new Map<
        string,
        { readonly identity: string; readonly token: symbol; readonly handle: DirectoryHandle }
      >()
      const directoriesByPath = new Map<string, Set<DirectoryHandle>>()
      let nextSeq = 0
      const targetId = (key: Target) => JSON.stringify(key)
      const pathKey = (target: string) => (process.platform === "win32" ? target.toLowerCase() : target)

      const addDirectoryHandle = (handle: DirectoryHandle) => {
        let active = directoriesByPath.get(handle.path)
        if (!active) {
          active = new Set()
          directoriesByPath.set(handle.path, active)
        }
        active.add(handle)
      }

      const removeDirectoryHandle = (handle: DirectoryHandle) => {
        const active = directoriesByPath.get(handle.path)
        if (!active) return
        active.delete(handle)
        if (active.size === 0) directoriesByPath.delete(handle.path)
      }

      const completeDirectoryHandle = (handle: DirectoryHandle) => {
        handle.closing = true
        removeDirectoryHandle(handle)
        Deferred.doneUnsafe(handle.closed, Exit.void)
      }

      const attachCleanup = (handle: DirectoryHandle, cleanup: Promise<void>): Promise<void> => {
        handle.closing = true
        if (!handle.closePromise) {
          const done = () => completeDirectoryHandle(handle)
          handle.closePromise = cleanup.then(done, done)
        }
        return handle.closePromise
      }

      const releaseDirectoryHandle = (handle: DirectoryHandle) => {
        handle.closing = true
        if (!handle.closePromise) completeDirectoryHandle(handle)
      }

      const startUnsubscribe = (subscription: Subscription, handle: DirectoryHandle): Promise<void> => {
        handle.closing = true
        if (!handle.closePromise) {
          let pending: Promise<void>
          try {
            pending = Promise.resolve(subscription.unsubscribe())
          } catch {
            pending = Promise.resolve()
          }
          return attachCleanup(handle, pending)
        }
        return handle.closePromise
      }

      const conflictsWith = (current: DirectoryHandle, other: DirectoryHandle) =>
        other.id === current.id ||
        (other.identity !== undefined && current.identity !== undefined && other.identity !== current.identity)

      const blocksHandle = (current: DirectoryHandle, other: DirectoryHandle) =>
        other !== current && (other.retired || other.closing || conflictsWith(current, other))

      const waitAndRegister = Effect.fnUntraced(function* (current: DirectoryHandle) {
        while (!current.retired) {
          const active = directoriesByPath.get(current.path)
          const blockers = active ? Array.from(active).filter((other) => blocksHandle(current, other)) : []
          if (blockers.length === 0) {
            addDirectoryHandle(current)
            return
          }
          for (const blocker of blockers) {
            if (current.retired) return
            if (!blocker.retired && !blocker.closing && conflictsWith(current, blocker)) {
              if (blocker.seq > current.seq) {
                current.retired = true
                return
              }
              yield* blocker.retire()
            }
            if (!current.retired) yield* Deferred.await(blocker.closed)
          }
        }
      })

      const invalidateIfOwned = (key: Target, id: string, token: symbol): Effect.Effect<void> =>
        Effect.suspend(() => {
          const owned = identities.get(id)
          if (owned?.token !== token) return Effect.void
          identities.delete(id)
          owned.handle.retired = true
          return RcMap.invalidate(watchers, key)
        })

      type WatchEntry = {
        readonly pubsub: PubSub.PubSub<Update>
        readonly stale: boolean
        readonly token: symbol
        readonly handle: DirectoryHandle | undefined
      }

      // Keys compare structurally (effect Equal), so equivalent watches share one entry.
      const watchers: RcMap.RcMap<Target, WatchEntry> = yield* RcMap.make({
        lookup: (key: Target) =>
          Effect.gen(function* () {
            const id = targetId(key)
            const token = Symbol()
            const identity = key.type === "directory" ? yield* directoryIdentity(key.target) : undefined
            const pubsub = yield* Effect.acquireRelease(PubSub.unbounded<Update>(), (pubsub) => PubSub.shutdown(pubsub))
            const makeEntry = (stale: boolean, handle: DirectoryHandle | undefined): WatchEntry => ({
              pubsub,
              stale,
              token,
              handle,
            })
            let stopLogged = false
            const logStopped = (): Effect.Effect<void> =>
              Effect.suspend(() => {
                if (stopLogged) return Effect.void
                stopLogged = true
                return Effect.logInfo("watcher stopped", { path: key.target, type: key.type })
              })
            const stopSubscription = (subscription: Subscription, target: DirectoryHandle): Effect.Effect<void> =>
              Effect.promise(() => startUnsubscribe(subscription, target)).pipe(
                Effect.andThen(logStopped()),
                Effect.andThen(Effect.uninterruptible(Effect.sync(() => completeDirectoryHandle(target)))),
                Effect.ensuring(PubSub.shutdown(pubsub)),
              )
            let dirHandle: DirectoryHandle | undefined
            if (key.type === "directory") {
              const current: DirectoryHandle = {
                id,
                path: pathKey(key.target),
                seq: ++nextSeq,
                identity,
                closed: Deferred.makeUnsafe<void>(),
                retired: false,
                closing: false,
                subscription: undefined,
                closePromise: undefined,
                retire: () =>
                  Effect.suspend(() => {
                    current.retired = true
                    return invalidateIfOwned(key, id, token).pipe(
                      Effect.andThen(
                        Effect.suspend(() => {
                          const sub = current.subscription
                          return sub ? stopSubscription(sub, current) : Effect.void
                        }),
                      ),
                      Effect.ensuring(PubSub.shutdown(pubsub)),
                    )
                  }),
              }
              dirHandle = current
              // Record identity before awaiting prior closes or native.subscribe so concurrent
              // callers observe a root replacement while acquisition is in flight.
              if (identity !== undefined) {
                identities.set(id, { identity, token, handle: current })
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    if (identities.get(id)?.token === token) identities.delete(id)
                  }),
                )
              }
              yield* Effect.addFinalizer(() => Effect.sync(() => releaseDirectoryHandle(current)))
              yield* waitAndRegister(current)
              if (current.retired) {
                releaseDirectoryHandle(current)
                yield* PubSub.shutdown(pubsub)
                return makeEntry(true, current)
              }
            }
            const activeHandle = dirHandle
            const subscription = yield* Effect.acquireRelease(
              native.subscribe(
                activeHandle
                  ? {
                      ...key,
                      publish: (update) => PubSub.publishUnsafe(pubsub, update),
                      onPendingCleanup: (cleanup) => attachCleanup(activeHandle, cleanup),
                    }
                  : {
                      ...key,
                      publish: (update) => PubSub.publishUnsafe(pubsub, update),
                    },
              ),
              (subscription) => {
                if (!subscription) {
                  if (activeHandle) releaseDirectoryHandle(activeHandle)
                  return Effect.void
                }
                return activeHandle
                  ? stopSubscription(subscription, activeHandle)
                  : Effect.promise(() => subscription.unsubscribe()).pipe(
                      Effect.ignoreCause,
                      Effect.andThen(logStopped()),
                    )
              },
              // Native subscription may stay pending up to SUBSCRIBE_TIMEOUT_MS;
              // scope shutdown must not wait behind an uninterruptible acquisition.
              { interruptible: true },
            )
            if (activeHandle) activeHandle.subscription = subscription
            if (!subscription) {
              if (identities.get(id)?.token === token) identities.delete(id)
              if (activeHandle) releaseDirectoryHandle(activeHandle)
              // Unsupported backend: end subscriber streams instead of hanging them.
              yield* PubSub.shutdown(pubsub)
              return makeEntry(false, activeHandle)
            }
            const after =
              key.type === "directory" && identity !== undefined ? yield* directoryIdentity(key.target) : undefined
            if (activeHandle && (activeHandle.retired || (identity !== undefined && after !== identity))) {
              // Root changed or this entry was superseded while native.subscribe was pending:
              // finish unsubscribing before returning so the retry never overlaps this handle.
              activeHandle.retired = true
              yield* stopSubscription(subscription, activeHandle)
              return makeEntry(true, activeHandle)
            }
            yield* Effect.logInfo("watcher started", {
              path: key.target,
              type: key.type,
              backend: subscription.backend,
              ignores: key.ignore.length,
            })
            return makeEntry(false, activeHandle)
          }),
      })

      const subscribe = Effect.fnUntraced(function* (input: WatchInput, onReady: Effect.Effect<void> = Effect.void) {
        const target = path.resolve(input.path)
        const ignore = [...new Set(input.type === "directory" ? (input.ignore ?? []) : [])].toSorted()
        const names = [...new Set(input.type === "entries" ? input.names : [])].toSorted()
        const key: Target =
          input.type === "entries"
            ? { type: "entries", target, ignore, names }
            : { type: input.type, target, ignore, names }
        const id = targetId(key)
        yield* Effect.logDebug("watcher subscribe", {
          path: target,
          type: input.type,
          ignores: ignore.length,
        })
        return Stream.unwrap(
          Effect.gen(function* () {
            const parentScope = yield* Scope.Scope
            for (let attempt = 0; attempt < 2; attempt++) {
              if (key.type === "directory") {
                const previous = identities.get(id)
                if (previous !== undefined) {
                  const current = yield* directoryIdentity(target)
                  if (current !== undefined && current !== previous.identity) {
                    yield* previous.handle.retire()
                  }
                }
              }
              const child = yield* Scope.fork(parentScope)
              const entry = yield* RcMap.get(watchers, key).pipe(Scope.provide(child))
              if (entry.stale || entry.handle?.retired) {
                yield* invalidateIfOwned(key, id, entry.token)
                yield* Scope.close(child, Exit.void)
                if (attempt === 0) continue
                return Stream.empty
              }
              const subscription = yield* PubSub.subscribe(entry.pubsub).pipe(Scope.provide(child))
              if (yield* PubSub.isShutdown(entry.pubsub)) {
                yield* Scope.close(child, Exit.void)
                if (entry.handle?.retired && attempt === 0) continue
                return Stream.empty
              }
              yield* onReady
              return Stream.fromSubscription(subscription)
            }
            return Stream.empty
          }),
        )
      })

      return Service.of({ subscribe })
    }),
  )

/** Real subscription lifecycle with in-memory, path-filtered event delivery. */
export const testLayer = Layer.effectContext(
  Effect.gen(function* () {
    const subscriptions: WatchInput[] = []
    const active = new Map<(update: Update) => void, (path: string) => boolean>()
    const native = Native.of({
      subscribe: (input) =>
        Effect.sync(() => {
          subscriptions.push(
            input.type === "file"
              ? { path: input.target, type: "file" }
              : input.type === "entries"
                ? { path: input.target, type: "entries", names: input.names }
                : input.ignore.length > 0
                  ? { path: input.target, type: "directory", ignore: input.ignore }
                  : { path: input.target, type: "directory" },
          )
          // Ignore entries resolve against the target like the parcel wrapper's
          // literal paths. Glob entries resolve to paths nothing lives under, so
          // they are inert here rather than compiled the way parcel compiles them.
          const ignored = input.ignore.map((entry) => path.resolve(input.target, entry))
          active.set(input.publish, (target) => {
            if (input.type === "file") return target === input.target
            if (input.type === "entries")
              return path.dirname(target) === input.target && input.names.includes(path.basename(target))
            return FSUtil.contains(input.target, target) && !ignored.some((entry) => FSUtil.contains(entry, target))
          })
          return {
            unsubscribe: () => {
              active.delete(input.publish)
              return Promise.resolve()
            },
          }
        }),
    })
    const context = yield* Layer.build(layer().pipe(Layer.provide(Layer.succeed(Native, native))))
    const test = Test.of({
      subscribe: Context.get(context, Service).subscribe,
      emit: (update) =>
        Effect.sync(() => {
          const target = path.resolve(update.path)
          active.forEach((matches, publish) => {
            if (matches(target)) publish(update)
          })
        }),
      subscriptions: () => Effect.sync(() => [...subscriptions]),
    })
    return Context.empty().pipe(Context.add(Service, test), Context.add(Test, test))
  }),
)

export const nativeLayer = Layer.effect(
  Native,
  Effect.gen(function* () {
    // Native callbacks log through the layer's context, and their fibers end with it.
    const runFork = yield* FiberSet.makeRuntime()
    return Native.of({
      subscribe: (input) => {
        if (input.type === "file" || input.type === "entries") {
          const directory = input.type === "file" ? path.dirname(input.target) : input.target
          const names = new Set(input.type === "file" ? [path.basename(input.target)] : input.names)
          const entries = entriesRecheck(directory, names, input.publish)
          return Effect.try({
            try: () =>
              watch(directory, { recursive: false }, (_event, file) => {
                // Case-insensitive volumes (the macOS default) report the name on disk, which can differ in case
                // from the watched one. A false match on a case-sensitive volume only costs a spurious update.
                const matches =
                  file && names.has(file)
                    ? [file]
                    : [...names].filter((name) => !file || name.toLowerCase() === file.toLowerCase())
                for (const name of matches) {
                  entries.reported(name)
                  input.publish({ path: path.join(directory, name), type: "update" })
                }
              }),
            catch: (error) => error,
          }).pipe(
            Effect.map((subscription): Subscription => {
              subscription.on("error", (error: unknown) =>
                runFork(Effect.logError("watcher callback failed", { path: directory, error })),
              )
              watchAlso(entries)
              return {
                unsubscribe: async () => {
                  rechecks.delete(entries)
                  subscription.close()
                  streamRebuilt()
                },
                backend: "node",
              }
            }),
            // A missing directory (ENOENT) ends subscriber streams instead of crashing the watch.
            Effect.catch((error) =>
              isRecord(error) && error.code === "ENOENT"
                ? Effect.undefined
                : Effect.logError("failed to watch directory", { path: directory, error }).pipe(Effect.as(undefined)),
            ),
          )
        }
        if (recursiveFsWatch) return subscribeRecursive(input.target, input.ignore, input.publish, runFork)
        return subscribeDirectory(
          watcher(),
          getBackend(),
          input.target,
          input.ignore,
          input.publish,
          runFork,
          input.onPendingCleanup,
        )
      },
    })
  }),
)

const nativeNode = makeGlobalNode({ service: Native, layer: nativeLayer, deps: [] })

export function configured(options?: Options) {
  return makeGlobalNode({ service: Service, layer: layer(options), deps: [nativeNode] })
}

export const node = configured()

/** Skips what Parcel skips: plain entries are paths below the root, the others are globs on the relative path. */
function ignoring(ignore: readonly string[]) {
  const globs = ignore.filter((entry) => /[*?{}[\]()!]/.test(entry)).map((entry) => Glob.matcher(entry))
  const paths = ignore.filter((entry) => !/[*?{}[\]()!]/.test(entry)).map((entry) => path.normalize(entry))
  return (file: string) =>
    paths.some((entry) => file === entry || file.startsWith(entry + path.sep)) || globs.some((match) => match(file))
}

/** A watch that can look at its files itself, to report what no event told it. */
type Recheck = { readonly run: (since: number) => void | Promise<void> }

// Bun has one FSEvents stream for the whole process, and events get lost in three cases: it builds the stream anew
// whenever any fs.watch opens or closes (oven-sh/bun#44385), macOS drops changes when a folder beside a watched one is
// very busy (#44780), and the stream stays silent after fseventsd restarts (#49665). Only the first one is known here,
// so the files are also looked at regularly. That is one lstat per file, and only unreported changes are published.
// On Linux this also covers folders for which the system has no watches left (fs.inotify.max_user_watches).
const REBUILD_MARGIN_MS = 150
const RECHECK_EVERY_MS = 5_000
const RECHECK_LIMIT = 5_000
const rechecks = new Set<Recheck>()
let rebuild: { readonly since: number; readonly timer: ReturnType<typeof setTimeout> } | undefined
let regular: ReturnType<typeof setTimeout> | undefined

function recheckAll(since: number) {
  return Promise.all([...rechecks].map(async (item) => item.run(since))).catch(() => {})
}

function streamRebuilt() {
  if (!recursiveFsWatch) return
  const since = rebuild?.since ?? Date.now() - REBUILD_MARGIN_MS
  clearTimeout(rebuild?.timer)
  rebuild = undefined
  if (rechecks.size === 0) return
  const timer = setTimeout(() => {
    rebuild = undefined
    void recheckAll(since)
  }, REBUILD_MARGIN_MS)
  timer.unref()
  rebuild = { since, timer }
}

function recheckRegularly(since: number) {
  regular = setTimeout(() => {
    regular = undefined
    if (rechecks.size === 0) return
    const next = Date.now() - REBUILD_MARGIN_MS
    void recheckAll(since).then(() => {
      if (!regular) recheckRegularly(next)
    })
  }, RECHECK_EVERY_MS)
  regular.unref()
}

function watchAlso(item: Recheck) {
  if (!recursiveFsWatch) return
  rechecks.add(item)
  streamRebuilt()
  if (!regular) recheckRegularly(Date.now() - REBUILD_MARGIN_MS)
}

/** Compares the watched names with how they were when last reported. */
function entriesRecheck(directory: string, names: ReadonlySet<string>, publish: (update: Update) => void) {
  const look = (name: string) => {
    if (!recursiveFsWatch) return ""
    try {
      const info = lstatSync(path.join(directory, name), { bigint: true })
      return `${info.ino}:${info.ctimeNs}`
    } catch {
      return ""
    }
  }
  const known = new Map([...names].map((name) => [name, look(name)]))
  return {
    reported: (name: string) => void known.set(name, look(name)),
    run: () => {
      for (const [name, before] of known) {
        const now = look(name)
        if (now === before) continue
        known.set(name, now)
        publish({ path: path.join(directory, name), type: "update" })
      }
    },
  }
}

type RecursiveWatch = Recheck & {
  readonly root: string
  readonly ignored: (file: string) => boolean
  readonly publish: (update: Update) => void
  /** When this watch began. The regular look is shared and may go back further, to files this watch never had to report. */
  readonly began: number
  /** When each path was last reported; a change is unreported when it is newer than that. */
  readonly reported: Map<string, number>
  /** Whether the root existed when last seen, so its removal and return are each reported once. */
  present: boolean
}

function rootChanged(item: RecursiveWatch) {
  const present = existsSync(item.root)
  if (present === item.present) return
  item.present = present
  item.publish({ path: item.root, type: present ? "create" : "delete" })
}

/** Publishes unreported changes since then. A removed entry shows as a change of the folder that held it. */
async function recheck(item: RecursiveWatch, from: number) {
  const since = Math.max(from, item.began)
  rootChanged(item)
  const pending = [""]
  for (let seen = 0; pending.length > 0 && seen < RECHECK_LIMIT; seen++) {
    const file = pending.pop()!
    const target = path.join(item.root, file)
    const info = await lstat(target).catch(() => undefined)
    if (!info) continue
    if (!rechecks.has(item)) return
    if (info.ctimeMs >= since && info.ctimeMs > (item.reported.get(target) ?? 0)) {
      item.reported.set(target, Date.now())
      item.publish({ path: target, type: "update" })
    }
    if (!info.isDirectory()) continue
    for (const name of await readdir(target).catch(() => [])) {
      const child = path.join(file, name)
      if (!item.ignored(child)) pending.push(child)
    }
  }
  for (const [target, at] of item.reported) if (at < since) item.reported.delete(target)
}

function subscribeRecursive(
  directory: string,
  ignore: readonly string[],
  publish: (update: Update) => void,
  runFork: (effect: Effect.Effect<void>) => unknown,
): Effect.Effect<Subscription | undefined> {
  return Effect.try({
    try: (): Subscription => {
      // Events carry the canonical path, as Parcel's do.
      const root = realpathSync(directory)
      const item: RecursiveWatch = {
        root,
        ignored: ignoring(ignore),
        publish,
        began: Date.now() - REBUILD_MARGIN_MS,
        reported: new Map(),
        present: true,
        run: (since) => recheck(item, since),
      }
      const failed = (error: unknown) => runFork(Effect.logError("watcher callback failed", { path: directory, error }))
      const recursive = watch(root, { recursive: true }, (_event, file) => {
        // No name means that events were dropped, so anything below the root may have changed.
        if (!file) return publish({ path: root, type: "update" })
        if (item.ignored(file)) return
        const target = path.join(root, file)
        const now = Date.now()
        item.reported.set(target, now).set(path.dirname(target), now)
        publish({ path: target, type: existsSync(target) ? "update" : "delete" })
      })
      recursive.on("error", failed)
      // The recursive watch says nothing when the root itself goes away or comes back.
      const name = path.basename(root).toLowerCase()
      const parent = (() => {
        if (path.dirname(root) === root) return
        try {
          const parent = watch(path.dirname(root), { recursive: false }, (_event, file) => {
            if (!file || file.toLowerCase() === name) rootChanged(item)
          })
          parent.on("error", failed)
          return parent
        } catch (error) {
          // An unreadable parent only costs the event for the root itself.
          failed(error)
        }
      })()
      watchAlso(item)
      return {
        unsubscribe: async () => {
          rechecks.delete(item)
          recursive.close()
          parent?.close()
          streamRebuilt()
        },
        backend: "node",
      }
    },
    catch: (error) => error,
  }).pipe(
    Effect.catch((error) =>
      isRecord(error) && error.code === "ENOENT"
        ? Effect.undefined
        : Effect.logError("failed to watch directory", { path: directory, error }).pipe(Effect.as(undefined)),
    ),
  )
}

function subscribeDirectory(
  native: typeof ParcelWatcher | undefined,
  backend: ParcelWatcher.BackendType | undefined,
  directory: string,
  ignore: readonly string[],
  publish: (update: Update) => void,
  runFork: (effect: Effect.Effect<void>) => unknown,
  onPendingCleanup?: (cleanup: Promise<void>) => void,
): Effect.Effect<Subscription | undefined> {
  if (!native || !backend) {
    return Effect.logError("watcher backend not supported", { directory, platform: process.platform }).pipe(
      Effect.as(undefined),
    )
  }
  const callback: ParcelWatcher.SubscribeCallback = (error, updates) => {
    if (error) runFork(Effect.logError("watcher callback failed", { error }))
    for (const update of updates) publish(update)
  }
  return Effect.uninterruptibleMask((restore) =>
    Effect.suspend(() => {
      // Copy `ignore`: it aliases the RcMap key, whose structural hash is cached,
      // so the array handed to native code must never be the mutable original.
      const pending = native.subscribe(directory, callback, { ignore: [...ignore], backend })
      return restore(Effect.promise(() => pending)).pipe(
        Effect.map((subscription) => ({ unsubscribe: () => subscription.unsubscribe(), backend })),
        // Interruption (including the timeout below) abandons the pending native
        // subscription; close it once it resolves and hold the path barrier until cleanup settles.
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            const cleanup: Promise<void> = pending.then((subscription) => subscription.unsubscribe()).catch(() => {})
            onPendingCleanup?.(cleanup)
          }),
        ),
      )
    }),
  ).pipe(
    Effect.timeout(SUBSCRIBE_TIMEOUT_MS),
    Effect.catchCause((cause) =>
      Effect.logError("failed to subscribe", {
        directory,
        cause: Cause.pretty(cause),
      }).pipe(Effect.as(undefined)),
    ),
  )
}
