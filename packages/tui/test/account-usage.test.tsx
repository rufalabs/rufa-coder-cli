import { expect, test } from "bun:test"
import type { ExperimentalUsageAccountOutput } from "@rufa-coder/client"
import { createAppFixture } from "./fixture/app"
import { tmpdir } from "./fixture/fixture"
import { directory, json } from "./fixture/tui-client"
import { waitForHighlightedFrame } from "./fixture/frame"

type Usage = ExperimentalUsageAccountOutput["data"]

async function open(state: string, first: Usage | "missing") {
  const session = {
    id: "ses_usage",
    title: "Usage",
    projectID: "proj_test",
    location: { directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 0, updated: 0 },
  }
  const server = { usage: first, asked: 0 }
  const app = await createAppFixture({
    width: 110,
    height: 30,
    state,
    args: { sessionID: session.id },
    config: { animations: false, tabs: { enabled: false } },
    fetch: (url) => {
      if (url.pathname === "/api/experimental/usage/account") {
        server.asked++
        if (server.usage === "missing") return json({ message: "no such route" }, { status: 404 })
        return json({ location: { directory }, data: server.usage })
      }
      if (url.pathname === "/api/session") return json({ data: [session], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
      if (url.pathname === `/api/session/${session.id}/message`)
        return json({
          data: [{ type: "user", id: "msg_0", text: "Prompt", time: { created: 0 } }],
          cursor: {},
        })
      if (url.pathname.endsWith("/inbox") || url.pathname.endsWith("/permission")) return json({ data: [] })
    },
  })
  await app.ready
  await waitForHighlightedFrame(app, (frame) => frame.includes("Prompt"))
  return Object.assign(app, { server, sessionID: session.id })
}

test("shows the usage, follows every answer, asks when the agent has finished, and warns once", async () => {
  await using state = await tmpdir()
  await using app = await open(state.path, { fiveHour: { percent: 42 }, weekly: { percent: 12 } })
  await waitForHighlightedFrame(app, (frame) => frame.includes("5 h: 42 % · week: 12 %"))

  const say = (percent: number) =>
    app.events.emit({
      id: `evt_${percent}`,
      created: 1,
      type: "usage.updated",
      data: { usage: { fiveHour: { percent }, weekly: { percent: 12 } } },
    })
  say(44)
  await waitForHighlightedFrame(app, (frame) => frame.includes("5 h: 44 %") && !frame.includes("You have used"))
  say(76)
  await waitForHighlightedFrame(app, (frame) => frame.includes("You have used 76 % of your 5-hour limit."))

  const asked = app.server.asked
  app.server.usage = { fiveHour: { percent: 78 }, weekly: { percent: 13 } }
  app.events.emit({
    id: "evt_done",
    created: 2,
    type: "session.execution.succeeded",
    data: { sessionID: app.sessionID },
  } as Parameters<typeof app.events.emit>[0])
  await waitForHighlightedFrame(app, (frame) => frame.includes("5 h: 78 % · week: 13 %"))
  expect(app.server.asked).toBe(asked + 1)
  // Said at 76 %, so not again.
  expect(app.captureCharFrame()).not.toContain("You have used 78 %")
})

test("/usage shows both limits", async () => {
  await using state = await tmpdir()
  await using app = await open(state.path, {
    fiveHour: { percent: 40, resetsAt: Date.now() + 3_600_000 },
    weekly: { percent: 91 },
  })
  await app.mockInput.typeText("/usage")
  await waitForHighlightedFrame(app, (frame) => frame.includes("View usage of your Rufa account"))
  app.mockInput.pressEnter()
  const frame = await waitForHighlightedFrame(app, (text) => text.includes("Usage of your Rufa account"))
  expect(app.captureCharFrame()).toMatch(/5 hours\s+█{8}░{12} 40 % resets /)
  expect(app.captureCharFrame()).toMatch(/Week\s+█{18}░{2} 91 %/)
  void frame
})

test("without data nothing is shown, and /usage says why", async () => {
  await using state = await tmpdir()
  for (const nothing of [null, "missing"] as const) {
    await using app = await open(state.path, nothing)
    await app.waitForVisualIdle({ quietFrames: 3 })
    expect(app.captureCharFrame()).not.toMatch(/\d %/)
    await app.mockInput.typeText("/usage")
    await waitForHighlightedFrame(app, (frame) => frame.includes("View usage of your Rufa account"))
    app.mockInput.pressEnter()
    await waitForHighlightedFrame(app, (frame) => frame.includes("No usage to show."))
  }
})
