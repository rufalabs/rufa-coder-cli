import { Global } from "@rufa-coder/util/global"
import { Rufa } from "@rufa-coder/util/rufa"
import { Effect } from "effect"
import { databasePath } from "../../database-path"
import { Runtime } from "../../framework/runtime"
import { RufaAccount } from "../../rufa/account"
import { RufaUsage } from "../../rufa/usage"
import { Commands } from "../commands"

export default Runtime.handler(
  Commands.commands.usage,
  Effect.fn("cli.usage")(function* (input) {
    const { data } = yield* Global.Service
    const fail = (message: string) => {
      process.stderr.write(message + "\n")
      process.exitCode = 1
    }
    const saved = yield* Effect.promise(() => RufaAccount.logins(databasePath(data)))
    const key = RufaAccount.keyFor(saved, Rufa.defaultBaseURL, Rufa.fromEnvironment().apiKey)
    if (!key)
      return fail(
        saved.length
          ? `The saved login could not be read. Unlock your keychain, or run \`${Rufa.loginCommand}\` again.`
          : `You are not signed in. Run \`${Rufa.loginCommand}\`.`,
      )
    const [account, usage] = yield* Effect.promise(() =>
      Promise.all([RufaAccount.get("/cli/whoami", key.key), RufaAccount.get("/usage", key.key)]),
    )
    const refused = [account, usage].find((answer) => !answer.ok && answer.status === 401)
    if (refused)
      return fail(
        key.source === "login"
          ? `This login no longer works; the key may have been removed. Run \`${Rufa.loginCommand}\` again.`
          : `The key in ${Rufa.variables.apiKey} is not valid. Create a new one at ${Rufa.keysURL}.`,
      )
    if (!usage.ok) return fail(`Your usage could not be read: ${usage.message}`)
    // Usage is what was asked for; an account that cannot be read only leaves out its name.
    const body = account.ok ? account.body : undefined
    process.stdout.write(
      input.json
        ? JSON.stringify({ account: body ?? null, usage: usage.body }, null, 2) + "\n"
        : RufaUsage.format({ account: body, usage: usage.body, now: Date.now() }),
    )
  }),
)
