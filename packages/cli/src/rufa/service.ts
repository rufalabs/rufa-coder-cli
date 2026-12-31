import { Service, type EnsureOptions } from "@rufa-coder/client/effect/service"
import { RufaCoder } from "@rufa-coder/client/promise"
import { Hash } from "@rufa-coder/util/hash"
import { Rufa } from "@rufa-coder/util/rufa"
import { Effect, FileSystem, Option, Schema } from "effect"
import path from "node:path"

/**
 * The background service keeps the environment of the command that started it, so a later `RUFA_API_BASE_URL` would be
 * ignored without a word. The service records a hash of the settings it runs with. A client that sets others restarts it,
 * and a one-off command such as `run` leaves it alone and uses a private server.
 */
const Info = Schema.Struct({ pid: Schema.Int, settings: Schema.String })
const encode = Schema.encodeEffect(Schema.fromJsonString(Info))
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Info))

const names = Object.values(Rufa.variables)
const file = (registration: string) => path.join(path.dirname(registration), `rufa-${path.basename(registration)}`)

/** A hash, because the settings include the API key. */
export function settings(environment: Readonly<Record<string, string | undefined>>) {
  return Hash.sha256(JSON.stringify(names.map((name) => environment[name]?.trim() || null)))
}

/** Called by the service itself, once it listens. */
export const record = Effect.fn("cli.rufa.service.record")(
  function* (registration: string) {
    const fs = yield* FileSystem.FileSystem
    const text = yield* encode({ pid: process.pid, settings: settings(process.env) })
    yield* fs.writeFileString(file(registration), text, { mode: 0o600 })
  },
  (effect) => Effect.ignore(effect),
)

/** Called by the service itself, when it stops. A service that has taken over keeps its own record. */
export const forget = Effect.fn("cli.rufa.service.forget")(
  function* (registration: string) {
    const fs = yield* FileSystem.FileSystem
    const recorded = yield* fs.readFileString(file(registration)).pipe(Effect.flatMap(decode))
    if (recorded.pid === process.pid) yield* fs.remove(file(registration))
  },
  (effect) => Effect.ignore(effect),
)

/** The running service, when it uses other `RUFA_*` settings than this command does. */
export const mismatched = Effect.fn("cli.rufa.service.mismatched")(function* (options: EnsureOptions) {
  if (options.file === undefined) return
  // Variables saved with `rufa service set env` replace this command's inside the service.
  const environment = { ...process.env, ...options.env }
  if (!names.some((name) => environment[name]?.trim())) return
  const fs = yield* FileSystem.FileSystem
  const recorded = yield* fs.readFileString(file(options.file)).pipe(Effect.flatMap(decode), Effect.option)
  if (Option.isNone(recorded) || recorded.value.settings === settings(environment)) return
  const running = yield* fs
    .readFileString(options.file)
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Service.Info))), Effect.option)
  if (Option.isNone(running) || running.value.pid !== recorded.value.pid) return
  return yield* Service.discover({ file: options.file })
})

/** Stops a mismatched service, so that the caller starts it again with its own settings. Never cuts off a session. */
export const refresh = Effect.fn("cli.rufa.service.refresh")(function* (options: EnsureOptions) {
  const endpoint = yield* mismatched(options)
  if (!endpoint) return
  const client = RufaCoder.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) })
  const active = yield* Effect.tryPromise(() => client.session.active({ signal: AbortSignal.timeout(5_000) })).pipe(
    Effect.map((sessions) => Object.keys(sessions).length),
    Effect.orElseSucceed(() => 1),
  )
  if (active > 0) {
    process.stderr.write(
      "Warning: the background service is working with other RUFA_* settings. " +
        "Run `rufa service restart` when it is idle to use the current ones.\n",
    )
    return
  }
  process.stderr.write("Restarting the background service (RUFA_* settings changed)...\n")
  yield* Service.stop({ file: options.file, pty: "handoff" })
})

export * as RufaService from "./service"
