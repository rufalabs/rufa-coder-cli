import fs from "fs"
import os from "os"
import path from "path"
import { leaksCredentials } from "./fixture/credentials"

process.env.RUFA_CODER_DB = ":memory:"
// Git Bash exports SHELL=/usr/bin/bash. Windows tests expect the platform default shell, PowerShell.
if (process.platform === "win32") delete process.env.SHELL

// Direct `bun test` invocations bypass `packages/core/script/test.ts`.
// Isolate home and XDG roots before any module reads them.
if (!process.env.RUFA_CODER_TEST_HOME) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oc-")))
  const temporary = path.join(home, "tmp")
  fs.mkdirSync(temporary)

  process.env.HOME = home
  process.env.RUFA_CODER_TEST_HOME = home
  process.env.XDG_CONFIG_HOME = path.join(home, ".config")
  process.env.XDG_DATA_HOME = path.join(home, ".local", "share")
  process.env.XDG_CACHE_HOME = path.join(home, ".cache")
  process.env.XDG_STATE_HOME = path.join(home, ".local", "state")
  process.env.RUFA_CODER_CONFIG_DIR = path.join(home, ".config", "rufa-coder")
  for (const name of Object.keys(process.env).filter(leaksCredentials)) delete process.env[name]
  delete process.env.RUFA_CODER_CONFIG
  delete process.env.RUFA_CODER_CONFIG_CONTENT
  // Off for users unless they turn it on; most tests of tools here are about it. execute-off.test.ts tests the default.
  process.env.RUFA_CODER_FLAGS = "execute"
  process.env.TMPDIR = temporary
  // Bun reads HOME once at startup, so os.homedir() would still return the real home.
  os.homedir = () => home
  if (process.platform === "win32") {
    process.env.USERPROFILE = home
    process.env.TMP = temporary
    process.env.TEMP = temporary
  }

  process.once("exit", () => {
    try {
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 })
    } catch {}
  })
}

process.env.NPM_CONFIG_AUDIT = "false"
// No test may touch the keychain of whoever runs it.
process.env.RUFA_CODER_DISABLE_KEYCHAIN = "1"

// Browser sign-in of these providers is offered only with a client ID. Provider modules read it when they load.
Object.assign(process.env, {
  RUFA_CODER_DIGITALOCEAN_CLIENT_ID: "digitalocean-client",
  RUFA_CODER_GITHUB_COPILOT_CLIENT_ID: "copilot-client",
  RUFA_CODER_GOOGLE_AI_PLAN_CLIENT_ID: "google-client.apps.googleusercontent.com",
  RUFA_CODER_POE_CLIENT_ID: "poe-client",
  RUFA_CODER_XAI_CLIENT_ID: "xai-client",
})

// These tests also cover the parts of the upstream code that Rufa Coder has closed; see FlagResolve.removed.
const { FlagResolve } = await import("../src/flag/resolve")
FlagResolve.removed.open = true
