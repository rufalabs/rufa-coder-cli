export * as ConversationHistoryTool from "./conversation-history.js"

import { ToolFailure } from "@rufa-coder/ai/effect"
import type { Context } from "@rufa-coder/plugin/effect/plugin"
import type { SessionHooks } from "@rufa-coder/plugin/effect/session"
import { and, asc, eq, gt, inArray } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { Database } from "../../database/database.js"
import { SessionHistory } from "../../session/history.js"
import { SessionMessage } from "../../session/message.js"
import { SessionRecentText } from "../../session/recent-text.js"
import { SessionSchema } from "../../session/schema.js"
import { SessionMessageTable } from "../../session/sql.js"

/**
 * Looks things up in the stored conversation once a compaction has replaced it with a summary. Without one the model
 * still has every message, so neither the tool nor its note is sent.
 */
export const name = "conversation_history"

const CHECKPOINT = "<conversation-checkpoint>"
const NOTE = `The summary leaves details out. The full original conversation is stored: use the ${name} tool to look something up in it instead of guessing or asking the user again.`

const MAX_HITS = 8
const SNIPPET = 400
const MESSAGE_LIMIT = 16_000
const PAGE = 100

const DESCRIPTION = `Look up details in this session's original conversation, from before it was summarized. Give words to search for, and optionally the ID of a found message to read it in full. Searches user messages, replies, and tool calls with their complete output.`

export const Input = Schema.Struct({
  query: Schema.optionalKey(Schema.String).annotate({
    description: "Words to search for, such as a name, path, error text or number.",
  }),
  messageID: Schema.optionalKey(SessionMessage.ID).annotate({
    description: "Read this message in full instead of searching.",
  }),
})

/** Everything one message says, tool output included. */
export const messageText = (message: SessionMessage.Info) => {
  if (message.type === "shell") return `[Shell]: ${message.command}\n${message.output?.output ?? ""}`
  if (message.type !== "assistant") return SessionRecentText.messageToText(message)
  return message.content
    .flatMap((part) => {
      if (part.type === "text") return [`[Assistant]: ${part.text}`]
      if (part.type !== "tool") return []
      const input = typeof part.state.input === "string" ? part.state.input : JSON.stringify(part.state.input)
      const output =
        part.state.status === "completed"
          ? SessionRecentText.serializeToolContent(part.state.content)
          : part.state.status === "error"
            ? part.state.error.message
            : ""
      return [`[Tool call]: ${part.name}(${input})\n${output}`]
    })
    .join("\n")
}

/** The passages that match most of the words, best first and then newest first. */
export const search = (messages: ReadonlyArray<{ readonly id: string; readonly text: string }>, query: string) => {
  const words = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))]
  if (words.length === 0) return []
  return messages
    .flatMap((message, index) => {
      const text = message.text.toLowerCase()
      const found = words.filter((word) => text.includes(word))
      if (found.length === 0) return []
      // The longest word is usually the most telling one.
      const at = text.indexOf(found.toSorted((a, b) => b.length - a.length)[0])
      const start = Math.max(0, at - SNIPPET / 2)
      const end = Math.min(message.text.length, at + SNIPPET)
      return [
        {
          id: message.id,
          index,
          score: found.length,
          snippet: `${start > 0 ? "…" : ""}${message.text.slice(start, end)}${end < message.text.length ? "…" : ""}`,
        },
      ]
    })
    .toSorted((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, MAX_HITS)
}

export const Plugin = {
  id: "rufa.tool.conversation-history",
  effect: Effect.fn("ConversationHistoryTool.Plugin")(function* (ctx: Context) {
    const db = (yield* Database.Service).db

    const load = Effect.fn("ConversationHistoryTool.load")(function* (sessionID: SessionSchema.ID) {
      const found: Array<{ readonly id: string; readonly text: string }> = []
      let after = -1
      while (true) {
        const rows = yield* db
          .select()
          .from(SessionMessageTable)
          .where(
            and(
              eq(SessionMessageTable.session_id, sessionID),
              gt(SessionMessageTable.seq, after),
              inArray(SessionMessageTable.type, ["user", "assistant", "shell", "synthetic"]),
            ),
          )
          .orderBy(asc(SessionMessageTable.seq))
          .limit(PAGE)
          .all()
          .pipe(Effect.orDie)
        for (const message of yield* SessionHistory.decodeMessageRows(db, rows)) {
          const text = messageText(message)
          if (text) found.push({ id: message.id, text })
        }
        if (rows.length < PAGE) return found
        after = rows[rows.length - 1].seq
      }
    })

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          options: { codemode: false },
          description: DESCRIPTION,
          input: Input,
          output: Schema.String,
          execute: (input, context) =>
            Effect.gen(function* () {
              const messages = yield* load(SessionSchema.ID.make(context.sessionID))
              if (input.messageID) {
                const message = messages.find((item) => item.id === input.messageID)
                if (!message) return yield* Effect.fail(new Error(`No message ${input.messageID} in this session`))
                return message.text.length <= MESSAGE_LIMIT
                  ? message.text
                  : `${message.text.slice(0, MESSAGE_LIMIT)}\n[cut after ${MESSAGE_LIMIT} characters; search for words further on]`
              }
              if (!input.query?.trim()) return yield* Effect.fail(new Error("Give a query or a messageID"))
              const hits = search(messages, input.query)
              if (hits.length === 0) return "Nothing found. Try fewer or other words."
              return hits.map((hit) => `<message id="${hit.id}">\n${hit.snippet}\n</message>`).join("\n\n")
            }).pipe(
              Effect.map((output) => ({ output, content: output })),
              Effect.mapError((error) => new ToolFailure({ message: error.message, error })),
            ),
        }),
      )
      .pipe(Effect.orDie)

    // Requests beside the session's own, for a summary or a review, must open like them to reuse their prompt cache.
    const hook = (event: SessionHooks["context"]) =>
      Effect.sync(() => {
        if (!(name in event.tools)) return
        const index = event.messages.findIndex((message) => {
          const [part] = message.content
          return message.role === "user" && part?.type === "text" && part.text.startsWith(CHECKPOINT)
        })
        const message = event.messages[index]
        const [part, ...rest] = message?.content ?? []
        if (part?.type !== "text") {
          delete event.tools[name]
          return
        }
        event.messages[index] = Object.assign({}, message, {
          content: [{ ...part, text: `${part.text}\n\n${NOTE}` }, ...rest],
        })
      })
    for (const kind of ["context", "compaction", "generate"] as const) yield* ctx.session.hook(kind, hook)
  }),
}
