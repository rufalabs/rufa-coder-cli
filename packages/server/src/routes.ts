import { Database } from "@rufa-coder/core/database/database"
import { V1Migration } from "@rufa-coder/core/database/v1-migration"
import { App } from "@rufa-coder/core/app"
import { CodeModeApi } from "@rufa-coder/core/codemode/api"
import { InternalRequest } from "./internal-request"
import { ServerHandoff } from "@rufa-coder/core/codemode/handoff-signal"
import { CodeModeSnapshotFile } from "@rufa-coder/core/codemode/snapshot-file"
import { LayerNode } from "@rufa-coder/util/effect/layer-node"
import { Node } from "@rufa-coder/util/effect/app-node"
import { fetchLayer, httpClient, httpFetch } from "@rufa-coder/util/effect/app-node-platform"
import { AppNodeBuilder } from "@rufa-coder/core/effect/app-node-builder"
import { Bus } from "@rufa-coder/core/bus"
import { EventLogger } from "@rufa-coder/core/event-logger"
import { FileSystemSearch } from "@rufa-coder/core/filesystem/search"
import { AccountUsage } from "@rufa-coder/core/account-usage"
import { Credential } from "@rufa-coder/core/credential"
import { Config } from "@rufa-coder/core/config"
import { PermissionSaved } from "@rufa-coder/core/permission/saved"
import { BrowserTunnelGateway } from "@rufa-coder/core/experimental/browser-tunnel"
import { PtyTicket } from "@rufa-coder/core/pty/ticket"
import { PersistentPty } from "@rufa-coder/core/persistent-pty"
import { Project } from "@rufa-coder/core/project"
import { BlobStore } from "@rufa-coder/core/blob-store"
import { VideoGeneration } from "@rufa-coder/core/video-generation"
import { Worktree } from "@rufa-coder/core/worktree"
import { Session } from "@rufa-coder/core/session"
import { Instance } from "@rufa-coder/core/instance/service"
import { SessionAsset } from "@rufa-coder/core/session/asset"
import { SessionConfirmation } from "@rufa-coder/core/session/confirmation"
import { SessionTransfer } from "@rufa-coder/core/session/transfer"
import { InstructionEntry } from "@rufa-coder/core/session/instruction-entry"
import { ShellSelect } from "@rufa-coder/core/shell/select"
import { Shell } from "@rufa-coder/core/shell"
import { Job } from "@rufa-coder/core/job"
import { KV } from "@rufa-coder/core/kv"
import { Mcp } from "@rufa-coder/core/mcp/index"
import { Global } from "@rufa-coder/util/global"
import { FSUtil } from "@rufa-coder/util/fs-util"
import { InstructionDiscovery } from "@rufa-coder/core/instruction-discovery"
import { LocationServiceMap } from "@rufa-coder/core/location-service-map"
import { LocationActivity } from "@rufa-coder/core/location-activity"
import { Identity } from "@rufa-coder/core/machine/identity"
import { Machines } from "@rufa-coder/core/machine/machines"
import { SessionSearchBuild } from "@rufa-coder/core/session/search-build"
import { ModelsDev } from "@rufa-coder/core/models-dev"
import { SessionRestart } from "@rufa-coder/core/session/execution/restart"
import { Automation } from "@rufa-coder/core/automation"
import { PluginUpdate } from "@rufa-coder/core/plugin/update"
import { SdkPlugins } from "@rufa-coder/core/plugin/sdk"
import { WellKnown } from "@rufa-coder/core/wellknown"
import { PushList } from "@rufa-coder/core/push/list"
import { PushSender } from "@rufa-coder/core/push/sender"
import { PushWatcher } from "@rufa-coder/core/push/watcher"
import { Workspace } from "@rufa-coder/core/workspace"
import { Environments } from "@rufa-coder/core/environments"
import { WorkspaceConnector } from "@rufa-coder/core/environment/workspace-connector"
import { Watcher } from "@rufa-coder/core/filesystem/watcher"
import { FileWatch } from "@rufa-coder/core/filesystem/file-watch"
import { HttpEffect, HttpRouter, HttpServerRequest, HttpServerResponse, UrlParams } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { Context, Effect, Layer, Option } from "effect"
import { Base64 } from "effect/encoding"
import { Api } from "./api"
import { ServerAuth } from "./auth"
import { SpaceStore } from "./space-store"
import { CorsConfig } from "./cors"
import { handlers } from "./handlers"
import { MachinesFlag } from "./handlers/machine"
import { authorizationLayer } from "./middleware/authorization"
import { schemaErrorLayer } from "./middleware/schema-error"
import { defectResponseLayer } from "./middleware/defect-response"
import { ServerPairing } from "./pairing"
import { RemoteAccess } from "./remote-access"
import { layer } from "./location"
import { formLocationLayer } from "./middleware/form-location"
import { sessionLocationLayer } from "./middleware/session-location"
import { ServerInfo } from "./server-info"
import { REDACTED_URL_PARAMS } from "./request-tracing"
import type { EmbeddedRoutesOptions, ServerOptions } from "./options"

const applicationServiceNodes = [
  App.node,
  CodeModeApi.node,
  ServerHandoff.node,
  // Read by the persistent PTY handoff, which saves running Code Mode scripts before the server stops.
  CodeModeSnapshotFile.node,
  Global.node,
  FSUtil.node,
  Database.node,
  KV.node,
  Bus.node,
  // Before the jobs and sessions, so they are released after them: a shutdown's interrupted shell calls and jobs
  // still reach the daemon to stop their commands, and a command being created never falls back to spawning.
  PersistentPty.node,
  // Daemon-run shell commands belong to the server, so a Location closing never takes them down.
  Shell.daemonNode,
  EventLogger.node,
  httpClient,
  Job.node,
  Project.node,
  Project.sweepNode,
  Worktree.node,
  Session.node,
  Instance.node,
  SessionConfirmation.node,
  SessionTransfer.node,
  SessionAsset.node,
  InstructionEntry.node,
  SdkPlugins.node,
  PluginUpdate.node,
  PermissionSaved.node,
  PtyTicket.node,
  BrowserTunnelGateway.node,
  Credential.node,
  AccountUsage.node,
  WellKnown.node,
  ServerPairing.node,
  SpaceStore.node,
  LocationServiceMap.node,
  LocationActivity.node,
  SessionRestart.node,
  Automation.node,
  // Read by the blob route.
  BlobStore.node,
  // Started with the server, so its leader election and polling resume jobs even before anyone calls the video API.
  VideoGeneration.node,
  SessionSearchBuild.node,
  Workspace.node,
  // Where the machine file routes find a workspace's files.
  Environments.node,
  // The machine list: where a carrier hands over the workers dialing in from other computers.
  Machines.node,
  MachinesFlag.node,
  // The home's key, which the link's handshake signs with.
  Identity.node,
  FileWatch.node,
  PushList.node,
  PushSender.node,
  PushWatcher.node,
] as const
const applicationServices = LayerNode.group(applicationServiceNodes)

export function createRoutes(
  options: ServerOptions = {},
  serviceURLs: () => ReadonlyArray<string> = () => [],
  overrides: LayerNode.Replacements = [],
) {
  return makeRoutes(options.password ? Option.some(options.password) : Option.none(), options, serviceURLs, overrides)
}

type InstanceNode = LayerNode.Provider<Instance.Service, never, typeof Node.tags.values.global>

/**
 * The routes without a listener: no Basic auth, so the embedder owns access control. A per-Session `Instance`
 * provider goes in `overrides` as `Instance.node.replace(...)`.
 */
export function createEmbeddedRoutes(
  options: EmbeddedRoutesOptions = {},
  overrides: LayerNode.Replacements = [],
  /** @deprecated Pass `Instance.node.replace(instances)` first in `overrides`. Removed in the next minor. */
  instances?: InstanceNode,
) {
  return makeRoutes(
    Option.none(),
    options,
    () => [],
    instances ? [Instance.node.replace(instances), ...overrides] : overrides,
  )
}

function makeRoutes(
  password: Option.Option<string>,
  options: EmbeddedRoutesOptions,
  serviceURLs: () => ReadonlyArray<string>,
  // Runtime-profile replacements (e.g. workerd) applied after the standard set, so later entries win.
  overrides: LayerNode.Replacements,
) {
  const auth = ServerAuth.Config.configLayer({ password })
  // Code Mode `rufa-coder://` fetches go straight to this router, set once the router below is built. They carry the
  // server's own credential, added here after the script handed the request over, so the script never sees it.
  const credential = Option.map(password, (value) => `Basic ${Base64.encode(`rufa-coder:${value}`)}`)
  let internal: ((request: Request) => Promise<Response>) | undefined
  const standard: LayerNode.Replacements = [
    CodeModeApi.node.replace(
      Layer.succeed(
        CodeModeApi.Service,
        CodeModeApi.Service.of({
          fetch: (request) =>
            Effect.suspend(() => {
              const handle = internal
              if (!handle) return Effect.fail(new Error("The Rufa Coder API is not ready yet."))
              if (Option.isSome(credential)) request.headers.set("authorization", credential.value)
              return Effect.tryPromise({
                try: (signal) => {
                  const combined = AbortSignal.any([request.signal, signal])
                  if (combined.aborted)
                    return Promise.reject(
                      combined.reason instanceof Error
                        ? combined.reason
                        : new DOMException("The operation was aborted.", "AbortError"),
                    )
                  return handle(new Request(request, { signal: combined }))
                },
                catch: (error) => (error instanceof Error ? error : new Error(String(error))),
              })
            }),
        }),
      ),
    ),
    Database.node.replace(Database.configured(options.database)),
    WorkspaceConnector.node.replace(Workspace.connectorNode),
    PersistentPty.node.replace(PersistentPty.configured(options.pty)),
    Bus.node.replace(Bus.configured({ persist: options.events?.persist })),
    App.node.replace(App.configured(options.app)),
    ModelsDev.node.replace(ModelsDev.configured(options.models)),
    httpFetch.replace(fetchLayer(options.fetch)),
    Watcher.node.replace(Watcher.configured({ enabled: options.fs?.filewatcher })),
    FileWatch.node.replace(FileWatch.configured({ enabled: options.fs?.filewatcher })),
    FileSystemSearch.node.replace(FileSystemSearch.configured({ fff: options.fs?.fff })),
    Global.node.replace(Global.layerWith(options.config?.directory ? { config: options.config.directory } : {})),
    Config.node.replace(
      Config.configured({
        project: options.config?.project,
        claude: options.config?.claude,
        file: options.config?.file,
        content: options.config?.content,
        trust: options.config?.trust,
      }),
    ),
    InstructionDiscovery.node.replace(
      InstructionDiscovery.configured({
        project: options.config?.project,
        claude: options.instructions?.claude,
      }),
    ),
    ShellSelect.node.replace(ShellSelect.configured({ gitbash: options.windows?.gitbash })),
    Mcp.node.replace(
      Mcp.configured({
        clientInfo: {
          name: "rufa-coder",
          version: options.app?.version ?? "unknown",
        },
      }),
    ),
  ]
  const build = (overrides: LayerNode.Replacements) =>
    AppNodeBuilder.build(applicationServices, [...standard, ...overrides])
  const serviceLayer = options.simulation
    ? Layer.unwrap(
        Effect.gen(function* () {
          const { simulationReplacements } = yield* Effect.promise(() => import("@rufa-coder/simulation/backend"))
          const simulation = yield* simulationReplacements({ version: App.make(options.app).version })
          return build([...overrides, ...simulation])
        }),
      )
    : build(overrides)
  return serviceLayer.pipe(
    Layer.flatMap((context) => {
      const services = Layer.succeedContext(context)
      const requestServices = Layer.merge(
        Layer.succeedContext(
          Context.pick(
            Database.Service,
            Credential.Service,
            PermissionSaved.Service,
            PluginUpdate.Service,
            Project.Service,
            WellKnown.Service,
          )(context),
        ),
        ServerInfo.layer(serviceURLs, Context.get(context, Global.Service).tmp, options.app),
      )
      const api = HttpApiBuilder.layer(Api, { openapiPath: "/openapi.json" }).pipe(
        Layer.provide(handlers.pipe(Layer.provide(services), Layer.provide(Layer.succeed(CorsConfig, options)))),
        Layer.provide(formLocationLayer),
        Layer.provide(sessionLocationLayer),
        Layer.provide(layer),
        Layer.provide(authorizationLayer),
        Layer.provide(schemaErrorLayer),
        Layer.provide(auth),
        Layer.provide(internalAllowlist.layer),
        HttpRouter.provideRequest(requestServices),
        Layer.merge(defectResponseLayer),
        Layer.merge(RemoteAccess.layer.pipe(Layer.provide(auth))),
        Layer.provideMerge(services),
        // MCP server names are path parameters, and clients name servers longer than find-my-way's default 100 characters.
        Layer.provideMerge(
          HttpRouter.layer.pipe(Layer.provide(Layer.succeed(HttpRouter.RouterConfig)({ maxParamLength: 512 }))),
        ),
        // In the built context, so handlers served from it (workerd, embedders) redact credentials in logged URLs.
        Layer.provideMerge(Layer.succeed(UrlParams.CurrentRedactedNames, REDACTED_URL_PARAMS)),
        Layer.tap((context) =>
          Effect.sync(() => {
            internal = Context.get(context, HttpRouter.HttpRouter)
              .asHttpEffect()
              .pipe(HttpEffect.toWebHandlerWith(Context.add(context, InternalRequest, true)))
          }),
        ),
      )
      return Layer.merge(api, V1Migration.layer.pipe(Layer.provide(services)))
    }),
  )
}

// Authoritative gate for Code Mode `rufa-coder://` requests, checked against the route HttpRouter actually resolved so
// router normalization (case folding, trailing/duplicate slashes, `;`, percent-decoding, HEAD -> GET) cannot bypass it.
// External HTTP callers never set InternalRequest and are unaffected.
const internalAllowlist = HttpRouter.middleware((effect) =>
  Effect.gen(function* () {
    if (!(yield* InternalRequest)) return yield* effect
    const request = yield* HttpServerRequest.HttpServerRequest
    const route = yield* HttpRouter.RouteContext
    if (
      CodeModeApi.allowsRoute(request.method, route.route.path) &&
      canonicalStaticSegments(request.url, route.route.path)
    )
      return yield* effect
    return HttpServerResponse.jsonUnsafe(
      { _tag: "ForbiddenError", message: CodeModeApi.disallowed(request.method, route.route.path) },
      { status: 403 },
    )
  }),
)

function canonicalStaticSegments(url: string, routePath: string) {
  const actual = url.split("?", 1)[0]!.split("/")
  const expected = routePath.split("/")
  if (actual.length !== expected.length) return false
  return expected.every((segment, i) => segment.startsWith(":") || actual[i] === segment)
}
