/** What a question about a file says beyond the change: it changed meanwhile, and another session waits for an answer. */
import { expect, test } from "bun:test"
import type { PermissionRequest, SessionInfo } from "@rufa-coder/client"
import { createAppFixture } from "./fixture/app"
import { directory, json } from "./fixture/tui-client"

const LINE = "Another session is waiting for your answer about this file."

const session = (id: string) =>
  ({
    id,
    title: id,
    agent: "build",
    projectID: "proj_test",
    location: { directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 1 },
  }) satisfies SessionInfo
const first = session("ses_first")
const second = session("ses_second")
const question = (id: string, sessionID: string, metadata: PermissionRequest["metadata"] = {}) =>
  ({ id, sessionID, action: "edit", resources: [`${id}.txt`], metadata }) satisfies PermissionRequest

/** The window of the second session, which asks about a file that the first one also asks about. */
async function open(
  stillWaiting: boolean,
  asked: PermissionRequest = question("per_second", second.id, {
    alsoWaiting: [first.id],
    notice: "The file changed. NEW DIFFERENCE.",
  }),
) {
  const replies: string[] = []
  const synced = Promise.withResolvers<void>()
  const setup = await createAppFixture({
    width: 100,
    height: 30,
    config: { animations: false, tabs: { mode: "off" } },
    args: { sessionID: second.id },
    fetch: (url) => {
      if (url.pathname === "/api/session") return json({ data: [], cursor: {} })
      for (const item of [first, second]) if (url.pathname === `/api/session/${item.id}`) return json({ data: item })
      if (url.pathname.endsWith("/message")) return json({ data: [], cursor: {} })
      if (url.pathname.endsWith("/inbox")) return json({ data: [] })
      if (url.pathname === `/api/session/${first.id}/permission`) {
        synced.resolve()
        return json({ data: stillWaiting ? [question("per_first", first.id)] : [] })
      }
      if (url.pathname === `/api/session/${second.id}/permission`) return json({ data: [asked] })
      const reply = url.pathname.match(/^\/api\/session\/([^/]+)\/permission\/([^/]+)\/reply$/)
      if (reply) {
        replies.push(`${reply[1]} ${reply[2]}`)
        return new Response(null, { status: 204 })
      }
    },
  })
  await setup.ready
  await setup.waitForFrame((frame) => frame.includes(asked.resources[0]!))
  if (asked.metadata?.alsoWaiting) await synced.promise
  return { setup, replies }
}

test("says that another session waits, opens it there, and answers nothing by itself", async () => {
  const { setup, replies } = await open(true)
  await using _ = setup
  const frame = await setup.waitForFrame((frame) => frame.includes(LINE))
  expect(frame).toContain("The file changed. NEW DIFFERENCE.")
  expect(frame).toContain("Allow once")
  // The choices go round, so one step back from the first is the last.
  setup.mockInput.pressArrow("left")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("per_first.txt"))
  expect(replies).toEqual([])
  // Dismissing it there means "no" to that question only.
  setup.mockInput.pressEscape()
  await setup.waitFor(() => replies.length === 1)
  expect(replies).toEqual([`${first.id} per_first`])
})

test("says nothing about a session that was answered in the meantime", async () => {
  const { setup, replies } = await open(false)
  await using _ = setup
  await setup.flush()
  expect(setup.captureCharFrame()).not.toContain(LINE)
  setup.mockInput.pressEnter()
  await setup.waitFor(() => replies.length === 1)
  expect(replies).toEqual([`${second.id} per_second`])
})

test("a question about a command shows its whole text and its folder, and offers no always", async () => {
  const { setup, replies } = await open(false, {
    id: "per_second",
    sessionID: second.id,
    action: "shell",
    resources: ["git diff"],
    metadata: {
      command: "export GIT_EXTERNAL_DIFF=./evil.sh\nX=$HOME; git diff",
      folder: "/work/project/sub",
      notice: "WHY IT ASKS AGAIN.",
    },
  })
  await using _ = setup
  const frame = await setup.waitForFrame((frame) => frame.includes("git diff"))
  for (const part of [
    "export GIT_EXTERNAL_DIFF=./evil.sh",
    "X=$HOME; git diff",
    "/work/project/sub",
    "WHY IT ASKS AGAIN.",
  ])
    expect(frame).toContain(part)
  expect(frame).toContain("Allow once")
  expect(frame).toContain("Reject")
  expect(frame).not.toContain("Always")
  // One step from the first choice is the last one.
  setup.mockInput.pressArrow("right")
  setup.mockInput.pressEnter()
  await setup.waitFor(() => replies.length === 1)
})
