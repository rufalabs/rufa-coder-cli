import fsSync from "fs"
import fs from "fs/promises"
import path from "path"
import { describe, expect } from "bun:test"
import { Context, Deferred, Effect, Fiber, Layer } from "effect"
import { Environment } from "@rufa-coder/core/environment/index"
import { Environments } from "@rufa-coder/core/environments"
import type { FileAccess } from "@rufa-coder/core/file-access"
import { FileWrite } from "@rufa-coder/core/file-write"
import { Flag } from "@rufa-coder/core/flag"
import { Formatter } from "@rufa-coder/core/formatter"
import { Location } from "@rufa-coder/core/location"
import { Permission } from "@rufa-coder/core/permission"
import { AbsolutePath } from "@rufa-coder/core/schema"
import { Agent } from "@rufa-coder/schema/agent"
import { Session } from "@rufa-coder/schema/session"
import { SessionMessage } from "@rufa-coder/schema/session-message"
import { Tool } from "@rufa-coder/schema/tool"
import { Node } from "@rufa-coder/util/effect/app-node"
import { LayerNode } from "@rufa-coder/util/effect/layer-node"
import { type EnvironmentFilesTransform, transformEnvironmentFiles } from "./fixture/environment"
import { location } from "./fixture/location"
import { withTempDir } from "./fixture/tmpdir"
import { it } from "./lib/effect"
import { permissionLayer } from "./lib/permission"
import { seen } from "./lib/seen"

const invocation: FileAccess.Invocation = {
  sessionID: Session.ID.make("ses_file_write_test"),
  agent: Agent.ID.make("build"),
  messageID: SessionMessage.ID.make("msg_file_write_test"),
  id: Tool.CallID.make("call-file-write"),
}

const other: FileAccess.Invocation = { ...invocation, sessionID: Session.ID.make("ses_file_write_other") }

// Reach approval synchronously in the unlocked case, rather than depending on filesystem promise timing.
const synchronousReads: EnvironmentFilesTransform = () => ({
  read: (target, range) =>
    Effect.sync(() => {
      const bytes = fsSync.readFileSync(target)
      const offset = range?.offset ?? 0
      return {
        info: { type: "file" as const, size: bytes.length, mtimeMs: 0 },
        bytes: range ? bytes.subarray(offset, offset + range.length) : bytes,
      }
    }),
})

describe("FileWrite", () => {
  it.live("an open question in one Location holds up no other, and leaves nothing behind when it is interrupted", () =>
    withTempDir((tmp) =>
      Effect.scoped(
        Effect.gen(function* () {
          const target = path.join(tmp.path, "shared.txt")
          yield* Effect.promise(() => fs.writeFile(target, "before"))
          yield* seen(invocation.sessionID, target)
          yield* seen(other.sessionID, target)
          const firstApproval = yield* Deferred.make<void>()
          const secondApproval = yield* Deferred.make<void>()
          const assertions: Permission.AssertInput[] = []
          const memoMap = yield* Layer.makeMemoMap
          const scope = yield* Effect.scope
          const buildWrite = (assert: Permission.Interface["assert"], transformFiles?: EnvironmentFilesTransform) =>
            Layer.buildWithMemoMap(
              LayerNode.compile(FileWrite.node, {
                shared: Node.tags.values.global,
                replacements: [
                  Environment.node.replace(transformEnvironmentFiles(transformFiles)),
                  Environments.node.mock({}),
                  Flag.node.replace(Flag.testLayer()),
                  Location.node.replace(
                    Layer.succeed(
                      Location.Service,
                      Location.Service.of(location({ directory: AbsolutePath.make(tmp.path) })),
                    ),
                  ),
                  Permission.node.replace(permissionLayer({ assert })),
                  Formatter.node.mock({ file: () => Effect.succeed(false) }),
                ],
              }),
              memoMap,
              scope,
            ).pipe(Effect.map((context) => Context.get(context, FileWrite.Service)))

          const firstWrite = yield* buildWrite((input) =>
            Effect.sync(() => assertions.push(input)).pipe(
              Effect.andThen(Deferred.succeed(firstApproval, undefined)),
              Effect.andThen(Effect.never),
            ),
          )
          const secondWrite = yield* buildWrite(
            (input) =>
              Effect.sync(() => assertions.push(input)).pipe(
                Effect.andThen(Deferred.succeed(secondApproval, undefined)),
              ),
            synchronousReads,
          )
          expect(firstWrite).not.toBe(secondWrite)

          const first = yield* firstWrite
            .write({ path: "shared.txt", content: "first" }, invocation)
            .pipe(Effect.forkScoped)
          yield* Deferred.await(firstApproval)
          yield* secondWrite.write({ path: "shared.txt", content: "second" }, other)
          expect(yield* Deferred.isDone(secondApproval)).toBe(true)
          yield* Fiber.interrupt(first)
          expect(assertions).toHaveLength(2)
          expect(assertions[1]?.metadata).toMatchObject({
            alsoWaiting: [invocation.sessionID],
            files: [{ file: "shared.txt", patch: expect.stringMatching(/-before[\s\S]*\+second/) }],
          })
          expect(yield* Effect.promise(() => fs.readFile(target, "utf8"))).toBe("second")
        }),
      ),
    ),
  )
})
