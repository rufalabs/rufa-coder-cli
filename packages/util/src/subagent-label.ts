export * as SubagentLabel from "./subagent-label.js"

const limit = 60

/** The label of a sub-agent's task: the model's own one, or the start of the task when it gave none. */
export function of(input: { readonly description?: string; readonly prompt?: string }) {
  const own = input.description?.trim()
  if (own) return own
  const line = input.prompt
    ?.split("\n")
    .map((item) => item.trim())
    .find((item) => item !== "")
  if (!line) return undefined
  if (line.length <= limit) return line
  const words = line.slice(0, limit)
  return `${words.slice(0, Math.max(words.lastIndexOf(" "), limit / 2)).trimEnd()}…`
}
