import { describe, expect, test } from "bun:test"
import { SessionNewTask } from "../../packages/core/src/session/new-task"
import { ConversationHistoryTool } from "../../packages/core/src/tool/plugin/conversation-history"
import { CompactionTask } from "../../packages/util/src/compaction-task"

describe("new task check", () => {
  test("only a plain NEW counts", () => {
    for (const answer of ["NEW", " NEW\n", "**NEW**", "NEW."]) expect(SessionNewTask.saysNew(answer)).toBe(true)
    for (const answer of ["", "SAME", "UNSURE", "new", "NEW or SAME", "RENEW", "Not NEW", "NEW: yes"])
      expect(SessionNewTask.saysNew(answer)).toBe(false)
  })

  test("short replies in any language are not worth a request", () => {
    for (const text of ["ok", "weiter", "merci", "jo, maach", "commit it", "continue stp"])
      expect(SessionNewTask.tooShort(text)).toBe(true)
    expect(SessionNewTask.tooShort("Schreif eng Annonce fir eng nei Plaz")).toBe(false)
  })

  test("clipping keeps both ends, stays within the bytes and never splits a character", () => {
    expect(SessionNewTask.clip("  kuerz  ", 100)).toBe("kuerz")
    for (const text of ["a".repeat(5_000), "é".repeat(5_000), "漢字".repeat(3_000), "👩‍💻".repeat(2_000)]) {
      const clipped = SessionNewTask.clip(`<${text}>`, 450)
      expect(Buffer.byteLength(clipped)).toBeLessThanOrEqual(450)
      expect(clipped.startsWith("<") && clipped.endsWith(">")).toBe(true)
      expect(clipped).not.toContain("\uFFFD")
    }
  })

  test("the largest request stays under 2K tokens", () => {
    const long = "Wörter ".repeat(5_000)
    const prompt = SessionNewTask.checkPrompt({
      title: long,
      summary: long,
      recent: Array.from({ length: 20 }, () => long),
      message: long,
    })
    expect(prompt.match(/<earlier-user-message>/g)).toHaveLength(4)
    // At the usual three to four bytes for a token, this is under 2K tokens.
    expect(Buffer.byteLength(SessionNewTask.SYSTEM + prompt)).toBeLessThan(6_000)
  })
})

describe("conversation history", () => {
  const messages = [
    { id: "a", text: "The staging port is 4417" },
    { id: "b", text: `${"x".repeat(5_000)} the PORT of production is 9021 ${"y".repeat(5_000)}` },
    { id: "c", text: "Unrelated" },
  ]

  test("finds passages by most matching words, ignoring case", () => {
    expect(ConversationHistoryTool.search(messages, "staging port").map((hit) => hit.id)).toEqual(["a", "b"])
    const [hit] = ConversationHistoryTool.search(messages, "production")
    expect(hit.snippet).toContain("9021")
    expect(hit.snippet.length).toBeLessThan(700)
  })

  test("finds nothing for unknown or empty words", () => {
    expect(ConversationHistoryTool.search(messages, "database")).toEqual([])
    expect(ConversationHistoryTool.search(messages, "  ")).toEqual([])
  })
})

test("the compaction line names the sizes", () => {
  const task = { cause: "new-task", before: 180_400, after: 9_100 }
  expect(CompactionTask.label({ task }, true)).toBe("Compacted the previous task (180K to 9K tokens)")
  expect(CompactionTask.label({ task: { ...task, cause: "size" } }, false)).toBe("Compacting the conversation")
  expect(CompactionTask.label({}, true)).toBeUndefined()
})
