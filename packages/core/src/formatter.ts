export * as Formatter from "./formatter.js"

import { TrustedExecutable } from "@rufa-coder/util/trusted-executable"
import { Context, Effect, Layer } from "effect"
import { ChildProcess } from "effect/process"
import path from "path"
import { makeLocationNode } from "@rufa-coder/util/effect/app-node"
import { FSUtil } from "@rufa-coder/util/fs-util"
import { AppProcess } from "@rufa-coder/util/process"
import { Bus } from "./bus.js"
import { Config } from "./config.js"
import type { FileAccess } from "./file-access.js"
import { SafeGit } from "./git/safe.js"
import { Location } from "./location.js"
import type { Info } from "./formatter/builtins.js"
import { State } from "./state.js"
import { TuiEvent } from "@rufa-coder/schema/tui-event"
import { ProjectState } from "@rufa-coder/util/project-state"

type Data = {
  formatters: Info[]
}

export type Editor = {
  set: (formatter: Info) => void
  remove: (name: string) => void
}

export interface Interface extends State.Transformable<Editor> {
  readonly file: (target: FileAccess.Target) => Effect.Effect<boolean>
}

export class Service extends Context.Service<Service, Interface>()("@rufa-coder/v2/Formatter") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const location = yield* Location.Service
    const processes = yield* AppProcess.Service
    const config = yield* Config.Service
    const bus = yield* Bus.Service
    const commands = new WeakMap<Info, string[] | false>()
    const state = State.create<Data, Editor>({
      name: "formatter",
      initial: () => ({ formatters: [] }),
      editor: (editor) => ({
        set: (formatter) => {
          const index = editor.formatters.findIndex((item) => item.name === formatter.name)
          if (index === -1) editor.formatters.push(formatter)
          else editor.formatters[index] = formatter
        },
        remove: (name) => {
          editor.formatters = editor.formatters.filter((formatter) => formatter.name !== name)
        },
      }),
    })

    const command = Effect.fnUntraced(function* (formatter: Info) {
      const cached = commands.get(formatter)
      if (cached !== undefined) return cached
      const result = yield* formatter.enabled
      if (result !== false) commands.set(formatter, result)
      return result
    })

    /**
     * A formatter, also one of the user, reads settings and plugins of the project it works in, and those are programs. So none
     * starts in a project that the user has not approved, nor for a file in another repository inside an approved one.
     */
    const refusal = Effect.fnUntraced(function* (filepath: string) {
      const state = config.approval ? yield* config.approval() : "none"
      if (state === "none")
        return "Formatters do not run in this project. In this version they run only in a project whose own Rufa Coder settings you have approved."
      if (state === "waiting")
        return "Formatters do not run in this project until you approve its settings. To look at them, run `rufa trust` in its folder."
      const folder = ProjectState.real(path.dirname(filepath))
      const git = location.vcs?.type === "git"
      const root = ProjectState.real(git ? location.project.directory : location.directory)
      return FSUtil.contains(root, folder) && SafeGit.find(folder)?.worktree === (git ? root : undefined)
        ? undefined
        : "Formatters do not run for a file outside the approved project or in another repository inside it."
    })
    const told = new Set<string>()
    const tell = Effect.fnUntraced(function* (notice: string) {
      if (told.has(notice)) return
      told.add(notice)
      yield* Effect.logWarning(notice, { directory: location.directory })
      yield* bus.publish(TuiEvent.ToastShow, { message: notice, variant: "warning", duration: 10_000 })
    })

    const file = Effect.fn("Formatter.file")(function* (target: FileAccess.Target) {
      // A formatter is the server's own child, acting on the server's own disk.
      if (!target.environment.local) return false
      const filepath = target.absolute
      const extension = path.extname(filepath)
      const matching = state.get().formatters.filter((formatter) => formatter.extensions.includes(extension))

      if (matching.length === 0) return false
      // Before anything is asked of a formatter, which would start it, too.
      const notice = yield* refusal(filepath)
      if (notice !== undefined) {
        yield* tell(notice)
        return false
      }

      for (const formatter of matching) {
        const enabled = yield* command(formatter)
        if (enabled === false) continue
        const cmd = enabled.map((argument) => argument.replace("$FILE", filepath))
        yield* Effect.logInfo("formatting file", { file: filepath, command: cmd })
        const result = yield* processes
          .run(
            ChildProcess.make(cmd[0], cmd.slice(1), {
              cwd: location.directory,
              env: {
                ...TrustedExecutable.environment([location.directory, location.project.directory]),
                ...formatter.environment,
              },
              extendEnv: true,
              stdin: "ignore",
              stdout: "ignore",
              stderr: "ignore",
            }),
          )
          .pipe(
            Effect.catch((error) =>
              Effect.logError("failed to format file", {
                file: filepath,
                command: cmd,
                error: error.message,
              }).pipe(Effect.as(undefined)),
            ),
          )
        if (!result) continue
        if (result.exitCode === 0) return true
        yield* Effect.logError("formatter exited unsuccessfully", {
          file: filepath,
          command: cmd,
          exitCode: result.exitCode,
        })
      }
      return false
    })

    return Service.of({ transform: state.transform, reload: state.reload, file })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Location.node, AppProcess.node, Config.node, Bus.node],
})
