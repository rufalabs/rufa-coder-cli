import { Effect } from "effect"
import { define } from "@rufa-coder/plugin/effect/plugin"
import { Npm } from "@rufa-coder/util/npm"
import { loadSDKFactory } from "./sdk-factory.js"

export const DynamicProviderPlugin = define({
  id: "rufa-coder.provider.dynamic",
  effect: Effect.fn(function* (ctx) {
    const npm = yield* Npm.Service
    yield* ctx.aisdk.hook(
      "sdk",
      Effect.fn(function* (evt) {
        if (evt.sdk) return

        evt.sdk = (yield* loadSDKFactory(npm, evt.package))(evt.options)
      }),
    )
  }),
})
