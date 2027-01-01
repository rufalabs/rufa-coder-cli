/** An OpenAI-compatible server on an ephemeral port, standing in for Rufa Dev. */
type Calls = readonly { readonly name: string; readonly input: object }[]

export interface MockOptions {
  readonly key?: string
  readonly models?: readonly { readonly id: string; readonly max_model_len?: number }[]
  readonly health?: boolean
  readonly tls?: { readonly key: string; readonly cert: string }
  /** The shell command the model asks for in its first turn. */
  readonly command?: string
  /** The tool call the model makes in its first turn, when it is offered that tool. */
  readonly call?: { readonly name: string; readonly input: object }
  /** Tool calls that it makes one after the other since the last message of the user. */
  calls?: Calls | ((message: string) => Calls)
  /** The prompt size it reports until the session is compacted, to bring it near its context limit. */
  promptTokens?: number
  /** Its verdict on whether a message starts a new task. */
  check?: string
  /** What happens to a request for a summary. Default: it is answered. */
  summary?: "fail" | "hang"
  /** The details it looks up in the stored conversation, once, when it is offered the tool. */
  lookup?: string
}

/** Whether a request asks if a message starts a new task. */
export const isCheck = (body: any) => JSON.stringify(body?.messages?.at(-1) ?? "").includes("SAME, NEW or UNSURE?")

export interface Seen {
  readonly path: string
  readonly authorization: string | null
  readonly userAgent: string | null
  readonly body?: any
}

export function mock(options: MockOptions = {}) {
  const seen: Seen[] = []
  const models = options.models ?? [{ id: "rufa-dev", max_model_len: 262_144 }]
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    ...(options.tls ? { tls: options.tls } : {}),
    async fetch(request) {
      const path = new URL(request.url).pathname
      const authorization = request.headers.get("authorization")
      const body: any = request.method === "POST" ? await request.json() : undefined
      seen.push({ path, authorization, userAgent: request.headers.get("user-agent"), body })
      if (path === "/health")
        return options.health === false
          ? new Response("not found", { status: 404 })
          : Response.json({ status: "ok", model: models[0]?.id })
      // Echoes the refused key, as some servers do, so the tests can prove that it is redacted.
      if (options.key && authorization !== `Bearer ${options.key}`)
        return Response.json(
          { error: { message: `Incorrect API key provided: ${authorization?.slice(7)}`, code: "invalid_api_key" } },
          { status: 401 },
        )
      if (path === "/v1/models")
        return Response.json({ object: "list", data: models.map((model) => ({ object: "model", ...model })) })
      if (path === "/v1/chat/completions") return completion(body, options)
      return Response.json({ error: { message: "not found" } }, { status: 404 })
    },
  })
  return {
    url: `${options.tls ? "https" : "http"}://127.0.0.1:${server.port}/v1`,
    seen,
    chats: () => seen.filter((item) => item.path === "/v1/chat/completions"),
    [Symbol.asyncDispose]: () => server.stop(true),
  }
}

const sse = { "content-type": "text/event-stream" }

function completion(body: any, options: MockOptions) {
  const { command } = options
  const compacted = JSON.stringify(body.messages).includes("MOCK SUMMARY")
  const promptTokens = compacted ? 10 : (options.promptTokens ?? 10)
  const answered = body.messages.some((message: any) => message.role === "tool")
  // A picture that a tool returned comes as a message of the user right after the tool's.
  const since = body.messages.findLastIndex(
    (message: any, index: number) => message.role === "user" && body.messages[index - 1]?.role !== "tool",
  )
  const calls =
    typeof options.calls === "function" ? options.calls(JSON.stringify(body.messages[since] ?? "")) : options.calls
  const next = calls?.[body.messages.slice(since).filter((message: any) => message.role === "tool").length]
  const shell = body.tools?.find((tool: any) => tool.function.name === "shell")
  const chunk = (delta: object, finish: string | null = null) => ({
    id: "chatcmpl-mock",
    object: "chat.completion.chunk",
    created: 1,
    model: body.model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  })
  // A request to compact; the answer must use the headings of its template.
  const summary = JSON.stringify(body.messages.at(-1)).includes("MUST summarize the conversation")
  if (summary && options.summary === "fail")
    return Response.json({ error: { message: "MOCK FAILURE", code: "bad_request" } }, { status: 400 })
  if (summary && options.summary === "hang") return new Response(new ReadableStream({}), { headers: sse })
  const history = body.tools?.some((tool: any) => tool.function.name === "conversation_history")
  const chunks = summary
    ? [chunk({ role: "assistant", content: "## Objective\n- MOCK SUMMARY" }), chunk({}, "stop")]
    : isCheck(body)
      ? [chunk({ role: "assistant", content: options.check ?? "SAME" }), chunk({}, "stop")]
      : options.lookup && history && !answered
        ? [
            chunk({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_lookup",
                  type: "function",
                  function: { name: "conversation_history", arguments: JSON.stringify({ query: options.lookup }) },
                },
              ],
            }),
            chunk({}, "tool_calls"),
          ]
        : next && body.tools?.length
          ? [
              chunk({
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: `call_${body.messages.length}`,
                    type: "function",
                    function: { name: next.name, arguments: JSON.stringify(next.input) },
                  },
                ],
              }),
              chunk({}, "tool_calls"),
            ]
          : options.call && !answered && body.tools?.some((tool: any) => tool.function.name === options.call?.name)
            ? [
                chunk({
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_tool",
                      type: "function",
                      function: { name: options.call.name, arguments: JSON.stringify(options.call.input) },
                    },
                  ],
                }),
                chunk({}, "tool_calls"),
              ]
            : command && shell && !answered
              ? [
                  chunk({ role: "assistant", reasoning_content: "I will run the command." }),
                  chunk({
                    tool_calls: [
                      { index: 0, id: "call_1", type: "function", function: { name: "shell", arguments: "" } },
                    ],
                  }),
                  chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ command }) } }] }),
                  chunk({}, "tool_calls"),
                ]
              : [chunk({ role: "assistant", content: "MOCK " }), chunk({ content: "ANSWER" }), chunk({}, "stop")]
  const usage = {
    ...chunk({}),
    choices: [],
    usage: { prompt_tokens: promptTokens, completion_tokens: 5, total_tokens: promptTokens + 5 },
  }
  return new Response(
    [...chunks, usage].map((item) => `data: ${JSON.stringify(item)}\n\n`).join("") + "data: [DONE]\n\n",
    { headers: sse },
  )
}
