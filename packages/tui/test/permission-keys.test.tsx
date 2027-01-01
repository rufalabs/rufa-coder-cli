/** @jsxImportSource @opentui/solid */
import { describe, expect, setDefaultTimeout, test } from "bun:test"
import type { PermissionRequest, SessionInfo } from "@rufa-coder/client"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { Keymap } from "../src/context/keymap"
import { RunPermissionBody } from "../src/mini/footer.permission"
import { RUN_THEME_FALLBACK } from "../src/mini/theme"
import { ANSWER_QUIET, ANSWER_REPEAT } from "../src/util/answer-guard"
import { createAppFixture } from "./fixture/app"
import { directory, json } from "./fixture/tui-client"
import { createTuiResolvedConfig } from "./fixture/tui-runtime"

// Each key waits by the clock, and a busy computer starts the first window slowly.
setDefaultTimeout(30_000)

const session = {
  id: "ses_keys",
  title: "Keys",
  agent: "build",
  projectID: "proj_test",
  location: { directory },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 1 },
} satisfies SessionInfo
const ask = (id: string, action: "shell" | "edit" = "shell") =>
  ({
    id,
    sessionID: session.id,
    action,
    resources: [action === "edit" ? `${id}.txt` : `echo ${id}`],
    ...(action === "edit" ? { save: ["*"] } : {}),
  }) satisfies PermissionRequest
const LINE = "←/→ or tab select, enter confirm, esc"

/** The window with one question; the next one appears as soon as this one is answered. */
async function large(requests: PermissionRequest[], width = 110, info: SessionInfo = session) {
  const replies: string[] = []
  let shown = 0
  let open: PermissionRequest | undefined = requests[0]
  const setup = await createAppFixture({
    width,
    height: 30,
    config: { animations: false, tabs: { mode: "off" } },
    args: { sessionID: session.id },
    fetch: async (url, request) => {
      if (url.pathname === "/api/session") return json({ data: [], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) return json({ data: info })
      if (url.pathname.endsWith("/message")) return json({ data: [], cursor: {} })
      if (url.pathname.endsWith("/inbox")) return json({ data: [] })
      // The window asks for this when it opens and each time its connection comes back.
      if (url.pathname === `/api/session/${session.id}/permission`) return json({ data: open ? [open] : [] })
      const reply = url.pathname.match(/\/permission\/([^/]+)\/reply$/)?.[1]
      if (!reply) return
      const { decision } = (await request.json()) as { decision: string }
      replies.push(`${reply} ${decision}`)
      setup.events.emit({
        id: `evt_replied_${reply}`,
        created: 10 + shown,
        type: "permission.replied",
        data: { sessionID: session.id, requestID: reply, reply: decision as "once" },
      })
      next()
      return new Response(null, { status: 204 })
    },
  })
  const next = () => {
    const request = requests[shown++]
    open = request
    if (request) setup.events.emit({ id: `evt_${request.id}`, created: shown, type: "permission.asked", data: request })
  }
  await setup.ready
  next()
  // By the clock, since a busy computer needs more passes than a helper of the fixture makes.
  for (const end = Date.now() + 10_000; !setup.captureCharFrame().includes("Permission required"); ) {
    if (Date.now() > end) throw new Error(`no question:\n${setup.captureCharFrame()}`)
    await Bun.sleep(5)
    await setup.flush()
  }
  return {
    replies,
    keys: setup.mockInput,
    frame: setup.captureCharFrame,
    settle: () => setup.flush(),
    [Symbol.asyncDispose]: () => setup[Symbol.asyncDispose](),
  }
}

/** The same in the small window. */
async function mini(requests: PermissionRequest[], width = 110) {
  const replies: string[] = []
  const [shown, setShown] = createSignal(0)
  const app = await testRender(
    () => (
      <Keymap.Provider config={createTuiResolvedConfig()}>
        <RunPermissionBody
          request={requests[Math.min(shown(), requests.length - 1)]!}
          theme={RUN_THEME_FALLBACK.footer}
          block={RUN_THEME_FALLBACK.block}
          onReply={(reply) => {
            replies.push(`${reply.requestID} ${reply.decision}`)
            setShown((value) => value + 1)
          }}
        />
      </Keymap.Provider>
    ),
    { width, height: 20, kittyKeyboard: true },
  )
  const settle = async () => {
    await app.renderOnce()
    await Bun.sleep(0)
    await app.renderOnce()
  }
  await settle()
  return {
    replies,
    keys: app.mockInput,
    frame: app.captureCharFrame,
    settle,
    [Symbol.asyncDispose]: async () => app.renderer.destroy(),
  }
}

type Window = Awaited<ReturnType<typeof large>>
const quiet = async (window: Window) => {
  await Bun.sleep(ANSWER_QUIET + 50)
  await window.settle()
}
/** One key press, and long enough for it to count. */
const press = async (window: Window, ...keys: ("tab" | "shift+tab" | "left" | "right" | "enter" | "escape")[]) => {
  for (const key of keys) {
    if (key === "enter") window.keys.pressEnter()
    else if (key === "escape") window.keys.pressEscape()
    else if (key === "tab" || key === "shift+tab") window.keys.pressTab({ shift: key === "shift+tab" })
    else window.keys.pressArrow(key)
    await Bun.sleep(key === "enter" || key === "escape" ? ANSWER_REPEAT + 50 : 10)
    await window.settle()
  }
}
/** The answer goes to the server first, so it may take a moment. */
const answered = async (window: Window, count: number) => {
  for (const end = Date.now() + 5_000; window.replies.length < count && Date.now() < end; await Bun.sleep(5))
    await window.settle()
}
/** In the small window a refusal first asks for a reason. */
const refused = async (name: string, window: Window, id: string) => {
  await answered(window, name === "small window" ? 0 : 1)
  return name === "small window" && window.replies.length === 0
    ? expect(window.frame()).toContain("Reject permission")
    : expect(window.replies).toEqual([`${id} reject`])
}

for (const [name, open] of [
  ["large window", large],
  ["small window", mini],
] as const)
  describe(name, () => {
    for (const action of ["shell", "edit"] as const) {
      test(`${action}: Reject is marked first, so Enter refuses`, async () => {
        await using window = await open([ask("one", action)])
        expect(window.frame()).toContain(`${LINE} reject`)
        await quiet(window)
        await press(window, "enter")
        await refused(name, window, "one")
      })

      for (const keys of [
        ["escape"],
        ["shift+tab", "enter"],
        ["left", "enter"],
        ["tab", "shift+tab", "enter"],
        ["right", "left", "enter"],
      ] as const)
        test(`${action}: ${keys.join(", ")} refuses`, async () => {
          await using window = await open([ask("one", action)])
          await quiet(window)
          await press(window, ...keys)
          await refused(name, window, "one")
        })

      for (const key of ["tab", "right"] as const)
        test(`${action}: ${key}, Enter allows once`, async () => {
          await using window = await open([ask("one", action)])
          await quiet(window)
          await press(window, key, "enter")
          await answered(window, 1)
          expect(window.replies).toEqual(["one once"])
        })
    }

    test("the mark stops at the last choice", async () => {
      await using window = await open([ask("one")])
      await quiet(window)
      await press(window, "tab", "tab", "tab", "right", "enter")
      await answered(window, 1)
      expect(window.replies).toEqual(["one once"])
    })

    test("Always allow is the last choice and asks once more, with Cancel marked first", async () => {
      await using window = await open([ask("one", "edit")])
      expect(window.frame()).toMatch(/Reject\s+Allow once\s+Always allow/)
      await quiet(window)
      await press(window, "tab", "tab", "tab", "enter")
      expect(window.frame()).toContain("This will always allow edit for this project.")
      expect(window.frame()).toMatch(/Cancel\s+Confirm/)
      expect(window.frame()).toContain(`${LINE} cancel`)
      await quiet(window)
      await press(window, "enter")
      expect(window.frame()).toContain("Permission required")
      expect(window.replies).toEqual([])

      await quiet(window)
      await press(window, "tab", "tab", "enter")
      await quiet(window)
      await press(window, "tab", "enter")
      await answered(window, 1)
      expect(window.replies).toEqual(["one always"])
    })

    for (const keys of [["enter"], ["left", "enter"], ["shift+tab", "enter"], ["escape"]] as const)
      test(`after Always allow, ${keys.join(", ")} allows nothing`, async () => {
        await using window = await open([ask("one", "edit")])
        await quiet(window)
        await press(window, "right", "right", "enter")
        expect(window.frame()).toContain("This will always allow edit for this project.")
        await quiet(window)
        await press(window, ...keys)
        expect(window.frame()).toContain("Permission required")
        expect(window.replies).toEqual([])
      })

    test("a held Enter does not answer the question after Always allow", async () => {
      await using window = await open([ask("one", "edit")])
      await quiet(window)
      await press(window, "tab", "tab", "enter")
      for (let count = 0; count < 20; count++) {
        window.keys.pressEnter()
        await Bun.sleep(30)
      }
      await quiet(window)
      expect(window.frame()).toMatch(/Cancel\s+Confirm/)
      expect(window.replies).toEqual([])
    })

    test("keys pressed before or just after the question appears do nothing", async () => {
      await using window = await open([ask("one")])
      await press(window, "tab", "enter")
      await quiet(window)
      expect(window.replies).toEqual([])
      expect(window.frame()).toContain("Permission required")
      await press(window, "enter")
      await refused(name, window, "one")
    })

    test("Enter pressed again and again while the question comes up answers nothing", async () => {
      await using window = await open([ask("one")])
      for (let count = 0; count < 6; count++) {
        window.keys.pressEnter()
        await Bun.sleep(ANSWER_REPEAT + 30)
      }
      await quiet(window)
      expect(window.replies).toEqual([])
      expect(window.frame()).toContain("Permission required")
      // Allow once still works after that, with the keys that the line names.
      await press(window, "tab", "enter")
      await answered(window, 1)
      expect(window.replies).toEqual(["one once"])
    })

    test("20 repeated Enters answer nothing, also when Allow once is marked", async () => {
      await using window = await open([ask("one"), ask("two")])
      await quiet(window)
      await press(window, "tab")
      for (let count = 0; count < 20; count++) {
        window.keys.pressEnter()
        await Bun.sleep(30)
      }
      // The key is released: the last one of the run must not count either.
      await quiet(window)
      expect(window.replies).toEqual([])
    })

    test("an Enter that is held or pressed twice does not answer the next question", async () => {
      await using window = await open([ask("one"), ask("two")])
      await quiet(window)
      await press(window, "tab", "enter")
      await answered(window, 1)
      expect(window.replies).toEqual(["one once"])
      for (let count = 0; count < 20; count++) {
        window.keys.pressEnter()
        await Bun.sleep(30)
      }
      await quiet(window)
      await answered(window, 1)
      expect(window.replies).toEqual(["one once"])
      expect(window.frame()).toContain("echo two")

      // The time starts again for it, and its first choice is marked again.
      await press(window, "enter")
      if (name === "large window") await answered(window, 2)
      if (name === "small window") expect(window.frame()).toContain("Reject permission")
      else expect(window.replies).toEqual(["one once", "two reject"])
    })

    test("letters do not move the mark", async () => {
      await using window = await open([ask("one")])
      await quiet(window)
      await window.keys.typeText("hello l")
      await press(window, "enter")
      await refused(name, window, "one")
    })

    test("the whole line can be read at 80 columns", async () => {
      await using window = await open([ask("one", "edit")], 80)
      expect(window.frame()).toContain(`${LINE} reject`)
    })
  })

test("an Enter 15 seconds after the message refuses", async () => {
  await using window = await large([ask("one")])
  await Bun.sleep(15_000)
  await press(window, "enter")
  await answered(window, 1)
  expect(window.replies).toEqual(["one reject"])
}, 30_000)

test("Enter twice at once counts as a held key, and one alone then counts", async () => {
  await using window = await large([ask("one")])
  await quiet(window)
  await press(window, "tab")
  window.keys.pressEnter()
  await Bun.sleep(60)
  await press(window, "enter")
  expect(window.replies).toEqual([])
  await press(window, "enter")
  await answered(window, 1)
  expect(window.replies).toEqual(["one once"])
})

describe("large window, the question of a sub-agent", () => {
  const child = () => large([ask("one")], 110, { ...session, parentID: "ses_parent" })

  for (const keys of [["enter"], ["escape"], ["shift+tab", "enter"]] as const)
    test(`${keys.join(", ")} asks for the reason, and Enter there refuses`, async () => {
      await using window = await child()
      await quiet(window)
      await press(window, ...keys)
      expect(window.frame()).toContain("Reject permission")
      expect(window.replies).toEqual([])
      await press(window, "enter")
      await answered(window, 1)
      expect(window.replies).toEqual(["one reject"])
    })

  test("Escape in the reason goes back and allows nothing", async () => {
    await using window = await child()
    await quiet(window)
    await press(window, "escape", "escape")
    expect(window.frame()).toContain("Permission required")
    expect(window.frame()).toContain(`${LINE} reject`)
    expect(window.replies).toEqual([])
  })

  test("Escape three times opens the reason again and allows nothing", async () => {
    await using window = await child()
    await quiet(window)
    await press(window, "escape", "escape", "escape")
    expect(window.frame()).toContain("Reject permission")
    await quiet(window)
    expect(window.replies).toEqual([])
  })

  test("a held Enter never allows", async () => {
    await using window = await child()
    for (let count = 0; count < 20; count++) {
      window.keys.pressEnter()
      await Bun.sleep(30)
    }
    await quiet(window)
    expect(window.replies).toEqual([])
  })

  test("Tab, Enter allows once", async () => {
    await using window = await child()
    await quiet(window)
    await press(window, "tab", "enter")
    await answered(window, 1)
    expect(window.replies).toEqual(["one once"])
  })
})

describe("large window, the full-screen view of the question", () => {
  const full = async () => {
    const window = await large([ask("one")])
    window.keys.pressKey("f", { ctrl: true })
    await window.settle()
    await quiet(window)
    expect(window.frame()).toContain(`${LINE} minimize`)
    return window
  }

  test("the first Escape closes the view, the second refuses", async () => {
    await using window = await full()
    await press(window, "escape")
    expect(window.replies).toEqual([])
    expect(window.frame()).toContain(`${LINE} reject`)
    await press(window, "escape")
    await answered(window, 1)
    expect(window.replies).toEqual(["one reject"])
  })

  for (const [keys, answer] of [
    [["enter"], "reject"],
    [["shift+tab", "enter"], "reject"],
    [["tab", "enter"], "once"],
  ] as const)
    test(`${keys.join(", ")} means ${answer}`, async () => {
      await using window = await full()
      await press(window, ...keys)
      await answered(window, 1)
      expect(window.replies).toEqual([`one ${answer}`])
    })
})
