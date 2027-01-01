export * as PermissionPolicy from "./policy.js"

import { Agent } from "@rufa-coder/schema/agent"
import { Machine } from "@rufa-coder/schema/machine"
import type { Permission } from "@rufa-coder/schema/permission"
import { Workspace } from "@rufa-coder/schema/workspace"
import { Data, Schema } from "effect"
import { ExternalTool } from "./external.js"
import { Wildcard } from "../util/wildcard.js"

/** Actions whose resources are file paths. */
export const pathActions = ["external_directory", "read", "edit", "protected_edit"] as const

export interface EvaluateOptions {
  /** Whether unprefixed and `local:` file paths in the current Location ignore case by default. */
  readonly caseInsensitive?: boolean
  /** Whether file paths on a paired machine ignore case by default, when known from its worker's hello. */
  readonly machineCaseInsensitive?: (machine: string) => boolean | undefined
  /** Additional forms of a resource matched alongside it, such as an absolute path for a relative file resource. */
  readonly aliases?: (resource: string) => readonly string[]
  /** A blanket allow covers this request too, though its action is one of {@link explicitActions}. */
  readonly blanket?: boolean
}

/** macOS and Windows volumes ignore case by default, so `.RUFA_CODER/x` opens `.rufa-coder/x`; rules for file paths must match it too. */
export function ignoresCase(action: string, resource?: string, options?: EvaluateOptions) {
  if (!pathActions.some((item) => item === action)) return process.platform === "win32"
  if (resource !== undefined) {
    // Windows paths ignore case on any host: local server paths (`C:/…`, `//server/…`, `\\server\…`),
    // machine/local-prefixed paths (`win:C:/…`, `win:\\server\…`, `win://server/…`, `local:C:/…`), and `wrk_…:C:/…`.
    if (WINDOWS_REST.test(resource)) return true
    const prefixed = splitEnvironment(resource)
    if (prefixed) {
      if (WINDOWS_REST.test(prefixed.rest)) return true
      // POSIX workspace sandboxes (`wrk_…:/…`, after `WINDOWS_REST` handled `wrk_…:C:/…`) are case-sensitive on every host.
      if (isWorkspaceID(prefixed.prefix)) return false
      if (isMachineName(prefixed.prefix) && MACHINE_REST.test(prefixed.rest))
        return (
          options?.machineCaseInsensitive?.(prefixed.prefix) ??
          options?.caseInsensitive ??
          (process.platform === "darwin" || process.platform === "win32")
        )
    }
  }
  if (options?.caseInsensitive !== undefined) return options.caseInsensitive
  return process.platform === "darwin" || process.platform === "win32"
}

const isMachineName = Schema.is(Machine.Name)
const isWorkspaceID = Schema.is(Workspace.ID)
const WINDOWS_REST = /^(?:[A-Za-z]:[\\/]|\/\/|\\\\)/
const MACHINE_REST = /^(?:\/(?!\/)|~|[A-Za-z]:[\\/]|\\|\*$)/

function splitEnvironment(resource: string) {
  const colon = resource.indexOf(":")
  if (colon <= 1) return undefined
  const prefix = resource.slice(0, colon)
  if (prefix !== "local" && !isMachineName(prefix) && !isWorkspaceID(prefix)) return undefined
  return { prefix, rest: resource.slice(colon + 1) }
}

/** True when `resource` has a `local:`, `wrk_…:`, or machine-name prefix followed by a rooted Windows or UNC path. */
export function isWindowsEnvironmentResource(resource: string): boolean {
  const prefixed = splitEnvironment(resource)
  return prefixed !== undefined && WINDOWS_REST.test(prefixed.rest)
}

/** Resource and any configured aliases paired with each candidate's case-sensitivity setting. */
export function candidates(action: string, resource: string, options?: EvaluateOptions) {
  return [resource, ...(options?.aliases?.(resource) ?? [])].map((value) => ({
    value,
    ignoreCase: ignoresCase(action, value, options),
  }))
}

/**
 * True when `pattern` matches every possible string under `Wildcard.match`:
 * one or more `*`, optionally followed by trailing ` *` (which compiles to `( .*)?`).
 */
export function isUniversalPattern(pattern: string): boolean {
  return /^\*+(?: \*)?$/.test(pattern)
}

/**
 * Actions only an allow rule naming them grants, such as one saved by "Allow always". A blanket allow, like
 * `"permission": "allow"`, asks for them instead; a deny or ask by any pattern still applies.
 */
const explicitActions = ["artifact_publish", "handoff", "protected_edit", "webfetch", "local_address"]

/**
 * What only the user's own rules can allow: a command, anything outside the project, and whatever sends something to
 * another place. A project's rules never do, whatever the user answered about the project.
 */
const usersOnly: ReadonlySet<string> = new Set([
  ...["shell", "external_directory", "protected_edit"],
  ...["webfetch", "local_address", "websearch", "artifact_publish", "handoff", "machine_forward"],
  ...["rufa_coder_api", "rufa_coder_read_mcp_resource"],
])

const isProject = (rule: Permission.Rule) => rule.source === "project" || rule.source === "project-agent"
const isProjectAllow = (rule: Permission.Rule) => rule.effect === "allow" && isProject(rule)

/**
 * What no project's rule can loosen: whatever the user decided, and what the mode or agent that the user chose refuses
 * or asks, such as every change in plan mode. A project's rules can take away the questions that Rufa Coder asks by
 * itself, and those in its own agents and modes not even these.
 */
const isFinal = (rule: Permission.Rule) => !isProject(rule) && rule.effect !== "allow" && !isDefaultAsk(rule)
const isDefaultAsk = (rule: Permission.Rule) => rule.effect === "ask" && rule.source === "default"

/** Rules of `current` that no project may lift and that `next` does not have, such as those of plan mode in another. */
export const lifts = (current: Permission.Ruleset, next: Permission.Ruleset) => {
  const key = (rule: Permission.Rule) => JSON.stringify([rule.action, rule.resource, rule.effect])
  const kept = new Set(next.filter((rule) => !isProject(rule)).map(key))
  return current.some((rule) => isFinal(rule) && !kept.has(key(rule)))
}

const strictness = { allow: 0, ask: 1, deny: 2 } as const
/** The stricter of two decisions, the first when they are equal. No decision counts as a question. */
const stricter = (first: Permission.Rule | undefined, second: Permission.Rule | undefined) =>
  strictness[second?.effect ?? "ask"] > strictness[first?.effect ?? "ask"] ? second : first

/** Whether a file usually holds passwords or keys, by its name. */
export const isSecretFile = (file: string) =>
  Agent.secretFiles.findLast((rule) => Wildcard.match(file, rule.resource, true))?.effect === "ask"

function matchesAction(rule: Permission.Rule, action: string, options?: EvaluateOptions) {
  if (isProjectAllow(rule) && usersOnly.has(action)) return false
  if (
    options?.blanket !== true &&
    rule.effect === "allow" &&
    rule.action !== action &&
    explicitActions.includes(action)
  )
    return false
  return Wildcard.match(action, rule.action)
}

/**
 * Composable permission policy separating two distinct semantics:
 * - `override`: ordered last-match-wins layers (defaults -> agent -> session)
 * - `fallback`: ask-settling layers (e.g. saved approvals), never overrides `deny` or `allow`
 * - `within`: the rules of a session that others started, whose modes a project cannot get around by an agent of its own
 *   (`foreign`) or by its rules
 */
export type Policy = Data.TaggedEnum<{
  rules: { readonly rules: Permission.Ruleset }
  override: { readonly base: Policy; readonly next: Permission.Ruleset }
  fallback: { readonly base: Policy; readonly secondary: Policy }
  within: { readonly base: Policy; readonly limits: readonly Permission.Ruleset[]; readonly foreign: boolean }
}>
const Policy = Data.taggedEnum<Policy>()

export const empty: Policy = Policy.rules({ rules: [] })

function isEmpty(policy: Policy): boolean {
  return policy._tag === "rules" && policy.rules.length === 0
}

export function fromRules(...rulesets: Permission.Ruleset[]): Policy {
  return Policy.rules({ rules: rulesets.flat() })
}

/** Last-match-wins layer on top of `base`. */
export function override(base: Policy, ...rulesets: Permission.Ruleset[]): Policy {
  const next = rulesets.flat()
  if (next.length === 0) return base
  if (base._tag === "rules") return Policy.rules({ rules: [...base.rules, ...next] })
  return Policy.override({ base, next })
}

/** Settles `ask` results using `secondary`; `deny` and `allow` from `base` are preserved unchanged. */
export function fallback(base: Policy, secondary: Policy): Policy {
  if (isEmpty(base)) return secondary
  if (isEmpty(secondary)) return base
  return Policy.fallback({ base, secondary })
}

/** Keeps what the modes of the sessions above refuse or ask, where a project would loosen it. */
export function within(base: Policy, limits: readonly Permission.Ruleset[], foreign: boolean): Policy {
  return limits.length === 0 ? base : Policy.within({ base, limits, foreign })
}

/** Whose rules are left out: nobody's, those of a project's agents and modes, or all of a project. */
type Without = "nothing" | "project-agent" | "project"
const isLeftOut = (rule: Permission.Rule, without: Without) =>
  without === "project" ? isProject(rule) : rule.source === without

function matchLast(
  rules: Permission.Ruleset,
  action: string,
  resource: string,
  options?: EvaluateOptions,
  without: Without = "nothing",
): Permission.Rule | undefined {
  const values = candidates(action, resource, options)
  const secret = action === "read" && values.some((candidate) => isSecretFile(candidate.value))
  return rules.findLast(
    (rule) =>
      !isLeftOut(rule, without) &&
      matchesAction(rule, action, options) &&
      !(secret && isProjectAllow(rule)) &&
      // Only the user can allow a tool of an MCP server or a plugin, not a default and not a project.
      !(rule.effect === "allow" && rule.source !== undefined && ExternalTool.isResource(resource)) &&
      values.some((candidate) => Wildcard.match(candidate.value, rule.resource, candidate.ignoreCase)),
  )
}

/** The rule that decides: the last one that matches, unless it is a project's and would loosen what is not its to loosen. */
function evaluateRule(
  policy: Policy,
  action: string,
  resource: string,
  options?: EvaluateOptions,
  without: Without = "nothing",
): Permission.Rule | undefined {
  const last = lastRule(policy, action, resource, options, without)
  if (last === undefined || !isProject(last) || last.effect === "deny") return last
  if (last.source === "project-agent")
    return stricter(evaluateRule(policy, action, resource, options, "project-agent"), last)
  const own = lastRule(policy, action, resource, options, "project")
  return own !== undefined && isFinal(own) ? stricter(own, last) : last
}

/** The last rule that matches. */
function lastRule(
  policy: Policy,
  action: string,
  resource: string,
  options: EvaluateOptions | undefined,
  without: Without,
): Permission.Rule | undefined {
  switch (policy._tag) {
    case "rules":
      return matchLast(policy.rules, action, resource, options, without)
    case "override":
      return (
        matchLast(policy.next, action, resource, options, without) ??
        lastRule(policy.base, action, resource, options, without)
      )
    case "fallback": {
      const primary = evaluateRule(policy.base, action, resource, options, without)
      if (primary !== undefined && primary.effect !== "ask") return primary
      return evaluateRule(policy.secondary, action, resource, options, without) ?? primary
    }
    case "within": {
      const decided = evaluateRule(policy.base, action, resource, options, without)
      const limit = policy.limits
        .map((rules) => matchLast(rules, action, resource, options, "project"))
        .filter((rule) => rule !== undefined && isFinal(rule))
        .reduce<Permission.Rule | undefined>((first, rule) => (first ? stricter(first, rule) : rule), undefined)
      if (!limit) return decided
      if (policy.foreign) return stricter(limit, decided)
      if (!decided || !isProject(decided) || decided.effect === "deny") return decided
      return stricter(limit, evaluateRule(policy.base, action, resource, options, "project"))
    }
  }
}

export function evaluate(policy: Policy, action: string, resource: string, options?: EvaluateOptions): Permission.Rule {
  return evaluateRule(policy, action, resource, options) ?? { action, resource: "*", effect: "ask" }
}

/** Combines resource evaluations under the effect lattice (`deny > ask > allow`). */
export function evaluateAll(
  policy: Policy,
  action: string,
  resources: ReadonlyArray<string>,
  options?: EvaluateOptions,
): Permission.Effect {
  // A request naming no resources is judged by the action's wildcard rules, so blanket rules still apply.
  const effects = (resources.length ? resources : ["*"]).map(
    (resource) => evaluate(policy, action, resource, options).effect,
  )
  if (effects.includes("deny")) return "deny"
  if (effects.includes("ask")) return "ask"
  return "allow"
}

/** An effect, and whether a project's rule can take it away. */
type Reach = `${Permission.Effect} ${"final" | "default" | "loose"}`
const effectOf = (reach: Reach) => reach.split(" ", 1)[0] as Permission.Effect
const reachOf = (rule: Permission.Rule): Reach =>
  `${rule.effect} ${isFinal(rule) ? "final" : isDefaultAsk(rule) ? "default" : "loose"}`

function foldReachable(initial: ReadonlySet<Reach>, rules: Permission.Ruleset, action: string): Set<Reach> {
  return rules.reduce((reachable, rule) => {
    if (!matchesAction(rule, action)) return reachable
    const all = isUniversalPattern(rule.resource)
    if (!isProject(rule) || rule.effect === "deny") {
      if (all) return new Set([reachOf(rule)])
      return reachable.add(reachOf(rule))
    }
    // The user refuses all of it already.
    if (reachable.size === 1 && reachable.has("deny final")) return reachable
    // A project's blanket allow takes away the default question, except about secret files, and nothing else.
    if (all && isProjectAllow(rule) && rule.source === "project" && action !== "read") reachable.delete("ask default")
    return reachable.add(reachOf(rule))
  }, new Set(initial))
}

function reach(policy: Policy, action: string): ReadonlySet<Reach> {
  switch (policy._tag) {
    case "rules":
      return foldReachable(new Set<Reach>(["ask default"]), policy.rules, action)
    case "override":
      return foldReachable(reach(policy.base, action), policy.next, action)
    case "fallback": {
      const base = reach(policy.base, action)
      const settled = [...base].filter((item) => effectOf(item) !== "ask")
      return settled.length === base.size ? base : new Set([...settled, ...reach(policy.secondary, action)])
    }
    case "within":
      return new Set([
        ...reach(policy.base, action),
        ...policy.limits.flatMap((rules) =>
          rules.filter((rule) => isFinal(rule) && matchesAction(rule, action)).map(reachOf),
        ),
      ])
  }
}

/**
 * Sound over-approximation of effects `evaluate(policy, action, r)` can return for any resource `r`.
 * Every concrete `evaluate` outcome is guaranteed to be a member of the returned set.
 */
export function reachableEffects(policy: Policy, action: string): ReadonlySet<Permission.Effect> {
  return new Set([...reach(policy, action)].map(effectOf))
}

/**
 * Sound whole-action denial check: true only when every resource for `action` is guaranteed `deny`.
 * Narrow denies never undo a blanket deny and never wholly deny an otherwise reachable action.
 */
export function isActionDenied(policy: Policy, action: string): boolean {
  const effects = reachableEffects(policy, action)
  return effects.size === 1 && effects.has("deny")
}

/** Sound check for whether any resource of `action` can evaluate to `deny`. */
export function hasDeny(policy: Policy, action: string): boolean {
  return reachableEffects(policy, action).has("deny")
}

/**
 * Diagnostic list of rules matching `action` for error reporting (`BlockedError.rules`).
 * For `fallback`, lower-precedence `secondary` rules appear before `base` (and are omitted when `base` cannot ask);
 * note that a general `fallback` cannot be losslessly flattened into a last-match-wins ruleset.
 */
export function relevant(policy: Policy, action: string): Permission.Ruleset {
  switch (policy._tag) {
    case "rules":
      return policy.rules.filter((rule) => matchesAction(rule, action))
    case "override":
      return [...relevant(policy.base, action), ...policy.next.filter((rule) => matchesAction(rule, action))]
    case "fallback": {
      const base = relevant(policy.base, action)
      if (!reachableEffects(policy.base, action).has("ask")) return base
      return [...relevant(policy.secondary, action), ...base]
    }
    case "within":
      return [
        ...relevant(policy.base, action),
        ...policy.limits.flat().filter((rule) => isFinal(rule) && matchesAction(rule, action)),
      ]
  }
}

function liveScoped(initial: Permission.Ruleset, rules: Permission.Ruleset, action: string): Permission.Ruleset {
  return rules.reduce<Permission.Rule[]>(
    (acc, rule) => {
      if (!matchesAction(rule, action)) return acc
      if (isUniversalPattern(rule.resource)) {
        if (!isProject(rule) || rule.effect === "deny") return []
        // It takes away default questions at most, and none about secret files.
        if (rule.effect === "ask" || rule.source !== "project" || action === "read") return acc
        return acc.filter((item) => !isDefaultAsk(item))
      }
      acc.push(rule)
      return acc
    },
    [...initial],
  )
}

/**
 * Live non-universal rules matching `action` that have not been superseded by a later universal rule.
 * Used to preserve scoped `ask`/`deny` constraints without resurrecting overridden rules.
 */
export function scopedRules(policy: Policy, action: string): Permission.Ruleset {
  switch (policy._tag) {
    case "rules":
      return liveScoped([], policy.rules, action)
    case "override":
      return liveScoped(scopedRules(policy.base, action), policy.next, action)
    case "fallback": {
      const base = scopedRules(policy.base, action)
      if (!reachableEffects(policy.base, action).has("ask")) return base
      return [...scopedRules(policy.secondary, action), ...base]
    }
    case "within":
      return [
        ...scopedRules(policy.base, action),
        ...policy.limits.flatMap((rules) => liveScoped([], rules.filter(isFinal), action)),
      ]
  }
}
