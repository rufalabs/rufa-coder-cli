export * as CompactionTask from "./compaction-task.js"

/** 180_432 → "180K". */
export const formatTokens = (tokens: number) => `${Math.max(1, Math.round(tokens / 1_000))}K`

/**
 * What a compaction between two tasks was for and what it saved, from the metadata of its message or event. Undefined
 * for every other compaction.
 */
export const label = (metadata: Readonly<Record<string, unknown>> | undefined, done: boolean) => {
  const task = metadata?.task
  if (!task || typeof task !== "object" || !("cause" in task)) return
  const what = task.cause === "size" ? "conversation" : "previous task"
  if (!done) return `Compacting the ${what}`
  const before = "before" in task && typeof task.before === "number" ? task.before : undefined
  const after = "after" in task && typeof task.after === "number" ? task.after : undefined
  const sizes = before && after ? ` (${formatTokens(before)} to ${formatTokens(after)} tokens)` : ""
  return `Compacted the ${what}${sizes}`
}
