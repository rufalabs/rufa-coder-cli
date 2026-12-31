import fs from "fs/promises"
import path from "path"
import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { CodeModeTool } from "@rufa-coder/core/codemode/tool"
import { AppNodeBuilder } from "@rufa-coder/core/effect/app-node-builder"
import { LayerNode } from "@rufa-coder/util/effect/layer-node"
import { FSUtil } from "@rufa-coder/util/fs-util"
import { Global } from "@rufa-coder/util/global"
import { makeLocationNode } from "@rufa-coder/util/effect/app-node"
import { Config } from "@rufa-coder/core/config"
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
import { Session } from "@rufa-coder/core/session"
import { SessionInstructions } from "@rufa-coder/core/session/instructions"
import { Skill } from "@rufa-coder/core/skill"
import { Tool } from "@rufa-coder/core/tool"
import { EditTool } from "@rufa-coder/core/tool/plugin/edit"
import { PatchTool } from "@rufa-coder/core/tool/plugin/patch"
import { ReadTool } from "@rufa-coder/core/tool/plugin/read"
import { WriteTool } from "@rufa-coder/core/tool/plugin/write"
import { elsewhere } from "./fixture/target-environment"
import { withTempDir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { executeTool, noToolCalls, registerToolPlugin, toolIdentity } from "./lib/tool"

const fileToolsNode = makeLocationNode({
  name: "test/file-tool-plugins",
  layer: Layer.effectDiscard(
    Effect.all(
      [
        registerToolPlugin(ReadTool.Plugin),
        registerToolPlugin(WriteTool.Plugin),
        registerToolPlugin(EditTool.Plugin),
        registerToolPlugin(PatchTool.Plugin),
      ],
      { discard: true },
    ),
  ),
  deps: [
    Tool.node,
    FileAccess.node,
    FileMutation.node,
    FileWrite.node,
    Formatter.node,
    Image.node,
    Environment.node,
    Permission.node,
    SessionInstructions.node,
    InstructionDiscovery.node,
    Skill.node,
    FSUtil.node,
    Location.node,
    Config.node,
    Flag.node,
  ],
})

const sessionID = Session.ID.make("ses_target_environment_test")
const it = testEffect(Layer.succeed(Flag.Overrides, "execute"))

describe("file tools", () => {
  it.live("read and write the resolved target's environment, not the session's", () =>
    withTempDir((tmp) => {
      const file = path.join(tmp.path, "notes.txt")
      const other = elsewhere(tmp.path)
      const execute = (registry: Tool.Interface, name: string, input: unknown) =>
        executeTool(registry, {
          sessionID,
          ...toolIdentity,
          call: { type: "tool-call", id: `call-${name}`, name, input },
        })

      return Effect.gen(function* () {
        yield* Effect.promise(() => fs.writeFile(file, "session\n"))
        const registry = yield* Tool.Service

        expect(yield* execute(registry, "write", { path: "notes.txt", content: "one\n" })).toMatchObject({
          status: "completed",
          output: "Created file successfully: notes.txt",
        })
        // Another machine is outside the project, so each change there is asked for on its own as well.
        const changes = other.assertions.filter((input) => input.action === "edit").length
        expect(other.assertions.filter((input) => input.action === "protected_edit")).toHaveLength(changes)
        expect(other.assertions.filter((input) => input.action !== "protected_edit")).toMatchObject([
          { action: "edit", metadata: { files: [{ status: "added", patch: expect.stringContaining("+one") }] } },
        ])
        expect(yield* execute(registry, "read", { path: "notes.txt" })).toMatchObject({
          status: "completed",
          output: { type: "text", content: "one\n" },
        })
        expect(
          yield* execute(registry, "edit", { path: "notes.txt", oldString: "one", newString: "two" }),
        ).toMatchObject({
          status: "completed",
          metadata: { files: [{ patch: expect.stringContaining("-one\n+two") }] },
        })
        expect(
          yield* execute(registry, "patch", {
            patchText: "*** Begin Patch\n*** Update File: notes.txt\n@@\n-two\n+three\n*** End Patch",
          }),
        ).toMatchObject({
          status: "completed",
          metadata: { files: [{ patch: expect.stringContaining("-two\n+three") }] },
        })

        expect(new TextDecoder().decode((yield* other.environment.files.read(file)).bytes)).toBe("three\n")
        expect(yield* Effect.promise(() => fs.readdir(tmp.path))).toEqual(["notes.txt"])
        expect(yield* Effect.promise(() => fs.readFile(file, "utf8"))).toBe("session\n")
      }).pipe(
        Effect.provide(
          AppNodeBuilder.build(LayerNode.group([Tool.node, fileToolsNode]), [
            ...other.replacements,
            Formatter.node.replace(Layer.mock(Formatter.Service, { file: () => Effect.succeed(false) })),
            Config.node.replace(Config.testLayer()),
            Global.node.replace(Global.layerWith({ data: Global.Path.data })),
          ]),
        ),
      )
    }),
  )
})

describe("Code Mode Bun", () => {
  it.live("reads, writes and deletes in the resolved target's environment, not the session's", () =>
    withTempDir((tmp) => {
      const file = path.join(tmp.path, "notes.txt")
      const other = elsewhere(tmp.path)

      return Effect.gen(function* () {
        yield* Effect.promise(() => fs.writeFile(file, "session\n"))
        const result = yield* CodeModeTool.create({
          inventory: { tools: new Map() },
          mode: { full: true, agents: false },
          executeTool: () => Effect.die("The program calls no tools."),
          permission: yield* Permission.Service,
          services: yield* CodeModeTool.services,
        }).execute(
          {
            code: `const written = await Bun.write("notes.txt", "one\\n")
              const notes = Bun.file("notes.txt")
              const stat = await notes.stat()
              const first = [written, notes.size, await notes.text(), await notes.exists(), stat.size, stat.isFile()]
              await Bun.write("notes.txt", "two\\n")
              const second = await notes.text()
              await notes.delete()
              return [...first, second, await notes.exists(), new Bun.Glob("notes.txt").scanSync()]`,
          },
          {
            sessionID,
            ...toolIdentity,
            id: Tool.CallID.make("call_bun"),
            progress: () => Effect.void,
            tool: noToolCalls,
          },
        )

        expect(JSON.parse(result.output.output)).toEqual([4, 4, "one\n", true, 4, true, "two\n", false, []])
        // Another machine is outside the project, so each change there is asked for on its own as well.
        const changes = other.assertions.filter((input) => input.action === "edit").length
        expect(other.assertions.filter((input) => input.action === "protected_edit")).toHaveLength(changes)
        expect(other.assertions.filter((input) => input.action !== "protected_edit")).toMatchObject([
          { action: "edit", metadata: { files: [{ status: "added", patch: expect.stringContaining("+one") }] } },
          { action: "read" },
          {
            action: "edit",
            metadata: { files: [{ status: "modified", patch: expect.stringContaining("-one\n+two") }] },
          },
          { action: "edit" },
          { action: "read", resources: ["notes.txt"] },
        ])
        expect(yield* Environment.exists(other.environment.files, file)).toBe(false)
        expect(yield* Effect.promise(() => fs.readdir(tmp.path))).toEqual(["notes.txt"])
        expect(yield* Effect.promise(() => fs.readFile(file, "utf8"))).toBe("session\n")
      }).pipe(
        Effect.provide(
          AppNodeBuilder.build(
            LayerNode.group([FileAccess.node, FileMutation.node, FileWrite.node, Location.node, Permission.node]),
            [
              ...other.replacements,
              Formatter.node.replace(Layer.mock(Formatter.Service, { file: () => Effect.succeed(false) })),
            ],
          ),
        ),
      )
    }),
  )
})
