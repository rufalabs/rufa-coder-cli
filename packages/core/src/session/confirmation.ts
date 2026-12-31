export * as SessionConfirmation from "./confirmation.js"

import { makeGlobalNode } from "@rufa-coder/util/effect/app-node"
import { Context, Layer } from "effect"
import type { SessionMessage } from "./message.js"
import type { SessionSchema } from "./schema.js"

/**
 * Rufa's server holds back a tool call that can destroy data and asks first. In a normal session the user simply
 * answers "yes". A sub-agent has no user: its messages come from another agent, whose yes must never count. So every
 * request of a sub-agent carries `X-Rufa-Parent-Session`, and the server then puts a reference below its question. Rufa
 * Code shows that question to the person, and only their own answer is sent back with the reference.
 *
 * The same holds for a main session whose latest message no person wrote, because an agent can write into other sessions.
 */
export const HEADER = "X-Rufa-Parent-Session"

/** Another tool's name for the same thing. Rufa's API answers it with "no yes counts", so it is never sent there. */
export const OTHER_HEADER = "x-parent-session-id"

export const YES = "yes"
export const NO =
  "No. The user did not agree. Do not do this, and do not try to reach the same result in another way. Say in your report that the user did not agree."

const LAST_LINE = /\n*[ \t]*_?\(ref (RC-[A-Z2-7]{8}(?:-[A-Z2-7]{8}){1,12})\)_?\s*$/
const ANY_LINE = /\n*[ \t]*_?\(ref RC-[A-Z2-7-]+\)_?/g

/** The server's question in an answer that ends with its reference. */
export function question(text: string) {
  const found = LAST_LINE.exec(text)
  if (!found) return undefined
  return { reference: found[1]!, text: text.slice(0, found.index).trim() }
}

/**
 * The question as a person reads it: without the server's note for agents, which stands before the last line in every
 * language, and without the marks for bold text and code.
 */
export function readable(text: string) {
  const parts = text.split(/\n{2,}/)
  const note = parts.at(-2)
  if (note !== undefined && /\bagent/i.test(note) && !note.includes("```") && !note.startsWith("- "))
    parts.splice(-2, 1)
  let code = false
  return parts
    .join("\n\n")
    .split("\n")
    .flatMap((line) => {
      if (/^`{3,}/.test(line)) {
        code = !code
        return []
      }
      return [code ? `    ${line}` : line.replaceAll("**", "")]
    })
    .join("\n")
}

/** Another agent gets the text without the reference, which is only for the person's own answer. */
export const withoutReference = (text: string) => text.replace(ANY_LINE, "")

/** `1` means that no yes counts at all. */
export function header(sessionID: string, reference?: string) {
  if (!/^ses_[A-Za-z0-9_-]{1,64}$/.test(sessionID)) return "1"
  return reference === undefined ? sessionID : `${sessionID}; user-answer=${reference}`
}

export interface Interface {
  /** Records that a person wrote this message in their own client. */
  readonly wrote: (messageID: string) => void
  /** Records that a person answered this form in their own client. Nothing else can answer it. */
  readonly answered: (formID: string) => void
  /** Whether a person answered this form. True once. */
  readonly takeAnswered: (formID: string) => boolean
  /** Whether this question has not been shown yet. The server never uses a reference twice, so a second one is a copy. */
  readonly first: (reference: string) => boolean
  /** Records the person's yes, which `messageID` carries to the server. */
  readonly agreed: (sessionID: SessionSchema.ID, answer: { reference: string; messageID: string }) => void
  /** The header for the next request of this session, or undefined for a normal session of a person. */
  readonly header: (
    session: Pick<SessionSchema.Info, "id" | "parentID">,
    messages: ReadonlyArray<SessionMessage.Info>,
  ) => string | undefined
}

export class Service extends Context.Service<Service, Interface>()("@rufa-coder/SessionConfirmation") {}

/** Kept in memory on purpose: after a restart nothing counts as agreed, and the server asks again. */
const REMEMBERED = 10_000
const remember = (set: Set<string>, value: string) => {
  set.add(value)
  if (set.size > REMEMBERED) set.delete(set.values().next().value!)
}

/** What the provider gets as the user's words. */
const speaks = (message: SessionMessage.Info) =>
  message.type === "user" || message.type === "synthetic" || message.type === "skill" || message.type === "shell"

/** An attempt that failed before the model said or did anything. */
const empty = (message: SessionMessage.Info) =>
  message.type === "assistant" &&
  message.content.every((part) => part.type !== "tool" && (part.type !== "text" || part.text.trim() === ""))

export const make = (): Interface => {
  const written = new Set<string>()
  const forms = new Set<string>()
  const references = new Set<string>()
  const answers = new Map<string, { reference: string; messageID: string }>()
  return {
    wrote: (messageID) => remember(written, messageID),
    answered: (formID) => remember(forms, formID),
    takeAnswered: (formID) => forms.delete(formID),
    first: (reference) => {
      if (references.has(reference)) return false
      remember(references, reference)
      return true
    },
    agreed: (sessionID, answer) => {
      answers.set(sessionID, answer)
    },
    header: (session, messages) => {
      const answer = answers.get(session.id)
      if (answer) {
        // The yes counts for the one request that carries it, which may be repeated after a lost connection.
        const at = messages.findIndex((message) => message.id === answer.messageID)
        if (at >= 0 && messages.slice(at + 1).every(empty)) return header(session.id, answer.reference)
        answers.delete(session.id)
      }
      if (session.parentID) return header(session.id)
      const last = messages.findLast(speaks)
      // A command that the user ran themselves carries its output, never a plain yes.
      return last === undefined || last.type === "shell" || written.has(last.id) ? undefined : header(session.id)
    },
  }
}

const layer = Layer.sync(Service, make)

export const node = makeGlobalNode({ service: Service, layer, deps: [] })
