import { describe, expect, test } from "bun:test"
import { SessionConfirmation } from "@rufa-coder/core/session/confirmation"
import type { SessionMessage } from "@rufa-coder/core/session/message"
import { SessionSchema } from "@rufa-coder/core/session/schema"

const id = SessionSchema.ID.make("ses_child")
const parentID = SessionSchema.ID.make("ses_parent")
const reference = "RC-ABCDEFGH-23456723"
const message = (value: object) => value as unknown as SessionMessage.Info
const user = (id: string, text = "yes") => message({ type: "user", id, text })
const synthetic = (id: string, text = "yes") => message({ type: "synthetic", id, text })
const assistant = (...content: object[]) => message({ type: "assistant", id: "msg_a", content })
const said = { type: "text", text: "Working on it" }

describe("the server's question", () => {
  test("is found by its reference on the last line", () => {
    const text = `Shall I run this?\n\n_(ref ${reference})_`
    expect(SessionConfirmation.question(text)).toEqual({ reference, text: "Shall I run this?" })
    expect(SessionConfirmation.question(`${text}\n`)?.reference).toBe(reference)
    expect(SessionConfirmation.question(`Shall I? (ref ${reference})`)?.text).toBe("Shall I?")
  })

  test("is not found in other text", () => {
    for (const text of [
      "Shall I run this?",
      `(ref ${reference}) and then more`,
      "Shall I? (ref RC-abc)",
      "Shall I? (ref RC-ABCDEFGH)",
      "Shall I? (ref RC-ABCDEFGH-1111AAAA)",
      "",
    ])
      expect(SessionConfirmation.question(text)).toBeUndefined()
  })

  test("reaches another agent without its reference", () => {
    expect(SessionConfirmation.withoutReference(`Q1\n\n_(ref ${reference})_\n\nthen Q2 (ref ${reference})`)).toBe(
      "Q1\n\nthen Q2",
    )
  })

  test("reads well for a person, in every language of the server", () => {
    const question = (note: string, ask: string) =>
      `**Please confirm first.** Not yet:\n\n\`\`\`\nrm -rf **/agents\n\`\`\`\n\n- Safer: list it\n\n${note}\n\n${ask}`
    for (const note of [
      "Note for agents: only the user can answer this.\nSub-agent: hand this over.",
      "Hinweis für Agenten: nur der Nutzer kann das beantworten.",
      "Note pour les agents : seul l’utilisateur peut répondre.",
      "Hiweis fir Agenten: just de Benotzer kann dat beäntweren.",
      "Nota para agentes: só o utilizador pode responder.",
    ])
      expect(SessionConfirmation.readable(question(note, "Shall I? Reply **yes** or **no**."))).toBe(
        "Please confirm first. Not yet:\n\n    rm -rf **/agents\n\n- Safer: list it\n\nShall I? Reply yes or no.",
      )
    // The command itself stays, also when it is the part before the last line.
    expect(SessionConfirmation.readable("```\nrm -rf agents\n```\n\nShall I?")).toBe("    rm -rf agents\n\nShall I?")
  })
})

describe("the header", () => {
  test("names a sub-agent on every request", () => {
    const it = SessionConfirmation.make()
    expect(it.header({ id, parentID }, [])).toBe("ses_child")
    expect(it.header({ id, parentID }, [user("msg_1")])).toBe("ses_child")
    // Even a person's prompt there: their yes goes through the question.
    it.wrote("msg_1")
    expect(it.header({ id, parentID }, [user("msg_1")])).toBe("ses_child")
    expect(SessionConfirmation.header("ses_with space")).toBe("1")
    expect(SessionConfirmation.header(`ses_${"a".repeat(65)}`, reference)).toBe("1")
  })

  test("carries the person's yes only while it is the last word", () => {
    const it = SessionConfirmation.make()
    it.agreed(id, { reference, messageID: "msg_yes" })
    const history = [user("msg_1", "delete it"), assistant(said), synthetic("msg_yes")]
    const yes = `ses_child; user-answer=${reference}`
    expect(it.header({ id, parentID }, history)).toBe(yes)
    // The same request again after a lost connection, which left an empty answer behind.
    expect(it.header({ id, parentID }, [...history, assistant()])).toBe(yes)
    expect(it.header({ id, parentID }, [...history, assistant({ type: "tool" })])).toBe("ses_child")
    expect(it.header({ id, parentID }, history)).toBe("ses_child")
  })

  test("drops the yes when something else was said after it, or when it is gone", () => {
    for (const messages of [[synthetic("msg_yes"), user("msg_2", "and the rest")], [user("msg_1")], []]) {
      const it = SessionConfirmation.make()
      it.agreed(id, { reference, messageID: "msg_yes" })
      expect(it.header({ id, parentID }, messages)).toBe("ses_child")
    }
  })

  test("never mixes the answers of two sub-agents", () => {
    const it = SessionConfirmation.make()
    it.agreed(id, { reference, messageID: "msg_yes" })
    expect(it.header({ id: SessionSchema.ID.make("ses_two"), parentID }, [synthetic("msg_yes")])).toBe("ses_two")
  })

  test("is absent in a main session exactly when a person wrote the latest message", () => {
    const it = SessionConfirmation.make()
    it.wrote("msg_person")
    expect(it.header({ id }, [user("msg_person"), assistant(said)])).toBeUndefined()
    expect(it.header({ id }, [])).toBeUndefined()
    expect(it.header({ id }, [user("msg_person"), user("msg_agent")])).toBe("ses_child")
    expect(it.header({ id }, [user("msg_person"), synthetic("msg_report")])).toBe("ses_child")
    expect(it.header({ id }, [synthetic("msg_report"), user("msg_person")])).toBeUndefined()
  })
})

test("an answer counts once, and only from the person's client", () => {
  const it = SessionConfirmation.make()
  expect(it.takeAnswered("frm_1")).toBe(false)
  it.answered("frm_1")
  expect(it.takeAnswered("frm_1")).toBe(true)
  expect(it.takeAnswered("frm_1")).toBe(false)
  expect([it.first(reference), it.first(reference)]).toEqual([true, false])
})
