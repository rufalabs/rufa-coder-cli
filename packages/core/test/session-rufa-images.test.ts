import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { Rufa } from "@rufa-coder/util/rufa"
import { Image } from "@rufa-coder/core/image"
import { RufaImages } from "@rufa-coder/core/session/rufa-images"
import { SessionSchema } from "@rufa-coder/core/session/schema"
import { testEffect } from "./lib/effect"
import { AppNodeBuilder } from "@rufa-coder/core/effect/app-node-builder"

const it = testEffect(AppNodeBuilder.build(Image.node))
const stored = (data: string, more: Partial<RufaImages.Stored> = {}): RufaImages.Stored => ({
  mime: "image/png",
  name: "a.png",
  data,
  tool: false,
  ...more,
})
const GIF = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
const text = (result: ReadonlyArray<RufaImages.Sent | string>) =>
  result.map((item) => (typeof item === "string" ? item : "sent"))

describe("RufaImages", () => {
  it.effect("turns a type the server refuses into one it takes", () =>
    Effect.gen(function* () {
      const image = yield* Image.Service
      const [sent] = yield* RufaImages.select([stored(GIF, { mime: "image/gif" })], 0, image.normalize)
      if (typeof sent !== "object") throw new Error(String(sent))
      expect(Rufa.images.formats).toContain(sent.mime)
      expect(sent.data).toBeString()
    }),
  )

  it.effect("puts a note in place of what cannot be read, and gives its place to an older one", () =>
    Effect.gen(function* () {
      const image = yield* Image.Service
      const good = stored(GIF, { mime: "image/gif" })
      const bad = stored("bm90IGFuIGltYWdl")
      const result = yield* RufaImages.select([good, good, bad, good, good, bad, good], 0, image.normalize)
      expect(text(result)).toEqual([
        RufaImages.EARLIER,
        "sent",
        RufaImages.UNREADABLE,
        "sent",
        "sent",
        RufaImages.UNREADABLE,
        "sent",
      ])
      expect(text(yield* RufaImages.select([stored("", { data: undefined })], 0, image.normalize))).toEqual([
        RufaImages.UNREADABLE,
      ])
    }),
  )

  it.effect("stops at the total size, and keeps no older image after one that did not fit", () =>
    Effect.gen(function* () {
      const large = stored("A".repeat(4 * 1024 * 1024))
      const small = stored("AAAA")
      expect(text(yield* RufaImages.select([small, large, large, large], 0, undefined))).toEqual([
        RufaImages.EARLIER,
        RufaImages.EARLIER,
        "sent",
        "sent",
      ])
      const tooLarge = stored("A".repeat(Rufa.images.bytes + 4))
      expect(text(yield* RufaImages.select([tooLarge, small], 0, undefined))).toEqual([RufaImages.UNREADABLE, "sent"])
    }),
  )

  it.effect("leaves out what the server refused, until the conversation is compacted", () =>
    Effect.gen(function* () {
      const id = SessionSchema.ID.make("ses_refused")
      RufaImages.refuse(id, 2)
      RufaImages.refuse(id, 1)
      const small = stored("AAAA")
      expect(text(yield* RufaImages.select([small, small, small], RufaImages.refusedUpTo(id), undefined))).toEqual([
        RufaImages.REFUSED,
        RufaImages.REFUSED,
        "sent",
      ])
      RufaImages.forget(id)
      expect(RufaImages.refusedUpTo(id)).toBe(0)
    }),
  )

  it.effect("says what to do about the two refusals and nothing about others", () =>
    Effect.sync(() => {
      expect(RufaImages.explain(400, '{"error":{"code":"invalid_image"}}')).toMatchObject({ images: true })
      expect(RufaImages.explain(413, "")?.body).toContain("/compact")
      expect(RufaImages.explain(400, '{"error":{"code":"invalid_request"}}')).toBeUndefined()
    }),
  )
})
