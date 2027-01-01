import { isCancel, log, select } from "@clack/prompts"
import { Global } from "@rufa-coder/util/global"
import { ProjectSettings } from "@rufa-coder/util/project-settings"
import { ProjectTrust } from "@rufa-coder/util/project-trust"
import { visibleAddress } from "@rufa-coder/util/visible"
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
    if (ProjectTrust.lapsed(ProjectTrust.file(data), item.directory))
      log.message(
        "You said yes before. The settings have changed since then, or you answered in an older Rufa Coder that did not check for changes.",
      )
    log.message(summary(item))
    log.message(
      "They can run programs on this computer, change files without asking, and use other servers. Your yes covers these settings as they are now. If they change, Rufa Coder asks again. It does not check other files of the project that a plugin or an MCP server uses.",
    )
    const choice = yield* Effect.promise(() =>
      select<ProjectTrust.Answer>({
        message: "Use these settings? Say yes only if you know who wrote them.",
        initialValue: "refused",
        options: [
          { value: "refused", label: "No, start without them" },
          { value: "trusted", label: "Yes, until they change" },
        ],
      }),
    )
    if (isCancel(choice)) continue
    ProjectTrust.save(ProjectTrust.file(data), [{ directory: item.directory, settings: item.settings }], choice)
    if (choice === "trusted") yield* askAddresses([item])
    log.message(`Change this later with \`rufa trust\`.`)
  }
})

const risks: Readonly<Record<ProjectSettings.Address["kind"], string>> = {
  server: "What Rufa Coder asks there can hold parts of your code.",
  text: "The text from there goes to the model.",
  plugin: "It is a program that runs on your computer.",
}
/** An address of a project for the terminal, in full. */
export const named = ({ what, url }: ProjectSettings.Address) =>
  `${visibleAddress(url)} (${RufaAccount.printable(what)})`

/** Asks for each address on another computer that the project names. */
const askAddresses = Effect.fn("cli.project.ask-addresses")(function* (found: readonly RufaProject.Found[]) {
  const { data } = yield* Global.Service
  const store = ProjectTrust.file(data)
  for (const item of found) {
    const addresses: Record<string, boolean> = { ...ProjectTrust.addresses(store, item.directory) }
    for (const address of item.addresses) {
      const choice = yield* Effect.promise(() =>
        select<boolean>({
          message: `This project wants to connect to ${named(address)}. ${risks[address.kind]} Connect?`,
          initialValue: false,
          options: [
            { value: false, label: "No, work without it" },
            { value: true, label: "Yes, to this address, until the settings change" },
          ],
        }),
      )
      if (!isCancel(choice)) addresses[address.url] = choice
    }
    ProjectTrust.save(store, [{ ...item, addresses }], "trusted")
  }
})

/** Before a session in the current directory starts: a question in a terminal, otherwise a notice on stderr. */
export const beforeSession = Effect.fn("cli.project.before-session")(function* (options: { readonly ask: boolean }) {
  const { data, config } = yield* Global.Service
  if (RufaMigrate.projectHasOld(process.cwd()))
    process.stderr.write(
      "This project has settings of the earlier Rufa Coder. To copy them, run `rufa migrate` here.\n",
    )
  const store = ProjectTrust.file(data)
  const found = RufaProject.inspect(process.cwd(), config)
  const open = RufaProject.open(found, store)
  const addresses = RufaProject.unanswered(found, store)
  if (options.ask && process.stdin.isTTY && process.stdout.isTTY) {
    if (!ProjectTrust.allowsAll()) yield* askAddresses(addresses)
    return yield* ask(open)
  }
  for (const item of addresses)
    for (const address of item.addresses)
      process.stderr.write(
        `Not connected to ${named(address)}, which this project names, because you have not allowed this address. To allow it, run \`rufa trust\` in ${RufaAccount.printable(item.directory)}, or \`rufa trust --yes --address <address>\` in a script.\n`,
      )
  for (const item of open)
    process.stderr.write(
      `Not used from ${RufaAccount.printable(item.directory)}, because ${
        ProjectTrust.lapsed(ProjectTrust.file(data), item.directory)
          ? "it has changed since you allowed it, or you allowed it in an older Rufa Coder"
          : "you have not allowed it"
      }:\n${summary(item)}\n` + "To allow it, run `rufa trust` there.\n",
    )
})

export * as RufaProjectQuestion from "./project-question"
