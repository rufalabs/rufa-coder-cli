import { intro, log, outro } from "@clack/prompts"
import { Global } from "@rufa-coder/util/global"
import { ProjectTrust } from "@rufa-coder/util/project-trust"
import { Effect } from "effect"
import { Runtime } from "../../framework/runtime"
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
    if (input.yes || input.no) {
      const answer = input.yes ? "trusted" : "refused"
      ProjectTrust.save(
        store,
        found.map((item) => item.directory),
        answer,
      )
      for (const item of found)
        log.success(`${input.yes ? "Allowed" : "Not allowed"}: ${item.directory}\n${item.items.join("\n")}`)
    } else if (found.length > 0) {
      yield* requireInteractive("Pass --yes or --no when running without an interactive terminal")
      yield* RufaProjectQuestion.ask(found)
    }
    if (found.length === 0) log.info("This directory and those above it bring no settings that need your yes.")
    outro("Done")
  }, handlePromptErrors),
)
