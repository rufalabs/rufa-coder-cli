import { visible } from "@rufa-coder/util/visible"
import { Brand } from "@rufa-coder/util/brand"
import { Keychain } from "@rufa-coder/util/keychain"
import { Rufa } from "@rufa-coder/util/rufa"
import { existsSync } from "node:fs"

/**
 * The user's Rufa account, for `login`, `logout`, `usage` and `doctor`. Saved logins are read directly from the
 * database, so these commands also work when the background service does not. A key never leaves this module except to
 * the server it belongs to.
 */
export interface Login {
  readonly id: string
  readonly label: string
  /** A browser sign-in, whose key only Rufa itself may get, or a key the user pasted. */
  readonly type: "oauth" | "key"
  /** Where a pasted key may go; see `Rufa.mayReceive`. */
  readonly metadata?: Readonly<Record<string, unknown>>
  /** Absent when the keychain is locked or the sign-in was refused. */
  readonly key?: string
}

/** Saved logins, the one in use first. */
export async function logins(database: string, keychain = Keychain.system()): Promise<Login[]> {
  if (database === ":memory:" || !existsSync(database)) return []
  const rows = await readRows(database).catch(() => [])
  return Promise.all(
    rows.map(async (row): Promise<Login> => {
      const value: unknown = JSON.parse(row.value)
      const type = field(value, "type") === "oauth" ? "oauth" : "key"
      const secret = field(value, type === "oauth" ? "access" : "key")
      const key = secret === Keychain.marker ? await keychain.read(row.id) : secret
      const metadata = field(value, "metadata")
      return {
        id: row.id,
        label: row.label,
        type,
        ...(typeof metadata === "object" && metadata !== null ? { metadata: metadata as Record<string, unknown> } : {}),
        ...(typeof key === "string" && key ? { key } : {}),
      }
    }),
  )
}

async function readRows(file: string) {
  const { Database } = await import("bun:sqlite")
  const database = new Database(file, { readonly: true })
  try {
    return database
      .query<
        { id: string; label: string; value: string },
        [string]
      >("SELECT id, label, value FROM credential WHERE integration_id = ? " + "ORDER BY active DESC, time_created DESC, id DESC")
      .all(Rufa.providerID)
  } finally {
    database.close()
  }
}

/** The key a session would send to an endpoint: a saved login first, then the environment. */
export function keyFor(saved: readonly Login[], baseURL: string, environment: string | undefined) {
  const active = saved[0]
  if (active?.key && Rufa.mayReceive(active, baseURL))
    return { key: active.key, source: "login" as const, label: active.label }
  return environment === undefined ? undefined : { key: environment, source: "environment" as const }
}

export type Answer =
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly status?: number; readonly message: string }

export async function get(path: string, key: string, timeout = 15_000): Promise<Answer> {
  return request("GET", path, key, timeout)
}

/** True when Rufa confirms that the key no longer works. */
export async function revoke(key: string, timeout = 10_000) {
  const answer = await request("POST", "/cli/revoke", key, timeout)
  return answer.ok || (answer.status !== undefined && Rufa.revoked(answer.status))
}

async function request(method: string, path: string, key: string, timeout: number): Promise<Answer> {
  try {
    const response = await fetch(`${Rufa.defaultBaseURL}${path}`, {
      method,
      headers: { Accept: "application/json", "User-Agent": Brand.app, Authorization: `Bearer ${key}` },
      // The key belongs to this address and to no other.
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    })
    const text = await response.text()
    const body = parse(text)
    if (response.ok) return { ok: true, body }
    const message = field(field(body, "error"), "message")
    return {
      ok: false,
      status: response.status,
      message: printable(Rufa.redact(typeof message === "string" ? message : `HTTP ${response.status}`, [key])),
    }
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError"
    return {
      ok: false,
      message: timedOut ? `no answer within ${timeout / 1000} s` : `${Rufa.site} could not be reached`,
    }
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * Text from a server or a project must not be able to move the cursor or recolor the terminal, or to look like another
 * text.
 */
export const printable = (text: string, length = 300) =>
  visible(text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim()).slice(0, length)

export function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.hasOwn(value, name)
    ? (value as Record<string, unknown>)[name]
    : undefined
}

export * as RufaAccount from "./account"
