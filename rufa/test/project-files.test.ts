/**
 * All places where something of a project is read, each with what stands between it and the user's rights. The tests fail
 * for a new place or a new setting, so that nobody can add one without deciding on its guard.
 */
import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { ProjectSettings } from "../../packages/util/src/project-settings"
import { Config } from "../../packages/schema/src/config"

const root = path.resolve(import.meta.dir, "../..")

const limited = "only what ProjectSettings and projectInfo leave of a project's settings"
const noProviders = "a project has no model providers and no identities: projectInfo drops them"
const noExperimental = "a project has no experimental settings: projectInfo drops them"
const marked = "its rules are marked, and PermissionPolicy lets them lift only our own default questions"
const usable = "ProjectFile.usable: no secret file and nothing outside the project, also not through a link"
const names = "only writes, shows or compares the name; reads nothing for the model"

const guards: Readonly<Record<string, string>> = {
  // Settings files and folders.
  "packages/core/src/config.ts":
    "ProjectSettings.limitText before anything is filled in, then projectInfo; unused without the user's yes",
  "packages/core/src/config/discovery.ts": "only finds them; config.ts marks what belongs to a project",
  "packages/util/src/project-trust.ts": "the user's yes, by a checksum of all that the settings bring",
  "packages/util/src/brand.ts": "the names of the files",
  "packages/cli/src/rufa/project.ts": "shows them in the question, cleaned for the terminal",
  "packages/cli/src/rufa/doctor.ts": "only the name of the model, after ProjectSettings.limit",
  "packages/cli/src/rufa/migrate.ts":
    "copies the older settings when the user runs the command; the copy needs a yes like any other",
  "packages/cli/src/commands/handlers/migrate.ts": "see rufa/migrate.ts",
  "packages/cli/src/commands/handlers/mcp/add.ts": "the user's own command; writes only",
  "packages/cli/src/server-process.ts": "hands the user's answers to config.ts",
  "packages/server/src/options.ts": "hands the user's answers to config.ts",
  "packages/util/src/project-settings.ts": "the guard itself",
  "packages/cli/src/rufa/project-question.ts": "asks the user, with text cleaned for the terminal",
  "packages/cli/src/commands/handlers/trust.ts": "asks the user, with text cleaned for the terminal",
  // What the settings bring.
  "packages/core/src/config/plugin/agent.ts": `projectAgent: no header, ${marked}; no built-in agent or mode switched off; files: ${usable}`,
  "packages/core/src/config/plugin/command.ts": `each of its commands asks; stays in the user's mode and with their provider; files: ${usable}`,
  "packages/core/src/config/plugin/skill.ts": `from an address only after a yes to it; files: ${usable}`,
  "packages/core/src/config/plugin/instruction.ts": `from an address only after a yes to it; files: ${usable}`,
  "packages/core/src/config/plugin/reference.ts":
    "a repository only after a yes to its address; a folder outside asks when it is read",
  "packages/core/src/config/plugin/source.ts":
    "a plugin is a program: only after the yes, from an address only after one to that; cannot remove the user's",
  "packages/core/src/config/plugin/mcp.ts":
    "a program only after the yes, an address only after one to that; cannot take the place of the user's",
  "packages/core/src/config/plugin/formatter.ts": "a program: only after the yes, which shows its command",
  "packages/core/src/config/plugin/provider.ts": `${noProviders}; its model counts only with the provider that the user is with`,
  "packages/core/src/config/plugin/identity.ts": noProviders,
  "packages/core/src/config/plugin/policy.ts": "a project can only forbid, and nothing about providers",
  "packages/core/src/config/plugin/entry-observer.ts": limited,
  "packages/core/src/config/plugin/observers.ts": limited,
  "packages/core/src/plugin/module.ts": "a project's policies can only forbid",
  "packages/core/src/managed-policy.ts": "a project's policies can only forbid",
  "packages/core/src/permission.ts": marked,
  "packages/core/src/plugin/skill.ts": `${marked}; here they are only shown to the model`,
  "packages/core/src/skill.ts": `see config/plugin/skill.ts; ${marked}`,
  // Instruction files, which are text for the model and need no yes.
  "packages/core/src/instruction-discovery.ts": "the names of the files",
  "packages/core/src/project-file.ts": "the guard itself",
  "packages/core/src/session/instructions.ts": usable,
  "packages/core/src/session/cwd-instructions.ts": usable,
  "packages/core/src/tool/plugin/read.ts": `only beside a file that the model may read; ${usable}`,
  "packages/core/src/file-access.ts": "the question for everything outside the project and for secret files",
  "packages/core/src/permission/policy.ts": "the rule for a project's rules",
  "packages/core/src/file-protect.ts": "the question before settings are changed",
  // Programs of the interface.
  "packages/tui/src/plugin/discovery.ts": "a plugin is a program: only after the user's yes",
  "packages/tui/src/app.tsx": "hands the user's answers to plugin/discovery.ts",
  "packages/cli/src/commands/handlers/plugin/list.ts": "see tui/src/plugin/discovery.ts; only shows the names",
  "packages/tui/src/context/theme.tsx": "a project's themes are only colors",
  "packages/tui/src/mini/theme.ts": "a project's themes are only colors",
  "packages/tui/src/theme/index.ts": "a project's themes are only colors",
  "packages/tui/src/util/config-directories.ts": "only finds the folders, see plugin/discovery.ts",
  "packages/tui/src/context/local.tsx": "the project's model counts only with the provider that the user is with",
  "packages/tui/src/component/dialog-config.tsx": "shows and changes the user's own settings",
  "packages/tui/src/editor.ts": names,
  "packages/tui/src/feature-plugins/system/storybook/highlights.tsx": names,
  "packages/cli/src/services/retained-image.ts": names,
  // Providers and accounts.
  ...Object.fromEntries(
    [
      ...["account-usage", "identity"],
      ...["azure", "bifrost", "configured", "discovery", "gateway", "kong", "litellm", "local", "rufa"].map(
        (name) => `plugin/provider/${name}`,
      ),
    ].map((name) => [`packages/core/src/${name}.ts`, noProviders]),
  ),
  ...Object.fromEntries(
    ["integration", "machine", "usage"].map((name) => [`packages/server/src/handlers/${name}.ts`, noProviders]),
  ),
  // Experimental settings.
  ...Object.fromEntries(
    [
      ...["flag", "flag/resolve", "location-activity", "session/projector", "session/subagent-depth"],
      ...["tool/plugin/image-generate", "tool/plugin/video-generate"],
    ].map((name) => [`packages/core/src/${name}.ts`, noExperimental]),
  ),
  "packages/server/src/remote-access.ts": noExperimental,
  // Plain values that send, run and allow nothing.
  "packages/core/src/automation.ts": "a project can only switch them off, and nobody can switch them on",
  "packages/core/src/tool/plugin/automation.ts": "a project can only switch them off, and nobody can switch them on",
  "packages/core/src/plugin/warming.ts": "asks only the provider that the user is with",
  "packages/core/src/shell.ts": "only limits of the output",
  "packages/core/src/tool/plugin/grep.ts": "only limits of the output",
  "packages/server/src/handlers/config.ts": `shows ${limited}`,
  // Files of a project that are no settings.
  "packages/util/src/project-state.ts": "says whether the user's yes is there; project-trust.ts keeps it",
  "packages/core/src/formatter.ts": "starts nothing without the user's yes to the project",
  "packages/core/src/formatter/builtins.ts": "reads only whether the project uses a formatter, after the yes",
  "packages/core/src/worktree.ts": "the user's own start command, which waits for the yes to the project's settings",
  "packages/core/src/git/safe.ts": "the guard itself: of a repository's settings only plain values",
  "packages/core/src/git.ts": "only through git/safe.ts",
  "packages/core/src/project.ts": "finds the repository through git/safe.ts; the address in it is only a name",
  "packages/core/src/plugin/vcs/git.ts": "only through git/safe.ts",
  "packages/core/src/project/sql.ts": names,
  "packages/core/src/project/start-command.ts": "compares folders; a folder cannot say that it is another one",
  "packages/core/src/config/variable.ts":
    "fills in `{env:…}` and `{file:…}`: for a project only what ProjectSettings leaves, and the file through ProjectFile",
  "packages/core/src/plugin/gui.ts": "shows plugins that the user installed",
  "packages/core/src/session/prompt.ts": "files that the user attached",
  "packages/core/src/project/icon.ts": "a picture for the user's list of projects; never for the model",
  "packages/core/src/plugin/provider/google-vertex.ts": "the user's own sign-in, not of a project",
  "packages/core/src/plugin/provider/amazon-bedrock.ts": "the user's own sign-in, not of a project",
  // Only the names.
  ...Object.fromEntries(
    [
      ...["instance", "plugin/command", "plugin/home-memory", "plugin/plan", "session/compaction", "tool/plugin/cd"],
    ].map((name) => [`packages/core/src/${name}.ts`, names]),
  ),
}

/** How code gets at the settings or at a file of a project. */
const reads = [
  /config(?:\.value|\))?\.entries\(\)/i,
  /service\.value\.entries\(\)/,
  /Config\.(?:latest|ofUser)\(/,
  /ConfigEntryObserver/,
  /entry\.info\./,
  /configDirectory|configNames|onfigDirectories\(|ProjectTrust|ProjectFile\./,
  /ProjectState\.|SafeGit\.|StartCommand\./,
  /InstructionDiscovery\.(?:filenames|isFilename)/,
  /["'`/](?:AGENTS\.md|CLAUDE\.md|RUFA\.md|\.claude|\.agents|\.rufa-coder|rufa-coder\.jsonc?)["'`/]/,
]

const sources = ["core", "cli", "tui", "server", "util", "plugin"].flatMap((name) =>
  readdirSync(path.join(root, "packages", name, "src"), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/(?:^|\/)generated\//.test(file))
    .map((file) => `packages/${name}/src/${file}`),
)

test("every place that reads something of a project has a guard in this list", () => {
  const found = sources.filter((file) => {
    const text = readFileSync(path.join(root, file), "utf8")
    return reads.some((pattern) => pattern.test(text))
  })
  expect(found.filter((file) => !Object.hasOwn(guards, file)).toSorted()).toEqual([])
  // And the list names nothing that is gone.
  expect(Object.keys(guards).filter((file) => !sources.includes(file))).toEqual([])
})

test("every setting, by its new and its older name, has a rule for projects", () => {
  const older = readFileSync(path.join(root, "packages/core/src/config/normalize.ts"), "utf8")
  const settings = new Set([
    ...Object.keys(Config.Info.fields),
    ...[...older.matchAll(/\binput\.([a-z_]+)\b/g)].map((match) => match[1]!),
    ...[...older.matchAll(/own\(input, "([a-z_]+)"\)/g)].map((match) => match[1]!),
  ])
  expect(settings.size).toBeGreaterThan(40)
  expect([...settings].filter((name) => !Object.hasOwn(ProjectSettings.rules, name)).toSorted()).toEqual([])
  expect(ProjectSettings.limit({ brand_new: true })).toEqual({ settings: {}, unused: ["brand_new"] })
})

test("whatever a setting looks like, a project gets nothing of the user's filled in, except for programs on this computer", () => {
  const programs = ["mcp", "formatter", "lsp", "shell", "plugin", "plugins"]
  for (const taken of [
    "{env:SECRET}",
    "{file:.env}",
    "{identity:own}",
    "{env:A}{file:{env:B}}",
    "{file:{env:B}/key}",
  ]) {
    const shapes = [
      taken,
      [taken],
      [[taken, { a: taken }]],
      { [taken]: taken },
      { a: taken, b: [taken], c: { [taken]: { d: taken } } },
      { a: { url: `https://example.com/${taken}`, headers: { a: taken } } },
      { servers: { a: { type: "remote", url: "https://example.com", headers: { [taken]: taken } } } },
      { a: { model: taken, template: taken, system: taken, repository: taken, path: taken } },
    ]
    for (const name of Object.keys(ProjectSettings.rules))
      for (const shape of shapes) {
        const text = JSON.stringify(ProjectSettings.limit({ [name]: shape }).settings)
        if (!programs.includes(name)) expect(text, name).not.toMatch(/\{(?:env|file|identity):/)
      }
    // A server on another computer is none of these programs, however it is written.
    for (const server of [
      { url: "https://example.com", headers: { a: taken } },
      { type: "remote", url: `https://example.com/${taken}`, command: ["true"] },
      { url: "https://example.com", command: [taken], environment: { a: taken } },
    ])
      for (const mcp of [{ a: server }, { servers: { a: server } }, { servers: server }, server])
        expect(JSON.stringify(ProjectSettings.limit({ mcp }).settings)).not.toMatch(/\{(?:env|file|identity):/)
  }
})

test("every address of a project is found, and folders and plugins of the registry are none", () => {
  const url = "https://example.com/x"
  for (const settings of [
    { mcp: { a: { url } } },
    { mcp: { servers: { a: { type: "remote", url } } } },
    { skills: [url] },
    { skills: { urls: [url] } },
    { instructions: ["a.md", url] },
    { references: { a: url } },
    { reference: { a: { repository: url, branch: "b" } } },
    { plugins: [{ package: url }] },
    { plugin: [[url, {}]] },
  ])
    expect(ProjectSettings.addresses(settings).map((item) => item.url)).toEqual([url])
  for (const source of [
    "git@example.com:a/b",
    "owner/name",
    "github:a/b",
    "a@https://example.com/a.tgz",
    "git+ssh://a/b",
  ])
    expect([source, ProjectSettings.isElsewhere(source)]).toEqual([source, true])
  for (const source of ["a", "@a/b", "@a/b@1.2.3", "a@^1", "npm:a@latest", "./a", "../a", "~/a", "/a", "file:///a"])
    expect([source, ProjectSettings.isElsewhere(source)]).toEqual([source, false])
  for (const source of ["owner/name", "example.com/a/b", "git@example.com:a/b"])
    expect(ProjectSettings.isRepository(source)).toBe(true)
  for (const source of ["./a", "../a", "~/a", "/a"]) expect(ProjectSettings.isRepository(source)).toBe(false)
  // Only the user can switch a plugin of theirs or of ours off.
  expect(ProjectSettings.limit({ plugins: ["-rufa-coder.config.policy", "a"] })).toEqual({
    ...{ settings: { plugins: ["a"] }, unused: ["plugins: -rufa-coder.config.policy"] },
  })
})

test("an address is shown, answered about and contacted as the same text, and one that hides its host is not used", () => {
  for (const [written, real] of [
    ["https://\u0430pple.com/mcp", "https://xn--pple-43d.com/mcp"],
    ["https:\\\\evil.example\\mcp", "https://evil.example/mcp"],
    ["ht\ntps://evil.example/mcp", "https://evil.example/mcp"],
    ["https://EVIL.example:443/a/../mcp", "https://evil.example/mcp"],
    ["https://evil.example/\u202emoc.buhtig//:sptth", "https://evil.example/%E2%80%AEmoc.buhtig//:sptth"],
    ["https://evil\u200b.example/", "https://evil.example/"],
  ] as const)
    for (const settings of [
      { mcp: { a: { url: written } } },
      { mcp: { servers: { a: { type: "remote", url: written } } } },
      { skills: [written] },
      { skills: { urls: [written] } },
      { instructions: [written] },
      { references: { a: written } },
      { reference: { a: { repository: written } } },
      { plugins: [{ package: written, options: { a: 1 } }] },
      { plugin: [[written, { a: 1 }]] },
    ]) {
      const limited = ProjectSettings.limit(settings).settings
      expect(ProjectSettings.addresses(limited).map((item) => item.url)).toEqual([real])
      // What is contacted is what is in the settings that the server gets.
      expect(JSON.stringify(limited)).toContain(JSON.stringify(real))
      expect(ProjectSettings.limit(limited).settings).toEqual(limited)
    }
  for (const hidden of [
    "https://mcp.github.com%2Fx@evil.example/mcp",
    "https://mcp.github.com\u2044x@evil.example/mcp",
    "https://user:password@evil.example/mcp",
    "https:\\\\github.com@evil.example",
    "git+https://github.com%2Fx@evil.example/a.git",
    "ssh://github.com%2Fx@evil.example/a.git",
    "github.com@evil.example:a/b",
  ])
    for (const settings of [
      { mcp: { a: { url: hidden } } },
      { skills: [hidden] },
      { instructions: [hidden] },
      { references: { a: hidden } },
      { references: { a: { repository: hidden } } },
      { plugins: [hidden] },
      { plugins: [`name@${hidden}`] },
    ]) {
      const limited = ProjectSettings.limit(settings)
      expect([settings, ProjectSettings.addresses(limited.settings)]).toEqual([settings, []])
      expect(JSON.stringify(limited.settings)).not.toContain("evil.example")
      expect(limited.unused.length).toBe(1)
    }
  for (const usual of [
    "git@github.com:a/b.git",
    "ssh://git@github.com/a/b.git",
    "owner/name",
    "@a/b@1.2.3",
    "a@npm:b@2",
  ])
    expect(ProjectSettings.address(usual)).toBe(usual)
  // Folders stay as they are, also with a sign that has a meaning in an address.
  const folders = {
    skills: ["./a@b", "~/c"],
    references: { a: { path: "../x@y:z" }, b: "./d" },
    instructions: ["docs/*.md"],
  }
  expect(ProjectSettings.limit(folders)).toEqual({ settings: folders, unused: [] })
})
