export * as SessionRepeats from "./repeats.js"

import type { SessionMessage } from "./message.js"

/**
 * Finds a sub-agent that goes round in circles: the same call with the same result, again and again, perhaps with only a
 * number changed, as in `php /tmp/debug52.php` and `php /tmp/debug53.php`. Rufa's server has such a guard for the model.
 * This one is for the person, who otherwise cannot see it.
 */
export interface Row {
  readonly count: number
  /** The latest of the repeated calls, short enough to show. */
  readonly call: string
}

/** How many repeats without a new call or a new result between them are worth telling the person about. */
const SAME = 6
const NUMBERED = 12
const WAITING = 30

const LATEST = 200
const IGNORED = new Set(["description", "explanation", "timeout", "timeout_ms", "title"])
const EDITS = /edit|write|patch|replace/i
const TEMPORARY =
  /((?:\/tmp\/|\/var\/folders\/|\bdbg|\bdebug|\btmp|\btemp|\bscratch|\bprobe|\battempt|\btry|\brepro)[\w./-]*)/gi
const WAITS = /\b(?:sleep|wait|watch|tail|logs?|status|ps|jobs)\b/i
const digits = (text: string) => text.replace(/\d+/g, "#")
const spaces = (text: string) => text.replace(/\s+/g, " ").trim()

function identify(part: SessionMessage.AssistantTool) {
  if (part.state.status !== "completed" && part.state.status !== "error") return undefined
  const input = Object.entries(part.state.input)
    .filter(([key]) => !IGNORED.has(key))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join("\n")
  const command = typeof part.state.input.command === "string" ? part.state.input.command : undefined
  const result =
    part.state.status === "error"
      ? part.state.error.message
      : part.state.content.map((item) => (item.type === "text" ? item.text : item.type)).join("\n")
  const same = spaces(`${part.name}\n${input}`.replace(TEMPORARY, digits))
  return {
    // In an edit every number counts: 10px and 12px are two real changes.
    key: `${EDITS.test(part.name) ? same : digits(same)}\n${spaces(digits(result))}`,
    same,
    waits: command !== undefined && WAITS.test(command),
    call: spaces(command ?? `${part.name} ${input}`),
  }
}

/** The row of repeats that the messages end with, once it is long enough to matter. */
export function find(messages: ReadonlyArray<SessionMessage.Info>): Row | undefined {
  const start = messages.findLastIndex((message) => message.type === "user" || message.type === "synthetic")
  const calls = messages
    .slice(start + 1)
    .flatMap((message) => (message.type === "assistant" ? message.content : []))
    .flatMap((part) => (part.type === "tool" ? (identify(part) ?? []) : []))
    .slice(-LATEST)
  const seen = new Set<string>()
  let row: typeof calls = []
  for (const call of calls) {
    // Something new was tried, or something changed: that is work, not a circle.
    row = seen.has(call.key) ? [...row, call] : []
    seen.add(call.key)
  }
  const last = row.at(-1)
  if (!last) return undefined
  const limit = row.some((call) => call.waits)
    ? WAITING
    : new Set(row.map((call) => call.same)).size === 1
      ? SAME
      : NUMBERED
  // The first of them was not a repeat yet.
  const count = row.length + 1
  if (count < limit) return undefined
  return { count, call: last.call.length > 160 ? `${last.call.slice(0, 159)}…` : last.call }
}

/** After "let it go on", the question comes back only when the row has become this much longer. */
export const PATIENCE = 4
