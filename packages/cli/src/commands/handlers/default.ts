import { LayerNode } from "@rufa-coder/util/effect/layer-node"
import { Global } from "@rufa-coder/util/global"
import { RufaProjectQuestion } from "../../rufa/project-question"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"
import { Config } from "../../config"
import { Context, Effect, FileSystem, Option, Queue } from "effect"
import { CliError } from "effect/cli"
import { ServerConnection } from "../../services/server-connection"
import { ServiceConfig } from "../../services/service-config"
import { UpdatePreflight } from "../../services/update-preflight"
import { Npm } from "@rufa-coder/util/npm"
import { RUFA_CODER_ARTIFACT, RUFA_CODER_CHANNEL, RUFA_CODER_VERSION } from "../../version"
import { Env } from "../../env"
import { Service } from "@rufa-coder/client/effect/service"
import { RufaCoder } from "@rufa-coder/client/promise"
import { findSession } from "../../session-target"
import { errorMessage } from "../../util/error"

export default Runtime.handler(Commands, (input) =>
  Effect.gen(function* () {
    const requestedDirectory = Option.getOrUndefined(input.directory)
    const requestedServer = Option.getOrUndefined(input.server)
    if (requestedDirectory !== undefined) {
      const isDirectory = yield* FileSystem.FileSystem.pipe(
        Effect.flatMap((fileSystem) => fileSystem.stat(requestedDirectory)),
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      )
      // `rufa login` reads as a mistyped command more often than a directory, so answer with help, not ENOENT.
      if (!isDirectory)
        return yield* new CliError.ShowHelp({
          commandPath: [Commands.name],
          errors: [new CliError.ValidationError({ message: `No directory or command named "${requestedDirectory}"` })],
        })
      process.chdir(requestedDirectory)
    }
    // A server on another computer reads its own projects.
    if (requestedServer === undefined) yield* RufaProjectQuestion.beforeSession({ ask: true })
    const preflight = UpdatePreflight.make()
    yield* Effect.addFinalizer(() => Effect.promise(() => preflight.close()))
    const serviceStarts = yield* Queue.unbounded<{
      readonly reason: "missing" | "version-mismatch"
      readonly previousVersion?: string
    }>()
    yield* Queue.take(serviceStarts).pipe(
      Effect.flatMap((event) => Effect.logInfo("background service starting", event)),
      Effect.forever,
      Effect.forkScoped,
    )
    const server = yield* ServerConnection.resolve({
      server: requestedServer,
      standalone: input.standalone,
      mismatch: "replace",
      onStart: (reason, previousVersion) => {
        Queue.offerUnsafe(serviceStarts, { reason, previousVersion })
        if (reason === "version-mismatch" && preflight.begin(previousVersion)) return
        process.stderr.write(
          reason === "version-mismatch"
            ? "Restarting background server (version mismatch)...\n"
            : "Starting background server...\n",
        )
      },
    }).pipe(
      Effect.tapError(() =>
        Effect.promise(() => preflight.fail("Rufa Coder update could not start the new background service")),
      ),
    )
    const session = Option.getOrUndefined(input.session)
    // A missing --session ID becomes the ID of the session the first prompt creates.
    const sessionExists =
      session !== undefined &&
      (yield* Effect.tryPromise({
        try: () =>
          findSession(
            RufaCoder.make({ baseUrl: server.endpoint.url, headers: Service.headers(server.endpoint) }),
            session,
          ),
        catch: (cause) => new Error(errorMessage(cause)),
      })) !== undefined
    preflight.loading()
    const config = yield* Config.Service
    const npm = yield* Npm.Service
    const fileSystem = yield* FileSystem.FileSystem
    const runServicePromise = Effect.runPromiseWith(Context.make(FileSystem.FileSystem, fileSystem))
    const context = yield* Effect.context<FileSystem.FileSystem>()
    const runFork = Effect.runForkWith(context)
    const runPromise = Effect.runPromiseWith(context)
    const service = server.service
    const channel = process.env.RUFA_CODER_TUI_CHANNEL ?? RUFA_CODER_CHANNEL
    const { run } = yield* Effect.promise(() => import("@rufa-coder/tui"))
    yield* run({
      app: {
        name: process.env.RUFA_CODER_CLIENT ?? RUFA_CODER_ARTIFACT,
        version: RUFA_CODER_VERSION,
        channel,
      },
      server: {
        endpoint: server.endpoint,
        storageKey:
          requestedServer === undefined ? undefined : yield* ServiceConfig.storageKey(requestedServer, channel),
        // Managed and standalone servers run here; an explicit --server may be on another machine.
        local: requestedServer === undefined,
        service: service
          ? {
              reconnect: (signal) => runServicePromise(service.reconnect(), { signal }),
              restart: () => runServicePromise(service.restart()),
            }
          : undefined,
      },
      args: {
        continue: input.continue,
        sessionID: sessionExists ? session : undefined,
        newSessionID: sessionExists ? undefined : session,
        prompt: Option.getOrUndefined(input.prompt),
        auto: input.auto || input.yolo || input.dangerouslySkipPermissions,
      },
      config: {
        path: config.path,
        get: () => runPromise(config.get()),
        update: (update) => runPromise(config.update(update)),
      },
      packages: {
        prepare: (spec, install = true) => runPromise(install ? npm.add(spec) : npm.resolve(spec)),
      },
      environment: requestedServer === undefined ? Env.session() : undefined,
      terminalHandoff: () => preflight.finish(),
      log: (level, message, tags) => {
        const effect =
          level === "debug"
            ? Effect.logDebug(message, tags)
            : level === "warn"
              ? Effect.logWarning(message, tags)
              : level === "error"
                ? Effect.logError(message, tags)
                : Effect.logInfo(message, tags)
        runFork(effect)
      },
    }).pipe(Effect.provide(LayerNode.compile(Global.node)))
  }),
)
