import { expect, test } from "bun:test"
import type { PermissionRequest, SessionInfo } from "@rufa-coder/client"
import { createAppFixture } from "./fixture/app"
import { directory, json } from "./fixture/tui-client"

const words = Array.from({ length: 700 }, (_, index) => `w${String(index).padStart(4, "0")}`)
const command = `echo START ${words.join(" ")} END`
const session = {
  id: "ses_long",
  title: "Long",
  agent: "build",
  projectID: "proj_test",
  location: { directory },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 1 },
} satisfies SessionInfo

async function open(asks: { form?: object; permission?: PermissionRequest }, height = 30) {
  const setup = await createAppFixture({
    width: 100,
    height,
    config: { animations: false, tabs: { mode: "off" } },
    args: { sessionID: session.id },
    fetch: (url) => {
      if (url.pathname === "/api/session") return json({ data: [], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
      if (url.pathname.endsWith("/message")) return json({ data: [], cursor: {} })
      if (url.pathname.endsWith("/inbox")) return json({ data: [] })
      if (url.pathname === `/api/session/${session.id}/permission`)
        return json({ data: asks.permission ? [asks.permission] : [] })
      if (url.pathname === `/api/session/${session.id}/form`) return json({ data: asks.form ? [asks.form] : [] })
    },
  })
  await setup.ready
  return setup
}

/** Goes up at the top first: that must not swallow the pages down after it. */
async function readAll(setup: Awaited<ReturnType<typeof open>>) {
  const seen = new Set<string>()
  const read = () => {
    for (const word of setup.captureCharFrame().match(/w\d{4}|START|END/g) ?? []) seen.add(word)
  }
  setup.mockInput.pressKey("\u001b[5~")
  await setup.flush()
  for (let page = 0; page < 60 && !seen.has("END"); page++) {
    read()
    setup.mockInput.pressKey("\u001b[6~")
    await setup.flush()
    await Bun.sleep(5)
    await setup.flush()
    read()
  }
  return seen
}

test("a long command says that it does not fit, and all of it can be read before the answer", async () => {
  await using setup = await open({
    permission: {
      id: "per_long",
      sessionID: session.id,
      action: "shell",
      resources: [command],
    },
  })
  await setup.waitForFrame((frame) => frame.includes("START") && frame.includes("Page down shows the rest"))
  expect(setup.captureCharFrame()).toContain("Allow once")
  expect(await readAll(setup)).toEqual(new Set(["START", ...words, "END"]))
  expect(setup.captureCharFrame()).toContain("Allow once")
})

test("a short command shows no such line", async () => {
  await using setup = await open({
    permission: {
      id: "per_short",
      sessionID: session.id,
      action: "shell",
      resources: ["echo SHORT"],
    },
  })
  await setup.waitForFrame((frame) => frame.includes("echo SHORT") && frame.includes("Allow once"))
  expect(setup.captureCharFrame()).not.toContain("Page down")
})

for (const height of [24, 30])
  test(`a long question of a sub-agent can be read, and its answers stay in sight (${height} rows)`, async () => {
    await using setup = await open(
      {
        form: {
          id: "frm_long",
          sessionID: session.id,
          title: "Your OK is needed",
          metadata: { message: command },
          fields: [
            {
              key: "answer",
              type: "string",
              title: "Do you agree?",
              options: [
                { value: "no", label: "No, do not do this" },
                { value: "yes", label: "Yes, do it once" },
              ],
            },
          ],
        },
      },
      height,
    )
    await setup.waitForFrame((frame) => frame.includes("START") && frame.includes("Page down shows the rest"))
    expect(setup.captureCharFrame()).toContain("Yes, do it once")
    expect(await readAll(setup)).toEqual(new Set(["START", ...words, "END"]))
    expect(setup.captureCharFrame()).toContain("No, do not do this")
    expect(setup.captureCharFrame()).toContain("Yes, do it once")
  })

test("a tool of an MCP server names the server and the tool, and all it is called with can be read", async () => {
  await using setup = await open(
    {
      permission: {
        id: "per_external",
        sessionID: session.id,
        action: "shell",
        resources: ["mcp://files/shell"],
        save: ["mcp://files/shell"],
        metadata: { server: "files", tool: "shell", input: { path: "/data", text: command } },
      },
    },
    24,
  )
  await setup.waitForFrame((frame) => frame.includes("START") && frame.includes("Page down shows the rest"))
  expect(setup.captureCharFrame()).toContain('Call "shell" of MCP server "files"')
  expect(await readAll(setup)).toEqual(new Set(["START", ...words, "END"]))
  expect(setup.captureCharFrame()).toContain("Allow once")
})
