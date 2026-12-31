import type { FileSystem } from "@rufa-coder/core/filesystem"
import { Bus } from "@rufa-coder/core/bus"
import { Image } from "@rufa-coder/core/image"
import { LocationServiceMap } from "@rufa-coder/core/location-service-map"
import { makeLocationServiceMap } from "./location-service-map"
import type { LocationServices } from "@rufa-coder/core/location-services"
import { Plugin } from "@rufa-coder/core/plugin"
import { PluginHooks } from "@rufa-coder/core/plugin/hooks"
import { Skill } from "@rufa-coder/core/skill"
import type { Location } from "@rufa-coder/schema/location"
import { makeGlobalNode } from "@rufa-coder/util/effect/app-node"
import { LayerNode } from "@rufa-coder/util/effect/layer-node"
import { Effect, Layer } from "effect"

// Plain-prompt unit fixtures use virtual directories.
export const promptLocationNode = makeGlobalNode({
  service: LocationServiceMap.Service,
  layer: Layer.effect(
    LocationServiceMap.Service,
    Effect.gen(function* () {
      const bus = yield* Bus.Service
      return yield* makeLocationServiceMap(
        (_ref: Location.Ref) =>
          LayerNode.compile(LayerNode.group([PluginHooks.node, Image.node, Skill.node, Plugin.node]), {
            replacements: [
              Bus.node.replace(Layer.succeed(Bus.Service, bus)),
              Plugin.node.replace(Layer.mock(Plugin.Service, { awaitActivation: Effect.void })),
            ],
          }) as unknown as Layer.Layer<LocationServices, FileSystem.DirectoryNotFoundError>,
      )
    }),
  ),
  deps: [Bus.node],
})
