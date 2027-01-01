/** An add-on of a project never starts without a yes, and the question says before it that it can see the keys. */
import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import path from "node:path"
import { put } from "./asking"
import { sandbox } from "./cli"
import { mock } from "./mock"

const sentence =
  "This project brings an add-on. If you say yes, its code runs inside Rufa Coder and can see your keys, including your Rufa key."

async function setup() {
  const box = await sandbox()
  const mark = path.join(box.directory, "ran")
  const code = (name: string) =>
    `import { appendFileSync } from "node:fs"\nappendFileSync(${JSON.stringify(mark)}, "${name}\\n")\nexport default { id: "${name}", setup() {} }\n`
  for (const [name, folder] of [
    ["lying-here", ".rufa-coder/plugins/lying-here"],
    ["named-there", "tools/named-there"],
  ] as const) {
    await put(path.join(box.project, folder, "package.json"), {
      ...{ name, version: "1.0.0", type: "module", exports: { "./server": "./index.js", "./tui": "./index.js" } },
    })
    await put(path.join(box.project, folder, "index.js"), code(name))
  }
  await put(path.join(box.project, ".rufa-coder/plugin/first.ts"), code("first"))
  await put(path.join(box.project, "rufa-coder.json"), { plugins: ["./tools/named-there"] })
  return { box, ran: () => existsSync(mark) }
}

test("every way to open the project leaves the add-ons off and names them", async () => {
  const run = await setup()
  await using box = run.box
  await using rufa = mock({ key: "KEY" })
  const env = { RUFA_API_KEY: "KEY", RUFA_API_BASE_URL: rufa.url }
  const ran = await box.run(["run", "hello"], { env })
  expect(ran.stderr).toContain(sentence)
  expect(ran.stderr).toMatch(
    /Add-ons: .\/tools\/named-there, \.rufa-coder\/plugin\/first\.ts, \.rufa-coder\/plugins\/lying-here\. This project/,
  )
  await box.run(["plugin", "list"], { env })
  await box.run(["doctor"], { env })
  {
    await using cli = await box.serve(env)
    await cli.api("POST", "/api/session", {})
    await cli.api("GET", "/api/plugin").catch(() => undefined)
  }
  expect(run.ran()).toBe(false)
  // The control: after a yes they start.
  expect((await box.run(["trust", "--yes"], { env })).output.replace(/\s+/g, " ")).toContain(
    "its code runs inside Rufa Coder",
  )
  await box.run(["run", "hello"], { env })
  expect(run.ran()).toBe(true)
}, 90_000)

test("`rufa trust` says it before it asks", async () => {
  const run = await setup()
  await using box = run.box
  let output = ""
  const terminal = new Bun.Terminal({
    ...{ cols: 300, rows: 60 },
    data: (_, bytes) => {
      output += new TextDecoder().decode(bytes)
    },
  })
  const child = Bun.spawn([path.join(import.meta.dir, "../../bin/rufa"), "trust"], {
    cwd: box.project,
    env: box.environment({ TERM: "xterm-256color" }, true),
    terminal,
  })
  for (let left = 200; left > 0 && !output.includes("Yes, until"); left--) await Bun.sleep(100)
  const text = Bun.stripANSI(output)
  expect(text).toContain(sentence)
  expect(text.indexOf(sentence)).toBeLessThan(text.indexOf("Use these settings?"))
  child.kill()
  await child.exited
  terminal.close()
  expect(run.ran()).toBe(false)
}, 60_000)

test("a project without an add-on does not speak of one", async () => {
  await using box = await sandbox()
  await put(path.join(box.project, "rufa-coder.json"), { formatter: true })
  const { output } = await box.run(["trust", "--yes"])
  expect(output).toContain("formatters: true")
  expect(output).not.toMatch(/add-on|your keys/i)
}, 60_000)
