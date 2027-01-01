/**
 * Rufa Coder must never lose what a person saved. Each test lets the person save, delete, create or redirect a file at
 * the worst moment, or takes the disk away, and looks at the real files afterwards.
 */
import fs from "fs/promises"
import path from "path"
import { describe, expect } from "bun:test"
import { Deferred, Effect, Fiber, Layer } from "effect"
import { AppNodeBuilder } from "@rufa-coder/core/effect/app-node-builder"
import { LayerNode } from "@rufa-coder/util/effect/layer-node"
import { makeLocationNode } from "@rufa-coder/util/effect/app-node"
import { FSUtil } from "@rufa-coder/util/fs-util"
import { Global } from "@rufa-coder/util/global"
import { Config } from "@rufa-coder/core/config"
import { EditBackup } from "@rufa-coder/core/edit-backup"
import { Environment } from "@rufa-coder/core/environment/index"
import { FileAccess } from "@rufa-coder/core/file-access"
import { FileMutation } from "@rufa-coder/core/file-mutation"
import { FileWrite } from "@rufa-coder/core/file-write"
import { Flag } from "@rufa-coder/core/flag"
import { Formatter } from "@rufa-coder/core/formatter"
import { Image } from "@rufa-coder/core/image"
import { InstructionDiscovery } from "@rufa-coder/core/instruction-discovery"
import { Location } from "@rufa-coder/core/location"
import { Permission } from "@rufa-coder/core/permission"
import { AbsolutePath } from "@rufa-coder/core/schema"
import { Session } from "@rufa-coder/core/session"
import { SessionInstructions } from "@rufa-coder/core/session/instructions"
import { SessionMessage } from "@rufa-coder/core/session/message"
import { Skill } from "@rufa-coder/core/skill"
import { Tool } from "@rufa-coder/core/tool"
import { EditTool } from "@rufa-coder/core/tool/plugin/edit"
import { PatchTool } from "@rufa-coder/core/tool/plugin/patch"
import { ReadTool } from "@rufa-coder/core/tool/plugin/read"
import { WriteTool } from "@rufa-coder/core/tool/plugin/write"
import { transformEnvironmentFiles } from "./fixture/environment"
import { location } from "./fixture/location"
import { withTempDir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { imagePassthrough } from "./lib/image"
import { permissionLayer } from "./lib/permission"
import { executeTool, registerToolPlugin, toolIdentity, type ToolExecution } from "./lib/tool"

const toolsNode = makeLocationNode({
  name: "test/customer-work-tools",
  layer: Layer.effectDiscard(
    Effect.gen(function* () {
      yield* registerToolPlugin(ReadTool.Plugin)
      yield* registerToolPlugin(EditTool.Plugin)
      yield* registerToolPlugin(WriteTool.Plugin)
      yield* registerToolPlugin(PatchTool.Plugin)
    }),
  ),
  deps: [
    Tool.node,
    FileAccess.node,
    FileMutation.node,
    FileWrite.node,
    Environment.node,
    Formatter.node,
    FSUtil.node,
    Image.node,
    InstructionDiscovery.node,
    Location.node,
    Permission.node,
    SessionInstructions.node,
    Skill.node,
    Config.node,
    Flag.node,
  ],
})

type Setup = {
  /** What the person does while a question about a change is open. Without it nobody is asked ("Always allow", --auto). */
  answer?: (question: Permission.AssertInput, count: number) => Effect.Effect<void, Permission.Error>
  files?: Parameters<typeof transformEnvironmentFiles>[0]
}

/** The tools of one program, in this folder. */
const program = <A, E, R>(
  directory: string,
  setup: Setup,
  body: (input: {
    run: (name: string, input: object, session?: Session.ID) => Effect.Effect<ToolExecution>
    questions: Permission.AssertInput[]
  }) => Effect.Effect<A, E, R>,
) => {
  const questions: Permission.AssertInput[] = []
  const permission = permissionLayer({
    assert: (input) =>
      Effect.suspend(() => {
        if (input.action !== "edit" || !setup.answer) return Effect.void
        questions.push(input)
        return setup.answer(input, questions.length)
      }),
  })
  let id = 0
  return Effect.gen(function* () {
    const registry = yield* Tool.Service
    return yield* body({
      questions,
      run: (name, input, session = main) =>
        executeTool(registry, {
          sessionID: session,
          ...toolIdentity,
          call: { type: "tool-call", id: `call-${++id}`, name, input },
        }),
    })
  }).pipe(
    Effect.provide(
      AppNodeBuilder.build(LayerNode.group([Tool.node, FileAccess.node, FileMutation.node, toolsNode]), [
        Environment.node.replace(transformEnvironmentFiles(setup.files)),
        Formatter.node.replace(Layer.mock(Formatter.Service, { file: () => Effect.succeed(false) })),
        Image.node.replace(imagePassthrough),
        Location.node.replace(
          Layer.succeed(Location.Service, Location.Service.of(location({ directory: AbsolutePath.make(directory) }))),
        ),
        Permission.node.replace(permission),
        Config.node.replace(Config.testLayer()),
        Global.node.replace(Global.layerWith({ data: Global.Path.data })),
      ]),
    ),
  )
}

const it = testEffect(Layer.succeed(Flag.Overrides, "execute"))
let main = Session.ID.create()
const fresh = () => (main = Session.ID.create())
const save = (file: string, text: string) => Effect.promise(() => fs.writeFile(file, text))
const remove = (file: string) => Effect.promise(() => fs.rm(file))
const read = (file: string) => Effect.promise(() => fs.readFile(file, "utf8").catch(() => "(no file)"))
const shown = (question: Permission.AssertInput | undefined) => JSON.stringify(question?.metadata)
const said = (result: ToolExecution) => JSON.stringify(result.error ?? "")

const OLD = "one\ntwo\n"
const MINE = "# my own line\n"
const change = {
  edit: { path: "a.txt", oldString: "two", newString: "TWO" },
  write: { path: "a.txt", content: "one\nTWO\n" },
  patch: { patchText: "*** Begin Patch\n*** Update File: a.txt\n@@\n one\n-two\n+TWO\n*** End Patch" },
}

describe("a file that changes while the question is open", () => {
  for (const tool of ["edit", "patch"] as const)
    it.live(`${tool}: writes nothing, asks again with the new difference, and keeps the person's line`, () =>
      withTempDir((tmp) => {
        fresh()
        const file = path.join(tmp.path, "a.txt")
        const seen: string[] = []
        return Effect.gen(function* () {
          yield* save(file, OLD)
          yield* program(
            tmp.path,
            {
              answer: (_, count) =>
                count === 1
                  ? save(file, MINE + OLD)
                  : Effect.flatMap(read(file), (now) => Effect.sync(() => void seen.push(now))),
            },
            ({ run, questions }) =>
              Effect.gen(function* () {
                expect((yield* run(tool, change[tool])).status).toBe("completed")
                expect(questions).toHaveLength(2)
                expect(seen).toEqual([MINE + OLD])
                expect(shown(questions[1])).toContain("my own line")
                expect(shown(questions[1])).toContain("changed while")
              }),
          )
          expect(yield* read(file)).toBe(`${MINE}one\nTWO\n`)
        })
      }),
    )

  it.live("write: writes nothing and says why", () =>
    withTempDir((tmp) => {
      fresh()
      const file = path.join(tmp.path, "a.txt")
      return Effect.gen(function* () {
        yield* save(file, OLD)
        yield* program(tmp.path, { answer: () => save(file, MINE + OLD) }, ({ run, questions }) =>
          Effect.gen(function* () {
            yield* run("read", { path: "a.txt" })
            const result = yield* run("write", change.write)
            expect(result.status).toBe("error")
            expect(said(result)).toContain("Nothing was written")
            expect(questions).toHaveLength(1)
          }),
        )
        expect(yield* read(file)).toBe(MINE + OLD)
      })
    }),
  )

  for (const tool of ["edit", "patch"] as const)
    it.live(`${tool}: the old text is gone: a clear error, and nothing is written`, () =>
      withTempDir((tmp) => {
        fresh()
        const file = path.join(tmp.path, "a.txt")
        return Effect.gen(function* () {
          yield* save(file, OLD)
          yield* program(tmp.path, { answer: () => save(file, "all new\n") }, ({ run }) =>
            Effect.map(run(tool, change[tool]), (result) => expect(result.status).toBe("error")),
          )
          expect(yield* read(file)).toBe("all new\n")
        })
      }),
    )

  for (const tool of ["edit", "write", "patch"] as const)
    it.live(`${tool}: a file deleted meanwhile stays deleted`, () =>
      withTempDir((tmp) => {
        fresh()
        const file = path.join(tmp.path, "a.txt")
        return Effect.gen(function* () {
          yield* save(file, OLD)
          yield* program(tmp.path, { answer: (_, count) => (count === 1 ? remove(file) : Effect.void) }, ({ run }) =>
            Effect.gen(function* () {
              yield* run("read", { path: "a.txt" })
              expect((yield* run(tool, change[tool])).status).toBe("error")
            }),
          )
          expect(yield* read(file)).toBe("(no file)")
        })
      }),
    )

  for (const [tool, input] of [
    ["write", { path: "new.txt", content: "from the program\n" }],
    ["patch", { patchText: "*** Begin Patch\n*** Add File: new.txt\n+from the program\n*** End Patch" }],
  ] as const)
    it.live(`${tool}: a file that appeared where a new one was meant stays as it is`, () =>
      withTempDir((tmp) => {
        fresh()
        const file = path.join(tmp.path, "new.txt")
        return Effect.gen(function* () {
          yield* program(tmp.path, { answer: () => save(file, MINE) }, ({ run }) =>
            Effect.gen(function* () {
              const result = yield* run(tool, input)
              expect(result.status).toBe("error")
              expect(said(result)).toContain("othing was written")
            }),
          )
          expect(yield* read(file)).toBe(MINE)
        })
      }),
    )

  for (const tool of ["edit", "write", "patch"] as const)
    it.live(`${tool}: a link that now points elsewhere is not followed with the old yes`, () =>
      withTempDir((tmp) => {
        fresh()
        const [link, first, second] = ["a.txt", "first.txt", "second.txt"].map((name) => path.join(tmp.path, name))
        return Effect.gen(function* () {
          yield* save(first!, OLD)
          yield* save(second!, OLD)
          yield* Effect.promise(() => fs.symlink(first!, link!))
          yield* program(
            tmp.path,
            {
              answer: (_, count) =>
                count === 1
                  ? Effect.promise(async () => {
                      await fs.rm(link!)
                      await fs.symlink(second!, link!)
                    })
                  : Effect.fail(
                      new Permission.BlockedError({ rules: [], permission: "edit", resources: ["asked again"] }),
                    ),
            },
            ({ run }) =>
              Effect.gen(function* () {
                yield* run("read", { path: "a.txt" })
                expect((yield* run(tool, change[tool])).status).toBe("error")
              }),
          )
          expect(yield* read(first!)).toBe(OLD)
          expect(yield* read(second!)).toBe(OLD)
        })
      }),
    )

  it.live("the content counts, not the time: the same text saved again needs no second question", () =>
    withTempDir((tmp) => {
      fresh()
      const file = path.join(tmp.path, "a.txt")
      return Effect.gen(function* () {
        yield* save(file, OLD)
        yield* program(tmp.path, { answer: () => save(file, OLD) }, ({ run, questions }) =>
          Effect.gen(function* () {
            expect((yield* run("edit", change.edit)).status).toBe("completed")
            expect(questions).toHaveLength(1)
          }),
        )
        expect(yield* read(file)).toBe("one\nTWO\n")
      })
    }),
  )

  it.live("patch: one of two files changed, so neither is written with the old yes", () =>
    withTempDir((tmp) => {
      fresh()
      const [a, b] = [path.join(tmp.path, "a.txt"), path.join(tmp.path, "b.txt")]
      return Effect.gen(function* () {
        yield* save(a, OLD)
        yield* save(b, OLD)
        yield* program(
          tmp.path,
          {
            answer: (_, count) =>
              count === 1
                ? save(b, "all new\n")
                : Effect.fail(new Permission.BlockedError({ rules: [], permission: "edit", resources: [] })),
          },
          ({ run }) =>
            run("patch", {
              patchText:
                "*** Begin Patch\n*** Update File: a.txt\n@@\n-two\n+TWO\n*** Update File: b.txt\n@@\n-two\n+TWO\n*** End Patch",
            }).pipe(Effect.map((result) => expect(result.status).toBe("error"))),
        )
        expect(yield* read(a)).toBe(OLD)
        expect(yield* read(b)).toBe("all new\n")
      })
    }),
  )

  it.live("patch: a move does not replace a file that appeared at the new name", () =>
    withTempDir((tmp) => {
      fresh()
      const [a, b] = [path.join(tmp.path, "a.txt"), path.join(tmp.path, "b.txt")]
      return Effect.gen(function* () {
        yield* save(a, OLD)
        yield* program(tmp.path, { answer: () => save(b, MINE) }, ({ run }) =>
          run("patch", {
            patchText: "*** Begin Patch\n*** Update File: a.txt\n*** Move to: b.txt\n@@\n-two\n+TWO\n*** End Patch",
          }).pipe(Effect.map((result) => expect(result.status).toBe("error"))),
        )
        expect(yield* read(a)).toBe(OLD)
        expect(yield* read(b)).toBe(MINE)
      })
    }),
  )
})

describe("nobody is asked: Always allow and --auto", () => {
  it.live("write: a file that changed since it was read is left alone, and written after a new read", () =>
    withTempDir((tmp) => {
      fresh()
      const file = path.join(tmp.path, "a.txt")
      return Effect.gen(function* () {
        yield* save(file, OLD)
        yield* program(tmp.path, {}, ({ run }) =>
          Effect.gen(function* () {
            yield* run("read", { path: "a.txt" })
            yield* save(file, MINE + OLD)
            const refused = yield* run("write", change.write)
            expect(refused.status).toBe("error")
            expect(said(refused)).toContain("Nothing was written")
            expect(yield* read(file)).toBe(MINE + OLD)
            yield* run("read", { path: "a.txt" })
            expect((yield* run("write", change.write)).status).toBe("completed")
          }),
        )
        expect(yield* read(file)).toBe("one\nTWO\n")
      })
    }),
  )

  it.live("write: a change behind the part that was read counts as well", () =>
    withTempDir((tmp) => {
      fresh()
      const file = path.join(tmp.path, "a.txt")
      return Effect.gen(function* () {
        yield* save(file, OLD)
        yield* program(tmp.path, {}, ({ run }) =>
          Effect.gen(function* () {
            yield* run("read", { path: "a.txt", limit: 1 })
            yield* save(file, OLD + MINE)
            expect((yield* run("write", change.write)).status).toBe("error")
          }),
        )
        expect(yield* read(file)).toBe(OLD + MINE)
      })
    }),
  )

  for (const [tool, input] of [
    ["write", change.write],
    ["patch", { patchText: "*** Begin Patch\n*** Add File: a.txt\n+one\n+TWO\n*** End Patch" }],
  ] as const)
    it.live(`${tool}: a whole file this session never read is not replaced`, () =>
      withTempDir((tmp) => {
        fresh()
        const file = path.join(tmp.path, "a.txt")
        return Effect.gen(function* () {
          yield* save(file, OLD)
          yield* program(tmp.path, {}, ({ run }) =>
            Effect.gen(function* () {
              // What another session read does not count.
              yield* run("read", { path: "a.txt" }, Session.ID.create())
              const result = yield* run(tool, input)
              expect(result.status).toBe("error")
              expect(said(result)).toContain("othing was written")
            }),
          )
          expect(yield* read(file)).toBe(OLD)
        })
      }),
    )

  it.live("write: a file deleted since it was read does not come back by itself", () =>
    withTempDir((tmp) => {
      fresh()
      const file = path.join(tmp.path, "a.txt")
      return Effect.gen(function* () {
        yield* save(file, OLD)
        yield* program(tmp.path, {}, ({ run }) =>
          Effect.gen(function* () {
            yield* run("read", { path: "a.txt" })
            yield* remove(file)
            expect((yield* run("write", change.write)).status).toBe("error")
          }),
        )
        expect(yield* read(file)).toBe("(no file)")
      })
    }),
  )

  it.live("write: the program's own write and edit need no new read", () =>
    withTempDir((tmp) => {
      fresh()
      const file = path.join(tmp.path, "a.txt")
      return Effect.gen(function* () {
        yield* program(tmp.path, {}, ({ run }) =>
          Effect.gen(function* () {
            expect((yield* run("write", { path: "a.txt", content: OLD })).status).toBe("completed")
            expect((yield* run("edit", change.edit)).status).toBe("completed")
            expect((yield* run("write", { path: "a.txt", content: "three\n" })).status).toBe("completed")
          }),
        )
        expect(yield* read(file)).toBe("three\n")
      })
    }),
  )

  it.live("write: an edit in a file the person changed does not count as having read that change", () =>
    withTempDir((tmp) => {
      fresh()
      const file = path.join(tmp.path, "a.txt")
      return Effect.gen(function* () {
        yield* save(file, OLD)
        yield* program(tmp.path, {}, ({ run }) =>
          Effect.gen(function* () {
            yield* run("read", { path: "a.txt" })
            yield* save(file, MINE + OLD)
            expect((yield* run("edit", change.edit)).status).toBe("completed")
            expect((yield* run("write", change.write)).status).toBe("error")
          }),
        )
        expect(yield* read(file)).toBe(`${MINE}one\nTWO\n`)
      })
    }),
  )

  it.live("edit: a save between reading and writing is kept, and the edit is made in it", () =>
    withTempDir((tmp) => {
      fresh()
      const file = path.join(tmp.path, "a.txt")
      let reads = 0
      return Effect.gen(function* () {
        yield* save(file, OLD)
        yield* program(
          tmp.path,
          {
            files: (files) => ({
              read: (target, range) =>
                files
                  .read(target, range)
                  .pipe(Effect.tap(() => (++reads === 1 ? save(file, MINE + OLD) : Effect.void))),
            }),
          },
          ({ run }) => Effect.map(run("edit", change.edit), (result) => expect(result.status).toBe("completed")),
        )
        expect(yield* read(file)).toBe(`${MINE}one\nTWO\n`)
      })
    }),
  )

  it.live("edits of one file from five sessions at once all arrive", () =>
    withTempDir((tmp) => {
      fresh()
      const file = path.join(tmp.path, "a.txt")
      const numbers = Array.from({ length: 20 }, (_, index) => index + 10)
      const sessions = Array.from({ length: 5 }, () => Session.ID.create())
      return Effect.gen(function* () {
        yield* save(file, numbers.map((n) => `line ${n}\n`).join(""))
        yield* program(tmp.path, {}, ({ run }) =>
          Effect.forEach(
            numbers,
            (n) => run("edit", { path: "a.txt", oldString: `line ${n}`, newString: `LINE ${n}` }, sessions[n % 5]),
            { concurrency: "unbounded" },
          ).pipe(Effect.map((all) => expect(all.map((one) => one.status)).toEqual(numbers.map(() => "completed")))),
        )
        expect(yield* read(file)).toBe(numbers.map((n) => `LINE ${n}\n`).join(""))
      })
    }),
  )
})

describe("two sessions and one file", () => {
  it.live("an open question holds nobody up, and the new question names the session that also waits", () =>
    withTempDir((tmp) => {
      fresh()
      const file = path.join(tmp.path, "a.txt")
      const other = Session.ID.create()
      return Effect.gen(function* () {
        yield* save(file, OLD)
        const opened = yield* Deferred.make<void>()
        const answered = yield* Deferred.make<void>()
        yield* program(
          tmp.path,
          {
            answer: (question, count) =>
              question.sessionID === main && count === 1
                ? Deferred.succeed(opened, undefined).pipe(Effect.andThen(Deferred.await(answered)))
                : Effect.void,
          },
          ({ run, questions }) =>
            Effect.gen(function* () {
              const first = yield* Effect.forkChild(run("edit", change.edit))
              yield* Deferred.await(opened)
              const second = yield* run("edit", { path: "a.txt", oldString: "one", newString: "ONE" }, other).pipe(
                Effect.timeout("3 seconds"),
              )
              expect(second.status).toBe("completed")
              expect(yield* read(file)).toBe("ONE\ntwo\n")
              expect(questions[1]?.metadata?.alsoWaiting).toEqual([main])
              yield* Deferred.succeed(answered, undefined)
              expect((yield* Fiber.join(first)).status).toBe("completed")
              expect(questions.map((question) => question.sessionID)).toEqual([main, other, main])
              expect(questions[2]?.metadata?.alsoWaiting).toBeUndefined()
            }),
        )
        expect(yield* read(file)).toBe("ONE\nTWO\n")
      })
    }),
  )

  it.live("two edits of one file in one session ask one after the other", () =>
    withTempDir((tmp) => {
      fresh()
      const file = path.join(tmp.path, "a.txt")
      let open = 0
      let most = 0
      return Effect.gen(function* () {
        yield* save(file, OLD)
        yield* program(
          tmp.path,
          {
            answer: () =>
              Effect.gen(function* () {
                most = Math.max(most, ++open)
                yield* Effect.sleep("20 millis")
                open--
              }),
          },
          ({ run, questions }) =>
            Effect.gen(function* () {
              const all = yield* Effect.all(
                [run("edit", change.edit), run("edit", { path: "a.txt", oldString: "one", newString: "ONE" })],
                { concurrency: "unbounded" },
              )
              expect(all.map((one) => one.status)).toEqual(["completed", "completed"])
              expect(questions).toHaveLength(2)
            }),
        )
        expect(most).toBe(1)
        expect(yield* read(file)).toBe("ONE\nTWO\n")
      })
    }),
  )

  it.live("a session stopped at its question writes nothing and leaves nothing locked", () =>
    withTempDir((tmp) => {
      fresh()
      const file = path.join(tmp.path, "a.txt")
      return Effect.gen(function* () {
        yield* save(file, OLD)
        const opened = yield* Deferred.make<void>()
        yield* program(
          tmp.path,
          {
            answer: (_, count) =>
              count === 1 ? Deferred.succeed(opened, undefined).pipe(Effect.andThen(Effect.never)) : Effect.void,
          },
          ({ run }) =>
            Effect.gen(function* () {
              const first = yield* Effect.forkChild(run("edit", change.edit))
              yield* Deferred.await(opened)
              yield* Fiber.interrupt(first)
              expect(yield* read(file)).toBe(OLD)
              const next = yield* run("edit", { path: "a.txt", oldString: "one", newString: "ONE" }).pipe(
                Effect.timeout("3 seconds"),
              )
              expect(next.status).toBe("completed")
            }),
        )
        expect(yield* read(file)).toBe("ONE\ntwo\n")
      })
    }),
  )
})

describe("the copy for undo", () => {
  const step = () => ({ sessionID: main, messageID: SessionMessage.ID.create() })
  const copies = (sessionID: string) => path.join(Global.Path.data, "edits", sessionID)

  it.live("holds what the person saved while the question was open", () =>
    withTempDir((tmp) => {
      fresh()
      const file = path.join(tmp.path, "a.txt")
      const owner = step()
      return Effect.gen(function* () {
        yield* save(file, OLD)
        yield* program(
          tmp.path,
          { answer: (_, count) => (count === 1 ? save(file, MINE + OLD) : Effect.void) },
          ({ run }) => run("edit", change.edit),
        ).pipe(Effect.provideService(EditBackup.Step, owner))
        yield* EditBackup.undo({
          sessionID: owner.sessionID,
          messages: new Set([owner.messageID]),
          subagents: { sessions: [], since: 0 },
          open: false,
        })
        expect(yield* read(file)).toBe(MINE + OLD)
      })
    }),
  )

  for (const tool of ["edit", "write", "patch"] as const)
    it.live(`${tool}: no copy can be made, so nothing is written, and the person hears why`, () =>
      withTempDir((tmp) => {
        fresh()
        const file = path.join(tmp.path, "a.txt")
        const owner = step()
        return Effect.gen(function* () {
          yield* save(file, OLD)
          yield* Effect.promise(async () => {
            await fs.mkdir(path.dirname(copies(owner.sessionID)), { recursive: true })
            await fs.writeFile(copies(owner.sessionID), "in the way")
          })
          yield* program(tmp.path, {}, ({ run }) =>
            Effect.gen(function* () {
              yield* run("read", { path: "a.txt" })
              const result = yield* run(tool, change[tool])
              expect(result.status).toBe("error")
              expect(said(result)).toContain("copy")
              expect(said(result)).toContain("Nothing was written")
            }),
          ).pipe(Effect.provideService(EditBackup.Step, owner))
          yield* remove(copies(owner.sessionID))
          expect(yield* read(file)).toBe(OLD)
        })
      }),
    )

  it.live(
    "is on the disk before the file is written, and its place is named when the old text cannot be put back",
    () =>
      withTempDir((tmp) => {
        fresh()
        const file = path.join(tmp.path, "a.txt")
        const owner = step()
        let during: string[] = []
        return Effect.gen(function* () {
          yield* save(file, OLD)
          const result = yield* program(
            tmp.path,
            {
              files: () => ({
                // As when the disk fails in the middle of the write and again while the old text is put back.
                write: (target) =>
                  Effect.gen(function* () {
                    during = yield* Effect.promise(async () =>
                      Promise.all(
                        (await fs.readdir(copies(owner.sessionID))).map((name) =>
                          fs.readFile(path.join(copies(owner.sessionID), name), "utf8"),
                        ),
                      ),
                    )
                    yield* save(target, "on")
                    return yield* new Environment.Failed({
                      path: target,
                      cause: new Environment.Damaged(target, "the disk is full"),
                    })
                  }),
              }),
            },
            ({ run }) => run("edit", change.edit),
          ).pipe(Effect.provideService(EditBackup.Step, owner))
          expect(during).toEqual([OLD])
          expect(result.status).toBe("error")
          const named = new RegExp(`${copies(owner.sessionID)}/[\\w-]+`).exec(said(result))?.[0]
          expect(yield* read(named ?? "")).toBe(OLD)
        })
      }),
  )
})
