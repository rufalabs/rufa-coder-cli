/**
 * The keychain of the operating system, through the tool each system ships: `security` on macOS and `secret-tool`
 * (libsecret) on Linux. Every call answers within seconds and never throws, so a caller can fall back to its own
 * storage: a server, a container or an SSH session often has no keychain, or a locked one.
 *
 * Secrets go to the tool through its standard input, because other users can read a process's arguments.
 */
import { TrustedExecutable } from "./trusted-executable.js"
import { existsSync } from "node:fs"
import path from "node:path"

export interface Keychain {
  /** True only when the secret was stored and could be read back. */
  readonly write: (account: string, secret: string) => Promise<boolean>
  readonly read: (account: string) => Promise<string | undefined>
  readonly remove: (account: string) => Promise<void>
}

export interface Options {
  readonly platform: string
  readonly environment: Readonly<Record<string, string | undefined>>
  /** The tool to run instead of the system's; tests use it to stay away from the real keychain. */
  readonly command?: string
  readonly timeout?: number
}

const service = "rufa-coder"

/** `RUFA_CODER_DISABLE_KEYCHAIN=1` keeps the login in Rufa Coder's own database, which only the user can read. */
export const disableVariable = "RUFA_CODER_DISABLE_KEYCHAIN"

export const none: Keychain = {
  write: async () => false,
  read: async () => undefined,
  remove: async () => {},
}

export function make(options: Options): Keychain {
  if (["1", "true"].includes((options.environment[disableVariable] ?? "").toLowerCase())) return none
  const timeout = options.timeout ?? 5_000
  if (options.platform === "darwin") {
    // Without a login keychain macOS shows a window that offers to create one.
    if (
      !options.command &&
      !existsSync(path.join(options.environment.HOME ?? "/", "Library/Keychains/login.keychain-db"))
    )
      return none
    const command = options.command ?? "/usr/bin/security"
    return verified({
      write: async (account, secret) => {
        // `-X` takes hexadecimal, so nothing in the secret can end the line and start another command.
        const hex = Buffer.from(secret).toString("hex")
        const line = `add-generic-password -U -s ${service} -a ${account} -l "Rufa Coder login" -X ${hex}\n`
        return (await execute(command, ["-i"], { input: line, timeout })) !== undefined
      },
      read: (account) =>
        execute(command, ["find-generic-password", "-s", service, "-a", account, "-w"], { timeout }).then(clean),
      remove: async (account) => {
        await execute(command, ["delete-generic-password", "-s", service, "-a", account], { timeout })
      },
    })
  }
  if (options.platform === "linux") {
    // Without a session bus there is no keyring to talk to, and some versions of the tool would try to start one.
    if (!options.command && !options.environment.DBUS_SESSION_BUS_ADDRESS) return none
    const command = options.command ?? TrustedExecutable.find("secret-tool", [process.cwd()])
    if (!command) return none
    const attributes = (account: string) => ["service", service, "account", account]
    return verified({
      write: async (account, secret) =>
        (await execute(command, ["store", "--label=Rufa Coder login", ...attributes(account)], {
          input: secret,
          timeout,
        })) !== undefined,
      read: (account) => execute(command, ["lookup", ...attributes(account)], { timeout }).then(clean),
      remove: async (account) => {
        await execute(command, ["clear", ...attributes(account)], { timeout })
      },
    })
  }
  return none
}

/** The keychain of this machine. */
export const system = () => make({ platform: process.platform, environment: process.env })

/**
 * What a database row holds in place of a secret that is in the keychain. A Rufa API key never starts like this, and a
 * reader that does not know it sends an unusable key instead of failing in a confusing way.
 */
export const marker = "keychain:rufa-coder"

/** Accounts are our own credential IDs; anything else could be read as an option or a second command. */
const valid = (account: string) => /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(account)

function verified(keychain: Keychain): Keychain {
  return {
    write: async (account, secret) => {
      if (!valid(account) || !/^[\x21-\x7e]+$/.test(secret) || secret.length > 1_500) return false
      return (await keychain.write(account, secret)) && (await keychain.read(account)) === secret
    },
    read: async (account) => (valid(account) ? keychain.read(account) : undefined),
    remove: async (account) => {
      if (valid(account)) await keychain.remove(account)
    },
  }
}

const clean = (output: string | undefined) => output?.replace(/\r?\n$/, "") || undefined

/** The tool's output, or undefined when it is missing, fails or does not answer in time. */
async function execute(command: string, args: readonly string[], options: { input?: string; timeout: number }) {
  // Loaded on use: runtimes without processes never reach this.
  const { spawn } = await import("node:child_process")
  return new Promise<string | undefined>((resolve) => {
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, ...TrustedExecutable.environment([process.cwd()]) },
    })
    const chunks: Buffer[] = []
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      resolve(undefined)
    }, options.timeout)
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk))
    child.once("error", () => {
      clearTimeout(timer)
      resolve(undefined)
    })
    child.once("close", (code) => {
      clearTimeout(timer)
      resolve(code === 0 ? Buffer.concat(chunks).toString("utf8") : undefined)
    })
    // A tool that ends before it reads its input closes the pipe.
    child.stdin.on("error", () => {})
    child.stdin.end(options.input ?? "")
  })
}

export * as Keychain from "./keychain.js"
