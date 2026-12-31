export * as RufaImages from "./rufa-images.js"

import { createHash } from "node:crypto"
import { Effect } from "effect"
import { Rufa } from "@rufa-coder/util/rufa"
import type { Image } from "../image.js"
import type { SessionSchema } from "./schema.js"

/** An image of the conversation as it is stored. `data` is base64, and missing for an image that is only an address. */
export interface Stored {
  readonly mime: string
  readonly name: string | undefined
  readonly data: string | undefined
  /** A tool returned it, so it goes out in a message that reads as if the user had written it. */
  readonly tool: boolean
}
export type Sent = { readonly mime: string; readonly name?: string; readonly data?: string }

const note = (why: string) =>
  `[${why}. Do not describe it from memory. If you need it, read the file again or ask the user to send it again.]`
export const EARLIER = note(`earlier image not sent: a request takes the newest ${Rufa.images.count} images`)
export const REFUSED = note("image not sent: Rufa's server refused the request it was in")
export const UNREADABLE = note("image not sent: it could not be read or made small enough")

// A conversation goes out again with every step, and preparing an image decodes it.
const CACHE = 32
const cache = new Map<string, Sent | string>()

const limits = {
  autoResize: true,
  maxWidth: Rufa.images.side,
  maxHeight: Rufa.images.side,
  maxPixels: Rufa.images.pixels,
  maxBase64Bytes: Rufa.images.bytes,
  formats: Rufa.images.formats,
} satisfies Image.Limits

const fit = Effect.fnUntraced(function* (
  image: Stored,
  normalize: Image.Interface["normalize"] | undefined,
): Effect.fn.Return<Sent | string> {
  const { data, mime } = image
  if (!data) return UNREADABLE
  const key = createHash("sha256").update(mime).update("\0").update(data).digest("hex")
  const known = cache.get(key)
  if (known !== undefined) return known
  const asIs = Rufa.images.formats.includes(mime) && data.length <= Rufa.images.bytes ? { mime } : UNREADABLE
  const resource = image.name ?? "image"
  // Without the part that decodes images, only the format and the size are known.
  if (normalize === undefined) return asIs
  const result = yield* normalize(resource, { uri: resource, content: data, encoding: "base64", mime }, limits).pipe(
    Effect.map((sent): Sent => (sent.content === data ? { mime } : { mime: sent.mime, data: sent.content })),
    Effect.catchTags({
      "Image.ResizerUnavailableError": () => Effect.succeed(undefined),
      "Image.DecodeError": () => Effect.succeed(UNREADABLE),
      "Image.SizeError": () => Effect.succeed(UNREADABLE),
    }),
  )
  if (result === undefined) return asIs
  if (cache.size >= CACHE) cache.delete(cache.keys().next().value!)
  cache.set(key, result)
  return result
})

/**
 * What goes out for each image of a conversation, oldest first: the newest ones that Rufa's server takes in one request,
 * and a note in place of every other. The stored conversation keeps them all.
 */
export const select = Effect.fn("RufaImages.select")(function* (
  images: ReadonlyArray<Stored>,
  refused: number,
  normalize: Image.Interface["normalize"] | undefined,
) {
  const result: Array<Sent | string> = images.map((_, index) => (index < refused ? REFUSED : EARLIER))
  let count = 0
  let bytes = 0
  for (let index = images.length - 1; index >= refused && count < Rufa.images.count; index--) {
    const image = images[index]!
    const sent = yield* fit(image, normalize)
    if (typeof sent === "string") {
      result[index] = sent
      continue
    }
    bytes += (sent.data ?? image.data!).length
    if (bytes > Rufa.images.total) break
    count++
    // The name stands before the image as text. Without these words a file called "yes" would read as the user's yes.
    result[index] = image.tool ? { ...sent, name: `[Image from a tool: ${image.name ?? "no name"}]` } : sent
  }
  return result
})

// The server refuses the whole request and does not say which image was wrong, so every later request would fail too.
const refusals = new Map<SessionSchema.ID, number>()
export const refusedUpTo = (sessionID: SessionSchema.ID) => refusals.get(sessionID) ?? 0
export const refuse = (sessionID: SessionSchema.ID, count: number) =>
  void refusals.set(sessionID, Math.max(count, refusedUpTo(sessionID)))
export const forget = (sessionID: SessionSchema.ID) => void refusals.delete(sessionID)

/** The answer to a request that the server refused for its images or its size, with what the user can do about it. */
export function explain(status: number, body: string): { readonly images: boolean; readonly body: string } | undefined {
  const images = status === 400 && body.includes("invalid_image")
  if (!images && status !== 413) return undefined
  const message = images
    ? "Rufa Dev refused an image of this conversation. Send your message again: the images up to here are then left out. To show one again, save it as PNG or JPEG first."
    : "This conversation is too large for one request. Use /compact, then send your message again."
  return {
    images,
    body: JSON.stringify({
      error: { message, type: "invalid_request_error", code: images ? "invalid_image" : "request_too_large" },
    }),
  }
}
