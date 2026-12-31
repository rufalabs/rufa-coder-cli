import { expect, test } from "bun:test"
import { SubagentLabel } from "../src/subagent-label.js"

test("the label is the model's own one, or the start of the task", () => {
  expect(SubagentLabel.of({ description: " Fix tests ", prompt: "Something else" })).toBe("Fix tests")
  expect(SubagentLabel.of({ description: "  ", prompt: "\n  Fix the tests\nand then more" })).toBe("Fix the tests")
  const long = SubagentLabel.of({
    prompt: "Read every file in the source folder and write down which functions have no test",
  })
  expect(long).toBe("Read every file in the source folder and write down which…")
  expect(SubagentLabel.of({ prompt: "x".repeat(200) })).toBe("x".repeat(30) + "…")
  expect(SubagentLabel.of({ prompt: " \n" })).toBeUndefined()
  expect(SubagentLabel.of({})).toBeUndefined()
})
