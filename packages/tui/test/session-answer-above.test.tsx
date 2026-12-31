import { expect, test } from "bun:test"
import type { SessionMessageInfo } from "@rufa-coder/client"
import { createAppFixture } from "./fixture/app"
import { tmpdir } from "./fixture/fixture"
import { directory, json } from "./fixture/tui-client"
import { waitForHighlightedFrame } from "./fixture/frame"

const lines = (name: string, count: number) =>
  Array.from({ length: count }, (_, index) => `- ${name} line ${index + 1}`).join("\n")

async function open(state: string, answers: string[]) {
  const session = {
    id: "ses_answer_above",
    title: "Long answer",
    projectID: "proj_test",
    location: { directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: 0 },
  }
  const messages: SessionMessageInfo[] = answers.flatMap((text, turn) => [
    { type: "user" as const, id: `msg_${turn}_0`, text: `Prompt ${turn}`, time: { created: turn * 10 } },
    {
      type: "assistant" as const,
      id: `msg_${turn}_1`,
      agent: "build",
      model: { providerID: "fixture", id: "fixture" },
      finish: "stop" as const,
      time: { created: turn * 10 + 1, completed: turn * 10 + 2 },
      content: [{ type: "text" as const, text }],
    },
  ])
  return createAppFixture({
    width: 100,
    height: 30,
    state,
    args: { sessionID: session.id },
    config: { animations: false, tabs: { enabled: false } },
    fetch: (url) => {
      if (url.pathname === "/api/session") return json({ data: [session], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
      if (url.pathname === `/api/session/${session.id}/message`)
        return json({ data: messages.toReversed(), cursor: {} })
      if (url.pathname.endsWith("/inbox") || url.pathname.endsWith("/permission")) return json({ data: [] })
    },
  })
}

test("a long answer says that there is more above, until its start is on the screen", async () => {
  await using state = await tmpdir()
  await using app = await open(state.path, [lines("Long", 60)])
  await app.ready
  await waitForHighlightedFrame(app, (frame) => frame.includes("Long line 60") && frame.includes("more above · pgup"))
  expect(app.captureCharFrame()).not.toContain("Long line 1\n")

  app.mockInput.pressKey("\x1b[5~")
  // Further up the way back to the end takes the place of the line.
  await waitForHighlightedFrame(app, (frame) => frame.includes("Jump to latest") && !frame.includes("more above"))
  app.mockInput.pressKey("END")
  await waitForHighlightedFrame(app, (frame) => frame.includes("more above") && !frame.includes("Jump to latest"))

  // In a window that shows the whole answer nothing is above.
  app.resize(100, 90)
  await waitForHighlightedFrame(app, (frame) => /Long line 1\s/.test(frame) && !frame.includes("more above"))
})

test("a short answer after a long one has nothing above", async () => {
  await using state = await tmpdir()
  await using app = await open(state.path, [lines("Long", 60), "Short answer"])
  await app.ready
  await waitForHighlightedFrame(app, (frame) => frame.includes("Short answer"))
  await app.waitForVisualIdle({ quietFrames: 3 })
  expect(app.captureCharFrame()).not.toContain("more above")
})
