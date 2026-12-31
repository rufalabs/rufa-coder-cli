export * as FlagResolve from "./resolve.js"

import { Context, Record } from "effect"
import { ConfigFlag } from "@rufa-coder/schema/config/flag"
import type { Document, Entry } from "@rufa-coder/schema/config"

export interface State {
  readonly enabled: boolean
  /** Where `enabled` came from, highest priority first. */
  readonly source: "env" | "config" | "default"
}

/**
 * `RUFA_CODER_FLAGS`, a comma-separated list such as `artifacts,-media_blob`; a leading `-` turns a flag off, and
 * `all` enables all flags except opt-in-only flags and any disabled in the same list, as in `all,-media_blob`. `none`
 * gives a local or dev build the defaults of a release build.
 */
export const Overrides = Context.Reference<string | undefined>("@rufa-coder/Flag/Overrides", {
  defaultValue: () => process.env.RUFA_CODER_FLAGS,
})

// Any other channel, such as a release or a branch preview build, keeps flags off so none turns on by accident.
const onByDefault = (channel: string) => channel === "local" || channel === "dev"

/**
 * Scripts, scheduled commands and the other flags of `ConfigFlag.removed` are closed in every build and every channel. The
 * code behind them is still here and so are its tests, which open it from inside their own process
 * (packages/core/test/preload.ts). No setting, variable, project or plugin reaches this object.
 */
export const removed = { open: false }

/**
 * Resolves every flag: `RUFA_CODER_FLAGS` (`key` or `-key`, then `all`), then `experimental.<key>` from the highest-priority
 * document that sets that key, then `all_flags: true` from the highest-priority document that sets `all_flags`, so global
 * settings survive a project's own `experimental` block, then on for local and dev builds. `all_flags: false` falls
 * through rather than turning flags off.
 * Opt-in-only flags skip both wildcards and default to off on every channel. Removed flags are always off.
 * A remote kill switch belongs above `RUFA_CODER_FLAGS` here.
 */
export function resolve(input: {
  readonly entries: readonly Entry[]
  readonly channel: string
  readonly overrides?: string
}) {
  const env = new Map(
    (input.overrides ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item): [string, boolean] => (item.startsWith("-") ? [item.slice(1), false] : [item, true])),
  )
  const all = env.get(ConfigFlag.wildcard) === true
  const byDefault = onByDefault(input.channel) && !env.has("none")
  const latest = (key: ConfigFlag.Key | "all_flags") =>
    input.entries.findLast(
      (entry): entry is Document => entry.type === "document" && entry.info.experimental?.[key] !== undefined,
    )?.info.experimental?.[key]
  const allFlags = latest("all_flags") === true
  return Record.map(ConfigFlag.registry, (_, key): State => {
    if (ConfigFlag.removed.has(key) && !removed.open) return { enabled: false, source: "default" }
    const optInOnly = ConfigFlag.optInOnly.has(key)
    const override = env.get(key) ?? (all && !optInOnly ? true : undefined)
    const configured = latest(key) ?? (allFlags && !optInOnly ? true : undefined)
    const [enabled, source]: [boolean, State["source"]] =
      override !== undefined
        ? [override, "env"]
        : configured !== undefined
          ? [configured, "config"]
          : [!optInOnly && byDefault, "default"]
    return { enabled, source }
  })
}
