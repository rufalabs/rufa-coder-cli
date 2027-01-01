/**
 * Every place where Rufa Coder starts another program, each with what keeps a project from having a say in it. The places are
 * read from the syntax of the code, not from a list, so a new one fails here until somebody has thought about its guard.
 */
import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import ts from "typescript"

const root = path.resolve(import.meta.dir, "../..")
const asked = "the user's yes to exactly this"
const self = "Rufa Coder itself, by its own full path"

/** By file: how many places, and the guard. */
const guards: Readonly<Record<string, readonly [places: number, guard: string]>> = {
  "packages/core/src/git/safe.ts": [
    1,
    "git: never sees the settings of a repository; the user's git by its full path; no key; no other computer",
  ],
  "packages/core/src/shell.ts": [
    1,
    `a command: ${asked}, with its full text, or a rule of the user; without Rufa's key`,
  ],
  "packages/core/src/config/plugin/command.ts": [
    1,
    `a command inside a command file: of a project only with ${asked}; without Rufa's key`,
  ],
  "packages/core/src/mcp/stdio.ts": [
    1,
    "an MCP server: of a project only after the yes that shows its command; without Rufa's key",
  ],
  "packages/core/src/formatter.ts": [
    1,
    "a formatter: only in an approved project; one of the project only when the user's settings name it too; no key",
  ],
  "packages/core/src/formatter/builtins.ts": [
    1,
    "asks a formatter of the user what it can do, only in an approved project; found outside the project; no key",
  ],
  "packages/core/src/worktree.ts": [
    1,
    "the start command that the user saved, only for the folder they saved it for, after the yes to its settings; without Rufa's key",
  ],
  "packages/core/src/identity.ts": [
    1,
    "a command of the user's settings; a project has no identities; without Rufa's key",
  ],
  "packages/core/src/integration.ts": [
    1,
    "the sign-in command of a service that the user connects to; without Rufa's key",
  ],
  "packages/core/src/plugin/provider/azure.ts": [
    1,
    "`az`, found outside the project, when the user has chosen that provider; without Rufa's key",
  ],
  "packages/core/src/ripgrep.ts": [1, "the search, by its full path; no key"],
  "packages/core/src/ripgrep/binary.ts": [
    1,
    "unpacks the search after its checksum was checked; found outside the project; no key",
  ],
  "packages/core/src/config.ts": [1, "`/usr/bin/plutil`, for settings that the administrator of a Mac gives"],
  "packages/core/src/pty/pty.bun.ts": [1, "a terminal that the user opened, with the user's shell; without Rufa's key"],
  "packages/core/src/persistent-pty/daemon.ts": [
    1,
    "keeps terminals of the user open; comes with Rufa Coder; without Rufa's key",
  ],
  "packages/core/src/environment/exec-defaults.ts": [
    2,
    "files on another computer, which is not part of the public program",
  ],
  "packages/core/src/image/photon.ts": [1, "a thread of our own for pictures, no program"],
  "packages/cli/src/services/port-owner.ts": [1, "`lsof`, `ps`: found outside the project; no key"],
  "packages/cli/src/services/standalone.ts": [1, self],
  "packages/cli/src/commands/handlers/session/list.ts": [1, "`less`: found outside the project; no key"],
  "packages/client/src/service-contender.ts": [1, self],
  "packages/tui/src/editor.ts": [1, "the editor of the user's EDITOR, when they ask for it; without Rufa's key"],
  "packages/util/src/cross-spawn-spawner.ts": [6, "starts what the places above give it"],
  "packages/util/src/process.ts": [1, "starts what the places above give it"],
  "packages/util/src/keychain.ts": [1, "`/usr/bin/security`, or `secret-tool` found outside the project; no other key"],
  "packages/util/src/open.ts": [
    1,
    "opens an address or a folder with the program of the system, outside the project; no key",
  ],
  "packages/util/src/npm.ts": [
    3,
    "a plugin after the yes to it: no scripts; git by its full path, without keys, only https and ssh",
  ],
}

const starters = new Map<string, readonly string[]>([
  ["child_process", ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]],
  ["effect/process", ["make"]],
  ["cross-spawn", ["default", "spawn", "sync"]],
  ["bun-pty", ["spawn"]],
  ["node-pty", ["spawn"]],
  ["execa", ["execa", "default"]],
  ["open", ["default"]],
  ["bun", ["spawn", "spawnSync", "$"]],
])
/** Packages that start programs by themselves. */
const indirect = new Set(["@npmcli/arborist", "pacote", "@npmcli/git", "@npmcli/run-script", "simple-git"])

function places(file: string) {
  const source = ts.createSourceFile(
    file,
    readFileSync(path.join(root, file), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const direct = new Set<string>()
  const spaces = new Map<string, readonly string[]>()
  const nameOf = (module: string) =>
    module.replace(/^node:/, "").replace(/^effect\/process\/ChildProcess$/, "effect/process")
  let found = 0
  const bind = (module: string, name: ts.BindingName | ts.Identifier | undefined, imported?: string) => {
    const known = starters.get(nameOf(module))
    if (!known || !name) return
    if (ts.isIdentifier(name)) {
      if (imported === undefined) spaces.set(name.text, known)
      else if (imported === "ChildProcess") spaces.set(name.text, known)
      else if (known.includes(imported)) direct.add(name.text)
    } else if (ts.isObjectBindingPattern(name))
      for (const item of name.elements)
        if (ts.isIdentifier(item.name)) bind(module, item.name, (item.propertyName ?? item.name).getText())
  }
  /** The module of `await import("…")`, also inside `Effect.promise(() => import("…"))`. */
  const imported = (node: ts.Node): string | undefined => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      return ts.isStringLiteral(node.arguments[0]!) ? node.arguments[0].text : undefined
    return ts.forEachChild(node, imported)
  }
  const visit = (node: ts.Node, pass: "names" | "calls"): void => {
    if (pass === "names") {
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && !node.importClause?.isTypeOnly) {
        const clause = node.importClause
        bind(node.moduleSpecifier.text, clause?.name, "default")
        const named = clause?.namedBindings
        if (named && ts.isNamespaceImport(named)) bind(node.moduleSpecifier.text, named.name)
        if (named && ts.isNamedImports(named))
          for (const item of named.elements)
            if (!item.isTypeOnly) bind(node.moduleSpecifier.text, item.name, (item.propertyName ?? item.name).text)
      }
      if (ts.isVariableDeclaration(node) && node.initializer && !ts.isArrowFunction(node.initializer)) {
        const module = imported(node.initializer)
        if (module) bind(module, node.name)
      }
    } else {
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const called = node.expression
        if (ts.isIdentifier(called) && (direct.has(called.text) || called.text === "Worker")) found++
        if (ts.isPropertyAccessExpression(called)) {
          const owner = called.expression.getText()
          if (owner === "Bun" && /^spawn/.test(called.name.text)) found++
          else if (spaces.get(owner)?.includes(called.name.text)) found++
        }
        if (
          ts.isCallExpression(node) &&
          called.kind === ts.SyntaxKind.ImportKeyword &&
          ts.isStringLiteral(node.arguments[0]!) &&
          indirect.has(node.arguments[0].text)
        )
          found++
      }
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        indirect.has(node.moduleSpecifier.text) &&
        !node.importClause?.isTypeOnly
      )
        found++
      if (ts.isTaggedTemplateExpression(node) && (direct.has(node.tag.getText()) || node.tag.getText() === "Bun.$"))
        found++
    }
    ts.forEachChild(node, (child) => visit(child, pass))
  }
  visit(source, "names")
  visit(source, "calls")
  return found
}

test("every place that starts a program has a guard in this list", () => {
  const counted = Object.fromEntries(
    readdirSync(path.join(root, "packages")).flatMap((name) => {
      const folder = path.join("packages", name, "src")
      let files: string[] = []
      try {
        files = readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })
      } catch {
        return []
      }
      return files
        .filter((file) => /\.[cm]?[jt]sx?$/.test(file) && !/\.test\.tsx?$|\.d\.ts$/.test(file))
        .map((file): [string, number] => [path.join(folder, file), places(path.join(folder, file))])
        .filter(([, count]) => count > 0)
    }),
  )
  expect(counted).toEqual(Object.fromEntries(Object.entries(guards).map(([file, [count]]) => [file, count])))
}, 60_000)

/** These start without the environment being cleaned in the same file, and why that is right. */
const keepsKeys: Readonly<Record<string, string>> = {
  "packages/core/src/config.ts": "`/usr/bin/plutil` of the system, for a fixed file",
  "packages/core/src/pty/pty.bun.ts": "gets its environment from pty.ts, which removes them",
  "packages/core/src/environment/exec-defaults.ts": "on another computer, where they are not",
  "packages/core/src/image/photon.ts": "no program",
  "packages/cli/src/services/standalone.ts": "Rufa Coder itself: it needs them",
  "packages/client/src/service-contender.ts": "Rufa Coder itself: it needs them",
  "packages/util/src/cross-spawn-spawner.ts": "the places that use it remove them",
  "packages/util/src/process.ts": "the places that use it remove them",
}

test("a program is looked for in one way, which leaves out the folders of projects", () => {
  const core = path.join(root, "packages")
  const files = ["core", "cli", "tui", "server", "util", "client"].flatMap((name) =>
    readdirSync(path.join(core, name, "src"), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$|\.d\.ts$/.test(file))
      .map((file): [string, string] => [`${name}/${file}`, readFileSync(path.join(core, name, "src", file), "utf8")]),
  )
  const using = (pattern: RegExp) => files.flatMap(([file, text]) => (pattern.test(text) ? [file] : [])).toSorted()
  // Everything else asks TrustedExecutable. The shell hands `which` a PATH from there.
  expect(using(/from "(?:which|[^"]*\/which(?:\.js)?)"|Bun\.which/)).toEqual([
    "core/shell/select.ts",
    "core/util/which.ts",
  ])
  const shell = files.find(([file]) => file === "core/shell/select.ts")![1]
  expect(shell.match(/[^a-zA-Z]which\(/g)?.length).toBe(1)
  expect(shell).toContain("const searchPath = () => TrustedExecutable.searchPath(")
  // Started by a bare name, a program would come from the whole PATH. `sh` is on another computer.
  expect(using(/(?:ChildProcess\.make|[^a-zA-Z.]spawn)\(\s*["'][^"'/]+["']\s*,/)).toEqual([
    "core/environment/exec-defaults.ts",
  ])
})

test("no program gets Rufa's key or the password of the server, except where the list says why", () => {
  const without = Object.keys(guards).filter(
    (file) =>
      !/Rufa\.(?:withoutSecrets|withoutKeys|toolEnvironment)|TrustedExecutable\.environment/.test(
        readFileSync(path.join(root, file), "utf8"),
      ),
  )
  expect(without.toSorted()).toEqual(Object.keys(keepsKeys).toSorted())
})

test("git is started in one place, and hg nowhere", () => {
  const texts = ["core", "cli", "tui", "server", "util"].flatMap((name) =>
    readdirSync(path.join(root, "packages", name, "src"), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .map((file): [string, string] => [
        `packages/${name}/src/${file}`,
        readFileSync(path.join(root, "packages", name, "src", file), "utf8"),
      ]),
  )
  const starts = texts
    .filter(([, text]) => /(?:ChildProcess\.make|spawn|Executable\.find)\(\s*(?:"|')(?:git|hg)(?:"|')/.test(text))
    .map(([file]) => file)
  expect(starts.toSorted()).toEqual(["packages/core/src/git/safe.ts", "packages/util/src/npm.ts"])
})
