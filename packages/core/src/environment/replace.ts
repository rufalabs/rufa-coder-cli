import fs from "node:fs/promises"
import path from "node:path"

/**
 * Replaces the bytes of a file so that a write that fails, for example on a full disk, leaves the old file as it was.
 *
 * It writes into the file itself. A new file beside it, swapped in by a rename, would change the owner, extra rights and
 * hard links, turn a link into a file, and fail in a folder where the user may not create files. So the order makes it
 * safe instead: first the bytes behind the old end, which is the only part that needs room on the disk; then the rest,
 * with the old bytes at hand; and last the cut to the new length, which cannot run out of room.
 */

/** What this module needs of an open file, so that a test can let any step fail. */
export type Handle = Pick<fs.FileHandle, "read" | "write" | "truncate" | "sync">

const reasons: Record<string, string> = {
  ENOSPC: "the disk is full",
  EDQUOT: "your disk quota is used up",
  EFBIG: "the file is too large for this disk",
  EACCES: "you have no right to write there",
  EPERM: "you have no right to write there",
  EROFS: "the disk is read-only",
  EIO: "the disk reported an error",
}

const errorCode = (cause: unknown) =>
  cause !== null && typeof cause === "object" && "code" in cause ? cause.code : undefined

/** Why a file operation failed, in words for a person. */
export function reason(cause: unknown) {
  const code = errorCode(cause)
  const known = typeof code === "string" ? reasons[code] : undefined
  if (known) return `${known} (${String(code)})`
  return cause instanceof Error ? cause.message : String(cause)
}

/** The write failed, and the file is as it was before. */
export class NotWritten extends Error {
  override readonly name = "NotWritten"
  readonly code: unknown
  constructor(file: string, cause: unknown) {
    super(`${path.basename(file)} could not be written: ${reason(cause)}. Nothing was changed.`, { cause })
    this.code = errorCode(cause)
  }
}

/** The write failed in the middle, and the old text could not be put back either. */
export class Damaged extends Error {
  override readonly name = "Damaged"
  /** Where the old text is, when a copy for undo was made. */
  copy?: string
  constructor(
    readonly file: string,
    readonly reason: string,
  ) {
    super()
  }
  override get message() {
    return `${path.basename(this.file)} could not be written completely: ${this.reason}. Its old text could not be put back safely either. ${
      this.copy ? `The old text is saved in ${this.copy}` : "There is no copy of the old text"
    }.`
  }
}

const writeAll = async (handle: Handle, bytes: Uint8Array, position: number) => {
  for (let done = 0; done < bytes.length; ) {
    const { bytesWritten } = await handle.write(bytes, done, bytes.length - done, position + done)
    if (bytesWritten === 0) throw new Error("the disk took no more bytes")
    done += bytesWritten
  }
}

const readAll = async (handle: Handle, length: number) => {
  const bytes = new Uint8Array(length)
  let done = 0
  while (done < length) {
    const { bytesRead } = await handle.read(bytes, done, length - done, done)
    if (bytesRead === 0) break
    done += bytesRead
  }
  return bytes.subarray(0, done)
}

// Some disks report a full disk only now. A disk that knows no sync says so, and that is no failed write.
const sync = (handle: Handle) =>
  handle.sync().catch((cause: unknown) => {
    if (!["EINVAL", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(String(errorCode(cause)))) throw cause
  })

/** Writes `bytes` into an open file of `size` bytes, or puts back what was there. */
export async function replaceBytes(file: string, handle: Handle, size: number, bytes: Uint8Array) {
  const shared = Math.min(size, bytes.length)
  // Read before anything is written, so nothing is at risk when it fails.
  const before = await readAll(handle, shared).catch((cause: unknown) => {
    throw new NotWritten(file, cause)
  })
  let touched = false
  try {
    if (bytes.length > size) await writeAll(handle, bytes.subarray(size), size)
    touched = true
    await writeAll(handle, bytes.subarray(0, shared), 0)
    await sync(handle)
    if (bytes.length < size) await handle.truncate(bytes.length)
  } catch (cause) {
    try {
      if (touched) await writeAll(handle, before, 0)
      await handle.truncate(size)
      // Only then is it true that nothing was changed: the disk may have taken the old bytes no better than the new ones.
      await sync(handle)
    } catch {
      throw new Damaged(file, reason(cause))
    }
    throw new NotWritten(file, cause)
  }
}

async function create(file: string, bytes: Uint8Array, mode: number | undefined) {
  // Only a new file: one that somebody created a moment ago is theirs.
  const handle = await fs.open(file, "wx", mode)
  try {
    await writeAll(handle, bytes, 0)
    await sync(handle)
  } catch (cause) {
    await handle.close().catch(() => {})
    await fs.rm(file, { force: true }).catch(() => {})
    throw new NotWritten(file, cause)
  }
  await handle.close()
}

/** `mode` is for a new file; an existing one keeps its own. */
export async function replaceFile(file: string, bytes: Uint8Array, mode?: number) {
  const handle = await fs.open(file, "r+").catch((cause: unknown) => {
    if (errorCode(cause) === "ENOENT") return undefined
    throw new NotWritten(file, cause)
  })
  if (!handle) {
    const link = await fs.lstat(file).catch(() => undefined)
    // A link to a file that does not exist yet: the file is created where the link points.
    if (link?.isSymbolicLink()) return fs.writeFile(file, bytes, { mode })
    return create(file, bytes, mode)
  }
  try {
    const info = await handle.stat()
    if (info.isFile()) await replaceBytes(file, handle, info.size, bytes)
    else await fs.writeFile(file, bytes)
  } finally {
    await handle.close().catch(() => {})
  }
}
