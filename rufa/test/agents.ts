import { existsSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { sandbox } from "./cli"

export type Turn = { text?: string; calls?: { name: string; input: Record<string, unknown> }[] }
export type Request = { header: string | null; other: string | null; messages: any[]; text: string; tools: string[] }

export const words = (message: any): string =>
  typeof message?.content === "string"
    ? message.content
    : (message?.content ?? []).map((part: any) => part.text ?? "").join("")

export const code = () =>
  Array.from({ length: 8 }, () => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[Math.floor(Math.random() * 32)]).join("")

/**
 * Rufa's server as its contract describes it: a call with `rm -rf` is held back, and a question goes out instead.
 * `model` says what the model behind it wants to do.
 */
export function gateway(model: (request: Request) => Turn) {
  const requests: Request[] = []
  const paths: string[] = []
  let calls = 0
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 60,
    async fetch(incoming) {
      paths.push(new URL(incoming.url).pathname)
      if (!incoming.url.endsWith("/chat/completions"))
        return Response.json({ object: "list", data: [{ id: "rufa-dev", object: "model" }] })
      const body: any = await incoming.json()
      const request: Request = {
        header: incoming.headers.get("x-rufa-parent-session"),
        other: incoming.headers.get("x-parent-session-id"),
        messages: body.messages,
        text: body.messages.map(words).join("\n"),
        tools: (body.tools ?? []).map((tool: any) => tool.function.name),
      }
      requests.push(request)
      let turn: Turn = request.tools.length === 0 ? { text: "A title" } : model(request)
      const risky = turn.calls?.find((call) => String(call.input.command ?? "").includes("rm -rf"))
      if (risky) {
        const answer = body.messages.at(-1)
        const asked = words(body.messages.at(-2)).match(/\(ref (RC-[A-Z2-7-]+)\)/)?.[1]
        const yes = answer.role === "user" && /^yes$/i.test(words(answer).trim())
        const allowed = yes && asked && (request.header === null || request.header.endsWith(`; user-answer=${asked}`))
        if (!allowed)
          turn = {
            text: `This deletes files for good: ${risky.input.command}\n\nReply with just yes or no.\n\n_(ref RC-${code()}-${code()})_`,
          }
      }
      const part = (delta: object, finish: string | null) =>
        `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "rufa-dev", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      return new Response(
        (turn.calls
          ? part(
              {
                tool_calls: turn.calls.map((call, index) => ({
                  index,
                  id: `call_${++calls}`,
                  type: "function",
                  function: { name: call.name, arguments: JSON.stringify(call.input) },
                })),
              },
              null,
            ) + part({}, "tool_calls")
          : part({ content: turn.text }, null) + part({}, "stop")) + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  })
  return { url: `http://127.0.0.1:${server.port}/v1`, requests, paths: () => paths, stop: () => server.stop(true) }
}

export const everything = { permissions: [{ action: "*", resource: "*", effect: "allow" }] }
export const remove = (name: string): Turn => ({
  calls: [{ name: "shell", input: { command: `rm -rf data-${name}`, description: "Delete" } }],
})
export const helper = (name: string, more: object = {}) => ({
  name: "subagent",
  input: { agent: "general", description: `clean ${name}`, prompt: `TASK remove ${name}`, ...more },
})
export const isChild = (request: Request) => request.text.includes("You are a subagent spawned by another session")
export const lastRole = (request: Request) => request.messages.at(-1).role

/** A sub-agent that wants to delete its folder, and says at the end what came of it. */
export const child = (request: Request): Turn => {
  const name = request.text.match(/TASK remove (\w+)/)![1]!
  if (lastRole(request) === "tool") return { text: `DELETED ${name}` }
  if (words(request.messages.at(-1)).startsWith("No.")) return { text: `KEPT ${name}: the user did not agree` }
  return remove(name)
}

export async function start(model: (request: Request) => Turn, names: string[]) {
  const box = await sandbox()
  const server = gateway(model)
  for (const name of names) await mkdir(path.join(box.project, `data-${name}`))
  const env = { RUFA_API_BASE_URL: server.url, RUFA_CODER_CONFIG_CONTENT: JSON.stringify(everything) }
  return {
    box,
    server,
    env,
    exists: (name: string) => existsSync(path.join(box.project, `data-${name}`)),
    answers: () => server.requests.filter((request) => request.header?.includes("user-answer")),
    async [Symbol.asyncDispose]() {
      server.stop()
      await box[Symbol.asyncDispose]()
    },
  }
}

export const until = async <T>(read: () => Promise<T | undefined | false> | T | undefined | false, what: string) => {
  const end = Date.now() + 25_000
  while (Date.now() < end) {
    const value = await read()
    if (value) return value
    await Bun.sleep(50)
  }
  throw new Error(`Timed out waiting for ${what}`)
}

export async function open(setup: Awaited<ReturnType<typeof start>>) {
  const cli = await setup.box.serve(setup.env)
  const create = async () => (await cli.api("POST", "/api/session", {})).data.id as string
  const id = await create()
  const pending = async (): Promise<any[]> => (await cli.api("GET", "/api/form")).data
  return {
    ...cli,
    id,
    create,
    pending,
    send: (text: string, session = id) => cli.api("POST", `/api/session/${session}/prompt`, { text }),
    question: (text: string) =>
      until(
        async () => (await pending()).find((form) => form.metadata?.message?.includes(text)),
        `the question about ${text}`,
      ),
    answer: (form: any, answer: string) =>
      cli.api("POST", `/api/session/${form.sessionID}/form/${form.id}/reply`, { answer: { answer } }),
    texts: async (session = id) =>
      ((await cli.api("GET", `/api/session/${session}/message?order=asc&limit=200`)).data as any[])
        .map((message) => message.text ?? (message.content ?? []).map((part: any) => part.text ?? "").join(""))
        .join("\n"),
  }
}

/** A main agent that starts the sub-agents and repeats what they report. */
export const lead =
  (...calls: Turn["calls"] & object) =>
  (request: Request): Turn => {
    if (isChild(request)) return child(request)
    if (request.messages.some((message) => message.role === "tool")) return { text: "REPORTED" }
    return { calls }
  }
