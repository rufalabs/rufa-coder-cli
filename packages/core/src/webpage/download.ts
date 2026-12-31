export * as WebDownload from "./download.js"

import { Brand } from "@rufa-coder/util/brand"
import http from "node:http"
import https from "node:https"
import type { LookupFunction } from "node:net"
import { Readable } from "node:stream"
import zlib from "node:zlib"
import type { WebAddress } from "./address.js"

export const MAX_BYTES = 5 * 1024 * 1024
export const redirects: ReadonlySet<number> = new Set([301, 302, 303, 307, 308])

export interface Response {
  readonly status: number
  readonly headers: Headers
  readonly bytes: Uint8Array
  /** The body was longer than `MAX_BYTES`, and its rest was not read. */
  readonly cut: boolean
}

const headers = {
  "User-Agent": `Mozilla/5.0 (compatible; ${Brand.app})`,
  Accept: "text/markdown, text/html;q=0.9, application/xhtml+xml;q=0.9, text/plain;q=0.8, */*;q=0.5",
  "Accept-Language": "en, *;q=0.5",
}

/** One request without following a redirect, over a connection to the addresses that were checked. */
export async function get(url: URL, resolved: WebAddress.Resolved, signal: AbortSignal): Promise<Response> {
  if (proxied(url)) {
    // The proxy makes the connection, so there is no address to hold on to.
    const response = await fetch(url, { headers, redirect: "manual", signal })
    const body = response.body ? Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]) : undefined
    return { status: response.status, headers: response.headers, ...(await collect(body, response.status)) }
  }
  const lookup: LookupFunction = (_, options, callback) => {
    if (options.all) return callback(null, [...resolved.addresses])
    callback(null, resolved.addresses[0].address, resolved.addresses[0].family)
  }
  const message = await new Promise<http.IncomingMessage>((done, fail) => {
    const request = (url.protocol === "https:" ? https : http).get(
      url,
      { lookup, signal, agent: false, headers: { ...headers, "Accept-Encoding": "gzip, br, deflate" } },
      done,
    )
    request.on("error", fail)
  })
  const received = new Headers()
  for (const [name, value] of Object.entries(message.headers))
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) received.append(name, item)
  try {
    const body = await collect(decompressed(message, received.get("content-encoding")), message.statusCode ?? 0)
    return { status: message.statusCode ?? 0, headers: received, ...body }
  } finally {
    message.destroy()
  }
}

function decompressed(message: http.IncomingMessage, encoding: string | null): Readable {
  const kind = encoding?.trim().toLowerCase()
  const stream =
    kind === "gzip" || kind === "x-gzip"
      ? zlib.createGunzip()
      : kind === "br"
        ? zlib.createBrotliDecompress()
        : kind === "deflate"
          ? zlib.createInflate()
          : undefined
  if (!stream) return message
  message.on("error", (error) => stream.destroy(error))
  return message.pipe(stream)
}

/** Counts what comes out of the decompression, so that a small answer cannot grow without a limit. */
async function collect(body: Readable | undefined, status: number) {
  if (!body || redirects.has(status)) {
    body?.destroy()
    return { bytes: new Uint8Array(), cut: false }
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of body) {
    const bytes = Buffer.from(chunk)
    if (size + bytes.length > MAX_BYTES) {
      chunks.push(bytes.subarray(0, MAX_BYTES - size))
      body.destroy()
      return { bytes: new Uint8Array(Buffer.concat(chunks)), cut: true }
    }
    chunks.push(bytes)
    size += bytes.length
  }
  return { bytes: new Uint8Array(Buffer.concat(chunks)), cut: false }
}

/** Whether the usual proxy variables apply to a URL. */
export function proxied(url: URL, env: Record<string, string | undefined> = process.env) {
  const value = (name: string) => env[name.toLowerCase()] || env[name.toUpperCase()]
  if (!value(url.protocol === "https:" ? "https_proxy" : "http_proxy")) return false
  const host = url.hostname.toLowerCase()
  return !(value("no_proxy") ?? "").split(",").some((entry) => {
    const name = entry
      .trim()
      .toLowerCase()
      .replace(/:\d+$/, "")
      .replace(/^\*?\./, "")
    return name === "*" || (name !== "" && (host === name || host.endsWith(`.${name}`)))
  })
}

/** The text of a body, in the character set that the server or the page names. */
export function decode(bytes: Uint8Array, contentType: string) {
  const start = new TextDecoder("latin1").decode(bytes.subarray(0, 2048))
  const mark =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : undefined
  const name =
    mark ??
    contentType.match(/charset\s*=\s*["']?([\w.:-]+)/i)?.[1] ??
    start.match(/<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i)?.[1] ??
    "utf-8"
  try {
    return new TextDecoder(name as ConstructorParameters<typeof TextDecoder>[0]).decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes)
  }
}
