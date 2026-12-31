import { describe, expect } from "bun:test"
import { Duration, Effect, Layer, Stream } from "effect"
import { Config } from "@rufa-coder/core/config"
import { Document, Event, Info } from "@rufa-coder/schema/config"
import { ConfigExperimental } from "@rufa-coder/schema/config/experimental"
import { PluginHost } from "@rufa-coder/core/plugin/host"
import { ArtifactTools } from "@rufa-coder/core/tool/plugin/artifact"
import { AutomationTools } from "@rufa-coder/core/tool/plugin/automation"
import { ImageGenerateTool } from "@rufa-coder/core/tool/plugin/image-generate"
import { VideoGenerateTool } from "@rufa-coder/core/tool/plugin/video-generate"
import { SessionInterruptTool } from "@rufa-coder/core/tool/plugin/session-interrupt"
import { CancelTool } from "@rufa-coder/core/tool/plugin/cancel"
import { PluginTestLayer } from "./fixture"
import { drain } from "../lib/clock"
import { App } from "@rufa-coder/core/app"
import { ConfigPluginSource } from "@rufa-coder/core/config/plugin/source"
import { AppNodeBuilder } from "@rufa-coder/core/effect/app-node-builder"
import { Flag } from "@rufa-coder/core/flag"
import { Instance } from "@rufa-coder/core/instance"
import { Location } from "@rufa-coder/core/location"
import { LocationServiceMap } from "@rufa-coder/core/location-services"
import { Plugin } from "@rufa-coder/core/plugin"
import { SdkPlugins } from "@rufa-coder/core/plugin/sdk"
import { AbsolutePath } from "@rufa-coder/core/schema"
import { Tool } from "@rufa-coder/core/tool"
import { TodoTool } from "@rufa-coder/core/tool/plugin/todo"
import { LayerNode } from "@rufa-coder/util/effect/layer-node"
import { Global } from "@rufa-coder/util/global"
import { Npm } from "@rufa-coder/util/npm"
import { Bus } from "../../src/bus"
import { Database } from "../../src/database/database"
import { tempGlobalLayer } from "../fixture/global"
import { offlineModels } from "../fixture/models"
import { tmpdirScoped } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"
import { toolDefinitions } from "../lib/tool"
import { makeLocationServiceMap } from "../fixture/location-service-map"

const unexpected = (pkg: string) =>
  Effect.fail(new Npm.InstallFailedError({ add: [pkg], dir: "", cause: new Error(`Unexpected Npm call: ${pkg}`) }))

const instances = Layer.effect(
  LocationServiceMap.Service,
  Effect.gen(function* () {
    const map = yield* makeLocationServiceMap(
      (ref: Location.Ref) => Instance.layer(ref, { discovery: false, replacements: bindings }),
      { idleTimeToLive: Duration.infinity },
    )
    const bindings: LayerNode.Replacements = [
      App.node.replace(App.configured({ channel: "dev" })),
      Global.node.replace(tempGlobalLayer),
      offlineModels,
      ConfigPluginSource.node.replace(
        Layer.succeed(
          ConfigPluginSource.Service,
          ConfigPluginSource.Service.of({ operations: () => Effect.succeed([]), changes: () => Stream.never }),
        ),
      ),
      Npm.node.replace(
        Layer.succeed(
          Npm.Service,
          Npm.Service.of({
            add: unexpected,
            resolve: (name) => Effect.succeed({ directory: "", name }),
            check: () => Effect.succeed(false),
            update: unexpected,
            follows: () => Effect.succeed(false),
            reject: () => Effect.succeed(false),
            which: () => Effect.undefined,
          }),
        ),
      ),
      LocationServiceMap.node.replace(Layer.succeed(LocationServiceMap.Service, map)),
      Instance.node.replace(
        Layer.succeed(Instance.Service, { provide: (session) => Effect.provide(map.get(session.location)) }),
      ),
    ]
    return map
  }),
)

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Database.node, Bus.node, SdkPlugins.node, LocationServiceMap.node]), [
    Global.node.replace(tempGlobalLayer),
    offlineModels,
    LocationServiceMap.node.replace(instances),
  ]),
)

describe("PluginInternal flags", () => {
  it.live("turns flagged built-in tools on for a dev-channel server with no config while keeping todo off", () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const locations = yield* LocationServiceMap.Service
      const { registered, direct } = yield* Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        yield* plugins.awaitActivation
        const tools = yield* Tool.Service
        return {
          registered: (yield* tools.list()).map((tool) => tool.id),
          direct: (yield* toolDefinitions(tools)).map((definition) => definition.name),
        }
      }).pipe(
        Effect.scoped,
        Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory.path) }))),
      )

      expect(registered).toContain("rufa_coder_artifact_create")
      expect(registered).toContain("shell")
      expect(registered).toContain("rufa_coder_session_interrupt")
      expect(registered).not.toContain(TodoTool.name)
      expect(direct).not.toContain("shell")
    }).pipe(Effect.provideService(Flag.Overrides, "execute")),
  )
})

const reactive = testEffect(PluginTestLayer)

describe("Flag-driven tool reloads", () => {
  reactive.effect("ignores unrelated edits and rebuilds all flag-gated tools once per changed snapshot", () =>
    Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      const host = yield* PluginHost.make(plugins, "test")
      const tools = yield* Tool.Service
      const config = yield* Config.Test
      const bus = yield* Bus.Service
      yield* TodoTool.Plugin.effect(host)
      yield* ArtifactTools.Plugin.effect(host)
      yield* SessionInterruptTool.Plugin.effect(host)
      yield* CancelTool.Plugin.effect(host)
      yield* ImageGenerateTool.Plugin.effect(host)
      yield* VideoGenerateTool.Plugin.effect(host)
      yield* AutomationTools.Plugin.effect(host)
      const builds = { count: 0 }
      yield* tools.transform(() => {
        builds.count++
      })
      yield* drain
      const initial = builds.count
      expect((yield* tools.list()).map((tool) => tool.id)).not.toContain(TodoTool.name)
      // Not gated on full_codemode.
      expect((yield* tools.list()).map((tool) => tool.id)).toContain(CancelTool.name)
      expect((yield* tools.list()).map((tool) => tool.id)).toContain("rufa_coder_session_interrupt")

      yield* config.setEntries([new Document({ type: "document", info: new Info({ shell: "/bin/sh" }) })])
      yield* bus.publish(Event.Updated, {})
      yield* drain
      expect(builds.count).toBe(initial)

      yield* config.setEntries([
        new Document({
          type: "document",
          info: new Info({
            experimental: new ConfigExperimental.Info({
              execute: true,
              todo: true,
              artifacts: true,
              full_codemode: true,
            }),
          }),
        }),
      ])
      yield* bus.publish(Event.Updated, {})
      yield* drain
      expect(builds.count).toBe(initial + 1)
      expect((yield* tools.list()).map((tool) => tool.id)).toContain(TodoTool.name)
      expect((yield* tools.list()).map((tool) => tool.id)).toContain("rufa_coder_artifact_create")
      // A top-level tool even with full_codemode.
      expect((yield* toolDefinitions(tools)).map((tool) => tool.name)).toContain(CancelTool.name)

      yield* config.setEntries([])
      yield* bus.publish(Event.Updated, {})
      yield* drain
      expect(builds.count).toBe(initial + 2)
      expect((yield* tools.list()).map((tool) => tool.id)).not.toContain(TodoTool.name)
    }).pipe(Effect.provideService(Flag.Overrides, "execute")),
  )
})
