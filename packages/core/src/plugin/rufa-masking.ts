export * as RufaMasking from "./rufa-masking.js"

import { define } from "@rufa-coder/plugin/effect/plugin"
import type { ToolHooks } from "@rufa-coder/plugin/effect/tool"
import { Tool } from "@rufa-coder/schema/tool"
import { Effect } from "effect"
import type { PluginInternal } from "./internal.js"

/**
 * HOOK POINT for tool-layer secret masking.
 *
 * There is no masking layer yet. No masker is installed, so this plugin registers nothing and tool input and
 * output pass through untouched. Do not describe Rufa Coder as masking secrets until a masker is installed here.
 *
 * To connect it, implement `Masker` and call `install` before the server starts (in `packages/cli/src/rufa`):
 *
 * - `mask` runs on everything a finished tool call returns, before it is stored in the session or sent to the model.
 * - `unmask` runs on the model's tool input just before the tool runs, so a placeholder becomes the real value again on
 *   this machine only.
 *
 * Both get the session ID, because a placeholder must only resolve in the session that created it. This plugin is the
 * last one registered, so no other built-in plugin adds unmasked text after it.
 *
 * A masking layer must also cover what does not pass through these hooks: live output of a running shell command, prompts and
 * file attachments typed by the user, instruction files, and permission previews.
 */
export interface Masker {
  readonly mask: (text: string, sessionID: string) => string
  readonly unmask: (text: string, sessionID: string) => string
}

const installed: { masker?: Masker } = {}

/** Installs the masker for every session this server runs from now on; `undefined` removes it. */
export function install(masker: Masker | undefined) {
  installed.masker = masker
}

export const Plugin = define({
  id: "rufa.masking",
  effect: Effect.fn(function* (ctx) {
    const masker = installed.masker
    if (!masker) return
    yield* ctx.tool.hook("execute.before", (event) => Effect.sync(() => before(masker, event)))
    yield* ctx.tool.hook("execute.after", (event) => Effect.sync(() => after(masker, event)))
  }),
} satisfies PluginInternal.InternalPlugin)

export function before(masker: Masker, event: ToolHooks["execute.before"]) {
  event.input = strings(event.input, (text) => masker.unmask(text, event.sessionID))
}

export function after(masker: Masker, event: ToolHooks["execute.after"]) {
  const mask = (text: string) => masker.mask(text, event.sessionID)
  if (event.status === "completed") {
    event.result = strings(event.result, mask)
    return
  }
  event.error = new Tool.Error({
    message: mask(event.error.message),
    metadata: strings(event.error.metadata, mask),
  })
}

/** Applies `change` to every string in plain JSON-like data; other values keep their identity. */
function strings<A>(value: A, change: (text: string) => string): A {
  if (typeof value === "string") return change(value) as A
  if (Array.isArray(value)) return value.map((item) => strings(item, change)) as A
  if (typeof value !== "object" || value === null || Object.getPrototypeOf(value) !== Object.prototype) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, strings(item, change)])) as A
}
