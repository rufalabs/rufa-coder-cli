import { confirm, intro, log, outro } from "@clack/prompts"
import { Global } from "@rufa-coder/util/global"
import { Rufa } from "@rufa-coder/util/rufa"
import { RufaFirst } from "@rufa-coder/util/rufa-first"
import { Effect } from "effect"
import { unlinkSync } from "node:fs"
import { databasePath } from "../../database-path"
import { Runtime } from "../../framework/runtime"
import { RufaAccount } from "../../rufa/account"
import { handlePromptErrors, prompt } from "../../ui/prompt"
import { Commands } from "../commands"
import { createClient, loadIntegrations, request } from "./auth/shared"

/** Signs this computer out of Rufa: every saved login goes, and the keys that browser sign-ins created are revoked. */
export default Runtime.handler(
  Commands.commands.logout,
  Effect.fn("cli.logout")(function* () {
    intro("Sign out of Rufa")
    const { data } = yield* Global.Service
    const client = yield* createClient()
    const integrations = yield* loadIntegrations(client)
    const connections = (integrations.find((item) => item.id === Rufa.providerID)?.connections ?? []).flatMap(
      (connection) => (connection.type === "credential" ? [connection] : []),
    )
    const saved = yield* Effect.promise(() => RufaAccount.logins(databasePath(data)))
    for (const connection of connections) {
      const login = saved.find((item) => item.id === connection.id)
      const key = login?.type === "oauth" ? login.key : undefined
      const revoked = key !== undefined && (yield* Effect.promise(() => RufaAccount.revoke(key)))
      yield* request((signal) => client.credential.remove({ credentialID: connection.id }, { signal }))
      if (revoked) log.success(`Signed out of ${connection.label}. Its key no longer works.`)
      else if (connection.method === "oauth")
        log.warn(
          `Removed the login of ${connection.label} from this computer. Rufa did not confirm that its key was ` +
            `revoked: remove it at ${Rufa.keysURL}`,
        )
      else log.success(`Removed the saved API key "${connection.label}". It stays valid: ${Rufa.keysURL}`)
    }
    if (connections.length === 0) log.info("No Rufa login is saved on this computer.")
    if (Rufa.fromEnvironment().apiKey) log.warn(`${Rufa.variables.apiKey} is still set and will be used.`)
    // The earlier Rufa Coder's own file. Everything else in that folder belongs to the user.
    if (RufaFirst.key() !== undefined) {
      const file = RufaFirst.keyFile()
      const remove =
        process.stdin.isTTY && process.stdout.isTTY
          ? yield* prompt(() =>
              confirm({ message: `The earlier Rufa Coder keeps an API key in ${file}. Delete that file?`, initialValue: false }),
            )
          : false
      if (remove) {
        yield* Effect.try(() => unlinkSync(file))
        log.success(`Deleted ${file}. The key itself stays valid until you remove it: ${Rufa.keysURL}`)
      } else log.warn(`An API key of the earlier Rufa Coder is still in ${file}. This program does not use it any more.`)
    }
    outro("Done")
  }, handlePromptErrors),
)
