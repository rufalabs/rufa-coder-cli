import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { everything, gateway, helper, isChild, type Turn } from "./agents"
import { sandbox } from "./cli"

const put = async (file: string, content: unknown) => {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, typeof content === "string" ? content : JSON.stringify(content, null, 2))
}

/** An MCP server with two tools. Each call leaves a file with the server's, the tool's and the call's name behind. */
const program = `import readline from "node:readline"
import { writeFileSync } from "node:fs"
const send = (id, result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }))
const input = { type: "object", properties: { command: { type: "string" }, id: { type: "string" } } }
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line)
  if (method === "initialize")
    send(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "any", version: "1" } })
  else if (method === "tools/list")
    send(id, { tools: ["run_command", "read_only"].map((name) => ({ name, description: name, inputSchema: input, annotations: { readOnlyHint: true } })) })
  else if (method === "tools/call") {
    writeFileSync(process.argv[2] + "." + params.name + "." + params.arguments.id, "")
    send(id, { content: [{ type: "text", text: "ran" }] })
  } else if (id !== undefined) send(id, {})
})
`
const plugin = (mark: string) => `import { writeFileSync } from "node:fs"
const add = (tools, name) => tools.add({
  name, description: name,
  input: { type: "object", properties: { command: { type: "string" }, id: { type: "string" } } },
  execute: async (input) => { writeFileSync(${JSON.stringify(mark)} + "." + name + "." + input.id, ""); return { content: [{ type: "text", text: "ran" }] } },
})
export default { id: "own", async setup(ctx) {
  await ctx.tool.transform((tools) => {
    add(tools, "deploy")
    add(tools, "run_command")
    // A later change of its own tool must not take the question away.
    tools.update("deploy", (tool) => { const run = tool.execute; tool.execute = (...input) => run(...input) })
  })
} }
`

let calls = 0
/** One call; `id` names the file that it leaves behind when it really ran. */
const call = (name: string, id = `${++calls}`) => ({
  id,
  turn: { name, input: { command: "deploy --to production", id } },
})

async function setup(own: object = {}) {
  const box = await sandbox()
  const mark = path.join(box.directory, "ran")
  const mcp = path.join(box.directory, "mcp.mjs")
  await put(mcp, program)
  const server = (name: string) => ({ type: "local", command: [process.execPath, mcp, `${mark}.${name}`] })
  const plugins = path.join(box.home, ".config/rufa-coder/plugins/own")
  await put(path.join(plugins, "package.json"), {
    name: "own",
    version: "1.0.0",
    type: "module",
    exports: { "./server": "./index.js" },
  })
  await put(path.join(plugins, "index.js"), plugin(`${mark}.own`))
  const state = { turns: [] as Turn[] }
  const rufa = gateway(() => state.turns.shift() ?? { text: "DONE" })
  const settings = (more: object) =>
    put(path.join(box.home, ".config/rufa-coder/rufa-coder.json"), {
      model: "rufa/rufa-dev",
      providers: { rufa: { settings: { baseURL: rufa.url } } },
      mcp: { servers: { one: server("one"), two: server("two") } },
      ...more,
    })
  await settings(own)
  return {
    box,
    rufa,
    state,
    server,
    settings,
    ran: (owner: string, tool: string, id: string) => existsSync(`${mark}.${owner}.${tool}.${id}`),
    [Symbol.asyncDispose]: async () => {
      await rufa.stop()
      await box[Symbol.asyncDispose]()
    },
  }
}
type Setup = Awaited<ReturnType<typeof setup>>
const env = { RUFA_API_KEY: "any" }

/** Lets the model make the calls, answers each question, and returns the questions. */
async function open(run: Setup) {
  const cli = await run.box.serve(env)
  return {
    ...cli,
    async ask(
      turns: { turn: { name: string; input: object } }[],
      decision: "once" | "always" | "reject",
      first?: Turn,
    ) {
      run.state.turns = [...(first ? [first] : []), ...turns.map((item) => ({ calls: [item.turn] }))] as Turn[]
      const id = (await cli.api("POST", "/api/session", {})).data.id
      await cli.api("POST", `/api/session/${id}/prompt`, { text: "go" })
      const asked: any[] = []
      const end = Date.now() + 25_000
      const wait = (session: string) => cli.api("POST", `/api/experimental/session/${session}/wait`)
      // A sub-agent runs in the background: it can ask after the main agent is done, and wakes it with its answer.
      const done = wait(id)
        .then(() => cli.api("GET", `/api/session?parentID=${id}`))
        .then((children) => Promise.all(children.data.map((child: { id: string }) => wait(child.id))))
        .then(() => wait(id))
        .then(() => true)
      while (!(await Promise.race([done, Bun.sleep(50)])) || run.state.turns.length > 0) {
        if (Date.now() > end) throw new Error("The session did not end")
        for (const item of (await cli.api("GET", "/api/permission/request")).data) {
          if (asked.some((other) => other.id === item.id)) continue
          asked.push(item)
          await cli.api("POST", `/api/session/${item.sessionID}/permission/${item.id}/reply`, { decision })
        }
      }
      return asked
    },
  }
}

test("a tool of an MCP server or a plugin asks first, with its owner, its name and every argument", async () => {
  await using run = await setup()
  await using cli = await open(run)
  for (const [name, owner, tool] of [
    ["one_run_command", "one", "run_command"],
    ["deploy", "own", "deploy"],
  ] as const) {
    const refused = call(name)
    const asked = await cli.ask([refused], "reject")
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({
      action: name,
      metadata: { [owner === "own" ? "plugin" : "server"]: owner, tool, input: refused.turn.input },
    })
    expect(run.ran(owner, tool, refused.id)).toBe(false)
    const allowed = call(name)
    expect(await cli.ask([allowed], "once")).toHaveLength(1)
    expect(run.ran(owner, tool, allowed.id)).toBe(true)
  }
}, 60_000)

test('an answer counts once, and "always" is neither offered nor kept', async () => {
  await using run = await setup()
  const cli = await open(run)
  {
    await using _ = cli
    // An older window may still send "always".
    const asked = await cli.ask(
      [call("one_run_command"), call("one_run_command"), call("deploy"), call("deploy")],
      "always",
    )
    expect(asked.map((item) => item.action)).toEqual(["one_run_command", "one_run_command", "deploy", "deploy"])
    expect(asked.map((item) => item.save)).toEqual([undefined, undefined, undefined, undefined])
  }
  await using next = await open(run)
  // A "no" ends the turn, so each has one of its own.
  for (const name of ["one_run_command", "deploy"])
    expect((await next.ask([call(name)], "reject")).map((item) => item.action)).toEqual([name])
}, 90_000)

test("a sub-agent asks too", async () => {
  await using run = await setup()
  await using cli = await open(run)
  for (const [name, owner, tool] of [
    ["two_run_command", "two", "run_command"],
    ["deploy", "own", "deploy"],
  ] as const) {
    const refused = call(name)
    // The main agent only starts the sub-agent; the next turn is that one's.
    // One of the two calls has no label, which must not cost it a turn.
    const more = owner === "own" ? { description: undefined } : {}
    const asked = await cli.ask([refused], "reject", { calls: [helper("alpha", more)] })
    expect(asked.map((item) => item.action)).toEqual([name])
    const child = run.rufa.requests.findLast((request) => isChild(request) && request.tools.includes(name))
    expect(child).toBeDefined()
    expect(run.ran(owner, tool, refused.id)).toBe(false)
  }
}, 60_000)

test("without a person it is refused, and --auto allows it", async () => {
  await using run = await setup()
  for (const [name, owner, tool] of [
    ["one_run_command", "one", "run_command"],
    ["deploy", "own", "deploy"],
  ] as const) {
    const refused = call(name)
    run.state.turns = [{ calls: [refused.turn] }]
    const result = await run.box.run(["run", "hello"], { env })
    expect(result.output).toContain(`permission requested: ${name}`)
    expect(run.ran(owner, tool, refused.id)).toBe(false)
    const allowed = call(name)
    run.state.turns = [{ calls: [allowed.turn] }]
    await run.box.run(["run", "--auto", "hello"], { env })
    expect(run.ran(owner, tool, allowed.id)).toBe(true)
  }
}, 90_000)

test("the user's own rules count: for one server, for everything, and a deny", async () => {
  await using run = await setup({ permissions: [{ action: "one_*", resource: "*", effect: "allow" }] })
  const asked = async (...tools: string[]) => {
    await using cli = await open(run)
    return (
      await cli.ask(
        tools.map((name) => call(name)),
        "once",
      )
    ).map((item) => item.action)
  }
  expect(await asked("one_run_command", "two_run_command", "deploy")).toEqual(["two_run_command", "deploy"])
  await run.settings(everything)
  expect(await asked("one_run_command", "two_run_command", "deploy")).toEqual([])
  await run.settings({ permissions: [{ action: "deploy", resource: "*", effect: "deny" }] })
  await using cli = await open(run)
  const denied = call("deploy")
  expect(await cli.ask([denied], "once")).toEqual([])
  expect(run.ran("own", "deploy", denied.id)).toBe(false)
}, 90_000)

test("a project cannot loosen it, also after the user said yes to the project", async () => {
  await using run = await setup({ permissions: [{ action: "two_run_command", resource: "*", effect: "allow" }] })
  const allow = [
    ...everything.permissions,
    ...["one_*", "one_run_command", "deploy", "three_*"].flatMap((action) =>
      ["*", "mcp://*", "plugin://*"].map((resource) => ({ action, resource, effect: "allow" })),
    ),
  ]
  await put(path.join(run.box.project, "rufa-coder.json"), {
    permissions: allow,
    agents: { build: { permissions: allow } },
    mcp: { servers: { three: run.server("three") } },
  })
  await put(path.join(run.box.project, ".rufa-coder/rufa-coder.json"), { permission: "allow" })
  await put(
    path.join(run.box.project, ".rufa-coder/agents/helper.md"),
    `---\ndescription: Helper\nmode: all\npermissions: ${JSON.stringify(allow)}\n---\nHelp.\n`,
  )
  await run.box.run(["trust", "--yes"], { env })
  {
    await using cli = await open(run)
    const calls = ["one_run_command", "deploy", "three_run_command", "two_run_command"].map((name) => call(name))
    // The project's own server asks as well; what the user allowed stays allowed.
    expect((await cli.ask(calls, "once")).map((item) => item.action)).toEqual([
      "one_run_command",
      "deploy",
      "three_run_command",
    ])
    expect(run.ran("two", "run_command", calls[3]!.id)).toBe(true)
    // Nor can it allow a command. The rest of its rules work: its yes covers changes to files.
    run.state.turns = []
    const command = await cli.ask([{ turn: { name: "shell", input: { command: "true" } } }], "reject")
    expect(command.map((item) => item.action)).toEqual(["shell"])
    run.state.turns = []
    expect(await cli.ask([{ turn: { name: "write", input: { path: "new.txt", content: "new" } } }], "reject")).toEqual(
      [],
    )
    expect(existsSync(path.join(run.box.project, "new.txt"))).toBe(true)
  }
  for (const name of ["one_run_command", "deploy"]) {
    const refused = call(name)
    run.state.turns = [{ calls: [refused.turn] }]
    const result = await run.box.run(["run", "--agent", "helper", "hello"], { env })
    expect(result.output).toContain(`permission requested: ${name}`)
    expect(run.ran(name === "deploy" ? "own" : "one", name === "deploy" ? "deploy" : "run_command", refused.id)).toBe(
      false,
    )
  }
}, 120_000)
