import { Global } from "@rufa-coder/util/global"
import { Effect } from "effect"
import { databasePath } from "../../database-path"
import { Runtime } from "../../framework/runtime"
import { RufaAccount } from "../../rufa/account"
import { RufaDoctor } from "../../rufa/doctor"
import { RUFA_CODER_VERSION } from "../../version"
import { Commands } from "../commands"

export default Runtime.handler(
  Commands.commands.doctor,
  Effect.fn("cli.doctor")(function* (input) {
    const { config, data, state, cache } = yield* Global.Service
    const logins = yield* Effect.promise(() => RufaAccount.logins(databasePath(data)))
    const report = yield* Effect.promise(() =>
      RufaDoctor.inspect({
        environment: process.env,
        directory: process.cwd(),
        version: RUFA_CODER_VERSION,
        paths: { config, data, state, cache },
        timeout: Math.max(1, input.timeout) * 1000,
        logins,
      }),
    )
    process.stdout.write(input.json ? JSON.stringify(report, null, 2) + "\n" : RufaDoctor.format(report))
    if (!report.ok) process.exitCode = 1
  }),
)
