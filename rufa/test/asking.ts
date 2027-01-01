import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import type { Request, Turn } from "./agents"
import type { sandbox } from "./cli"

type Server = Awaited<ReturnType<Awaited<ReturnType<typeof sandbox>>["serve"]>>

export const put = async (file: string, content: unknown) => {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, typeof content === "string" ? content : JSON.stringify(content, null, 2))
}

/** Answers the questions of a session until `work` is done, and returns them in the order they came. */
export async function answering(cli: Server, work: Promise<unknown>, decision: string) {
  const asked = new Map<string, any>()
  let over = false
  const done = work.finally(() => (over = true))
  while (!over) {
    for (const item of (await cli.api("GET", "/api/permission/request")).data) {
      if (asked.has(item.id)) continue
      asked.set(item.id, item)
      await cli.api("POST", `/api/session/${item.sessionID}/permission/${item.id}/reply`, { decision })
    }
    await Promise.race([done, Bun.sleep(20)])
  }
  await done
  return [...asked.values()]
}

/** Makes calls in a session of its own, gives each question the same answer, and returns their actions. */
export function asker(cli: Server, run: { readonly turns: Turn[]; readonly rufa: { readonly requests: Request[] } }) {
  const all = async (calls: NonNullable<Turn["calls"]>, decision = "reject", session: object = {}) => {
    run.turns.push(...calls.map((call) => ({ calls: [call] })))
    const seen = run.rufa.requests.length
    const id = (await cli.api("POST", "/api/session", session)).data.id
    await cli.api("POST", `/api/session/${id}/prompt`, { text: "go" })
    const asked = await answering(cli, cli.api("POST", `/api/experimental/session/${id}/wait`), decision)
    // A no ends the session's turn, so what it did not get to is not left for the next one.
    run.turns.length = 0
    const text = JSON.stringify(run.rufa.requests.slice(seen).map((request) => request.messages))
    return { asked, actions: asked.map((item) => item.action), text }
  }
  return Object.assign(
    (name: string, input: Record<string, unknown>, decision?: string, session?: object) =>
      all([{ name, input }], decision, session),
    { all },
  )
}
