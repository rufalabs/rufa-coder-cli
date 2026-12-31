import { describe, expect } from "bun:test"
import { Bus } from "@rufa-coder/core/bus"
import { Config } from "@rufa-coder/core/config"
import { Plugin } from "@rufa-coder/core/plugin"
import { PluginHost } from "@rufa-coder/core/plugin/host"
import { WebSearch } from "@rufa-coder/core/websearch"
import { ConfigObservers } from "@rufa-coder/core/config/plugin/observers"
import { Document, Event, Info } from "@rufa-coder/schema/config"
import { ConfigWebSearch } from "@rufa-coder/schema/config/websearch"
import { Effect } from "effect"
import { waitUntil } from "../lib/eventually"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "../plugin/fixture"

const it = testEffect(PluginTestLayer)

describe("ConfigObservers.websearch", () => {
  it.live("switches web search off and on again, and never picks a provider", () =>
    Effect.gen(function* () {
      const websearch = yield* WebSearch.Service
      const bus = yield* Bus.Service
      const config = yield* Config.Test
      const plugins = yield* Plugin.Service
      yield* websearch.transform((editor) =>
        editor.add({ id: WebSearch.ID.make("test"), name: "Test", execute: () => Effect.succeed([]) }),
      )
      yield* ConfigObservers.websearch.effect(yield* PluginHost.make(plugins, "test"))

      expect((yield* websearch.default().pipe(Effect.flip))._tag).toBe("WebSearch.Disabled")
      expect(yield* websearch.available()).toBe(false)

      // The setting only switches off: naming a provider does the same as leaving the setting out.
      yield* config.setEntries([configured(new ConfigWebSearch.Info({ provider: WebSearch.ID.make("test") }))])
      yield* bus.publish(Event.Updated, {})
      yield* waitUntil(websearch.available())
      expect(yield* websearch.default()).toBeUndefined()
    }).pipe(Effect.provide(Config.testLayer([configured(false)]))),
  )
})

function configured(websearch: ConfigWebSearch.Selection): Document {
  return new Document({ type: "document", info: new Info({ websearch }) })
}
