import { Effect } from "effect"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"
import { RufaLicenses } from "../../rufa/licenses"

export default Runtime.handler(Commands.commands.licenses, () =>
  Effect.promise(() => Bun.write(Bun.stdout, RufaLicenses.text)),
)
