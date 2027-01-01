export * as ShellPermissions from "./permissions.js"

import { Global } from "@rufa-coder/util/global"
import { Effect, Result, Schema } from "effect"
import { EnvironmentPath } from "../environment/path.js"
import { FileAccess } from "../file-access.js"
import type { Permission } from "../permission.js"
import { PermissionPolicy } from "../permission/policy.js"
import { ShellParse } from "./parse.js"

export class UnverifiableError extends Schema.TaggedError<UnverifiableError>()("ShellPermissions.UnverifiableError", {
  reason: Schema.String,
}) {
  override get message() {
    return `Portable shell scanner cannot analyze command: ${this.reason}. A shell deny rule is configured and the command cannot be checked against it; rewrite it without eval or other dynamic execution.`
  }
}

/** Words that only join commands. */
const JOINS = /^(?:(?:if|then|elif|else|fi|while|until|do|done|!)(?=\s|$)\s*)+/
const CHANGES_FOLDER = /^cd(?:\s+[^<>$`=]*)?$/

/**
 * What a command line does besides the programs that it starts, which the scanner leaves out: an assignment, `export`, a
 * function or a redirect alone. Each can make an allowed program do something else, or empty a file, so it needs a
 * rule as well. Anything that is not known to be harmless counts.
 */
function besides(text: string, commands: readonly string[]) {
  const rest = commands
    .toSorted((a, b) => b.length - a.length)
    .reduce((left, command) => (command === "" ? left : left.replaceAll(command, ";")), text)
  return rest
    .split(/[;&|\n(){}]+/)
    .map((part) => part.trim().replace(JOINS, "").trim())
    .filter((part) => part !== "" && !part.startsWith("#") && !CHANGES_FOLDER.test(part))
}

type Request = Pick<Permission.AssertInput, "action" | "resources" | "metadata" | "save">

/** Asks what `requests` found, in one question where that is enough. */
export const authorize = Effect.fnUntraced(function* (
  permission: Permission.Interface,
  requests: readonly Request[],
  invocation: Pick<Permission.AssertInput, "sessionID" | "agent" | "source">,
) {
  const inputs = requests.map((request) => ({ ...request, ...invocation }))
  const command = inputs.find((input) => input.action === "shell")
  const asks = command !== undefined && !(yield* permission.allows(command))
  for (const input of inputs) {
    // The question about the command shows the folders as well, so one about a folder before it would add nothing.
    if (asks && input !== command && !(yield* permission.allows(input))) yield* permission.assertNotDenied(input)
    else yield* permission.assert(input)
  }
})

export const requests = Effect.fnUntraced(function* <E>(
  access: FileAccess.Interface,
  input: {
    readonly command: string
    readonly program: string
    readonly target: FileAccess.Target
    readonly once?: boolean
    /** The agent's and session's policy, read only for a command the scanner can't analyze. */
    readonly policy: Effect.Effect<PermissionPolicy.Policy, E>
  },
) {
  const scanned = yield* Effect.result(
    ShellParse.scan(input.command, input.program, input.target.absolute, {
      // The server's home is where a local `~` points, which a bare `os.homedir()` can miss.
      home: input.target.environment.local ? Global.Path.home : null,
      path: input.target.environment.path,
    }),
  )
  // The whole text and its folder: `resources` leaves out what is not a command, such as `export PATH=…`.
  const shown = {
    command: input.command,
    folder: input.target.machine
      ? EnvironmentPath.format(input.target.machine, input.target.absolute)
      : input.target.absolute,
  }
  if (Result.isFailure(scanned)) {
    // A deny pattern can't be matched against subcommands the scanner couldn't find.
    if (PermissionPolicy.hasDeny(yield* input.policy, "shell"))
      return yield* new UnverifiableError({ reason: scanned.failure.reason })
    // An unanalyzed command may reach any directory, so only rules allowing every directory settle it, and approval
    // is never saved as a pattern.
    return [
      { action: "external_directory", resources: ["*"], save: undefined },
      {
        action: "shell",
        resources: [input.command],
        save: undefined,
        metadata: { ...shown, reason: scanned.failure.reason },
      },
    ]
  }
  const parsed = scanned.success
  // Directory arguments are relative to the command's working directory on the same machine.
  const directories = yield* Effect.forEach(parsed.directories, (directory) =>
    access.resolve({ path: directory, base: input.target, kind: "directory" }),
  )
  const external = FileAccess.externalDirectoryRequest([input.target, ...directories])
  const commands = parsed.commands.map((command) => command.resource)
  // Only an empty command has nothing to ask about: `cd logs > app.log` runs no program but empties a file.
  const command =
    commands.length > 0 || input.once || input.command.trim() !== ""
      ? {
          action: "shell",
          resources:
            commands.length > 0 ? [...new Set([...besides(input.command, commands), ...commands])] : [input.command],
          metadata: shown,
        }
      : undefined
  // Neither has a rule to save: the same command can do something else next time.
  return [external, command].flatMap((request) => (request ? [{ ...request, save: undefined }] : []))
})
