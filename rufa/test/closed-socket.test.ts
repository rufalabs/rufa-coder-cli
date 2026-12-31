import { expect, test } from "bun:test"
import { createServer, type Socket } from "node:net"
import { sandbox, variants } from "./cli"

/** Closes the connection of the first `closed` chat requests without a single byte of an answer. */
function server(closed: number) {
  let requests = 0
  const answer = (socket: Socket, type: string, body: string) =>
    socket.end(
      `HTTP/1.1 200 OK\r\ncontent-type: ${type}\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`,
    )
  const listener = createServer((socket) => {
    let text = ""
    socket.on("error", () => {})
    socket.on("data", (bytes) => {
      text += bytes.toString("latin1")
      const start = text.indexOf("\r\n\r\n")
      if (start < 0) return
      if (text.startsWith("GET"))
        return answer(socket, "application/json", '{"object":"list","data":[{"id":"rufa-dev","object":"model"}]}')
      const length = Number(text.match(/content-length: (\d+)/i)?.[1] ?? 0)
      if (text.length < start + 4 + length) return
      if (text.includes('"tools":[{') && ++requests <= closed) return socket.destroy()
      const part = (delta: object, finish: string | null) =>
        `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "rufa-dev", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      answer(
        socket,
        "text/event-stream",
        part({ content: "WHOLE ANSWER" }, null) + part({}, "stop") + "data: [DONE]\n\n",
      )
    })
  })
  return new Promise<{ url: string; requests: () => number; close: () => void }>((done) =>
    listener.listen(0, "127.0.0.1", () =>
      done({
        url: `http://127.0.0.1:${(listener.address() as { port: number }).port}/v1`,
        requests: () => requests,
        close: () => listener.close(),
      }),
    ),
  )
}

for (const { name, source } of variants)
  test.concurrent(
    `${name}: a socket that closes before the answer is tried again`,
    async () => {
      await using box = await sandbox()
      const model = await server(1)
      try {
        const result = await box.run(["run", "--standalone", "hello"], {
          source,
          env: { RUFA_API_BASE_URL: model.url },
        })
        expect(result.output).toContain("WHOLE ANSWER")
        expect(result.output).toContain("retrying (attempt 2): Connection lost")
        expect(model.requests()).toBe(2)
      } finally {
        model.close()
      }
    },
    60_000,
  )
