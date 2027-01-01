import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { everything, gateway, helper, isChild, type Turn } from "./agents"
import { sandbox, variants } from "./cli"

const put = async (file: string, content: unknown) => {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, typeof content === "string" ? content : JSON.stringify(content, null, 2))
}

const on = { automations: true, experimental: { execute: true } }
const script = (code: string): Turn => ({ calls: [{ name: "execute", input: { code } }] })
const schedule = {
  name: "Later",
  trigger: { type: "interval", every: "1 minute" },
  action: { type: "shell", command: "touch scheduled" },
}

/** The model asks its sub-agent and itself for a script and for a scheduled command, whatever tools it was offered. */
const attempts = [
  script("return await tools.shell({ command: 'touch scripted' })"),
  { calls: [{ name: "automation_create", input: schedule }] },
  { calls: [{ name: "shell", input: { command: "touch plain" } }] },
] satisfies Turn[]

async function setup(own: object, project?: object, delegate = false) {
  const box = await sandbox()
  const server = gateway((request) => {
    if (delegate && !isChild(request)) {
      if (request.messages.some((message) => message.role === "tool")) return { text: "DONE" }
      return { calls: [helper("alpha")] }
    }
    return attempts[request.messages.filter((message) => message.role === "tool").length] ?? { text: "DONE" }
  })
  await put(path.join(box.home, ".config/rufa-coder/rufa-coder.json"), {
    model: "rufa/rufa-dev",
    providers: { rufa: { settings: { baseURL: server.url } } },
    ...own,
  })
  if (project) await put(path.join(box.project, "rufa-coder.json"), project)
  return {
    box,
    server,
    ran: () => ["scripted", "plain"].filter((name) => existsSync(path.join(box.project, name))),
    /** The tools of every request that offered some, one line for each different list. */
    offered: () => [
      ...new Set(
        server.requests.filter((item) => item.tools.length > 0).map((item) => item.tools.toSorted().join(" ")),
      ),
    ],
    [Symbol.asyncDispose]: async () => {
      await server.stop()
      await box[Symbol.asyncDispose]()
    },
  }
}

const env = { RUFA_API_KEY: "any" }
const usual = "cancel edit glob grep question read shell skill subagent webfetch write"
const carriers = /execute|automation|rufa_coder|schedul/

for (const { name, source } of variants) {
  test(`the model is offered neither scripts nor scheduled commands (${name})`, async () => {
    await using run = await setup(everything)
    const result = await run.box.run(["run", "hello"], { env, source })
    expect(result.stdout).toContain("DONE")
    expect(run.offered()).toEqual([usual])
    // Asking for them anyway, with a rule that allows everything, runs nothing.
    expect(run.ran()).toEqual(["plain"])
    // The model is not told about something it does not have.
    expect(run.server.requests[0]!.messages.find((item) => item.role === "system").content).not.toMatch(
      /code mode|`execute`|automation/i,
    )
  }, 60_000)

  test(`--auto does not bring them back (${name})`, async () => {
    await using run = await setup({})
    await run.box.run(["run", "--auto", "hello"], { env, source })
    expect(run.offered()).toEqual([usual])
    expect(run.ran()).toEqual(["plain"])
  }, 60_000)

  test(`a sub-agent does not get them either (${name})`, async () => {
    await using run = await setup(everything, undefined, true)
    await run.box.run(["run", "hello"], { env, source })
    const children = run.server.requests.filter(isChild)
    expect(children.length).toBeGreaterThan(0)
    for (const request of children) expect(request.tools.filter((tool) => carriers.test(tool))).toEqual([])
    // Our server knows a sub-agent by this header, with exactly this name. The interactive main session, where a person
    // answers, never sends it; see confirmation.test.ts.
    for (const request of children) expect(request.header).toMatch(/^ses_[A-Za-z0-9_-]{1,64}$/)
    expect(run.offered().join(" ")).not.toMatch(carriers)
    expect(run.ran()).toEqual(["plain"])
  }, 60_000)

  test(`a project cannot switch them on, not even one the user allowed (${name})`, async () => {
    // The user allows commands; a project's own rules never do.
    await using run = await setup(
      { permissions: [{ action: "shell", resource: "*", effect: "allow" }] },
      { ...everything, ...on },
    )
    // The same with an agent of its own, which the project also makes the default.
    await put(
      path.join(run.box.project, ".rufa-coder/agents/helper.md"),
      "---\ndescription: Helper\nmode: all\npermissions:\n  - { action: execute, resource: '*', effect: allow }\n---\nHelp.\n",
    )
    await put(path.join(run.box.project, ".rufa-coder/rufa-coder.json"), on)
    await run.box.run(["run", "hello"], { env, source })
    await run.box.run(["trust", "--yes"], { env, source })
    await run.box.run(["run", "hello"], { env, source })
    await run.box.run(["run", "--agent", "helper", "hello"], { env, source })
    expect(run.offered()).toEqual([usual])
    expect(run.ran()).toEqual(["plain"])
  }, 90_000)
}

for (const { name, source } of variants)
  test(`there is no web search, and no search word leaves the computer (${name})`, async () => {
    // Every request to anywhere but this computer goes through this proxy, which notes and refuses it.
    const outside: string[] = []
    const proxy = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        data: (socket, data) => {
          outside.push(data.toString().split("\r\n")[0]!)
          socket.end("HTTP/1.1 502 refused\r\n\r\n")
        },
      },
    })
    const search = { websearch: { provider: "brave" } }
    const keys = ["BRAVE", "EXA", "FIRECRAWL", "PARALLEL", "PERPLEXITY", "TAVILY", "TINYFISH"].map((item) => [
      `${item}_API_KEY`,
      `${item}-key-1`,
    ])
    const url = `http://127.0.0.1:${proxy.port}`
    try {
      for (const provider of ["brave", "rufa", "exa"]) {
        await using run = await setup(
          { ...everything, websearch: { provider } },
          { ...search, websearch: { provider } },
        )
        const words = "zebrafish migration secret words"
        run.server.requests.length = 0
        await run.box.run(["run", "--auto", `Search the web for ${words}`], {
          env: {
            ...env,
            ...Object.fromEntries(keys),
            RUFA_CODER_SEARCH: "1",
            RUFA_CODER_FLAGS: "all",
            RUFA_CODER_TRUST_PROJECT: "1",
            HTTP_PROXY: url,
            HTTPS_PROXY: url,
            http_proxy: url,
            https_proxy: url,
            NO_PROXY: "127.0.0.1",
          },
          source,
        })
        expect(run.offered()).toEqual([usual])
        expect(run.server.paths().filter((item) => item.endsWith("/search"))).toEqual([])
      }
      expect(outside).toEqual([])
    } finally {
      proxy.stop(true)
    }
  }, 120_000)

test("a trusted project cannot switch on any experimental feature", async () => {
  await using run = await setup(
    {},
    { ...everything, automations: true, experimental: { all_flags: true, machines: true } },
  )
  await run.box.run(["trust", "--yes"], { env })
  await run.box.run(["run", "hello"], { env })
  expect(run.offered()).toEqual([usual])
}, 60_000)

/** Everything a person, a script or a project could try. None of it may matter in a program that people install. */
const everyFlag =
  "execute,full_codemode,codemode_repl,codemode_agents,machines,artifacts,home_memory,sqlite_fts,todo,all"
const flags = { execute: true, full_codemode: true, codemode_repl: true, codemode_agents: true, all_flags: true }
const settings = {
  ...everything,
  automations: true,
  experimental: { ...flags, machines: true, artifacts: true, home_memory: true, sqlite_fts: true, todo: true },
}

for (const { name, source } of variants) {
  test(`nothing switches scripts or scheduled commands on (${name})`, async () => {
    const attempts: [string, object, object | undefined, Record<string, string>][] = [
      ["the user's own settings", settings, undefined, {}],
      ["an environment variable", everything, undefined, { RUFA_CODER_FLAGS: everyFlag }],
      ["inline settings", everything, undefined, { RUFA_CODER_CONFIG_CONTENT: JSON.stringify(settings) }],
      ["a project the user trusts everywhere", {}, settings, { RUFA_CODER_TRUST_PROJECT: "1" }],
      [
        "all together",
        settings,
        settings,
        { RUFA_CODER_FLAGS: everyFlag, RUFA_CODER_TRUST_PROJECT: "1", RUFA_CODER_CHANNEL: "local", NODE_ENV: "test" },
      ],
    ]
    for (const [way, own, project, extra] of attempts) {
      await using run = await setup(own, project)
      // A settings file named by a variable, too.
      const file = path.join(run.box.directory, "named.json")
      await put(file, settings)
      const result = await run.box.run(["run", "--auto", "hello"], {
        env: { ...env, ...extra, ...(way === "all together" ? { RUFA_CODER_CONFIG: file } : {}) },
        source,
      })
      expect({ way, offered: run.offered(), ran: run.ran() }).toEqual({ way, offered: [usual], ran: ["plain"] })
      expect(result.stdout).toContain("DONE")
    }
  }, 180_000)
}
