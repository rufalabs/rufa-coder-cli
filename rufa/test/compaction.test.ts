import { expect, test } from "bun:test"
import { sandbox } from "./cli"
import { mock } from "./mock"

test("a headless run says when the context is compacted, and compaction.auto turns it off", async () => {
  await using server = mock({ command: "echo hi", promptTokens: 255_000 })
  const run = async (args: string[], config = "{}") => {
    await using box = await sandbox()
    return await box.run(["run", "--standalone", "--auto", ...args, "hello"], {
      env: { RUFA_API_BASE_URL: server.url, RUFA_CODER_CONFIG_CONTENT: config },
    })
  }
  const notice = "compacting earlier messages into a summary"
  const [text, json, off] = await Promise.all([
    run([]),
    run(["--format", "json"]),
    run([], JSON.stringify({ compaction: { auto: false } })),
  ])
  expect(text.output).toContain(notice)
  expect(text.output).toContain("the model now sees the summary")
  expect(text.output).toContain("MOCK ANSWER")
  expect(json.stdout).toContain('"type":"compaction"')
  expect(json.stdout).toContain('"status":"started"')
  expect(off.output).toContain("MOCK ANSWER")
  expect(off.output).not.toContain("compact")
}, 60_000)
