import { expect } from "bun:test"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { sandbox } from "./cli"
import { mock, type MockOptions } from "./mock"

type Calls = MockOptions["calls"]

/** The model reads a file before it writes it anew: Rufa Coder writes over nothing that this session has not read. */
const reading = (calls: Calls): Calls =>
  typeof calls === "function"
    ? (message) => reading(calls(message)) as ReturnType<typeof calls>
    : calls?.flatMap((call) =>
        call.name === "write"
          ? [{ name: "read", input: { path: (call.input as { path: string }).path } }, call]
          : [call],
      )

/** A picture of one point: binary content that the model can look at, and so may replace. */
export const picture = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
)

/** One message to a session whose model makes the given calls, with everything allowed. */
export async function session(calls: (box: { project: string; home: string }) => Calls, git: boolean) {
  const box = await sandbox()
  if (git) {
    await writeFile(path.join(box.project, ".gitignore"), ".env\n")
    for (const args of [
      ["init", "-q"],
      ["add", ".gitignore"],
    ])
      await Bun.spawn(["git", ...args], { cwd: box.project, env: box.environment({}, true) }).exited
  }
  const options: MockOptions = { calls: reading(calls(box)) }
  const server = mock(options)
  const cli = await box.serve({
    RUFA_API_BASE_URL: server.url,
    RUFA_CODER_CONFIG_CONTENT: JSON.stringify({ permissions: [{ action: "*", resource: "*", effect: "allow" }] }),
  })
  const open = async () => {
    const id = (await cli.api("POST", "/api/session", {})).data.id as string
    const base = `/api/session/${id}`
    return {
      id,
      api: cli.api,
      base,
      async run(text: string, next = options.calls) {
        options.calls = next === options.calls ? next : reading(next)
        const message = await cli.api("POST", `${base}/prompt`, { text })
        const done = cli.api("POST", `/api/experimental/session/${id}/wait`).then(() => true)
        while (!(await Promise.race([done, Bun.sleep(300)]))) {
          const asked = (await cli.api("GET", `${base}/permission`)).data
          // A file outside the project asks on its own, whatever the rules allow.
          for (const item of asked) {
            expect(item.action).toBe("protected_edit")
            await cli.api("POST", `${base}/permission/${item.id}/reply`, { decision: "once" })
          }
        }
        return message.data.id as string
      },
      undo: (messageID: string) => cli.api("POST", `${base}/revert/stage`, { messageID }),
      redo: () => cli.api("DELETE", `${base}/revert`),
    }
  }
  return {
    ...box,
    ...(await open()),
    another: open,
    chats: server.chats,
    command: box.run,
    async [Symbol.asyncDispose]() {
      await cli[Symbol.asyncDispose]()
      await server[Symbol.asyncDispose]()
      await box[Symbol.asyncDispose]()
    },
  }
}
