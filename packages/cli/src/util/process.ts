import path from "node:path"
import { RUFA_CODER_CHANNEL, RUFA_CODER_LOCAL } from "../version"

const entrypoint = process.argv[1] ? path.resolve(process.argv[1]) : undefined

export function selfCommand() {
  const runtime = path.basename(process.execPath, path.extname(process.execPath)).toLowerCase()
  if (runtime !== "bun" && runtime !== "node" && runtime !== "nodejs") return [process.execPath]
  if (!entrypoint) throw new Error("Failed to resolve CLI entrypoint")
  if (runtime === "node" || runtime === "nodejs") return [process.execPath, ...nodeFlags(), entrypoint]
  return [process.execPath, ...bunFlags(), entrypoint]
}

// The same flags as `bin/rufa`. Bun would otherwise take three things from the working directory: `.env`, which could
// set RUFA_API_BASE_URL and receive the key, `bunfig.toml`, which can preload code, and the packages it resolves the JSX
// preload from, which it downloads when they are missing.
function bunFlags() {
  const cli = path.resolve(import.meta.dirname, "../..")
  return [
    "--no-env-file",
    // Not `local`: that is for the tests of this code, and there scripts can be switched on.
    ...(RUFA_CODER_LOCAL ? [] : ["--define", `RUFA_CODER_CHANNEL:${JSON.stringify(RUFA_CODER_CHANNEL)}`]),
    "--no-install",
    `--config=${path.resolve(cli, "../../rufa/run.bunfig.toml")}`,
    `--preload=${path.join(cli, "node_modules/@opentui/solid/scripts/preload.js")}`,
  ]
}

function nodeFlags() {
  return process.execArgv.flatMap((arg, index, args) => {
    if (index > 0 && args[index - 1] === "--conditions") return []
    if (arg === "--conditions") return args[index + 1] ? [arg, args[index + 1]] : []
    if (arg.startsWith("--conditions=")) return [arg]
    if (
      arg === "--experimental-ffi" ||
      arg === "--use-system-ca" ||
      arg === "--enable-source-maps" ||
      arg === "--no-addons"
    )
      return [arg]
    if (arg === "--no-warnings" || arg.startsWith("--disable-warning=")) return [arg]
    return []
  })
}
