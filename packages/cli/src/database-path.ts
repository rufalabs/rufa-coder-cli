import path from "node:path"
import { RUFA_CODER_CHANNEL } from "./version"

export function databasePath(data: string) {
  const filename =
    process.env.RUFA_CODER_DB ??
    (["latest", "dev", "beta", "next", "prod"].includes(RUFA_CODER_CHANNEL) ||
    process.env.RUFA_CODER_DISABLE_CHANNEL_DB === "1" ||
    process.env.RUFA_CODER_DISABLE_CHANNEL_DB === "true"
      ? "rufa-coder.db"
      : `rufa-coder-${RUFA_CODER_CHANNEL.replace(/[^a-zA-Z0-9._-]/g, "-")}.db`)
  return filename === ":memory:" ? filename : path.resolve(data, filename)
}
