import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { sandbox, variants } from "./cli"

/**
 * What the server does with each request in turn; the last one repeats. `headers`: accepts and never answers. `body`:
 * answers with headers only. `text`: some text, then silence. `cut`: some text, then the connection breaks. `call`: a
 * whole tool call, then silence. `run`: a finished tool call. `think`: five seconds of thinking. `beat`: five seconds of comments. `ok`: an answer.
 */
type Step = "headers" | "body" | "text" | "cut" | "call" | "run" | "think" | "beat" | "ok"

function server(plan: readonly Step[]) {
  const seen: Step[] = []
  let left = 0
  const encoder = new TextEncoder()
  const data = (delta: object, finish: string | null = null) =>
    encoder.encode(
      `data: ${JSON.stringify({
        id: "c",
        object: "chat.completion.chunk",
        created: 1,
        model: "rufa-dev",
        choices: [{ index: 0, delta, finish_reason: finish }],
      })}\n\n`,
    )
  const listener = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(request) {
      if (new URL(request.url).pathname.endsWith("/models"))
        return Response.json({ object: "list", data: [{ id: "rufa-dev", object: "model" }] })
      const body: any = await request.json()
      const small = !body.tools?.length
      const step = small ? "ok" : plan[Math.min(seen.length, plan.length - 1)]
      if (!small) seen.push(step)
      request.signal.addEventListener("abort", () => left++)
      if (step === "headers") return new Promise<Response>(() => {})
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const send = (bytes: Uint8Array) => {
            if (!request.signal.aborted) controller.enqueue(bytes)
          }
          if (step === "body") return send(encoder.encode(": waiting\n\n"))
          if (step === "text" || step === "cut" || step === "call") send(data({ role: "assistant", content: "HALF " }))
          if (step === "call" || step === "run")
            send(
              data({
                tool_calls: [
                  {
                    index: 0,
                    id: `call_${seen.length}`,
                    type: "function",
                    function: { name: "shell", arguments: JSON.stringify({ command: "echo once >> count.txt" }) },
                  },
                ],
              }),
            )
          if (step === "cut") {
            await Bun.sleep(200)
            return controller.error(new Error("cut"))
          }
          if (step === "text" || step === "call") return
          if (step === "run") {
            send(data({}, "tool_calls"))
            send(encoder.encode("data: [DONE]\n\n"))
            return controller.close()
          }
          for (let index = 0; (step === "think" || step === "beat") && index < 10; index++) {
            send(step === "think" ? data({ reasoning_content: "hm " }) : encoder.encode(": working\n\n"))
            await Bun.sleep(500)
          }
          send(data({ role: "assistant", content: "WHOLE ANSWER" }))
          send(data({}, "stop"))
          send(encoder.encode("data: [DONE]\n\n"))
          if (!request.signal.aborted) controller.close()
        },
      })
      return new Response(stream, { headers: { "content-type": "text/event-stream" } })
    },
    error: () => new Response("cut", { status: 500 }),
  })
  return {
    url: `http://127.0.0.1:${listener.port}/v1`,
    seen,
    left: () => left,
    [Symbol.asyncDispose]: () => listener.stop(true),
  }
}

for (const { name, source } of variants)
  describe(name, () => {
    const run = async (plan: readonly Step[], limit = 2_000) => {
      await using box = await sandbox()
      await using model = server(plan)
      await Bun.write(
        path.join(box.home, ".config/rufa-coder/rufa-coder.json"),
        JSON.stringify({ providers: { rufa: { settings: { headerTimeout: limit, chunkTimeout: limit } } } }),
      )
      const result = await box.run(["run", "--standalone", "--auto", "hello"], {
        source,
        env: { RUFA_API_BASE_URL: model.url },
      })
      const ran = await readFile(path.join(box.project, "count.txt"), "utf8").catch(() => "")
      return { ...result, seen: model.seen, left: model.left(), ran: ran.split("\n").filter(Boolean).length }
    }

    test.concurrent(
      "a silent or broken connection is reported and tried again",
      async () => {
        const [headers, body, text, cut] = await Promise.all([
          run(["headers", "ok"]),
          run(["body", "ok"]),
          run(["text", "ok"]),
          run(["cut", "ok"]),
        ])
        for (const result of [headers, body, text]) {
          expect(result.output).toContain("Connection lost: the server sent nothing for 2 seconds.")
          expect(result.output).toContain("retrying (attempt 2)")
          expect(result.output).toContain("WHOLE ANSWER")
          // The half answer is not printed as if it belonged to the whole one.
          expect(result.stdout).not.toContain("HALF")
          expect(result.code).toBe(0)
          expect(result.seen).toHaveLength(2)
        }
        expect(cut.output).toContain("retrying (attempt 2): Connection lost")
        expect(cut.output).toContain("WHOLE ANSWER")
      },
      60_000,
    )

    test.concurrent(
      "long thinking and signs of life are not cut off",
      async () => {
        const results = await Promise.all([run(["think"]), run(["beat"])])
        for (const result of results) {
          expect(result.output).toContain("WHOLE ANSWER")
          expect(result.output).not.toContain("Connection lost")
          expect(result.seen).toHaveLength(1)
        }
      },
      60_000,
    )

    test.concurrent(
      "a command that already ran does not run again, and one from half an answer never runs",
      async () => {
        const [ran, half] = await Promise.all([run(["run", "text", "headers", "ok"]), run(["call", "ok"])])
        for (const result of [ran, half]) expect(result.output).toContain("WHOLE ANSWER")
        expect(ran.seen).toEqual(["run", "text", "headers", "ok"])
        expect(ran.ran).toBe(1)
        expect(half.ran).toBe(0)
      },
      60_000,
    )

    test.concurrent(
      "a server that stays silent ends in a clear error",
      async () => {
        const result = await run(["headers"], 1_000)
        expect(result.seen).toHaveLength(4)
        expect(result.output).toContain("Connection lost: the server sent nothing for 1 second.")
        expect(result.output).toContain("Send a message to go on when the connection works again.")
        expect(result.code).not.toBe(0)
      },
      60_000,
    )
  })
