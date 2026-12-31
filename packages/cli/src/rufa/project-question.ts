import { isCancel, log, select } from "@clack/prompts"
import { Global } from "@rufa-coder/util/global"
import { ProjectTrust } from "@rufa-coder/util/project-trust"
import { Effect } from "effect"
import { RufaAccount } from "./account"
import { RufaMigrate } from "./migrate"
import { RufaProject } from "./project"

const summary = (found: RufaProject.Found) => found.items.map((item) => `- ${item}`).join("\n")

/** Asks once for each project with settings that need a yes. Escape leaves them off and asks again next time. */
export const ask = Effect.fn("cli.project.ask")(function* (found: readonly RufaProject.Found[]) {
  const { data } = yield* Global.Service
  for (const item of found) {
    log.warn(`This project brings its own Rufa Coder settings: ${RufaAccount.printable(item.directory)}`)
    log.message(summary(item))
    log.message("They can run programs on this computer, allow commands without asking, and use other servers.")
    const choice = yield* Effect.promise(() =>
      select<ProjectTrust.Answer>({
        message: "Use these settings? Say yes only if you know who wrote them.",
        initialValue: "refused",
        options: [
          { value: "refused", label: "No, start without them" },
          { value: "trusted", label: "Yes, for this project from now on" },
        ],
      }),
    )
    if (isCancel(choice)) continue
    ProjectTrust.save(ProjectTrust.file(data), [item.directory], choice)
    log.message(`Change this later with \`rufa trust\`.`)
  }
})

/** Before a session in the current directory starts: a question in a terminal, otherwise a notice on stderr. */
export const beforeSession = Effect.fn("cli.project.before-session")(function* (options: { readonly ask: boolean }) {
  const { data, config } = yield* Global.Service
  if (RufaMigrate.projectHasOld(process.cwd()))
    process.stderr.write("This project has settings of the earlier Rufa Coder. To copy them, run `rufa migrate` here.\n")
  const open = RufaProject.open(RufaProject.inspect(process.cwd(), config), ProjectTrust.file(data))
  if (open.length === 0) return
  if (options.ask && process.stdin.isTTY && process.stdout.isTTY) return yield* ask(open)
  for (const item of open)
    process.stderr.write(
      `Not used from ${RufaAccount.printable(item.directory)}, because you have not allowed it:\n${summary(item)}\n` +
        "To allow it, run `rufa trust` there.\n",
    )
})

export * as RufaProjectQuestion from "./project-question"
