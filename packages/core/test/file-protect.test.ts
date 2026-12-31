import { describe, expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Effect } from "effect"
import { Environment } from "@rufa-coder/core/environment/index"
import { FileAccess } from "@rufa-coder/core/file-access"
import { FileProtect } from "@rufa-coder/core/file-protect"
import { FileWrite } from "@rufa-coder/core/file-write"
import { Location } from "@rufa-coder/core/location"
import { Permission } from "@rufa-coder/core/permission"
import { Session } from "@rufa-coder/core/session"
import { Tool } from "@rufa-coder/core/tool"
import { AbsolutePath } from "@rufa-coder/core/schema"
import { AppNodeBuilder } from "@rufa-coder/core/effect/app-node-builder"
import { Global } from "@rufa-coder/util/global"
import { LayerNode } from "@rufa-coder/util/effect/layer-node"
import { tempLocationLayer } from "./fixture/location"
import { tmpdirScoped } from "./fixture/tmpdir"
import { it } from "./lib/effect"
import { permissionLayer } from "./lib/permission"
import { toolIdentity } from "./lib/tool"

const invocation = {
  ...toolIdentity,
  sessionID: Session.ID.make("ses_file_protect"),
  id: Tool.CallID.make("call-write"),
}

/** Everything is allowed but recorded; `refused` is answered with no. */
function provide(asked: Permission.AssertInput[], refused?: string, byRule = true) {
  return Effect.provide(
    AppNodeBuilder.build(
      LayerNode.group([Environment.node, FileAccess.node, FileWrite.node, Location.node, Global.node, Permission.node]),
      [
        Location.node.replace(tempLocationLayer),
        Permission.node.replace(
          permissionLayer({
            assertNotDenied: () => Effect.void,
            allows: () => Effect.succeed(byRule),
            assert: (input) =>
              Effect.gen(function* () {
                asked.push(input)
                if (input.action === refused)
                  yield* new Permission.BlockedError({
                    rules: [],
                    permission: input.action,
                    resources: input.resources,
                  })
              }),
          }),
        ),
      ],
    ),
  )
}

const protectedOnes = (asked: Permission.AssertInput[]) => asked.filter((item) => item.action === "protected_edit")

describe("FileProtect", () => {
  test.each([
    ".git",
    ".git/hooks/pre-commit",
    ".git/config",
    "vendor/lib/.git/hooks/post-checkout",
    ".GIT/hooks/pre-commit",
    ".git./hooks/pre-commit",
    "git~1/hooks/pre-commit",
    ".gitconfig",
    ".ssh/config",
    ".ssh/authorized_keys",
    ".zshrc",
    ".bashrc",
    "dotfiles/.bash_profile",
    ".profile",
    ".config/fish/config.fish",
    ".config/git/config",
    ".config/rufa-coder/rufa-coder.json",
    "Library/LaunchAgents/x.plist",
    "rufa-coder.json",
    "packages/a/rufa-coder.jsonc",
    ".rufa-coder/plugins/x.ts",
  ])("%s holds settings", (file) => {
    expect(FileProtect.isSetting(file)).toBe(true)
    expect(FileProtect.isSetting(file.replaceAll("/", "\\"))).toBe(true)
  })

  test.each([
    "README.md",
    "src/index.ts",
    ".gitignore",
    ".gitattributes",
    ".github/workflows/ci.yml",
    "src/git/hooks/pre-commit.ts",
    "docs/ssh/config.md",
    ".config/app.json",
    "profile.md",
  ])("%s is an ordinary file", (file) => {
    expect(FileProtect.isSetting(file)).toBe(false)
  })

  test("a session started at the root of the disk has no project", () => {
    const roots = { project: ["/"], free: [], rules: path.posix }
    expect(FileProtect.reason("/etc/hosts", roots)).toBe("outside")
  })
})

describe("FileAccess.authorizeProtected", () => {
  it.live("asks nothing for ordinary project files, plans and the agent's temporary files", () => {
    const asked: Permission.AssertInput[] = []
    return Effect.gen(function* () {
      const write = yield* FileWrite.Service
      const access = yield* FileAccess.Service
      const global = yield* Global.Service
      yield* write.write({ path: "src/a.ts", content: "a" }, invocation)
      for (const file of [path.join(global.tmp, "x.txt"), path.join(global.home, ".rufa-coder/plan/plan.md")])
        yield* access.authorizeProtected([yield* access.resolve({ path: file, kind: "file" })], invocation)
      expect(asked.map((item) => item.action)).toEqual(["edit"])
    }).pipe(provide(asked))
  })

  it.live("asks before a file outside the project is written, and writes nothing after a no", () => {
    const asked: Permission.AssertInput[] = []
    return Effect.gen(function* () {
      const { path: created } = yield* tmpdirScoped()
      const outside = yield* Effect.promise(() => fs.realpath(created))
      const write = yield* FileWrite.Service
      const file = path.join(outside, "notes.txt")
      const exit = yield* Effect.exit(write.write({ path: file, content: "hello" }, invocation))
      expect(exit._tag).toBe("Failure")
      expect(yield* Effect.promise(() => fs.readdir(outside))).toEqual([])
      expect(protectedOnes(asked)).toMatchObject([
        { resources: [file], save: [path.join(outside, "*")], metadata: { reason: "outside" } },
      ])
      // The question shows what would change.
      expect(JSON.stringify(protectedOnes(asked)[0]?.metadata)).toContain("+hello")
    }).pipe(Effect.scoped, provide(asked, "protected_edit"))
  })

  it.live("asks once for a protected file, and again when the change also touches ordinary files", () => {
    const asked: Permission.AssertInput[] = []
    return Effect.gen(function* () {
      const access = yield* FileAccess.Service
      const permission = yield* Permission.Service
      const ordinary = yield* access.resolve({ path: "src/a.ts", kind: "file" })
      const hook = yield* access.resolve({ path: ".git/hooks/pre-commit", kind: "file" })
      const actions = (targets: FileAccess.Target[]) =>
        Effect.gen(function* () {
          asked.length = 0
          yield* FileWrite.authorize(permission, access, targets, invocation)
          return asked.map((item) => item.action)
        })
      expect(yield* actions([ordinary])).toEqual(["edit"])
      expect(yield* actions([hook])).toEqual(["protected_edit"])
      expect(yield* actions([hook, ordinary])).toEqual(["protected_edit", "edit"])
    }).pipe(provide(asked, undefined, false))
  })

  it.live("asks before git hooks and settings in the project, and saves only that file", () => {
    const asked: Permission.AssertInput[] = []
    return Effect.gen(function* () {
      const { directory } = yield* Location.Service
      const real = yield* Effect.promise(() => fs.realpath(directory))
      const write = yield* FileWrite.Service
      for (const file of [".git/hooks/pre-commit", ".zshrc", "rufa-coder.json"])
        yield* write.write({ path: file, content: "x" }, invocation)
      expect(protectedOnes(asked)).toMatchObject(
        [".git/hooks/pre-commit", ".zshrc", "rufa-coder.json"].map((file) => ({
          resources: [path.join(real, file)],
          save: [path.join(real, file)],
          metadata: { reason: "settings" },
        })),
      )
    }).pipe(provide(asked))
  })

  it.live("judges a link by where it leads, also when nothing is there yet", () => {
    const asked: Permission.AssertInput[] = []
    return Effect.gen(function* () {
      const { directory } = yield* Location.Service
      const outside = (yield* tmpdirScoped()).path
      const real = yield* Effect.promise(() => fs.realpath(outside))
      yield* Effect.promise(async () => {
        await fs.symlink(outside, path.join(directory, "docs"))
        await fs.symlink(path.join(outside, "authorized_keys"), path.join(directory, "notes.txt"))
        await fs.mkdir(path.join(directory, ".git/hooks"), { recursive: true })
        await fs.symlink(path.join(directory, ".git/hooks"), path.join(directory, "scripts"))
        await fs.mkdir(path.join(directory, "src"))
        await fs.symlink(path.join(directory, "src"), path.join(directory, "source"))
      })
      const access = yield* FileAccess.Service
      const ask = (file: string) =>
        Effect.gen(function* () {
          asked.length = 0
          yield* access.authorizeProtected([yield* access.resolve({ path: file, kind: "file" })], invocation)
          return asked.map((item) => [item.resources[0], item.metadata?.reason])
        })
      expect(yield* ask("docs/new/deep.md")).toEqual([[path.join(real, "new/deep.md"), "outside"]])
      expect(yield* ask("notes.txt")).toHaveLength(1)
      expect((yield* ask("scripts/pre-commit"))[0]?.[1]).toBe("settings")
      expect(yield* ask("source/a.ts")).toEqual([])
    }).pipe(Effect.scoped, provide(asked))
  })

  it.live("does not count the directory the agent changed to as the project", () => {
    const asked: Permission.AssertInput[] = []
    return Effect.gen(function* () {
      const outside = (yield* tmpdirScoped()).path
      const access = yield* FileAccess.Service
      const cwd = { absolute: AbsolutePath.make(outside), environment: yield* Environment.Service }
      const target = yield* access
        .resolve({ path: "a.txt", kind: "file" })
        .pipe(Effect.provideService(Environment.CurrentWorkingDirectory, cwd))
      expect(target.externalDirectory).toBeUndefined()
      yield* access.authorizeProtected([target], invocation)
      expect(protectedOnes(asked)).toHaveLength(1)
    }).pipe(Effect.scoped, provide(asked))
  })

  it.live("shows only the protected files of a change to several, and offers no wildcard to save", () => {
    const asked: Permission.AssertInput[] = []
    return Effect.gen(function* () {
      const access = yield* FileAccess.Service
      const files = ["README.md", ".git/hooks/pre-commit"]
      const targets = yield* Effect.forEach(files, (file) => access.resolve({ path: file, kind: "file" }))
      yield* access.authorizeProtected(targets, invocation, {
        metadata: { files: files.map((file) => ({ file, patch: `patch of ${file}` })) },
      })
      expect(asked[0]?.metadata?.files).toEqual([
        { file: ".git/hooks/pre-commit", patch: "patch of .git/hooks/pre-commit" },
      ])
      asked.length = 0
      yield* access.authorizeProtected([yield* access.resolve({ path: ".ssh/*", kind: "file" })], invocation)
      expect(asked[0]?.save).toBeUndefined()
    }).pipe(provide(asked))
  })
})

describe("the protected_edit permission", () => {
  const file = "/home/me/.zshrc"
  test("a blanket allow does not cover it, a rule that names it does", () => {
    const allow = (action: string, resource: string) => ({ action, resource, effect: "allow" as const })
    expect(Permission.evaluate("protected_edit", file, []).effect).toBe("ask")
    expect(Permission.evaluate("protected_edit", file, [allow("*", "*")]).effect).toBe("ask")
    expect(Permission.evaluate("protected_edit", file, [allow("edit", "*")]).effect).toBe("ask")
    expect(Permission.evaluate("protected_edit", file, [allow("protected_edit", "/home/me/*")]).effect).toBe("allow")
    expect(Permission.evaluate("protected_edit", file, [{ action: "*", resource: "*", effect: "deny" }]).effect).toBe(
      "deny",
    )
  })
})
