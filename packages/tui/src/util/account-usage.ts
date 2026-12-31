import type { ExperimentalUsageAccountOutput } from "@rufa-coder/client"
import { Locale } from "./locale"

export type AccountUsage = NonNullable<ExperimentalUsageAccountOutput["data"]>
export type UsageWindow = "fiveHour" | "weekly"

export const usageWindows = [
  { id: "fiveHour", short: "5 h", long: "5 hours", limit: "5-hour limit" },
  { id: "weekly", short: "week", long: "Week", limit: "weekly limit" },
] as const

const day = 24 * 60 * 60_000

/** A clock time today, with the weekday for a later day. */
export function resetTime(at: number, now: number) {
  const time = Locale.time(at)
  if (new Date(at).toDateString() === new Date(now).toDateString()) return time
  const date = new Date(at)
  return at - now < 6 * day
    ? `${date.toLocaleDateString("en-US", { weekday: "short" })} ${time}`
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric" })
}

/** The numbers that still count: after its reset a window's old number is wrong. */
export function currentUsage(usage: AccountUsage | undefined, now: number) {
  return usageWindows.flatMap((window) => {
    const value = usage?.[window.id]
    if (!value || (value.resetsAt !== undefined && value.resetsAt <= now)) return []
    return [{ ...window, percent: value.percent, resetsAt: value.resetsAt }]
  })
}

/** `5 h: 42 %, resets 14:30 · week: 12 %`, without the times when there is no room for them. */
export function usageLine(usage: AccountUsage | undefined, now: number, width: number) {
  const windows = currentUsage(usage, now)
  const line = (resets: boolean) =>
    windows
      .map(
        (window) =>
          `${window.short}: ${window.percent} %` +
          (resets && window.resetsAt !== undefined ? `, resets ${resetTime(window.resetsAt, now)}` : ""),
      )
      .join(" · ")
  return [line(true), line(false)].find((text) => text.length <= width) ?? ""
}

export type Noticed = { [Name in UsageWindow]?: { level: number; resetsAt?: number } }

const levels = [90, 75]
// The two sources of a reset time, and two answers of one source, may differ a little.
const sameWindow = (a: number | undefined, b: number | undefined) =>
  a === undefined || b === undefined || Math.abs(a - b) < 10 * 60_000

/** What to tell the person now, once per limit at 75 % and at 90 %, and what to remember for the next time. */
export function usageNotices(usage: AccountUsage | undefined, noticed: Noticed, now: number) {
  const next: Noticed = { ...noticed }
  const messages = currentUsage(usage, now).flatMap((window) => {
    const before = noticed[window.id]
    const known = before && sameWindow(before.resetsAt, window.resetsAt) ? before.level : 0
    const level = levels.find((item) => window.percent >= item) ?? 0
    if (level === 0) {
      delete next[window.id]
      return []
    }
    if (level <= known) return []
    next[window.id] = { level, ...(window.resetsAt === undefined ? {} : { resetsAt: window.resetsAt }) }
    const reset = window.resetsAt === undefined ? "" : ` It starts over at ${resetTime(window.resetsAt, now)}.`
    return [
      window.percent >= 100
        ? `Your ${window.limit} is used up.${reset}`
        : `You have used ${window.percent} % of your ${window.limit}.${reset}`,
    ]
  })
  return { messages, noticed: next }
}
