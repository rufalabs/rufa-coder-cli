import { intro, log, outro } from "@clack/prompts"
import { Effect } from "effect"
import { Runtime } from "../../framework/runtime"
import { RufaMigrate } from "../../rufa/migrate"
import { Commands } from "../commands"

export default Runtime.handler(
  Commands.commands.migrate,
  Effect.fn("cli.migrate")(function* () {
    intro("Settings of the earlier Rufa Coder in this project")
    const moved = yield* Effect.sync(() => RufaMigrate.project(process.cwd()))
    const text = RufaMigrate.describe(moved)
    log.info(text || "There is nothing to copy: no rufa.json or .rufa folder, or the new settings exist already.")
    if (moved.copied.length > 0) log.info("The old files stay. RUFA.md is read as it is.")
    outro("Done")
  }),
)
