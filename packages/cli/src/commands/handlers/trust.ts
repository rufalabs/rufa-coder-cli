import { intro, log, outro } from "@clack/prompts"
import { Global } from "@rufa-coder/util/global"
import { ProjectSettings } from "@rufa-coder/util/project-settings"
import { ProjectTrust } from "@rufa-coder/util/project-trust"
import { visibleAddress } from "@rufa-coder/util/visible"
import { Effect } from "effect"
import { Runtime } from "../../framework/runtime"
import { RufaAccount } from "../../rufa/account"
import { RufaProject } from "../../rufa/project"
import { RufaProjectQuestion } from "../../rufa/project-question"
import { handlePromptErrors, requireInteractive } from "../../ui/prompt"
import { Commands } from "../commands"

export default Runtime.handler(
  Commands.commands.trust,
  Effect.fn("cli.trust")(function* (input) {
    intro("Settings that projects bring")
    const { data, config } = yield* Global.Service
    const store = ProjectTrust.file(data)
    const found = RufaProject.inspect(process.cwd(), config)
    // As it stands in the settings, or as it was shown.
    const names = (given: string, url: string) =>
      given === url || given === visibleAddress(url) || ProjectSettings.address(given) === url
    const unknown = input.address.filter(
      (given) => !found.some((item) => item.addresses.some(({ url }) => names(given, url))),
    )
    const given = (url: string) => input.address.some((item) => names(item, url))
    if (unknown.length > 0)
      return yield* Effect.fail(
        new Error(`This project does not name this address: ${unknown.map(visibleAddress).join(", ")}`),
      )
    if (input.address.length > 0 && !input.yes) return yield* Effect.fail(new Error("Pass --yes with --address"))
    if (input.yes || input.no) {
      const answer = input.yes ? "trusted" : "refused"
      ProjectTrust.save(
        store,
        found.map((item) => ({
          ...item,
          addresses: Object.fromEntries(item.addresses.filter(({ url }) => given(url)).map(({ url }) => [url, true])),
        })),
        answer,
      )
      for (const item of found)
        log.success(
          `${input.yes ? "Allowed" : "Not allowed"}: ${RufaAccount.printable(item.directory, Infinity)}\n${item.items.join("\n")}`,
        )
      if (input.yes)
        for (const address of found.flatMap((item) => item.addresses).filter(({ url }) => !given(url)))
          log.warn(
            `Not connected to ${RufaProjectQuestion.named(address)}. To allow this address, pass --address ${visibleAddress(address.url)}`,
          )
    } else if (found.length > 0) {
      yield* requireInteractive("Pass --yes or --no when running without an interactive terminal")
      yield* RufaProjectQuestion.ask(found)
    }
    if (found.length === 0) log.info("This directory and those above it bring no settings that need your yes.")
    outro("Done")
  }, handlePromptErrors),
)
