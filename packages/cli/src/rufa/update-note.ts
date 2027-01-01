/**
 * Tells people that there is a newer Rufa Coder, and how to get it. It never updates by itself.
 *
 * At most once a day it reads one small public file from Rufa's website, the one the installer reads, without the login,
 * a name or a number of any kind. Offline, or with an answer it does not understand, it says nothing.
 */
import { Brand } from "@rufa-coder/util/brand"
import { Rufa } from "@rufa-coder/util/rufa"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

const day = 24 * 60 * 60_000

/** `RUFA_CODER_NO_UPDATE_CHECK=1` switches it off. */
export const variable = "RUFA_CODER_NO_UPDATE_CHECK"

const numbers = (version: string) => /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(version.trim())?.slice(1).map(Number)

export function isNewer(latest: string, current: string) {
  const [next, now] = [numbers(latest), numbers(current)]
  if (!next || !now) return false
  const index = next.findIndex((value, at) => value !== now[at])
  return index !== -1 && next[index]! > now[index]!
}

const file = (data: string) => path.join(data, "newest-version.json")

function read(data: string): { readonly latest: string; readonly at: number } | undefined {
  try {
    const value = JSON.parse(readFileSync(file(data), "utf8"))
    return typeof value.latest === "string" && typeof value.at === "number" ? value : undefined
  } catch {
    return undefined
  }
}

/** Looks for a newer version when the last look is a day old. Never fails, and never makes anybody wait. */
export async function look(input: {
  readonly data: string
  readonly version: string
  readonly now?: number
  /** For tests. Otherwise Rufa's website. */
  readonly site?: string
}) {
  if (process.env[variable] === "1" || !numbers(input.version)) return
  const now = input.now ?? Date.now()
  const known = read(input.data)
  if (known && now - known.at < day && now >= known.at) return
  try {
    const response = await fetch(`${input.site ?? Rufa.site}/coder/download/latest`, {
      headers: { "User-Agent": `${Brand.app}/${input.version}` },
      redirect: "error",
      signal: AbortSignal.timeout(3_000),
    })
    const latest = response.ok ? (await response.text()).trim().slice(0, 40) : (known?.latest ?? "")
    mkdirSync(input.data, { recursive: true })
    writeFileSync(file(input.data), JSON.stringify({ latest, at: now }) + "\n", { mode: 0o600 })
  } catch {
    // Offline.
  }
}

/** The note, when what is known is newer than this program. */
export function text(input: { readonly data: string; readonly version: string }) {
  const latest = read(input.data)?.latest
  if (process.env[variable] === "1" || !latest || !isNewer(latest, input.version)) return undefined
  return `Rufa Coder ${latest.replace(/^v/, "")} is out (this is ${input.version}). ${Brand.updateHelp}\n`
}

export * as RufaUpdateNote from "./update-note"
