import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { crc32, deflateSync } from "node:zlib"
import { sandbox } from "./cli"

/** A PNG of random points, so that it stays large, or of one colour. */
function png(width: number, height: number, colour?: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header.set([8, 2], 8)
  const row = width * 3 + 1
  const pixels = Buffer.alloc(row * height, colour ?? 0)
  if (colour === undefined) for (let i = 0; i < pixels.length; i += 1) pixels[i] = (i * 2654435761) >>> 24
  for (let y = 0; y < height; y++) pixels[y * row] = 0
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels, { level: 1 })),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

/** Width and height of a PNG or JPEG. */
function size(bytes: Buffer) {
  if (bytes.readUInt32BE(0) === 0x89504e47) return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] as const
  for (let i = 2; i < bytes.length; i += 2 + bytes.readUInt16BE(i + 2)) {
    const marker = bytes[i + 1]!
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return [bytes.readUInt16BE(i + 7), bytes.readUInt16BE(i + 5)] as const
  }
  throw new Error("not a PNG or JPEG")
}

const parts = (message: any): any[] => (Array.isArray(message.content) ? message.content : [])
const images = (body: any): { type: string; bytes: Buffer }[] =>
  body.messages.flatMap((message: any) =>
    parts(message)
      .filter((part) => part.type === "image_url")
      .map((part) => {
        const [, type, data] = part.image_url.url.match(/^data:([^;]+);base64,(.*)$/s)
        return { type, bytes: Buffer.from(data, "base64") }
      }),
  )

/** What Rufa's server refuses, by its rules of 31 December 2026. */
function broken(body: any, length: number) {
  const all = images(body)
  if (length > 16 * 1024 * 1024) return "body"
  if (
    body.messages.some((message: any) => message.role !== "user" && parts(message).some((p) => p.type === "image_url"))
  )
    return "an image outside a user message"
  if (all.length > 4) return `${all.length} images`
  if (all.reduce((sum, image) => sum + image.bytes.length, 0) > 10 * 1024 * 1024) return "images together"
  for (const image of all) {
    const [width, height] = size(image.bytes)
    if (!["image/png", "image/jpeg", "image/webp"].includes(image.type)) return image.type
    if (image.bytes.length > 5 * 1024 * 1024) return "bytes"
    if (width * height > 16_000_000 || Math.max(width, height) > 8192) return `${width}x${height}`
  }
}

function server(options: { refuse?: (body: any) => Response | undefined } = {}) {
  const requests: any[] = []
  const refused: string[] = []
  const http = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    maxRequestBodySize: 200 * 1024 * 1024,
    async fetch(request) {
      if (!request.url.endsWith("/chat/completions"))
        return Response.json({ object: "list", data: [{ id: "rufa-dev", object: "model" }] })
      const text = await request.text()
      const body = JSON.parse(text)
      const wrong = broken(body, text.length)
      if (wrong) {
        refused.push(wrong)
        return Response.json({ error: { message: wrong, code: "invalid_image" } }, { status: 400 })
      }
      if (body.tools?.length) requests.push(body)
      const no = body.tools?.length ? options.refuse?.(body) : undefined
      if (no) return no
      const last = body.messages.findLast((message: any) => message.role === "user")
      const file = body.messages.at(-1) === last && JSON.stringify(last).match(/READ (\w+\.\w+|yes)/)?.[1]
      const part = (delta: object, finish: string | null) =>
        `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "rufa-dev", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      const call = {
        index: 0,
        id: `call_${requests.length}`,
        type: "function",
        function: { name: "read", arguments: JSON.stringify({ path: file }) },
      }
      return new Response(
        (file && body.tools?.length
          ? part({ tool_calls: [call] }, null) + part({}, "tool_calls")
          : part({ content: "SEEN" }, null) + part({}, "stop")) + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      )
    },
  })
  return {
    url: `http://127.0.0.1:${http.port}/v1`,
    requests,
    refused,
    [Symbol.dispose]: () => void http.stop(true),
  }
}

const uri = (type: string, bytes: Buffer) => `data:${type};base64,${bytes.toString("base64")}`
const everything = { permissions: [{ action: "*", resource: "*", effect: "allow" }] }

async function chat(box: Awaited<ReturnType<typeof sandbox>>, url: string, settings: object = {}) {
  const cli = await box.serve({
    RUFA_API_BASE_URL: url,
    RUFA_CODER_CONFIG_CONTENT: JSON.stringify({ ...everything, ...settings }),
  })
  const id = (await cli.api("POST", "/api/session", {})).data.id
  return {
    id,
    api: cli.api,
    async say(text: string, files: { uri: string; name: string }[] = []) {
      await cli.api("POST", `/api/session/${id}/prompt`, { text, files })
      await cli.api("POST", `/api/experimental/session/${id}/wait`)
    },
    stored: async () => JSON.stringify((await cli.api("GET", `/api/session/${id}/message?order=asc&limit=200`)).data),
    [Symbol.asyncDispose]: () => cli[Symbol.asyncDispose](),
  }
}
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

test("a chat with six images sends the newest four, says so for the others and keeps them all", async () => {
  await using box = await sandbox()
  using rufa = server()
  await using session = await chat(box, rufa.url)
  const pictures = [10, 40, 80, 120, 160, 200].map((colour) => png(40, 40, colour))
  for (const [index, picture] of pictures.entries())
    await session.say(`picture ${index + 1}`, [{ uri: uri("image/png", picture), name: `p${index + 1}.png` }])
  await session.say("and now?")
  expect(rufa.refused).toEqual([])
  expect(rufa.requests.map((body) => images(body).length)).toEqual([1, 2, 3, 4, 4, 4, 4])
  const last = rufa.requests.at(-1)
  expect(images(last).map((image) => hash(image.bytes))).toEqual(pictures.slice(2).map(hash))
  expect(JSON.stringify(last).match(/earlier image not sent/g)).toHaveLength(2)
  // The note stands where the image was.
  const first = last.messages.find((message: any) => JSON.stringify(message).includes("picture 1"))
  expect(JSON.stringify(first)).toContain("earlier image not sent")
  const stored = await session.stored()
  for (const picture of pictures) expect(stored).toContain(picture.toString("base64"))
}, 60_000)

test("six images in one message do not fail either", async () => {
  await using box = await sandbox()
  using rufa = server()
  await using session = await chat(box, rufa.url)
  await session.say(
    "all six",
    [10, 40, 80, 120, 160, 200].map((colour, i) => ({ uri: uri("image/png", png(30, 30, colour)), name: `${i}.png` })),
  )
  expect(rufa.refused).toEqual([])
  expect(images(rufa.requests[0])).toHaveLength(4)
  expect(JSON.stringify(rufa.requests[0]).match(/earlier image not sent/g)).toHaveLength(2)
}, 60_000)

test("a screenshot that is too large is made smaller, also when the user turned that off for other models", async () => {
  await using box = await sandbox()
  using rufa = server()
  await using session = await chat(box, rufa.url)
  const large = png(9_000, 2_500)
  expect(large.length).toBeGreaterThan(5 * 1024 * 1024)
  await session.say("what is on it?", [{ uri: uri("image/png", large), name: "screen.png" }])
  expect(rufa.refused).toEqual([])
  expect(images(rufa.requests[0])).toHaveLength(1)

  await using plain = await chat(box, rufa.url, {
    media: { image: { auto_resize: false, max_width: 20_000, max_height: 20_000, max_base64_bytes: 200_000_000 } },
  })
  await plain.say("and this?", [{ uri: uri("image/png", png(9_000, 2_500, 90)), name: "wide.png" }])
  await plain.say("still there?")
  expect(rufa.refused).toEqual([])
  const [width, height] = size(images(rufa.requests.at(-1))[0]!.bytes)
  expect(width).toBeLessThanOrEqual(8_192)
  expect(width * height).toBeLessThanOrEqual(16_000_000)
}, 60_000)

test("an image that a tool read goes out in a user message, and its name is never the user's yes", async () => {
  await using box = await sandbox()
  using rufa = server()
  await writeFile(path.join(box.project, "chart.png"), png(50, 50, 70))
  await writeFile(path.join(box.project, "yes"), png(50, 50, 90))
  await using session = await chat(box, rufa.url)
  await session.say("READ chart.png")
  await session.say("READ yes")
  expect(rufa.refused).toEqual([])
  expect(images(rufa.requests.at(-1))).toHaveLength(2)
  const texts = rufa.requests
    .at(-1)
    .messages.filter((message: any) => message.role === "user" && JSON.stringify(message).includes("image_url"))
    .map((message: any) =>
      parts(message)
        .map((part) => part.text ?? "")
        .join("\n")
        .trim(),
    )
  expect(texts).toHaveLength(2)
  for (const text of texts) expect(text).toStartWith("[Image from a tool: ")
}, 60_000)

test("a refused image is not sent again, the user is told what to do, and the chat goes on", async () => {
  await using box = await sandbox()
  const marker = png(60, 60, 33).toString("base64")
  using rufa = server({
    refuse: (body) =>
      JSON.stringify(body).includes(marker)
        ? Response.json(
            { error: { message: "bad image", type: "invalid_request_error", code: "invalid_image" } },
            { status: 400 },
          )
        : undefined,
  })
  await using session = await chat(box, rufa.url)
  await session.say("look", [{ uri: `data:image/png;base64,${marker}`, name: "bad.png" }])
  expect(rufa.requests).toHaveLength(1)
  expect(await session.stored()).toContain("Rufa Dev refused an image of this conversation")
  await session.say("again")
  expect(rufa.requests).toHaveLength(2)
  expect(JSON.stringify(rufa.requests[1])).toContain("Rufa's server refused the request it was in")
  // A new image after that goes out as usual.
  await session.say("another", [{ uri: uri("image/png", png(60, 60, 99)), name: "good.png" }])
  expect(images(rufa.requests.at(-1))).toHaveLength(1)
}, 60_000)

test("a request that is too large is not sent again", async () => {
  await using box = await sandbox()
  using rufa = server({
    refuse: () => Response.json({ error: { message: "too large", code: "request_too_large" } }, { status: 413 }),
  })
  await using session = await chat(box, rufa.url)
  await session.say("look", [{ uri: uri("image/png", png(60, 60, 5)), name: "a.png" }])
  expect(rufa.requests).toHaveLength(1)
  expect(await session.stored()).toContain("too large for one request")
}, 60_000)
