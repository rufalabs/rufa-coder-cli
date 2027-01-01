export * as FileAccess from "./file-access.js"

import { makeLocationNode } from "@rufa-coder/util/effect/app-node"
import { Brand } from "@rufa-coder/util/brand"
import { FSUtil } from "@rufa-coder/util/fs-util"
import { Global } from "@rufa-coder/util/global"
import { isRecord } from "@rufa-coder/util/record"
import { Array, Context, Effect, Layer, Schema } from "effect"
import path from "path"
import { Environments } from "./environments.js"
import { Environment } from "./environment/index.js"
import { FileProtect } from "./file-protect.js"
import { EnvironmentPath } from "./environment/path.js"
import { Flag } from "./flag.js"
import { Location } from "./location.js"
import { Permission } from "./permission.js"
import { Project } from "./project.js"
import { AbsolutePath } from "./schema.js"
import type { SessionErrors } from "./session/error.js"
import type { Tool } from "./tool.js"
import { ToolOutput } from "./tool-output.js"

export const Kind = Schema.Literals(["file", "directory"])
export type Kind = typeof Kind.Type

export const ResolveInput = Schema.Struct({
  path: Schema.String,
  /** Selects the external approval boundary; it does not validate the target type. */
  kind: Kind.pipe(Schema.optional),
  /** The directory and machine the text was written in, for a path derived from an existing target. */
  base: Environment.Place.pipe(Schema.optional),
})
export type ResolveInput = typeof ResolveInput.Type

export interface ExternalDirectoryAuthorization {
  readonly action: "external_directory"
  /** Lexical directory used as the external approval boundary. */
  readonly directory: AbsolutePath
  readonly resource: string
  readonly save?: string
}

export interface Target {
  readonly absolute: AbsolutePath
  /** Location-relative for internal paths, absolute for external paths. */
  readonly resource: string
  readonly externalDirectory?: ExternalDirectoryAuthorization
  /** Where the target lives. Tools act on the target through this, not through a captured Environment. */
  readonly environment: Environment.Interface
  /** The machine the file is on, when it is not on this server. */
  readonly machine?: Environment.ID
}

const hasSave = (
  item: ExternalDirectoryAuthorization,
): item is ExternalDirectoryAuthorization & { readonly save: string } => item.save !== undefined

export function externalDirectoryRequest(targets: readonly Target[]) {
  const external = Array.dedupeWith(
    targets.flatMap((target) => (target.externalDirectory ? [target.externalDirectory] : [])),
    (left, right) => left.resource === right.resource,
  )
  if (external.length === 0) return
  return {
    action: "external_directory",
    resources: external.map((item) => item.resource),
    save: external.every(hasSave) ? external.map((item) => item.save) : undefined,
  }
}

/**
 * Identifies a target's file: the same path in two environments is two files. The id's length comes first so no
 * id and path can read as another pair's key, and the keys of one environment sort as its paths do.
 */
export const key = (target: { readonly absolute: string; readonly environment: { readonly id: Environment.ID } }) =>
  `${target.environment.id.length}:${target.environment.id}:${target.absolute}`

/** The rule "always" saves for a file action: every file on the target's machine. */
export const always = (target: Target) => (target.machine ? EnvironmentPath.format(target.machine, "*") : "*")

/** Lexical absolute-path aliases for local targets whose permission resource is relative. */
export const aliases = (targets: readonly Target[]): Permission.Aliases =>
  Object.fromEntries(
    targets.flatMap((target): [string, readonly string[]][] => {
      if (target.machine !== undefined) return []
      const formatted = formatPath(target.absolute, target.environment.path)
      return formatted === target.resource ? [] : [[target.resource, [formatted]]]
    }),
  )

/** The changes to show: only those of protected files, or all of them when one cannot be told apart, as in a move. */
function protectedChanges(files: unknown, resources: readonly string[]) {
  if (!globalThis.Array.isArray(files)) return {}
  const matching = files.filter((file) => isRecord(file) && resources.some((resource) => resource === file.file))
  return { files: matching.length === new Set(resources).size ? matching : files }
}

/** The parent directory of a resolved target, as a `Place` for resolving sibling paths in the same environment. */
export const parent = (target: {
  readonly absolute: string
  readonly environment: { readonly id: Environment.ID; readonly path: path.PlatformPath }
}): Environment.Place => ({
  absolute: AbsolutePath.make(target.environment.path.dirname(target.absolute)),
  environment: { id: target.environment.id },
})

export type Invocation = Pick<Tool.Context, "sessionID" | "agent" | "messageID" | "id">

export interface ReadOptions {
  /** A target already authorized by this invocation, used for filename recovery. */
  readonly siblingOf: Target
}

export interface Interface {
  /**
   * Where a typed path points, from its text: no disk is touched and no machine is called. A path on a machine follows
   * the path rules of that machine's live hello, held in memory, and one that starts at its home takes the home from
   * it. It fails when the machine is offline, when the path is not absolute by those rules, and for a home path on an
   * unknown machine.
   */
  readonly locate: (path: string, base?: Environment.Place) => Effect.Effect<Environment.Place, Environment.Failed>
  /** Resolve a lexical path and its permission resources, without requesting approval. */
  readonly resolve: (input: ResolveInput) => Effect.Effect<Target, Environment.Failed>
  /** Approve external directories in one batch, preserving first-seen resource order. */
  readonly authorizeExternal: (
    targets: readonly Target[],
    context: Invocation,
    options?: {
      readonly metadata?: Permission.AssertInput["metadata"]
      /** Another question about the same target follows, so only a rule that denies it counts here. */
      readonly later?: boolean
    },
  ) => Effect.Effect<void, Environment.Failed | Permission.Error | SessionErrors.NotFoundError>
  /**
   * Approve changes to files outside the project and to files that can run commands or change what may run, such as
   * git hooks, shell profiles, SSH and Rufa Coder settings. A blanket allow does not cover these. With `contents`, each
   * target is a directory and everything in it is meant. True when the user was asked and it covered every target.
   */
  readonly authorizeProtected: (
    targets: readonly Target[],
    context: Invocation,
    options?: { readonly metadata?: Permission.AssertInput["metadata"]; readonly contents?: boolean },
  ) => Effect.Effect<boolean, Permission.Error | SessionErrors.NotFoundError>
  /** Obtain read approval for a target whose external directory is approved, for its own name and the one it links to. */
  readonly authorizeContent: (
    target: Target,
    context: Invocation,
  ) => Effect.Effect<void, Permission.Error | SessionErrors.NotFoundError>
  /** Whether the content of all these files can be shown without a question. */
  readonly readable: (
    targets: readonly Target[],
    context: Invocation,
  ) => Effect.Effect<boolean, SessionErrors.NotFoundError>
  /** Resolve a read target and obtain external-directory approval before read approval. */
  readonly authorizeRead: (
    file: string,
    context: Invocation,
    options?: ReadOptions,
  ) => Effect.Effect<Target, Environment.Failed | Permission.Error | SessionErrors.NotFoundError>
}

export class Service extends Context.Service<Service, Interface>()("@rufa-coder/FileAccess") {}

/** Expand a leading ~ and normalize Windows shell paths before lexical resolution. */
export const resolvePath = (directory: string, input: string, home = Global.Path.home) =>
  path.resolve(directory, FSUtil.expandHome(FSUtil.windowsPath(input), home))

interface Placed {
  readonly place: Environment.Place
  readonly target?: Environment.Interface
  readonly ready?: boolean
}

/** Whether a file and what it leads to are the same place: macOS keeps `/tmp`, `/var` and `/etc` below `/private`. */
const sameFile = (file: string, actual: string) =>
  actual === file || (process.platform === "darwin" && actual === `/private${file}`)

/**
 * Files outside the project that Rufa Coder itself writes or installs for the agent, which reads them without a question,
 * besides its temporary directory and its plans: the skills in the user's settings folder and this project's outputs.
 * Nothing that holds keys, settings, sessions or logs belongs here.
 */
const ownDirectories = (projectID: string) => [
  path.join(Global.Path.config, "skill"),
  path.join(Global.Path.config, "skills"),
  path.join(Global.Path.data, ToolOutput.DIRECTORY, projectID),
]

const slash = (value: string) => value.replaceAll("\\", "/")
const formatPath = (value: string, rules: path.PlatformPath) => (rules === path.win32 ? slash(value) : value)

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const environment = yield* Environment.Service
    const exists = (file: string) => Environment.exists(environment.files, file)
    const location = yield* Location.Service
    const currentWorkingDirectory = yield* Environment.workingDirectoryResolver
    const permission = yield* Permission.Service
    const flags = yield* Flag.Service
    const environments = yield* Environments.Service
    // Checks `id === Environment.localID` rather than `environment.local` so bare server Locations on runtimes without
    // a host OS (such as workerd) can still address remote workspaces and paired machines, while sandboxed workspace
    // Locations (`wrk_...`) stay confined to their own environment.
    const isServerLocation = environment.id === Environment.localID

    // Nothing on an offline machine is resolved or asked for: its files wait on its worker, and its path rules on the
    // worker's next hello. A cold workspace sandbox is not offline, it wakes on its first operation.
    const reachable = Effect.fnUntraced(function* (id: Environment.ID, text: string) {
      const availability = yield* environments.availability(id)
      if (availability._tag === "Unavailable")
        return yield* new Environment.Failed({ path: text, cause: availability.error })
      return availability._tag === "Ready"
    })

    // The flag and the working directory are read once per operation by `locate` and `resolve`, which both call this.
    const place = Effect.fnUntraced(function* (
      text: string,
      base: Environment.Place | undefined,
      enabled: boolean,
      workingDirectory: Environment.Place,
    ) {
      // Only text the model typed on the server's own Location can address another environment: a sandboxed workspace
      // Location stays confined to its own environment and cannot escape to `local:/...`, paired machines, or other
      // sandboxes. Text derived from a target is always a plain path in that target's environment.
      const crossEnvironment = enabled && isServerLocation
      const parsed =
        !base && crossEnvironment
          ? yield* EnvironmentPath.typed(text, environments.has).pipe(
              Effect.catchTag("Machine.NotAbsolute", (cause) =>
                Effect.flatMap(environments.get(cause.machine), (known) =>
                  Effect.fail(
                    known.path === path.win32
                      ? new EnvironmentPath.NotAbsolute({ machine: cause.machine, windows: true })
                      : cause,
                  ),
                ),
              ),
              Effect.mapError((cause) => new Environment.Failed({ path: text, cause })),
            )
          : undefined
      const from = base ?? workingDirectory
      const id = parsed?.environment ?? from.environment.id
      const sameEnvironment = id === environment.id
      const written = parsed?.path ?? text
      const origin = sameEnvironment && parsed ? location.directory : from.absolute
      if (sameEnvironment && environment.local) {
        return {
          place: {
            absolute: AbsolutePath.make(resolvePath(origin, written)),
            environment: { id },
          },
          target: environment,
        } satisfies Placed
      }
      // Non-local Locations (e.g. a workspace sandbox or bare workerd) and other environments follow their own path
      // rules (falling back to POSIX when unknown), never host Global.Path.home or host node:path. Only `~` and `~/`,
      // and `~\` on Windows, are expanded when the target environment exposes `home` (e.g. a paired machine's hello or
      // a sandbox with home). With the flag off no cross-environment home is asked for, so a base on another machine
      // refuses every `~`.
      const isHome = written === "~" || written.startsWith("~/") || written.startsWith("~\\")
      const target = sameEnvironment
        ? environment
        : crossEnvironment
          ? yield* environments
              .lookup(id)
              .pipe(
                Effect.catch((cause) =>
                  isHome ? Effect.fail(new Environment.Failed({ path: text, cause })) : Effect.undefined,
                ),
              )
          : undefined
      const ready = !sameEnvironment && target ? yield* reachable(id, text) : undefined
      const rules = target ? target.path : path.posix
      // A relative text is relative to the directory it was written in, which is the base when there is one and
      // otherwise the working directory itself: a session cwd in another environment is still a directory there.
      const resolved = yield* EnvironmentPath.resolvePrefixed({
        machine: id,
        written,
        rules,
        home: sameEnvironment || crossEnvironment ? target?.home : undefined,
        origin,
        requireAbsolute: parsed !== undefined,
      }).pipe(Effect.mapError((cause) => new Environment.Failed({ path: text, cause })))
      return {
        place: {
          absolute: AbsolutePath.make(resolved),
          environment: { id },
        },
        target,
        ready,
      } satisfies Placed
    })

    const locate = Effect.fn("FileAccess.locate")(function* (text: string, base?: Environment.Place) {
      const enabled = yield* flags.enabled("machines")
      return (yield* place(text, base, enabled, yield* currentWorkingDirectory)).place
    })

    const resolve = Effect.fn("FileAccess.resolve")(function* (input: ResolveInput) {
      const enabled = yield* flags.enabled("machines")
      const workingDirectory = yield* currentWorkingDirectory
      const located = yield* place(input.path, input.base, enabled, workingDirectory)
      // A machine path is another machine's absolute path: it is never internal to this Location and never this server's.
      if (located.place.environment.id !== environment.id) {
        const inside =
          located.place.environment.id === workingDirectory.environment.id &&
          FSUtil.contains(workingDirectory.absolute, located.place.absolute, workingDirectory.environment.path)
        return yield* machineTarget(located, input.kind, inside)
      }
      const rules = environment.path
      const format = (value: string) => formatPath(value, rules)
      const absolute = located.place.absolute
      const worktree = rules.resolve(location.project.directory)
      // A path that is textually under a cwd on another machine is still this server's own.
      const internal =
        (located.place.environment.id === workingDirectory.environment.id &&
          FSUtil.contains(workingDirectory.absolute, absolute, rules)) ||
        (worktree !== rules.parse(worktree).root && FSUtil.contains(worktree, absolute, rules))
      if (internal) {
        // The resource stays relative to the directory the path was written in; a cwd on another machine cannot name one.
        const base =
          located.place.environment.id === workingDirectory.environment.id
            ? workingDirectory.absolute
            : location.directory
        const relative = format(rules.relative(base, absolute) || ".")
        return {
          absolute,
          // Keep local folders named like environment paths distinct from cross-environment resources; reserved prefixes
          // (`local:`, `wrk_...:`) stay escaped even with `machines` off so saved rules never collide if it turns on.
          resource: EnvironmentPath.local(relative, { reservedOnly: !enabled }),
          environment,
        } satisfies Target
      }
      // Never wake a cold/lazy sandbox Location just to stat the approval boundary before permission is granted.
      const ready =
        environment.available &&
        (environment.local || (yield* environments.availability(environment.id))._tag === "Ready")
      return {
        absolute,
        resource: format(absolute),
        externalDirectory: yield* externalBoundary({
          absolute,
          targetEnvironment: environment,
          kind: input.kind,
          ready,
        }),
        environment,
      } satisfies Target
    })

    const externalBoundary = Effect.fnUntraced(function* (input: {
      readonly absolute: AbsolutePath
      readonly targetEnvironment: Environment.Interface
      readonly machine?: Environment.ID
      readonly kind?: Kind
      readonly ready: boolean
    }): Effect.fn.Return<ExternalDirectoryAuthorization, Environment.Failed> {
      const rules = input.targetEnvironment.path
      const machine = input.machine
      const format = machine
        ? (value: string) => EnvironmentPath.resource(machine, value, rules)
        : (value: string) => formatPath(value, rules)
      const type =
        input.kind ??
        (input.ready
          ? yield* Environment.typeFollowing(input.targetEnvironment.files, input.absolute).pipe(
              Effect.catchTag("Environment.NotFound", () => Effect.undefined),
            )
          : undefined)
      // When a cold sandbox's target type is unknown, narrow the boundary to the path itself rather than widening
      // to its parent directory (which would match or save a wider rule such as `wrk_...:*` on "always").
      const narrowCold = !input.ready && type === undefined
      const directory = AbsolutePath.make(
        type === "directory" || narrowCold ? input.absolute : rules.dirname(input.absolute),
      )
      const contents = format(narrowCold ? input.absolute : rules.join(directory, "*"))
      const root =
        !machine && input.ready && input.targetEnvironment.id === environment.id
          ? yield* Project.root({ exists }, directory, undefined, rules)
          : undefined
      return {
        action: "external_directory",
        directory,
        resource: contents,
        ...(narrowCold ? {} : { save: root ? format(rules.join(root, "*")) : contents }),
      }
    })

    // A machine path carries the machine name in its resources so its rules never settle a local path's. It is
    // external unless it is inside the Session's own cwd there. Type detection runs over the machine's own files; a
    // saved rule is the directory's own glob, which is what was shown, rather than a search upward from this platform.
    const machineTarget = Effect.fnUntraced(function* (
      placed: Placed,
      kind: Kind | undefined,
      insideWorkingDirectory: boolean,
    ) {
      const targetPlace = placed.place
      const targetEnvironment =
        placed.target ??
        (yield* environments
          .lookup(targetPlace.environment.id)
          .pipe(Effect.mapError((cause) => new Environment.Failed({ path: targetPlace.absolute, cause }))))
      const resource = (value: string) =>
        EnvironmentPath.resource(targetPlace.environment.id, value, targetEnvironment.path)
      if (insideWorkingDirectory) {
        return {
          absolute: targetPlace.absolute,
          resource: resource(targetPlace.absolute),
          environment: targetEnvironment,
          machine: targetPlace.environment.id,
        } satisfies Target
      }
      // Never wake a cold/lazy sandbox just to stat the approval boundary before permission is granted.
      const ready = placed.ready ?? (yield* reachable(targetPlace.environment.id, targetPlace.absolute))
      return {
        absolute: targetPlace.absolute,
        resource: resource(targetPlace.absolute),
        externalDirectory: yield* externalBoundary({
          absolute: targetPlace.absolute,
          targetEnvironment,
          machine: targetPlace.environment.id,
          kind,
          ready,
        }),
        environment: targetEnvironment,
        machine: targetPlace.environment.id,
      } satisfies Target
    })

    /**
     * The target once for each folder outside the project that reaching it touches: the one it is written in, and the
     * one it leads to through links. None for Rufa Coder's own files that the agent works with.
     */
    const outside = Effect.fnUntraced(function* (target: Target, known: Effect.Success<typeof readRoots>) {
      if (target.machine || !environment.local) return target.externalDirectory ? [target] : []
      const actual = yield* real(target)
      const foreign = (file: string) =>
        !known.directories.some((root) => FSUtil.contains(root, file)) &&
        !(known.outputs.includes(path.dirname(file)) && ToolOutput.isFileName(path.basename(file)))
      const written = foreign(target.absolute)
      const found: Target[] = written && target.externalDirectory ? [target] : []
      if (written && !target.externalDirectory)
        found.push({
          ...target,
          externalDirectory: yield* externalBoundary({
            absolute: target.absolute,
            targetEnvironment: environment,
            ready: true,
          }),
        })
      if (actual !== undefined && !sameFile(target.absolute, actual) && foreign(actual))
        found.push({
          ...target,
          externalDirectory: yield* externalBoundary({
            absolute: AbsolutePath.make(actual),
            targetEnvironment: environment,
            ready: true,
          }),
        })
      return found
    })

    const authorizeExternal = Effect.fn("FileAccess.authorizeExternal")(function* (
      asked: readonly Target[],
      context: Invocation,
      options?: { readonly metadata?: Permission.AssertInput["metadata"]; readonly later?: boolean },
    ) {
      const known = yield* readRoots
      const targets = (yield* Effect.forEach(asked, (target) => outside(target, known))).flat()
      const request = externalDirectoryRequest(targets)
      if (!request) return
      // Also the file that a link leads to: the link's own name says nothing about it.
      const paths = yield* Effect.forEach(targets, (target) =>
        target.machine || !environment.local
          ? Effect.succeed([target.absolute])
          : Effect.map(real(target), (actual) =>
              actual === undefined || sameFile(target.absolute, actual) ? [target.absolute] : [target.absolute, actual],
            ),
      )
      const metadata = { paths: [...new Set(paths.flat())], ...options?.metadata }
      const toInput = (item: NonNullable<ReturnType<typeof externalDirectoryRequest>>) => ({
        ...item,
        metadata,
        ...Permission.invocation(context),
      })
      const coldInput = toInput(request)
      if (options?.later && !(yield* permission.allows(coldInput))) return yield* permission.assertNotDenied(coldInput)
      const narrowed = targets.filter(
        (target) =>
          target.externalDirectory !== undefined &&
          target.externalDirectory.save === undefined &&
          target.environment.available,
      )
      if (narrowed.length === 0) {
        yield* permission.assert(coldInput)
        return
      }
      const preAllowed = yield* permission.allows(coldInput)
      yield* permission.assert(coldInput)
      const warmed = yield* Effect.forEach(narrowed, (target) =>
        Effect.map(
          externalBoundary({
            absolute: target.absolute,
            targetEnvironment: target.environment,
            machine: target.machine,
            ready: true,
          }),
          (externalDirectory): Target => ({ ...target, externalDirectory }),
        ),
      )
      const warmRequest = externalDirectoryRequest(warmed)
      if (!warmRequest) return
      const warmInput = toInput(warmRequest)
      yield* preAllowed ? permission.assert(warmInput) : permission.assertNotDenied(warmInput)
    })

    // The path as written and the file it leads to through links. A link that leads nowhere yet is still followed by a
    // write, so where it leads cannot be judged from its own path.
    const real = Effect.fnUntraced(function* (target: Pick<Target, "absolute" | "environment">) {
      const { files, path: rules } = target.environment
      const realpath = files.realpath
      if (!realpath) return target.absolute as string
      const follow = (file: string): Effect.Effect<string | undefined> =>
        realpath(file).pipe(
          Effect.catch(() =>
            files.stat(file).pipe(
              Effect.as(undefined),
              Effect.catch(() => {
                const directory = rules.dirname(file)
                if (directory === file) return Effect.succeed(file)
                return Effect.map(follow(directory), (found) => found && rules.join(found, rules.basename(file)))
              }),
            ),
          ),
        )
      return yield* follow(target.absolute)
    })

    const both = (items: readonly string[]) =>
      Effect.map(
        Effect.forEach(items, (item) => real({ absolute: AbsolutePath.make(item), environment })),
        (found) => [...new Set([...items, ...found.filter((item) => item !== undefined)])],
      )

    // The directory the agent changed to is left out: it chose that itself, so it does not make a file the project's.
    const roots = Effect.gen(function* () {
      const own = [location.project.directory, location.directory]
      const plans = environment.local ? path.join(Global.Path.home, Brand.configDirectory, "plan") : undefined
      const free = environment.local ? [Global.Path.tmp, ...(plans ? [plans] : [])] : []
      return { project: yield* both(own), free: yield* both(free), rules: environment.path } satisfies FileProtect.Roots
    })
    const readRoots = Effect.gen(function* () {
      if (!environment.local) return { directories: [], outputs: [] }
      const known = yield* roots
      return {
        directories: [
          ...known.project.filter((root) => root !== path.parse(root).root),
          ...known.free,
          ...(yield* both(ownDirectories(location.project.id))),
        ],
        // Shared by all projects, so only a file whose name the agent was given counts, not the list of them.
        outputs: yield* both([path.join(Global.Path.data, ToolOutput.DIRECTORY)]),
      }
    })

    /** The names whose read rules count for a file: as written, and that of the file it leads to through links. */
    const contentNames = Effect.fnUntraced(function* (target: Target) {
      if (target.machine || !environment.local) return [target.resource]
      const actual = yield* real(target)
      if (actual === undefined) return [target.resource]
      const rules = environment.path
      for (const root of (yield* roots).project) {
        if (!FSUtil.contains(root, target.absolute, rules)) continue
        const base = yield* real({ absolute: AbsolutePath.make(root), environment })
        if (base === undefined) continue
        const linked = rules.relative(base, actual)
        if (linked === rules.relative(root, target.absolute)) return [target.resource]
        if (FSUtil.contains(base, actual, rules)) return [target.resource, formatPath(linked, rules)]
      }
      return sameFile(target.absolute, actual) ? [target.resource] : [target.resource, formatPath(actual, rules)]
    })
    const contentRequest = Effect.fnUntraced(function* (targets: readonly Target[], context: Invocation) {
      return {
        action: "read",
        resources: [...new Set((yield* Effect.forEach(targets, contentNames)).flat())],
        save: [...new Set(targets.map(always))],
        ...Permission.invocation(context),
      }
    })
    const readable = Effect.fn("FileAccess.readable")(function* (targets: readonly Target[], context: Invocation) {
      return yield* permission.allows(yield* contentRequest(targets, context), { aliases: aliases(targets) })
    })
    const authorizeContent = Effect.fn("FileAccess.authorizeContent")(function* (target: Target, context: Invocation) {
      yield* permission.assert(yield* contentRequest([target], context), { aliases: aliases([target]) })
    })

    const authorizeProtected = Effect.fn("FileAccess.authorizeProtected")(function* (
      targets: readonly Target[],
      context: Invocation,
      options?: { readonly metadata?: Permission.AssertInput["metadata"]; readonly contents?: boolean },
    ) {
      const known = yield* roots
      const own = [Global.Path.config, Global.Path.data]
      const found = (yield* Effect.forEach(targets, (target) =>
        Effect.gen(function* () {
          const rules = target.environment.path
          const format = (value: string) =>
            target.machine
              ? EnvironmentPath.resource(target.machine, value, rules)
              : formatPath(options?.contents ? rules.join(value, "*") : value, rules)
          // Every file on another machine is outside this project.
          const actual = target.machine ? target.absolute : yield* real(target)
          const reasons = target.machine
            ? ["outside" as const]
            : [target.absolute, ...(actual === undefined ? [] : [actual])].map((file) =>
                environment.local && own.some((root) => FSUtil.contains(root, file, rules))
                  ? "settings"
                  : FileProtect.reason(file, known),
              )
          if (actual !== undefined && reasons.every((reason) => reason === undefined)) return undefined
          const file = actual ?? target.absolute
          const settings = reasons.includes("settings")
          const resource = format(file)
          const save = settings || options?.contents ? resource : format(rules.join(rules.dirname(file), "*"))
          return {
            reason: settings ? ("settings" as const) : ("outside" as const),
            resource,
            shown: target.resource,
            // A file name with a wildcard in it cannot be saved without allowing other files as well.
            save: /[*?]/.test(options?.contents ? file : settings ? file : rules.dirname(file)) ? undefined : save,
            alias: format(target.absolute),
          }
        }),
      )).filter((item) => item !== undefined)
      if (found.length === 0) return false
      const request = {
        action: "protected_edit",
        resources: [...new Set(found.map((item) => item.resource))],
        save: found.every((item) => item.save !== undefined)
          ? [...new Set(found.flatMap((item) => (item.save === undefined ? [] : [item.save])))]
          : undefined,
        metadata: {
          ...options?.metadata,
          ...protectedChanges(
            options?.metadata?.files,
            found.map((item) => item.shown),
          ),
          reason: found.some((item) => item.reason === "settings") ? "settings" : "outside",
        },
        ...Permission.invocation(context),
      }
      const assertOptions = {
        aliases: Object.fromEntries(
          found.flatMap((item): [string, readonly string[]][] =>
            item.alias === item.resource ? [] : [[item.resource, [item.alias]]],
          ),
        ),
      }
      const asks = !(yield* permission.allows(request, assertOptions))
      yield* permission.assert(request, assertOptions)
      return asks && found.length === targets.length
    })

    const authorizeRead = Effect.fn("FileAccess.authorizeRead")(function* (
      file: string,
      context: Invocation,
      options?: ReadOptions,
    ) {
      // A local sibling keeps the Location's resolution exactly as without recovery; a machine's candidate has no
      // Location to resolve against, so it takes the machine and the sibling's directory.
      const base =
        options === undefined || options.siblingOf.environment.id === environment.id
          ? undefined
          : parent(options.siblingOf)
      const target: Target = yield* resolve({ path: file, base, kind: options ? "file" : undefined })
      const sibling =
        options !== undefined &&
        target.environment.id === options.siblingOf.environment.id &&
        target.environment.path.dirname(target.absolute) ===
          options.siblingOf.environment.path.dirname(options.siblingOf.absolute)

      const local = target.machine === undefined && environment.local
      let leads: string | undefined = local ? yield* real(target) : undefined
      while (true) {
        // Filename recovery shares the directory approval, but checks the recovered file's own read rules, and where it
        // leads to when it is a link.
        const shared = sibling && (!local || (leads !== undefined && sameFile(target.absolute, leads)))
        if (!shared) yield* authorizeExternal([target], context)
        yield* authorizeContent(target, context)
        // Asked again when the file became a link while a question was open.
        const now: string | undefined = local ? yield* real(target) : undefined
        if (now === leads) return target
        leads = now
      }
    })

    return Service.of({
      locate,
      resolve,
      authorizeExternal,
      authorizeProtected,
      authorizeContent,
      readable,
      authorizeRead,
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Environment.node, Environments.node, Flag.node, Location.node, Permission.node],
})
