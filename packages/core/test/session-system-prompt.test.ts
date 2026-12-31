import { expect, test } from "bun:test"
import { SessionSystemPrompt } from "@rufa-coder/core/session/system-prompt"

test("renders the default system prompt instructions", () => {
  const prompt = SessionSystemPrompt.make(["edit", "read", "shell"])
  expect(prompt).not.toContain("${RUFA_CODER_TOOL_GUIDANCE}")
  expect(prompt).toContain("Use the edit tool for targeted changes to existing text files")
})

test("gives advice about the web and subagents only with the tools for it", () => {
  const all = SessionSystemPrompt.make(["subagent", "webfetch"])
  expect(all).toContain("# Research")
  expect(all).toContain("start one subagent per part")
  const none = SessionSystemPrompt.make(["read"])
  expect(none).toContain("write a short plan")
  expect(none).not.toContain("# Research")
  expect(none).not.toContain("subagent")
  expect(none).not.toContain("${")
})
