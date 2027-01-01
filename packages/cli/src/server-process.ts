export * as ServerProcess from "./server-process"

import { NodeServices } from "@effect/platform-node"
import { Service } from "@rufa-coder/client/effect/service"
import { LayerNode } from "@rufa-coder/util/effect/layer-node"
import { Global } from "@rufa-coder/util/global"
import { RUFA_CODER_ARTIFACT, RUFA_CODER_CHANNEL, RUFA_CODER_VERSION } from "./version"
import { AppProcess } from "@rufa-coder/util/process"
import { randomBytes, randomUUID } from "node:crypto"
import { Effect, FileSystem, Option, Redacted, Schema } from "effect"
import { PersistentPty } from "@rufa-coder/schema/persistent-pty"
import { HttpServer } from "effect/http"
import { Env } from "./env"
import { PortOwner } from "./services/port-owner"
import { ServiceConfig } from "./services/service-config"
import { RetainedImage } from "./services/retained-image"
import { ServiceRegistration } from "./services/service-registration"
import { RufaService } from "./rufa/service"
import { databasePath } from "./database-path"
import { ProjectTrust } from "@rufa-coder/util/project-trust"

export type Mode = "default" | "service" | "stdio"

export type Options = {
  readonly mode: Mode
  readonly hostname?: string
  readonly port?: number
  readonly cors?: readonly string[]
}

// The process effect lives until server shutdown; tracing it would parent every request to one process-lifetime trace.
export const run = Effect.fnUntraced(function* (options: Options) {
  return yield* processEffect(options).pipe(
    Effect.provide(
      LayerNode.compile(LayerNode.group([Global.node, AppProcess.node]), {
        replacements: [
          Global.node.replace(
            Global.layerWith(process.env.RUFA_CODER_CONFIG_DIR ? { config: process.env.RUFA_CODER_CONFIG_DIR } : {}),
          ),
        ],
      }),
    ),
    Effect.provide(NodeServices.layer),
  )
})

const processEffect = Effect.fnUntraced(function* (options: Options) {
  const inherited = process.env.RUFA_CODER_PTY_HANDOFF
  delete process.env.RUFA_CODER_PTY_HANDOFF
  const handoff =
    inherited === undefined
      ? undefined
      : yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PersistentPty.Handoff))(inherited).pipe(
          Effect.catch(() =>
            Effect.logWarning("Ignoring invalid PTY restart handoff; persistent terminals will start fresh").pipe(
              Effect.as(undefined),
            ),
          ),
        )
  const global = yield* Global.Service
  // A sandbox may deny $HOME; the service then keeps the cwd it was launched from.
  if (options.mode === "service")
    yield* Effect.try(() => process.chdir(global.home)).pipe(
      Effect.catch((cause) => Effect.logWarning("failed to change service directory to home", { cause })),
    )
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const foreground = options.mode === "default"
      const registrationFile = options.mode === "service" ? yield* ServiceConfig.registrationFile() : undefined
      const config = options.mode === "service" ? yield* ServiceConfig.read() : {}
      const hostname = options.hostname ?? config.hostname ?? "127.0.0.1"
      const port =
        options.port ??
        config.port ??
        (options.mode === "service" ? ServiceConfig.defaultPort(global.state) : undefined)
      const findIncumbent =
        registrationFile !== undefined && port !== undefined
          ? Service.incumbent({ file: registrationFile, url: serviceURL(hostname, port) })
          : undefined
      if (findIncumbent !== undefined && (yield* findIncumbent) !== undefined) return
      // Older Desktop builds launch the service without its saved environment. This covers variables read at runtime;
      // startup-only ones such as NODE_EXTRA_CA_CERTS must already be in the spawn environment.
      Object.assign(process.env, ServiceConfig.processEnv(config.env))
      // Keep a package-manager or curl install replaceable while the service runs; Desktop updates its own copy.
      if (options.mode === "service" && process.platform === "win32" && RetainedImage.installed(global.home))
        yield* RetainedImage.retain(global.cache, "service")
      const { start } = yield* Effect.promise(() => import("@rufa-coder/server/process"))
      const environmentPassword = yield* Env.password
      // Keep the lease credential out of the environment inherited by tools.
      if (options.mode === "stdio") {
        delete process.env.RUFA_CODER_PASSWORD
        delete process.env.RUFA_CODER_SERVER_PASSWORD
      }
      const password =
        options.mode === "service"
          ? config.password || randomBytes(32).toString("base64url")
          : environmentPassword
            ? Redacted.value(environmentPassword)
            : randomBytes(32).toString("base64url")
      if (!password) return yield* Effect.fail(new Error("Missing server password"))
      const instanceID = randomUUID()
      const launch = start(
        {
          app: {
            name: process.env.RUFA_CODER_CLIENT ?? RUFA_CODER_ARTIFACT,
            version: RUFA_CODER_VERSION,
            channel: RUFA_CODER_CHANNEL,
          },
          hostname,
          port,
          cors: options.cors ?? config.cors,
          password,
          pty: { handoff },
          simulation: truthy(process.env.RUFA_CODER_SIMULATE),
          database: {
            path: databasePath(global.data),
          },
          models: {
            url: process.env.RUFA_CODER_MODELS_URL,
            file: process.env.RUFA_CODER_MODELS_PATH,
            fetch: !truthy(process.env.RUFA_CODER_DISABLE_MODELS_FETCH),
          },
          config: {
            directory: process.env.RUFA_CODER_CONFIG_DIR,
            project: !truthy(
              process.env.RUFA_CODER_CONFIG_PROJECT_DISABLE ?? process.env.RUFA_CODER_DISABLE_PROJECT_CONFIG,
            ),
            // Config reads .claude only for skills; CLAUDE.md is gated under instructions.
            claude: !(
              truthy(process.env.RUFA_CODER_DISABLE_CLAUDE_CODE) ||
              truthy(process.env.RUFA_CODER_DISABLE_CLAUDE_CODE_SKILLS)
            ),
            file: process.env.RUFA_CODER_CONFIG,
            content: process.env.RUFA_CODER_CONFIG_CONTENT,
            trust: ProjectTrust.file(global.data),
            trustAll: ProjectTrust.allowsAll(),
          },
          instructions: {
            claude: !(
              truthy(process.env.RUFA_CODER_DISABLE_CLAUDE_CODE) ||
              truthy(process.env.RUFA_CODER_DISABLE_CLAUDE_CODE_PROMPT)
            ),
          },
          windows: {
            gitbash: process.env.RUFA_CODER_GIT_BASH_PATH,
          },
          fs: {
            filewatcher: !truthy(
              process.env.RUFA_CODER_FILEWATCHER_DISABLE ??
                process.env.RUFA_CODER_DISABLE_FILEWATCHER ??
                process.env.RUFA_CODER_EXPERIMENTAL_DISABLE_FILEWATCHER,
            ),
            fff:
              process.env.RUFA_CODER_DISABLE_FFF === undefined
                ? process.platform !== "win32"
                : !truthy(process.env.RUFA_CODER_DISABLE_FFF),
          },
        },
        registrationFile === undefined
          ? undefined
          : {
              onListen: (address, shutdown) =>
                Effect.gen(function* () {
                  if (!config.password) yield* ServiceConfig.password(password)
                  const registrationInterval = process.env.RUFA_CODER_TEST_HOME
                    ? Number(process.env.RUFA_CODER_SERVICE_REGISTRATION_INTERVAL_MS)
                    : Number.NaN
                  yield* RufaService.record(registrationFile)
                  const unregister = yield* ServiceRegistration.register({
                    address,
                    password,
                    id: instanceID,
                    file: registrationFile,
                    shutdown,
                    checkInterval:
                      Number.isFinite(registrationInterval) && registrationInterval > 0
                        ? registrationInterval
                        : undefined,
                  })
                  const files = yield* FileSystem.FileSystem
                  return RufaService.forget(registrationFile).pipe(
                    Effect.provideService(FileSystem.FileSystem, files),
                    Effect.andThen(unregister),
                  )
                }),
            },
      )
      const server = yield* launch.pipe(
        Effect.catch((error) => {
          if (findIncumbent === undefined || !addressInUse(error)) return Effect.fail(error)
          return Effect.gen(function* () {
            const bindTimeout = process.env.RUFA_CODER_TEST_HOME
              ? Number(process.env.RUFA_CODER_SERVICE_BIND_TIMEOUT_MS)
              : Number.NaN
            const deadline = Date.now() + (Number.isFinite(bindTimeout) && bindTimeout > 0 ? bindTimeout : 15_000)
            while (Date.now() < deadline) {
              const found = yield* findIncumbent.pipe(Effect.timeoutOption(deadline - Date.now()))
              if (Option.isSome(found) && found.value !== undefined) return
              yield* Effect.sleep("100 millis")
              if (Date.now() >= deadline) break
              // Failed binds close their scope; a successful bind may take longer than this window to boot.
              const server = yield* launch.pipe(Effect.catchIf(addressInUse, () => Effect.void))
              if (server !== undefined) return server
            }
            // The lookup alone takes half a second on a Mac, and several times that on a busy one.
            const owner = port === undefined ? undefined : yield* PortOwner.describe(port, hostname, "5 seconds")
            const range =
              port === undefined || owner !== undefined ? undefined : yield* PortOwner.reserved(port, hostname)
            return yield* Effect.fail(
              new Error(
                range === undefined
                  ? `Managed service port ${port} on ${hostname} is already in use by ${owner ?? "another process"}. ` +
                    PortOwner.remedy(owner)
                  : `Managed service port ${port} on ${hostname} is in a range Windows reserves (${range}). ` +
                    "Configure another port with `rufa service set port <port>` and start the service again.",
                { cause: error },
              ),
            )
          })
        }),
      )
      if (server === undefined) return
      const url = HttpServer.formatAddress(server.address)
      console.log(options.mode === "stdio" ? JSON.stringify({ url }) : `server listening on ${url}`)
      if (foreground && !environmentPassword) console.log(`server password ${password}`)
      return yield* options.mode === "service"
        ? server.shutdown
        : options.mode === "stdio"
          ? waitForStdinClose()
          : Effect.never
    }).pipe(Effect.annotateLogs({ role: "server" })),
  )
})

function serviceURL(hostname: string, port: number) {
  return `http://${hostname.includes(":") ? `[${hostname}]` : hostname}:${port}`
}

function truthy(value?: string) {
  return value === "1" || value?.toLowerCase() === "true"
}

function addressInUse(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  if ("code" in error && error.code === "EADDRINUSE") return true
  return "cause" in error && addressInUse(error.cause)
}

function waitForStdinClose() {
  return Effect.callback<void>((resume) => {
    const close = () => resume(Effect.void)
    process.stdin.once("end", close)
    process.stdin.once("close", close)
    process.stdin.resume()
    if (process.stdin.readableEnded || process.stdin.destroyed) close()
    return Effect.sync(() => {
      process.stdin.off("end", close)
      process.stdin.off("close", close)
      process.stdin.pause()
    })
  })
}
