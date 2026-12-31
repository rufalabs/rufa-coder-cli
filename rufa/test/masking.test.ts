import { afterEach, expect, test } from "bun:test"
import { RufaMasking } from "../../packages/core/src/plugin/rufa-masking"

const masker: RufaMasking.Masker = {
  mask: (text, session) => text.replaceAll("hunter2", `<secret:${session}>`),
  unmask: (text, session) => text.replaceAll(`<secret:${session}>`, "hunter2"),
}

afterEach(() => RufaMasking.install(undefined))

test("tool input is unmasked and results are masked, at any depth and per session", () => {
  const input: any = {
    sessionID: "ses_1",
    input: { command: "login <secret:ses_1> <secret:ses_2>", list: [1, "<secret:ses_1>"] },
  }
  RufaMasking.before(masker, input)
  expect(input.input).toEqual({ command: "login hunter2 <secret:ses_2>", list: [1, "hunter2"] })

  const output: any = {
    sessionID: "ses_1",
    status: "completed",
    result: { content: [{ type: "text", text: "is hunter2" }], count: 2, none: null },
  }
  RufaMasking.after(masker, output)
  expect(output.result).toEqual({ content: [{ type: "text", text: "is <secret:ses_1>" }], count: 2, none: null })

  const failed: any = {
    sessionID: "ses_1",
    status: "error",
    error: { message: "bad hunter2", metadata: { x: "hunter2" } },
  }
  RufaMasking.after(masker, failed)
  expect(failed.error.message).toBe("bad <secret:ses_1>")
  expect(failed.error.metadata).toEqual({ x: "<secret:ses_1>" })
})
