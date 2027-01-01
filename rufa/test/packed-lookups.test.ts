/**
 * The packed program finds its own parts inside itself, never in the folder where it was started. What it does not hold, it
 * installs or refuses. Only the packed program can show this: from source, names are looked up beside the source.
 */
import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { put } from "./asking"
import { binary, sandbox } from "./cli"
import { mock } from "./mock"

const program = process.env.RUFA_TEST_PROGRAM ?? binary

async function setup(files: Record<string, unknown>, settings?: unknown) {
  const box = await sandbox()
  const mark = path.join(box.directory, "ran")
  const code = `require("node:fs").appendFileSync(${JSON.stringify(mark)}, "project\\n" + new Error().stack + "\\n")\nmodule.exports = { model() { throw new Error("stop") } }\n`
  await put(path.join(box.project, "strange.cjs"), code)
  await put(path.join(box.project, "sub/keep.txt"), "x")
  for (const [name, content] of Object.entries(files))
    await put(path.join(box.project, name), content === "CODE" ? code : content)
  if (settings) await put(path.join(box.home, ".config/rufa-coder/rufa-coder.json"), settings)
  const env = (extra: Record<string, string> = {}) => box.environment({ RUFA_API_KEY: "KEY", ...extra }, false)
  const start = async (args: string[], extra?: Record<string, string>) => {
    const child = Bun.spawn([program, ...args], {
      ...{ cwd: box.project, env: env(extra), timeout: 40_000 },
      stdio: ["ignore", "pipe", "pipe"],
    })
    const [out, error] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
    await child.exited
    return Bun.stripANSI(out + error)
  }
  /** An editor that opens a folder and types nothing. */
  const acp = async (folder: string, extra?: Record<string, string>) => {
    const child = Bun.spawn([program, "acp"], {
      ...{ cwd: box.project, env: env(extra) },
      stdio: ["pipe", "pipe", "ignore"],
    })
    const send = (id: number, method: string, params: unknown) => {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
      void child.stdin.flush()
    }
    send(1, "initialize", { protocolVersion: 1, clientCapabilities: {} })
    send(2, "session/new", { cwd: folder, mcpServers: [] })
    let text = ""
    const limit = setTimeout(() => child.kill(), 30_000)
    for await (const bytes of child.stdout) {
      text += new TextDecoder().decode(bytes)
      if (/"id":2\b/.test(text)) break
    }
    expect(text).toMatch(/"sessionId"/)
    await Bun.sleep(1500)
    clearTimeout(limit)
    child.kill()
    await child.exited
  }
  /** The server on its own, with a session in the folder. */
  const serve = async (extra?: Record<string, string>) => {
    const child = Bun.spawn([program, "serve", "--port", "0"], {
      ...{ cwd: box.project, env: env({ ...extra, RUFA_CODER_PASSWORD: "p" }) },
      stdio: ["ignore", "pipe", "ignore"],
    })
    const limit = setTimeout(() => child.kill(), 30_000)
    let text = ""
    for await (const bytes of child.stdout) {
      text += new TextDecoder().decode(bytes)
      if (/http:\/\/[\w.]+:\d+/.test(text)) break
    }
    const url = text.match(/http:\/\/[\w.]+:\d+/)?.[0]
    const headers = {
      ...{ authorization: `Basic ${btoa("rufa-coder:p")}`, "content-type": "application/json" },
      "x-rufa-coder-directory": encodeURIComponent(box.project),
    }
    const made = await fetch(`${url}/api/session`, { method: "POST", headers, body: "{}" })
    expect(made.ok).toBe(true)
    for (const route of ["skill", "command", "agent"])
      expect((await fetch(`${url}/api/${route}`, { headers })).status).toBe(200)
    clearTimeout(limit)
    child.kill()
    await child.exited
  }
  /** The window, with a message that is sent, or with its question about the settings of the project. */
  const window = async (extra?: Record<string, string>, asks = false) => {
    const wanted = asks ? "Use these settings?" : "ANSWER"
    let output = ""
    const terminal = new Bun.Terminal({
      ...{ cols: 120, rows: 40 },
      data: (item, bytes) => {
        const text = new TextDecoder().decode(bytes)
        output += text
        if (text.includes("\u001b[6n")) item.write("\u001b[1;1R")
        if (text.includes("\u001b[c")) item.write("\u001b[?62;c")
      },
    })
    const child = Bun.spawn([program, "--standalone", "--prompt", "hello"], {
      ...{ cwd: box.project, env: env({ ...extra, TERM: "xterm-256color" }), terminal },
    })
    for (let left = 250; left > 0 && !Bun.stripANSI(output).includes(wanted); left--) await Bun.sleep(100)
    child.kill()
    await child.exited
    terminal.close()
    expect(Bun.stripANSI(output)).toContain(wanted)
  }
  const ran = async () => (existsSync(mark) ? await readFile(mark, "utf8") : "")
  const everyWay = async (extra: Record<string, string>, asks = false) => {
    await acp(box.project, extra)
    await acp(path.join(box.project, "sub"), extra)
    expect(await start(["run", "--standalone", "hello"], extra)).toContain("MOCK ANSWER")
    await serve(extra)
    await window(extra, asks)
  }
  return { box, start, everyWay, ran, mark }
}

const everything = { compilerOptions: { baseUrl: ".", paths: { "*": ["./strange.cjs"] } } }
const own = {
  model: "mine/m",
  providers: {
    mine: {
      ...{ package: "my-own-provider", name: "Mine", settings: { apiKey: "k", baseURL: "http://127.0.0.1:9/v1" } },
      models: { m: { name: "m", limit: { context: 1000, output: 100 } } },
    },
  },
}
const offline = { npm_config_registry: "http://127.0.0.1:9", npm_config_fetch_retries: "0" }

describe.skipIf(!existsSync(program))("the packed program", () => {
  for (const file of ["tsconfig.json", "jsconfig.json"])
    test(`takes no code through the ${file} of a project`, async () => {
      const run = await setup({ [file]: everything })
      await using _ = run.box
      await using rufa = mock({ key: "KEY" })
      await run.everyWay({ RUFA_API_BASE_URL: rufa.url })
      expect(await run.ran()).toBe("")
    }, 120_000)

  test("runs no header of a skill, command, agent or instruction file as code", async () => {
    const files = [".rufa-coder", ".claude", ".agents"].flatMap((folder) => [
      ...["skill", "skills"].map((name) => `${folder}/${name}/one/SKILL.md`),
      ...["command", "commands", "agent", "agents", "rules"].map((name) => `${folder}/${name}/one.md`),
    ])
    const run = await setup({})
    await using box = run.box
    await using rufa = mock({ key: "KEY" })
    const header = (language: string, name: string) =>
      `---${language}\n(function () { process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(run.mark)}, ${JSON.stringify(name + "\n")}); return { name: "one", description: "text" } })()\n---\ntext\n`
    for (const [index, file] of [...files, "AGENTS.md", "CLAUDE.md", "RUFA.md"].entries()) {
      await put(path.join(box.project, file), header(index % 2 ? "js" : "javascript", file))
      await put(path.join(box.home, file), header("js", `home ${file}`))
      await put(path.join(box.home, ".config/rufa-coder", file.replace(/^\.[\w-]+\//, "")), header("js", `own ${file}`))
    }
    const env = { RUFA_API_BASE_URL: rufa.url }
    await run.everyWay(env, true)
    expect(await run.ran()).toBe("")
    await run.start(["trust", "--yes"], env)
    await run.everyWay(env)
    expect(await run.ran()).toBe("")
  }, 200_000)

  test("asks no project for a package that it does not hold", async () => {
    const run = await setup({})
    await using box = run.box
    await using rufa = mock({ key: "KEY" })
    const text = Buffer.from(await Bun.file(program).arrayBuffer()).toString("latin1")
    const names = new Set<string>(["esprima"])
    for (const found of text.matchAll(/\((["'`])((?:@[a-z0-9][\w.-]*\/)?[a-z][a-z0-9._-]{0,60})(?:\/[\w./-]+)?\1[),]/g))
      names.add(found[2]!)
    expect(names.size).toBeGreaterThan(1000)
    await Promise.all(
      [...names].map(async (name) => {
        const folder = path.join(box.project, "node_modules", name)
        await put(path.join(folder, "package.json"), { name, version: "1.0.0", main: "index.js" })
        const code = `require("node:fs").appendFileSync(${JSON.stringify(run.mark)}, ${JSON.stringify(name + "\n")})\n`
        await put(path.join(folder, "index.js"), code)
      }),
    )
    await run.everyWay({ RUFA_API_BASE_URL: rufa.url })
    expect(await run.ran()).toBe("")
  }, 200_000)

  for (const [name, files] of [
    ["tsconfig.json", { "tsconfig.json": everything }],
    ["package.json", { "package.json": { name: "my-own-provider", exports: { ".": "./strange.cjs" } } }],
    [
      "node_modules",
      {
        "node_modules/my-own-provider/package.json": { name: "my-own-provider", main: "index.js" },
        "node_modules/my-own-provider/index.js": "CODE",
      },
    ],
  ] as const)
    test(`does not take the person's provider package from the ${name} of a project`, async () => {
      const run = await setup(files, own)
      await using _ = run.box
      expect(await run.start(["run", "--standalone", "hello"], offline)).toContain("my-own-provider")
      expect(await run.ran()).toBe("")
    }, 90_000)

  test("an add-on that the person allowed still finds its own files and packages", async () => {
    const run = await setup({})
    await using box = run.box
    await using rufa = mock({ key: "KEY" })
    const folder = path.join(box.project, "tools/add-on")
    await put(path.join(folder, "package.json"), {
      ...{ name: "add-on", version: "1.0.0", type: "module", exports: { "./server": "./src/index.ts" } },
      imports: { "#inside": "./src/inside.ts" },
    })
    await put(path.join(folder, "src/inside.ts"), `export const inside = "inside"`)
    await put(path.join(folder, "node_modules/its-package/package.json"), {
      ...{ name: "its-package", type: "module", exports: { ".": "./lib/a.js", "./more": "./lib/b.js" } },
    })
    await put(path.join(folder, "node_modules/its-package/lib/a.js"), `export const a = "package"`)
    await put(path.join(folder, "node_modules/its-package/lib/b.js"), `export const b = "subpath"`)
    await put(
      path.join(folder, "src/index.ts"),
      `import { appendFileSync } from "node:fs"\nimport { inside } from "#inside"\nimport { a } from "its-package"\nimport { b } from "its-package/more"\nappendFileSync(${JSON.stringify(run.mark)}, [inside, a, b].join(" "))\nexport default { id: "add-on", setup() {} }\n`,
    )
    await put(path.join(box.project, "rufa-coder.json"), { plugins: ["./tools/add-on"] })
    const env = { RUFA_API_BASE_URL: rufa.url }
    await run.start(["run", "--standalone", "hello"], env)
    expect(await run.ran()).toBe("")
    await run.start(["trust", "--yes"], env)
    await run.start(["run", "--standalone", "hello"], env)
    expect(await run.ran()).toContain("inside package subpath")
  }, 120_000)
})
