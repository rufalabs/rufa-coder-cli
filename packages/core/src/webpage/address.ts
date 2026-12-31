export * as WebAddress from "./address.js"

import { lookup } from "node:dns/promises"
import { BlockList, isIP } from "node:net"

/** IPv4 ranges that are not the public internet: this computer, private networks, and special uses. */
const special = new BlockList()
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  special.addSubnet(network, prefix, "ipv4")

/** The eight 16-bit groups of an IPv6 address. */
function groups(address: string) {
  const plain = address.replace(/%.*$/, "")
  const embedded = plain.match(/^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  const text = embedded
    ? `${embedded[1]}${((Number(embedded[2]) << 8) | Number(embedded[3])).toString(16)}:${((Number(embedded[4]) << 8) | Number(embedded[5])).toString(16)}`
    : plain
  const [head = "", tail] = text.split("::")
  const parse = (part: string) => (part ? part.split(":").map((item) => Number.parseInt(item, 16)) : [])
  const [start, end] = [parse(head), parse(tail ?? "")]
  return [...start, ...Array<number>(Math.max(0, 8 - start.length - end.length)).fill(0), ...end]
}

const v4 = (high: number, low: number) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`

/** Whether an IP address belongs to the public internet. Unknown forms do not. */
export function isPublic(address: string): boolean {
  const version = isIP(address)
  if (version === 4) return !special.check(address, "ipv4")
  if (version !== 6) return false
  const parts = groups(address)
  if (parts.length !== 8) return false
  const [first, second] = parts
  // IPv4 inside IPv6: mapped (`::ffff:`), and translated (`64:ff9b::`), which IPv6-only networks use for every site.
  if (parts.slice(0, 5).every((part) => part === 0) && parts[5] === 0xffff) return isPublic(v4(parts[6], parts[7]))
  if (first === 0x64 && second === 0xff9b && parts.slice(2, 6).every((part) => part === 0))
    return isPublic(v4(parts[6], parts[7]))
  // Only 2000::/3 is public. In it: documentation, and tunnels that can lead to a private IPv4 address.
  if (first < 0x2000 || first > 0x3fff) return false
  if (first === 0x2002) return false
  return !(first === 0x2001 && (second === 0xdb8 || second < 0x200)) && first !== 0x3fff
}

/** Names that mean this computer or its network, whatever a name server says. */
const localName = (host: string) =>
  !host.includes(".") || /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|corp|home\.arpa)$/.test(host)

export interface Resolved {
  readonly addresses: ReadonlyArray<{ readonly address: string; readonly family: number }>
  /** The host is this computer or in a private network, or one of its addresses is. */
  readonly local: boolean
}

const hostOf = (url: URL) =>
  url.hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase()

/** What the address itself already says, without a lookup. */
export function isLocal(url: URL) {
  const host = hostOf(url)
  return isIP(host) === 0 ? localName(host) : !isPublic(host)
}

/** Looks a URL's host up once. A connection must go to these addresses, so that a second lookup cannot differ. */
export async function resolve(url: URL, find: typeof lookup = lookup): Promise<Resolved> {
  const host = hostOf(url)
  const version = isIP(host)
  if (version !== 0) return { addresses: [{ address: host, family: version }], local: !isPublic(host) }
  const addresses = await find(host, { all: true })
  return { addresses, local: localName(host) || addresses.some((item) => !isPublic(item.address)) }
}
