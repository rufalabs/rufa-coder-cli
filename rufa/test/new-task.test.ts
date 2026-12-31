import { expect, test } from "bun:test"
import path from "node:path"
import { sandbox } from "./cli"
import { isCheck, mock, type MockOptions } from "./mock"

const until = async <T>(read: () => Promise<T | undefined> | T | undefined, what: string) => {
  const end = Date.now() + 20_000
  while (Date.now() < end) {
    const value = await read()
    if (value !== undefined && value !== false) return value
    await Bun.sleep(50)
  }
  throw new Error(`Timed out waiting for ${what}`)
}

/** A session with one finished exchange that the model reports as `promptTokens` long. */
async function session(options: MockOptions, config: Record<string, unknown> = {}) {
  const box = await sandbox()
  const state: MockOptions = { promptTokens: 180_000, ...options }
  const server = mock(state)
  const cli = await box.serve({ RUFA_API_BASE_URL: server.url, RUFA_CODER_CONFIG_CONTENT: JSON.stringify(config) })
  const id = (await cli.api("POST", "/api/session", {})).data.id as string
  const base = `/api/session/${id}`
  const messages = async (): Promise<any[]> => (await cli.api("GET", `${base}/message?order=asc&limit=200`)).data
  const forms = async (): Promise<any[]> => (await cli.api("GET", `${base}/form`)).data
  /** Fails instead of waiting for ever when the session asks something the test did not expect. */
  const idle = async () => {
    const done = cli.api("POST", `/api/experimental/session/${id}/wait`).then(() => true)
    while (!(await Promise.race([done, Bun.sleep(300)])))
      for (const form of await forms()) throw new Error(`Unexpected question: ${form.title}`)
  }
  const send = (text: string) => cli.api("POST", `${base}/prompt`, { text })
  const run = async (text: string) => {
    await send(text)
    await idle()
  }
  await run("Fix the login bug, the secret word is PINEAPPLE-7431")
  return {
    ...cli,
    box,
    base,
    state,
    messages,
    forms,
    idle,
    send,
    run,
    form: () => until(async () => (await forms())[0], "the question"),
    answer: async (choice: string) => {
      const form = await until(async () => (await forms())[0], "the question")
      await cli.api("POST", `${base}/form/${form.id}/reply`, { answer: { choice } })
      await idle()
    },
    /** Requests for the agent's own work: no checks, summaries or titles. */
    turns: () =>
      server
        .chats()
        .map((chat) => chat.body)
        .filter((body) => body.tools?.length && !JSON.stringify(body.messages.at(-1)).includes("MUST summarize")),
    checks: () => server.chats().filter((chat) => isCheck(chat.body)),
    compactions: async () => (await messages()).filter((message) => message.type === "compaction"),
    [Symbol.asyncDispose]: async () => {
      await cli[Symbol.asyncDispose]()
      await server[Symbol.asyncDispose]()
      await box[Symbol.asyncDispose]()
    },
  }
}

const text = (body: any) => JSON.stringify(body.messages)
const NEW = 'Neie Projet: "Ënner-Säit" bauen,\n  mat  zwee Leerzeichen & émojis 🍍 — genee esou'

test("a new task is held, asked about, compacted, and then starts with the message word for word", async () => {
  await using it = await session({ check: "NEW" })
  await it.send(NEW)
  const form = await it.form()
  expect(form.fields[0].description).toContain("This looks like a new task")
  expect(form.fields[0].description).toContain("180K tokens")
  expect(form.fields[0].options.map((option: any) => option.label)).toEqual([
    "Yes, always do this",
    "Just this time",
    "Keep going",
  ])
  // Held: nothing about it reached the agent yet.
  expect(it.turns().some((body) => text(body).includes("Ënner"))).toBe(false)
  await it.answer("once")

  const messages = await it.messages()
  expect(messages.findLast((message) => message.type === "user").text).toBe(NEW)
  const [compaction] = await it.compactions()
  expect(compaction.status).toBe("completed")
  expect(compaction.metadata.task).toMatchObject({ cause: "new-task", automatic: false })
  expect(compaction.metadata.task.before).toBeGreaterThanOrEqual(180_000)
  expect(compaction.metadata.task.after).toBeLessThan(30_000)
  const last = it.turns().at(-1)
  expect(text(last)).toContain("MOCK SUMMARY")
  expect(JSON.stringify(last.messages.at(-1))).toContain(JSON.stringify(NEW).slice(1, -1))
  // "Just this time" is not remembered.
  expect(await Bun.file(path.join(it.box.home, ".config/rufa-coder/rufa-coder.jsonc")).exists()).toBe(false)

  // The check is one small request: low effort, no tools, under 2K tokens.
  const [check] = it.checks()
  expect(it.checks()).toHaveLength(1)
  expect(check.body.tools ?? []).toEqual([])
  expect(check.body.reasoning_effort).toBe("low")
  expect(text(check.body).length / 3).toBeLessThan(2_000)
}, 60_000)

test("a follow-up, an unclear answer, a short message and a short session stay quiet", async () => {
  await using it = await session({ check: "SAME" })
  await it.run("Now also add a test for the login fix please")
  for (const check of ["UNSURE", "This is NEW, I think", ""]) {
    it.state.check = check
    await it.run("Now also add a test for the login fix please")
  }
  const asked = it.checks().length
  expect(asked).toBe(4)
  it.state.check = "NEW"
  await it.run("ok weiter")
  it.state.promptTokens = 40_000
  await it.run("ok weiter")
  expect(it.checks().length).toBe(asked)
  await it.run("Write a completely different program in Rust")
  expect(it.checks().length).toBe(asked)
  expect(await it.compactions()).toEqual([])
}, 60_000)

test("'Keep going' starts the message at once and is quiet for that task", async () => {
  await using it = await session({ check: "NEW" })
  await it.send(NEW)
  await it.answer("keep")
  expect(text(it.turns().at(-1))).toContain("PINEAPPLE-7431")
  const asked = it.checks().length
  await it.run("Please make the second page of it blue")
  expect(it.checks().length).toBe(asked)
  expect(await it.compactions()).toEqual([])
  // Much later another task is worth a question again.
  it.state.promptTokens = 220_000
  await it.run("Please make the third page of it blue")
  await it.send("Now write the release notes for another project")
  expect((await it.form()).title).toBe("New task")
  await it.answer("keep")
}, 60_000)

test("'Yes, always do this' is remembered and can be switched off", async () => {
  await using it = await session({ check: "NEW" })
  await it.send(NEW)
  await it.answer("always")
  expect(await Bun.file(path.join(it.box.home, ".config/rufa-coder/rufa-coder.jsonc")).text()).toContain(
    '"new_task": "always"',
  )
  // Back to a long conversation, then a further task: no question this time.
  await it.api("POST", `${it.base}/compact/undo`)
  await it.run("ok weiter")
  await it.run("Write the release notes for another project now")
  const compaction = (await it.compactions()).at(-1)
  expect(compaction.status).toBe("completed")
  expect(compaction.metadata.task.automatic).toBe(true)

  await it.api("PATCH", "/api/experimental/config", { compaction: { new_task: "off" } })
  await it.api("POST", `${it.base}/compact/undo`)
  await it.run("ok weiter")
  const checks = it.checks().length
  await it.run("And now build a game about pineapples in Godot")
  expect(it.checks().length).toBe(checks)
}, 60_000)

test("undo brings the full conversation back, and a refused undo says why", async () => {
  await using it = await session({ check: "NEW" })
  await expect(it.api("POST", `${it.base}/compact/undo`)).rejects.toThrow("409")
  await it.send(NEW)
  await it.answer("once")
  expect(text(it.turns().at(-1))).toContain("MOCK SUMMARY")
  await it.api("POST", `${it.base}/compact/undo`)
  await it.run("ok weiter")
  const last = text(it.turns().at(-1))
  expect(last).not.toContain("MOCK SUMMARY")
  expect(last).toContain("PINEAPPLE-7431")
  expect(last).toContain("Ënner-Säit")
  expect((await it.compactions())[0]).toMatchObject({ status: "failed", error: { type: "compaction.undone" } })
}, 60_000)

test("a summary that fails leaves the full conversation and the message", async () => {
  await using it = await session({ check: "NEW", summary: "fail" })
  await it.send(NEW)
  await it.answer("once")
  const [compaction] = await it.compactions()
  expect(compaction.status).toBe("failed")
  expect(compaction.error.message).toContain("starts with the full conversation")
  const last = it.turns().at(-1)
  expect(text(last)).toContain("PINEAPPLE-7431")
  expect(JSON.stringify(last.messages.at(-1))).toContain("Ënner-Säit")
  expect((await it.messages()).findLast((message) => message.type === "user").text).toBe(NEW)
}, 60_000)

test("stopping halfway through a summary keeps the message and the conversation", async () => {
  await using it = await session({ check: "NEW", summary: "hang" })
  await it.send(NEW)
  const form = await it.form()
  await it.api("POST", `${it.base}/form/${form.id}/reply`, { answer: { choice: "once" } })
  await until(async () => (await it.compactions())[0], "the compaction")
  await it.api("POST", `${it.base}/interrupt`)
  await it.idle()
  it.state.summary = undefined
  const inbox = (await it.api("GET", `${it.base}/inbox`)).data
  const kept = JSON.stringify([...inbox, ...(await it.messages())])
  expect(kept).toContain("Ënner-Säit")
  expect((await it.compactions())[0].status).toBe("failed")
  it.state.check = "SAME"
  await it.run("ok weiter")
  expect(text(it.turns().at(-1))).toContain("PINEAPPLE-7431")
  expect(text(it.turns().at(-1))).toContain("Ënner-Säit")
}, 60_000)

test("after compacting, the model can find an old detail", async () => {
  await using it = await session({ check: "NEW", command: undefined })
  expect(JSON.stringify(it.turns().at(-1).tools)).not.toContain("conversation_history")
  // Enough follow-ups that the first message is no longer kept beside the summary.
  it.state.check = "SAME"
  for (const index of [1, 2, 3]) await it.run(`Follow-up ${index} ${"about the login code ".repeat(400)}`)
  it.state.check = "NEW"
  it.state.lookup = "secret PINEAPPLE"
  await it.send(NEW)
  await it.answer("once")
  const turns = it.turns()
  expect(text(turns.at(-2))).not.toContain("PINEAPPLE-7431")
  expect(text(turns.at(-2))).toContain("conversation_history tool to look something up")
  expect(JSON.stringify(turns.at(-1).messages.findLast((message: any) => message.role === "tool"))).toContain(
    "PINEAPPLE-7431",
  )
}, 60_000)

test("a long conversation is mentioned once at 256K, and again only after another 128K", async () => {
  await using it = await session(
    { check: "SAME", promptTokens: 270_000 },
    { providers: { rufa: { models: { "rufa-dev": { limit: { context: 1_048_576, output: 32_768 } } } } } },
  )
  await it.send("Now also add a test for the login fix please")
  const form = await it.form()
  expect(form.title).toBe("Long conversation")
  expect(form.fields[0].options.map((option: any) => option.value)).toEqual(["once", "keep"])
  await it.answer("keep")
  it.state.promptTokens = 380_000
  await it.run("Now also add a second test for the login fix")
  await it.run("Now also add a third test for the login fix")
  it.state.promptTokens = 400_000
  await it.run("Now also add a fourth test for the login fix")
  await it.send("Now also add a fifth test for the login fix")
  expect((await it.form()).title).toBe("Long conversation")
  await it.answer("keep")
  expect(await it.compactions()).toEqual([])
}, 60_000)

test("at the context limit it compacts without a question, says so, and cannot be undone", async () => {
  await using it = await session({ check: "NEW", promptTokens: 255_000 })
  await it.run(NEW)
  expect(it.checks()).toEqual([])
  const [compaction, ...more] = await it.compactions()
  expect(more).toEqual([])
  expect(compaction).toMatchObject({ status: "completed", reason: "auto" })
  expect(compaction.metadata?.task).toBeUndefined()
  expect(text(it.turns().at(-1))).toContain(JSON.stringify(NEW).slice(1, -1))
  await expect(it.api("POST", `${it.base}/compact/undo`)).rejects.toThrow("409")
}, 60_000)

test("a headless run never waits for an answer", async () => {
  await using box = await sandbox()
  await using server = mock({ check: "NEW", promptTokens: 180_000 })
  const run = (args: string[]) => box.run(["run", "--standalone", ...args], { env: { RUFA_API_BASE_URL: server.url } })
  await run(["Fix the login bug"])
  const result = await run(["--continue", "Write the release notes for another project"])
  expect(result.code).toBe(0)
  expect(result.output).toContain("MOCK ANSWER")
  expect(server.chats().some((chat) => isCheck(chat.body))).toBe(true)
}, 60_000)
