import { expect, test } from "bun:test"
import { helper, isChild, open, start, until, type Request, type Turn } from "./agents"
import { variants } from "./cli"

/** A sub-agent that runs one debug script again and again, with a new number each time, and a main agent that waits. */
const stuck =
  (rounds: number) =>
  (request: Request): Turn => {
    if (!isChild(request))
      return request.messages.some((message) => message.role === "tool")
        ? { text: "REPORTED" }
        : { calls: [helper("alpha")] }
    const done = request.messages.filter((message) => message.role === "tool").length
    if (done >= rounds) return { text: "GAVE UP" }
    const command = `echo broken; false /tmp/dbg${done}.php`
    return { text: `Attempt ${done}`, calls: [{ name: "shell", input: { command, description: `Try ${done}` } }] }
  }

test("the person sees that a sub-agent repeats itself and can stop it", async () => {
  await using setup = await start(stuck(400), [])
  await using cli = await open(setup)
  await cli.send("Find the bug")
  const form = await cli.question("has done the same thing")
  expect(form.title).toContain("clean alpha")
  expect(form.metadata.message).toContain("6 times in a row")
  expect(form.metadata.message).toContain("dbg5.php")
  const count = () => setup.server.requests.filter(isChild).length
  // It goes on while nobody answers.
  const before = count()
  await until(() => count() > before + 3, "more rounds")
  await cli.api("POST", `/api/session/${form.sessionID}/form/${form.id}/reply`, { answer: { choice: "stop" } })
  await until(async () => (await cli.texts()).includes("The user stopped this sub-agent"), "the report")
  const after = count()
  await Bun.sleep(700)
  expect(count()).toBe(after)
  expect(await cli.pending()).toEqual([])
}, 60_000)

test("letting it go on keeps it quiet for a while, and the question closes when the sub-agent is done", async () => {
  await using setup = await start(stuck(27), [])
  await using cli = await open(setup)
  await cli.send("Find the bug")
  const form = await cli.question("6 times in a row")
  await cli.api("POST", `/api/session/${form.sessionID}/form/${form.id}/reply`, { answer: { choice: "continue" } })
  const again = await cli.question("has done the same thing")
  expect(again.id).not.toBe(form.id)
  expect(again.metadata.message).toContain("24 times in a row")
  await until(async () => (await cli.texts()).includes("GAVE UP"), "the report")
  await until(async () => (await cli.pending()).length === 0, "the question to close")
}, 60_000)

for (const { name, source } of variants)
  test(`${name}: a run without a person says it and goes on`, async () => {
    await using setup = await start(stuck(9), [])
    const result = await setup.box.run(["run", "--standalone", "--auto", "Find the bug"], { source, env: setup.env })
    expect(result.output).toContain('The sub-agent "clean alpha')
    expect(result.output).toContain("repeats itself")
    expect(result.output).toContain("REPORTED")
    expect(result.code).toBe(0)
  }, 60_000)
