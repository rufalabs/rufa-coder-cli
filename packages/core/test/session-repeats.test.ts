import { describe, expect, test } from "bun:test"
import type { SessionMessage } from "@rufa-coder/core/session/message"
import { SessionRepeats } from "@rufa-coder/core/session/repeats"

type Call = [name: string, input: Record<string, unknown>, result: string]
const work = (...calls: Call[]) =>
  [
    { type: "user", id: "msg_u", text: "go" },
    ...calls.map(([name, input, result], index) => ({
      type: "assistant",
      id: `msg_${index}`,
      content: [
        { type: "text", text: `Let me try number ${index}` },
        {
          type: "tool",
          id: `call_${index}`,
          name,
          state: { status: "completed", input, content: [{ type: "text", text: result }] },
        },
      ],
    })),
  ] as unknown as SessionMessage.Info[]
const times = (count: number, call: (index: number) => Call) => Array.from({ length: count }, (_, index) => call(index))
const shell = (command: string, result: string): Call => ["shell", { command, description: "Run it" }, result]

describe("a circle", () => {
  test("the owner's case: one debug script, only the number in its name changes", () => {
    const calls = times(231, (index) => shell(`php /tmp/dbg${index + 53}.php`, "Fatal error on line 7"))
    expect(SessionRepeats.find(work(...calls.slice(0, 5)))).toBeUndefined()
    expect(SessionRepeats.find(work(...calls.slice(0, 6)))).toEqual({ count: 6, call: "php /tmp/dbg58.php" })
    expect(SessionRepeats.find(work(...calls))?.count).toBeGreaterThan(100)
  })

  test("the same script in the project, a pair of calls, and a call that always fails", () => {
    expect(SessionRepeats.find(work(...times(6, (i) => shell(`node debug_${i}.js`, "undefined"))))?.count).toBe(6)
    const pair = times(16, (i) =>
      i % 2 ? shell("npm test", "1 failed in 3.2s") : (["read", { path: "a.ts" }, "x"] as Call),
    )
    expect(SessionRepeats.find(work(...pair))).toBeDefined()
    const failing = work(...times(6, () => shell("make", ""))).map((message: any) =>
      message.type === "user"
        ? message
        : {
            ...message,
            content: message.content.map((part: any) =>
              part.type === "tool"
                ? {
                    ...part,
                    state: { status: "error", input: part.state.input, error: { type: "x", message: "No rule" } },
                  }
                : part,
            ),
          },
    )
    expect(SessionRepeats.find(failing)?.call).toBe("make")
  })

  test("a long command is cut for the screen", () => {
    const row = SessionRepeats.find(work(...times(8, () => shell(`echo ${"a".repeat(500)}`, "a"))))
    expect(row?.call.length).toBe(160)
  })
})

describe("normal work stays quiet", () => {
  const quiet: Record<string, Call[]> = {
    "a few repeats": times(5, () => shell("npm test", "1 failed")),
    "reading page after page": times(40, (i) => [
      "read",
      { path: "a.ts", offset: i * 100 },
      `page ${"abcdefghijklmnopqrstuvwxyz"[i % 26]}${"x".repeat(i)}`,
    ]),
    "tests between edits": times(40, (i) =>
      i % 2 ? shell("npm test", "1 failed") : ["edit", { path: "a.ts", newString: `line ${i}` }, "ok"],
    ),
    "a number tuned in an edit": times(20, (i) => ["edit", { path: "a.css", newString: `width: ${i}px` }, "ok"]),
    "numbered items, up to a point": times(11, (i) => shell(`./import.sh ${i}`, "done")),
    "waiting for a build": times(29, () => shell("sleep 5; gh run status", "in progress")),
  }
  for (const [name, calls] of Object.entries(quiet))
    test(name, () => expect(SessionRepeats.find(work(...calls))).toBeUndefined())

  test("a new instruction starts the count again", () => {
    const before = work(...times(20, () => shell("make", "no")))
    expect(SessionRepeats.find(before)).toBeDefined()
    expect(SessionRepeats.find([...before, ...work(...times(3, () => shell("make", "no")))])).toBeUndefined()
    expect(SessionRepeats.find([])).toBeUndefined()
  })
})
