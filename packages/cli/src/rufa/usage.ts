import { Rufa } from "@rufa-coder/util/rufa"
import { RufaAccount } from "./account"

const { field, printable } = RufaAccount

const periods = [
  ["five_hour", "5 hours"],
  ["weekly", "week"],
] as const

/** What `rufa usage` prints, from the answers of `/v1/cli/whoami` and `/v1/usage`. */
export function format(input: { readonly account: unknown; readonly usage: unknown; readonly now: number }) {
  const row = (label: string, value: string) => `  ${label.padEnd(14)} ${value}`
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? printable(value) : undefined)
  const account = input.account ?? field(input.usage, "account")
  const person = [text(field(account, "name")), text(field(account, "email"))].filter(Boolean)
  const keyName = text(field(field(account, "key"), "name"))
  const coding = field(input.usage, "coding") ?? field(input.account, "coding")
  const plan = text(field(coding, "plan_name")) ?? text(field(coding, "plan"))
  const trial = trialNote(coding)
  const limits = periods.flatMap(([name, label]) => {
    const line = period(field(field(coding, "usage"), name), input.now)
    return line ? [row(label, line)] : []
  })
  const warning = field(field(coding, "usage"), "warning")
  const upgrade = field(coding, "upgrade_url")
  return [
    "Rufa account",
    ...(person.length ? [row("signed in as", person.join(", "))] : []),
    ...(keyName ? [row("key", keyName)] : []),
    ...(plan ? [row("plan", plan)] : []),
    ...(trial ? [row("trial", trial)] : []),
    "",
    "Coding usage",
    ...(field(coding, "enabled") === false
      ? ["  Rufa Dev is not included in this account."]
      : limits.length
        ? limits
        : ["  no limits reported"]),
    ...(typeof warning === "number"
      ? [
          warning >= 100
            ? "  A limit is reached. Work goes on when it resets."
            : `  More than ${warning} % of a limit is used.`,
        ]
      : []),
    "",
    ...(typeof upgrade === "string" && upgrade.startsWith(`${Rufa.site}/`)
      ? [`Plans:       ${printable(upgrade)}`]
      : []),
    `Manage keys: ${Rufa.keysURL}`,
    "",
  ].join("\n")
}

function period(value: unknown, now: number) {
  const percent = field(value, "percent_used")
  if (typeof percent !== "number") return undefined
  const reset = resets(field(value, "resets_at"), now)
  return `${bar(percent)} ${Math.round(percent)} % used${reset ? `, resets ${reset}` : ""}`
}

function trialNote(coding: unknown) {
  const status = field(coding, "status")
  if (status === "trial_expired") return "ended, choose a plan to go on"
  if (status !== "trialing" && status !== "trial_ready") return undefined
  const trial = field(coding, "trial")
  if (status === "trial_ready" || field(trial, "starts_on_first_use") === true) return "starts with your first request"
  const days = field(trial, "days_remaining")
  return typeof days === "number" ? `${days} ${days === 1 ? "day" : "days"} left` : undefined
}

function bar(share: number) {
  const filled = Math.min(20, Math.max(0, Math.round(share / 5)))
  return "█".repeat(filled) + "░".repeat(20 - filled)
}

function resets(at: unknown, now: number) {
  const time = typeof at === "string" ? Date.parse(at) : NaN
  if (!Number.isFinite(time) || time <= now) return undefined
  const minutes = Math.round((time - now) / 60_000)
  if (minutes < 60) return `in ${Math.max(1, minutes)} min`
  if (minutes < 48 * 60) return `in ${Math.floor(minutes / 60)} h ${minutes % 60} min`
  return `in ${Math.round(minutes / 1440)} days`
}

export * as RufaUsage from "./usage"
