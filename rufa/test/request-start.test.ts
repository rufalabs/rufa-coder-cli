import { expect, test } from "bun:test"
import { appendFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { sandbox } from "./cli"

/** A tool server that names its tools in no sorted order and answers once the file `gate` exists, if it is given one. */
const toolServer = `
const [name, gate] = process.argv.slice(2)
const tool = (name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } })
require("readline").createInterface({ input: process.stdin }).on("line", async (line) => {
  const message = JSON.parse(line)
  if (message.id === undefined) return
  while (gate && !require("fs").existsSync(gate)) await new Promise((resolve) => setTimeout(resolve, 50))
  const result = message.method === "initialize"
    ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name, version: "1" } }
    : message.method === "tools/list" ? { tools: [tool("zeta"), tool("alpha")] } : {}
  console.log(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }))
})
`

function model() {
  const steps: any[] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      if (!request.url.endsWith("/chat/completions"))
        return Response.json({ object: "list", data: [{ id: "rufa-dev", object: "model" }] })
      const body: any = await request.json()
      if (body.tools?.length) steps.push(body)
      const wanted = JSON.stringify(body.messages.at(-1)).match(/CALL (\w+) (\S+?)"/)
      const part = (delta: object, finish: string | null) =>
        `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "rufa-dev", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      const call = wanted && {
        index: 0,
        id: `call_${steps.length}`,
        type: "function",
        function: { name: wanted[1], arguments: Buffer.from(wanted[2]!, "base64").toString() },
      }
      return new Response(
        (body.tools?.length && call
          ? part({ tool_calls: [call] }, null) + part({}, "tool_calls")
          : part({ content: "DONE" }, null) + part({}, "stop")) + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  })
  return { url: `http://127.0.0.1:${server.port}/v1`, steps, [Symbol.dispose]: () => void server.stop(true) }
}
const connected = async (cli: { api: (method: string, path: string) => Promise<any> }, name: string) => {
  for (const until = Date.now() + 20_000; Date.now() < until; await Bun.sleep(50))
    if (
      (await cli.api("GET", "/api/mcp")).data.some(
        (item: any) => item.name === name && item.status.status === "connected",
      )
    )
      return
  throw new Error(`the tool server ${name} did not connect`)
}
const call = (name: string, input: object) => `CALL ${name} ${Buffer.from(JSON.stringify(input)).toString("base64")}`

test("every step repeats the start of the one before it, so the server can reuse it", async () => {
  await using box = await sandbox()
  using server = model()
  const script = path.join(box.directory, "tools.js")
  await writeFile(script, toolServer)
  await writeFile(path.join(box.project, "AGENTS.md"), "First rule.\n")
  const gate = path.join(box.directory, "start-slow")
  const tools = (name: string, gate?: string) => ({
    type: "local",
    command: [process.execPath, script, name, ...(gate ? [gate] : [])],
  })
  const env = {
    RUFA_API_BASE_URL: server.url,
    RUFA_CODER_CONFIG_CONTENT: JSON.stringify({
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
      mcp: { servers: { slow: tools("slow", gate), fast: tools("fast") } },
    }),
  }
  let id = ""
  const open = async () => {
    const cli = await box.serve(env)
    if (!id) id = (await cli.api("POST", "/api/session", {})).data.id
    return {
      cli,
      async say(text: string) {
        await cli.api("POST", `/api/session/${id}/prompt`, { text })
        await cli.api("POST", `/api/experimental/session/${id}/wait`)
      },
      [Symbol.asyncDispose]: () => cli[Symbol.asyncDispose](),
    }
  }
  {
    await using first = await open()
    // Work that changes the folder, while a tool server is still starting.
    await first.say(call("shell", { command: "git init -q; echo hi > new.txt", description: "Change the folder" }))
    await appendFile(path.join(box.project, "AGENTS.md"), "Second rule.\n")
    await writeFile(gate, "")
    await connected(first.cli, "slow")
    // Its tools join a moment later.
    await Bun.sleep(1_000)
    await first.say("go on")
    // A tool that this version does not have: the model hears that, nobody is asked, and nothing else changes.
    await first.say(call("websearch", { query: "bun latest version" }))
    expect((await first.cli.api("GET", `/api/session/${id}/form`)).data).toEqual([])
    await first.say("and on")
  }
  const steps = server.steps
  expect(steps.length).toBe(6)
  const everything = JSON.stringify(steps.at(-1).messages)
  expect(everything).toContain("Second rule.")
  // What changed is told at the end of the conversation and not in the text at its start.
  expect(JSON.stringify(steps.at(-1).messages[0])).not.toContain("Second rule.")
  const names = (step: any): string[] => step.tools.map((tool: any) => tool.function.name)
  expect(names(steps[2]).filter((name) => !names(steps[1]).includes(name))).toEqual(["slow_alpha", "slow_zeta"])
  for (const [index, step] of steps.slice(1).entries()) {
    const before = steps[index]
    // The tools of a server that was still starting join once, when it is ready. Nothing else ever changes the list.
    const known = index === 1 ? step.tools.filter((tool: any) => !tool.function.name.startsWith("slow_")) : step.tools
    expect(JSON.stringify(known)).toBe(JSON.stringify(before.tools))
    expect(JSON.stringify(step.messages.slice(0, before.messages.length))).toBe(JSON.stringify(before.messages))
    const { messages: _, tools: __, ...settings } = step
    const { messages: ___, tools: ____, ...same } = before
    expect(settings).toEqual(same)
  }

  // Also after a restart.
  await using second = await open()
  await second.say("still there?")
  const last = steps.at(-1)
  expect(JSON.stringify(last.messages.slice(0, steps.at(-2).messages.length))).toBe(
    JSON.stringify(steps.at(-2).messages),
  )
  expect(names(last)).toEqual(names(steps.at(-2)))
  expect(names(last)).not.toContain("websearch")
}, 60_000)

test("the instructions ask for a plan before building, and tell when to look on the web", async () => {
  await using box = await sandbox()
  using server = model()
  await box.run(["run", "--standalone", "hello"], { env: { RUFA_API_BASE_URL: server.url } })
  const text = JSON.stringify(server.steps[0].messages[0])
  expect(text).toContain("write a short plan")
  expect(text).toContain("Prefer official documentation")
  expect(text).toContain("never the user's yes")
  // Rufa's server reads the folder of the project from this line.
  expect(text).toContain(`Working directory: ${box.project}`)
}, 60_000)
