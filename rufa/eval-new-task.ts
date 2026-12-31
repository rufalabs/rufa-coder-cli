#!/usr/bin/env bun
/**
 * Asks a real model whether each labelled message starts a new task, with the request Rufa Coder sends.
 *
 *   RUFA_API_BASE_URL=… RUFA_API_KEY=… RUFA_MODEL=rufa-dev bun run rufa/eval-new-task.ts
 *
 * A false alarm (a follow-up called NEW) is the expensive mistake, so any one of them fails the run. Missed new tasks
 * only cost a suggestion; more than a quarter of them fails it too.
 */
import { SessionNewTask } from "../packages/core/src/session/new-task"
import { cases, sessions } from "./new-task-cases"

const base = (process.env.RUFA_API_BASE_URL ?? "https://rufalabs.ai/v1").replace(/\/$/, "")
const model = process.env.RUFA_MODEL ?? "rufa-dev"
const effort = process.env.EVAL_EFFORT ?? "low"

async function ask(item: (typeof cases)[number]) {
  const session = sessions[item.session]
  const started = Date.now()
  const response = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(process.env.RUFA_API_KEY ? { authorization: `Bearer ${process.env.RUFA_API_KEY}` } : {}),
    },
    body: JSON.stringify({
      model,
      max_tokens: SessionNewTask.CHECK_OUTPUT,
      ...(effort ? { reasoning_effort: effort } : {}),
      messages: [
        { role: "system", content: SessionNewTask.SYSTEM },
        { role: "user", content: SessionNewTask.checkPrompt({ ...session, message: item.message }) },
      ],
    }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`${response.status} ${(await response.text()).slice(0, 200)}`)
  const body: any = await response.json()
  const answer: string = body.choices[0].message.content ?? ""
  return {
    ...item,
    answer: answer.trim().slice(0, 40),
    asks: !SessionNewTask.tooShort(item.message) && SessionNewTask.saysNew(answer),
    prompt: body.usage?.prompt_tokens as number | undefined,
    ms: Date.now() - started,
  }
}

const queue = [...cases]
const results: Array<Awaited<ReturnType<typeof ask>> | { error: string }> = []
await Promise.all(
  Array.from({ length: Number(process.env.EVAL_CONCURRENCY ?? 4) }, async () => {
    for (let item = queue.shift(); item; item = queue.shift())
      results.push(await ask(item).catch((error) => ({ error: `${item.language}: ${error}` })))
  }),
)

const errors = results.filter((item) => "error" in item)
const answered = results.flatMap((item) => ("error" in item ? [] : [item]))
const wrong = answered.filter((item) => item.asks !== item.isNew)
for (const language of new Set(cases.map((item) => item.language))) {
  const own = answered.filter((item) => item.language === language)
  const fresh = own.filter((item) => item.isNew)
  const same = own.filter((item) => !item.isNew)
  console.log(
    `${language}  new tasks found ${fresh.filter((item) => item.asks).length}/${fresh.length}  false alarms ${same.filter((item) => item.asks).length}/${same.length}`,
  )
}
for (const item of wrong)
  console.log(`${item.isNew ? "missed" : "FALSE ALARM"} [${item.language}] ${item.message} → ${item.answer}`)
for (const item of errors) console.log(item.error)
console.log(
  `largest prompt ${Math.max(...answered.map((item) => item.prompt ?? 0))} tokens, slowest ${Math.max(...answered.map((item) => item.ms))} ms, ${errors.length} errors`,
)
const alarms = wrong.filter((item) => !item.isNew).length
const missed = wrong.length - alarms
const total = answered.filter((item) => item.isNew).length
process.exit(errors.length || alarms || missed > total / 4 ? 1 : 0)
