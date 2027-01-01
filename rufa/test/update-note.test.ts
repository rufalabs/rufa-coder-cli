import { expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { RufaUpdateNote } from "../../packages/cli/src/rufa/update-note"

const seen: { path: string; headers: Record<string, string> }[] = []
let answer: () => Response = () => new Response("1.0.1\n")
const site = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    seen.push({
      path: new URL(request.url).pathname + new URL(request.url).search,
      headers: request.headers.toJSON() as Record<string, string>,
    })
    return answer()
  },
})
// Given with each look: the program reads its variable only once, which another test file may have done before.
const local = `http://127.0.0.1:${site.port}`
const folder = () => mkdtemp(path.join(tmpdir(), "rufa-note-"))
const version = "1.0.0"

test("says once a day that there is a newer version, and sends nothing about the person", async () => {
  const data = await folder()
  await RufaUpdateNote.look({ site: local, data, version, now: 1 })
  await RufaUpdateNote.look({ site: local, data, version, now: 1_000 })
  expect(seen.length).toBe(1)
  expect(seen[0]!.path).toBe("/coder/download/latest")
  expect(seen[0]!.headers["user-agent"]).toBe("rufa-coder/1.0.0")
  expect(Object.keys(seen[0]!.headers).filter((name) => /auth|cookie|session|project|id$/.test(name))).toEqual([])
  const note = RufaUpdateNote.text({ data, version })
  expect(note).toContain("Rufa Coder 1.0.1 is out (this is 1.0.0)")
  expect(note).toContain("curl -fsSL https://rufalabs.ai/install.sh | sh")
  expect(RufaUpdateNote.text({ data, version: "1.0.1" })).toBeUndefined()
  await RufaUpdateNote.look({ site: local, data, version, now: 25 * 60 * 60_000 })
  expect(seen.length).toBe(2)
})

test("is silent offline, for an older or a strange answer, and when switched off", async () => {
  for (const text of ["1.0.0", "0.9.9", "<html>", "1.0.1; rm -rf ~", "", "\u001b[31m9.9.9"]) {
    const data = await folder()
    answer = () => new Response(text)
    await RufaUpdateNote.look({ site: local, data, version })
    expect([text, RufaUpdateNote.text({ data, version })]).toEqual([text, undefined])
  }
  const data = await folder()
  answer = () => new Response("nope", { status: 500 })
  await RufaUpdateNote.look({ site: local, data, version })
  expect(RufaUpdateNote.text({ data, version })).toBeUndefined()
  process.env.RUFA_CODER_NO_UPDATE_CHECK = "1"
  const before = seen.length
  await RufaUpdateNote.look({ site: local, data: await folder(), version })
  expect(seen.length).toBe(before)
  delete process.env.RUFA_CODER_NO_UPDATE_CHECK
  await site.stop(true)
  await RufaUpdateNote.look({ site: local, data: await folder(), version })
})

test("compares versions as numbers", () => {
  expect(RufaUpdateNote.isNewer("1.0.10", "1.0.9")).toBe(true)
  expect(RufaUpdateNote.isNewer("1.0.9", "1.0.10")).toBe(false)
  expect(RufaUpdateNote.isNewer("v2.0.0", "1.9.9")).toBe(true)
})
