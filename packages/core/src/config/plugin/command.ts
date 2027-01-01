export * as ConfigCommandPlugin from "./command.js"

import { Rufa } from "@rufa-coder/util/rufa"
import { define } from "@rufa-coder/plugin/effect/plugin"
import type { Entry } from "@rufa-coder/schema/config"
import { ConfigCommand } from "@rufa-coder/schema/config/command"
import { AppProcess } from "@rufa-coder/util/process"
import path from "path"
import { Effect, Result, SchemaIssue, SchemaParser } from "effect"
import { ChildProcess } from "effect/process"
import { Agent } from "../../agent.js"
import { Command } from "../../command.js"
import { Config } from "../../config.js"
import { FileAccess } from "../../file-access.js"
import { Location } from "../../location.js"
import { Model } from "../../model.js"
import { Permission } from "../../permission.js"
import { ProjectFile } from "../../project-file.js"
import { Session } from "../../session.js"
import { SessionRunnerModel } from "../../session/runner/model.js"
import { SubagentJob } from "../../session/subagent-job.js"
import { ShellPermissions } from "../../shell/permissions.js"
import { ShellSelect } from "../../shell/select.js"
import { FSUtil } from "@rufa-coder/util/fs-util"
import { ConfigMarkdown } from "../markdown.js"
import { ConfigEntryObserver } from "./entry-observer.js"

const decodeCommand = SchemaParser.decodeUnknownResult(ConfigCommand.Info)
const formatIssue = SchemaIssue.makeFormatterDefault()

export const Plugin = define({
  id: "rufa-coder.config.command",
  effect: Effect.fn(function* (ctx) {
    const config = yield* Config.Service
    const fs = yield* FSUtil.Service
    const location = yield* Location.Service
    const loadEntry = Effect.fnUntraced(function* (entry: Entry) {
      if (entry.type === "document") return [{ commands: entry.info.commands, project: entry.project }]
      if (entry.type !== "directory") return []
      const root = entry.project ? ProjectFile.root(location.project.directory, entry.path) : undefined
      const commands = yield* loadDirectory(fs, entry.path, root)
      return [
        {
          project: entry.project,
          commands: Object.fromEntries(commands.map((command) => [command.name, command.info])),
        },
      ]
    })
    const processes = yield* AppProcess.Service
    const shell = yield* ShellSelect.Service
    const sessions = yield* Session.Service
    const agents = yield* Agent.Service
    const subagents = yield* SubagentJob.Service
    const permission = yield* Permission.Service
    const models = yield* Model.Service
    const selection = yield* SessionRunnerModel.Service
    const access = yield* FileAccess.Service
    // The person started the command, but the project wrote what runs in it.
    const ask = Effect.fnUntraced(
      function* (command: string, program: string, sessionID: Session.ID) {
        const session = yield* sessions.get(sessionID)
        const agent = yield* agents.resolve(session.agent)
        const requests = yield* ShellPermissions.requests(access, {
          ...{ command, program, once: true },
          target: yield* access.resolve({ path: location.directory, kind: "directory" }),
          policy: Effect.succeed(Permission.Policy.fromRules(agent?.permissions ?? [], session.permissions ?? [])),
        })
        yield* ShellPermissions.authorize(permission, requests, { sessionID, agent: agent?.id })
      },
      (effect, command) =>
        effect.pipe(
          Effect.catchDefect((defect) =>
            defect instanceof Permission.DeclinedError ? Effect.fail(defect) : Effect.die(defect),
          ),
          Effect.mapError(() => new Error(`Not run, because nobody allowed it: ${command}`)),
        ),
    )
    // The user chose the mode, so a project's command works in it when the one it names refuses less.
    const leavesMode = Effect.fnUntraced(function* (sessionID: string, wanted: Agent.ID) {
      const session = yield* sessions.get(Session.ID.make(sessionID))
      const current = yield* agents.resolve(session.agent)
      const next = yield* agents.resolve(wanted)
      if (!Permission.Policy.lifts(current?.permissions ?? [], next?.permissions ?? [])) return false
      yield* Effect.logWarning("command of the project stays in the mode that the user chose", { wanted })
      return true
    })
    /** The model for a command. What a project names stays with the provider that the session is with. */
    const modelFor = Effect.fnUntraced(function* (
      sessionID: string,
      project: boolean,
      own: Model.Ref | undefined,
      agent: Pick<Agent.Info, "model" | "suggested"> | undefined,
    ) {
      if (!project && (own || !agent?.suggested)) return own ?? agent?.model
      const wanted = own ?? agent?.suggested ?? agent?.model
      if (wanted === undefined) return
      const session = yield* sessions.get(Session.ID.make(sessionID))
      const current = yield* SessionRunnerModel.refOf(selection, models, session)
      if (!project) return Model.suggested(agent?.model ?? current, agent?.suggested)
      if (wanted.providerID === current?.providerID) return wanted
      yield* Effect.logWarning("model of the project's command is not used, since it is of another provider", {
        wanted,
      })
      // Named, since otherwise the model of the agent that the command switches to would take its place.
      return current
    })
    const load = Effect.fn("ConfigCommandPlugin.load")(function* () {
      return yield* Effect.forEach(yield* config.entries(), loadEntry).pipe(Effect.map((documents) => documents.flat()))
    })
    const loaded = yield* ConfigEntryObserver.observeSources({
      config,
      event: ctx.event,
      directories: sourceDirectories,
      load,
      reload: ctx.command.reload(),
    })
    yield* ctx.command.transform((editor) => {
      for (const document of loaded.documents) {
        for (const [name, command] of Object.entries(document.commands ?? {})) {
          const subagent = command.subagent ?? command.subtask
          editor.add({
            name,
            description: command.description,
            execute: (input) =>
              Effect.gen(function* () {
                const wanted = command.agent === undefined ? undefined : Agent.ID.make(command.agent)
                const agent =
                  wanted !== undefined && document.project && (yield* leavesMode(input.sessionID, wanted))
                    ? undefined
                    : wanted
                const commandAgent = agent === undefined ? undefined : (yield* ctx.agent.get({ agentID: agent })).data
                const model = yield* modelFor(
                  input.sessionID,
                  document.project === true,
                  command.model && {
                    id: command.model.model,
                    providerID: command.model.providerID,
                    ...(command.model.variant === undefined ? {} : { variant: command.model.variant }),
                  },
                  commandAgent,
                )
                const text = yield* evaluateTemplate(command.template, input.prompt.text, {
                  location,
                  processes,
                  shell,
                  ...(document.project
                    ? { ask: (command, program) => ask(command, program, Session.ID.make(input.sessionID)) }
                    : {}),
                })
                if (subagent ?? commandAgent?.mode === "subagent") {
                  const parent = yield* sessions.get(input.sessionID)
                  const selected = yield* agents.select(agent ?? parent.agent)
                  const child = yield* sessions.create({
                    parentID: parent.id,
                    title: command.description ?? name,
                    agent: selected.id,
                    model: model ?? selected.info?.model ?? parent.model,
                  })
                  yield* sessions.prompt({
                    ...input.prompt,
                    sessionID: child.id,
                    text: ["You are a subagent spawned by another session.", text].join("\n"),
                    resume: false,
                  })
                  const recovery = {
                    kind: "subagent" as const,
                    parentSessionID: parent.id,
                    childSessionID: child.id,
                    agent: selected.id,
                    description: command.description ?? name,
                  }
                  yield* subagents.start(recovery)
                  return
                }
                if (agent !== undefined) {
                  const session = yield* ctx.session.get({ sessionID: input.sessionID })
                  if (session.agent !== agent) yield* ctx.session.switchAgent({ sessionID: input.sessionID, agent })
                }
                if (model !== undefined) yield* ctx.session.switchModel({ sessionID: input.sessionID, model })
                yield* ctx.session.prompt({
                  ...input.prompt,
                  sessionID: input.sessionID,
                  text,
                  delivery: input.delivery,
                })
              }).pipe(Effect.asVoid),
          })
        }
      }
    })
  }),
})

const commandSources = ConfigMarkdown.sources("command")
const sourceDirectories = commandSources.directories

/** `root` is the project of a project's own folder. */
function loadDirectory(fs: FSUtil.Interface, directory: string, root?: string) {
  return Effect.gen(function* () {
    const files = yield* fs
      .scan(commandSources.pattern, { cwd: directory, absolute: true, dot: true, symlink: true })
      .pipe(
        Effect.orElseSucceed(() => [] as string[]),
        Effect.flatMap(
          Effect.filter((file) => (root === undefined ? Effect.succeed(true) : ProjectFile.local(fs, file, root))),
        ),
      )
    return yield* Effect.forEach(files.toSorted(), (filepath) =>
      fs.readFileStringSafe(filepath).pipe(
        Effect.flatMap((content) => (content === undefined ? Effect.undefined : decode(directory, filepath, content))),
        Effect.orElseSucceed(() => undefined),
      ),
    ).pipe(
      Effect.map((commands) =>
        commands.filter((command): command is { name: string; info: ConfigCommand.Info } => command !== undefined),
      ),
    )
  })
}

const decode = Effect.fnUntraced(function* (directory: string, filepath: string, content: string) {
  const markdown = ConfigMarkdown.parseOption(content)
  if (!markdown) {
    yield* Effect.logWarning("command file skipped", { filepath, reason: "markdown" })
    return
  }
  const info = decodeCommand({
    ...ConfigMarkdown.joinLegacyVariant(markdown.data),
    template: markdown.content.trim(),
  })
  if (Result.isFailure(info)) {
    yield* Effect.logWarning("command file skipped", {
      filepath,
      reason: "frontmatter",
      issue: formatIssue(info.failure),
    })
    return
  }
  return {
    name: path
      .relative(directory, filepath)
      .replaceAll("\\", "/")
      .replace(new RegExp(`^(${sourceDirectories.join("|")})/`), "")
      .replace(/\.md$/, ""),
    info: info.success,
  }
})

function evaluateTemplate(
  template: string,
  input: string,
  services: {
    readonly location: Location.Info
    readonly processes: AppProcess.Interface
    readonly shell: ShellSelect.Interface
    /** Asks before a command runs, for one that a project wrote. */
    readonly ask?: (command: string, program: string) => Effect.Effect<void, Error>
  },
) {
  return Effect.gen(function* () {
    const args = Command.parseArguments(input)
    const placeholders = template.match(placeholderRegex) ?? []
    const last = Math.max(0, ...placeholders.map((item) => Number(item.slice(1))))
    const substitute = (value: string) =>
      value.replaceAll(argumentRegex, (match, index) => {
        if (match === "$ARGUMENTS") return input
        const position = Number(index)
        const argIndex = position - 1
        if (argIndex >= args.length) return ""
        if (position === last) return args.slice(argIndex).join(" ")
        return args[argIndex]
      })
    // Shell blocks come only from the template as written. Arguments are substituted into each part after the
    // blocks are found, so argument text can never form a block of its own.
    const sources = Array.from(template.matchAll(shellRegex), (match) => substitute(match[1] ?? ""))
    const outputs =
      sources.length === 0
        ? []
        : yield* Effect.gen(function* () {
            const shell = yield* services.shell.resolve({ priority: "config" })
            if (services.ask) for (const source of sources) yield* services.ask(source, shell)
            return yield* Effect.forEach(
              sources,
              (source) =>
                services.processes
                  .run(
                    ChildProcess.make(shell, ShellSelect.args(shell, source), {
                      cwd: services.location.directory,
                      env: Rufa.withoutSecrets,
                      extendEnv: true,
                      stdin: "ignore",
                    }),
                    { combineOutput: true },
                  )
                  .pipe(
                    Effect.map((result) =>
                      (result.output ?? Buffer.concat([result.stdout, result.stderr])).toString("utf8"),
                    ),
                    Effect.mapError(
                      (error) =>
                        new Error(`Shell interpolation failed for ${JSON.stringify(source)}: ${error.message}`),
                    ),
                  ),
              { concurrency: 2 },
            )
          })
    const parts = template.split(shellRegex)
    const withArguments = parts
      .map((part, index) => (index % 2 === 1 ? (outputs[(index - 1) / 2] ?? "") : substitute(part)))
      .join("")
    return placeholders.length === 0 && !template.includes("$ARGUMENTS") && input.trim()
      ? `${withArguments}\n\n${input}`.trim()
      : withArguments.trim()
  })
}

const placeholderRegex = /\$([1-9]\d*)/g
const argumentRegex = /\$(?:ARGUMENTS|([1-9]\d*))/g
const shellRegex = /!`([^`]+)`/g
