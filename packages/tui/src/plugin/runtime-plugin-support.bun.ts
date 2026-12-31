import { ensurePluginRuntime, provides } from "@rufa-coder/plugin/runtime"
import { Plugin, PluginContextProvider, usePlugin } from "@rufa-coder/plugin/tui"
import { ensureRuntimePluginSupport } from "@opentui/solid/runtime-plugin-support/configure"

ensurePluginRuntime()
ensureRuntimePluginSupport({
  additional: {
    "@rufa-coder/plugin/tui": { Plugin, PluginContextProvider, usePlugin },
  },
  preserve: provides,
})
