import { createRequire } from "node:module"

declare const RUFA_CODER_LIBC: string | undefined

// Lazy: on workerd import.meta.url is undefined and the watcher is never
// loaded, so createRequire must not run at module scope.
export default function load() {
  const require = createRequire(import.meta.url)
  const libc = typeof RUFA_CODER_LIBC === "undefined" ? undefined : RUFA_CODER_LIBC
  return require(
    process.env.RUFA_CODER_PARCEL_WATCHER_PATH ??
      `@parcel/watcher-${process.platform}-${process.arch}${process.platform === "linux" ? `-${libc || "glibc"}` : ""}`,
  )
}
