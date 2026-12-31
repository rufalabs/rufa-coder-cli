import { Keychain } from "@rufa-coder/util/keychain"
import { afterAll, expect, test } from "bun:test"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

const directory = await mkdtemp(path.join(tmpdir(), "rufa-keychain-"))
afterAll(() => rm(directory, { recursive: true, force: true }))
const secret = "rufa_sk_0123456789abcdef"

// Stands in for `security` and `secret-tool`. It never touches the real keychain, and records the arguments it got.
async function tool(name: string, body: string) {
  const file = path.join(directory, name)
  await writeFile(file, `#!/bin/sh\nstore="${file}.store"\necho "$@" >> "${file}.args"\n${body}\n`)
  await chmod(file, 0o755)
  return { file, args: () => readFile(`${file}.args`, "utf8") }
}

const fakes = {
  darwin: `case $1 in
  -i) read -r line; hex=\${line##*-X }; printf %s "$hex" | /usr/bin/xxd -r -p > "$store" ;;
  find-generic-password) [ -f "$store" ] || exit 44; cat "$store"; echo ;;
  delete-generic-password) rm -f "$store" ;;
esac`,
  linux: `case $1 in
  store) cat > "$store" ;;
  lookup) [ -f "$store" ] || exit 1; cat "$store" ;;
  clear) rm -f "$store" ;;
esac`,
}

for (const platform of ["darwin", "linux"] as const)
  test(`${platform}: stores, reads and removes, and never passes the secret as an argument`, async () => {
    const fake = await tool(`good-${platform}`, fakes[platform])
    const keychain = Keychain.make({ platform, environment: {}, command: fake.file })
    expect(await keychain.read("cred_1")).toBeUndefined()
    expect(await keychain.write("cred_1", secret)).toBe(true)
    expect(await keychain.read("cred_1")).toBe(secret)
    await keychain.remove("cred_1")
    expect(await keychain.read("cred_1")).toBeUndefined()
    const args = await fake.args()
    expect(args).toContain("cred_1")
    expect(args).not.toContain(secret)
    expect(args).not.toContain(Buffer.from(secret).toString("hex"))
  })

test("reports a store that did not keep the secret, fails, hangs or does not exist", async () => {
  const make = (command: string) => Keychain.make({ platform: "linux", environment: {}, command, timeout: 300 })
  const forgets = await tool("forgets", "exit 0")
  const fails = await tool("fails", "exit 1")
  const hangs = await tool("hangs", "exec sleep 20")
  const started = performance.now()
  expect(await make(forgets.file).write("cred_1", secret)).toBe(false)
  expect(await make(fails.file).write("cred_1", secret)).toBe(false)
  expect(await make(hangs.file).write("cred_1", secret)).toBe(false)
  expect(await make(path.join(directory, "missing")).write("cred_1", secret)).toBe(false)
  expect(performance.now() - started).toBeLessThan(5_000)
})

test("refuses names and secrets that could be read as another command", async () => {
  const fake = await tool("strict", fakes.darwin)
  const keychain = Keychain.make({ platform: "darwin", environment: {}, command: fake.file })
  for (const account of ["-w", "a b", "a\nb", "", 'x"']) expect(await keychain.write(account, secret)).toBe(false)
  for (const value of ["", "two\nlines", "a b", "x".repeat(2_000)])
    expect(await keychain.write("cred_1", value)).toBe(false)
  expect(await fake.args().catch(() => "")).toBe("")
})

test("is off when the user says so, without a keychain, and on systems without a tool", async () => {
  const off = (platform: string, environment: Record<string, string>) => Keychain.make({ platform, environment })
  expect(off("darwin", { HOME: directory })).toBe(Keychain.none)
  expect(off("linux", {})).toBe(Keychain.none)
  expect(off("win32", {})).toBe(Keychain.none)
  expect(
    Keychain.make({ platform: "linux", environment: { RUFA_CODER_DISABLE_KEYCHAIN: "1" }, command: "/bin/false" }),
  ).toBe(Keychain.none)
})
