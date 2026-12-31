import { describe, expect, test } from "bun:test"
import { Agent } from "@rufa-coder/core/agent"
import { Model } from "@rufa-coder/core/model"
import { Provider } from "@rufa-coder/core/provider"
import { SessionMessage } from "@rufa-coder/core/session/message"
import { LiveText } from "@rufa-coder/core/session/runner/live-text"
import { DateTime } from "effect"

const id = SessionMessage.ID.create()

const text = (value: string) => SessionMessage.AssistantText.make({ type: "text", text: value })

const message = (...content: SessionMessage.AssistantContent[]) =>
  SessionMessage.Assistant.make({
    id,
    type: "assistant",
    agent: Agent.ID.make("build"),
    model: { id: Model.ID.make("model"), providerID: Provider.ID.make("provider") },
    content,
    time: { created: DateTime.makeUnsafe(0) },
  })

describe("LiveText.overlay", () => {
  test("adds the text streamed so far to the open text part until it ends", () => {
    const running = message(text(""))
    LiveText.set(id, "")
    LiveText.append(id, "Hel")
    expect(LiveText.overlay(running)).toMatchObject({ content: [{ type: "text", text: "Hel" }] })
    LiveText.append(id, "lo")
    expect(LiveText.overlay(running)).toMatchObject({ content: [{ type: "text", text: "Hello" }] })

    LiveText.clear(id)
    expect(LiveText.overlay(running)).toEqual(running)
  })

  test("overlays only the last text part", () => {
    const running = message(text("First"), text(""))
    LiveText.set(id, "")
    LiveText.append(id, "Second")
    expect(LiveText.overlay(running)).toMatchObject({
      content: [
        { type: "text", text: "First" },
        { type: "text", text: "Second" },
      ],
    })

    LiveText.clear(id)
    expect(LiveText.overlay(running)).toEqual(running)
  })
})
