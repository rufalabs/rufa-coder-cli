/** No key answers a question before this long without one: it was meant for what was on the screen before. */
export const ANSWER_QUIET = 300
/** Enters closer together than this come from a key that is held down. */
export const ANSWER_REPEAT = 150

/**
 * Decides which keys count as an answer to a question that appears by itself, one guard for each question shown.
 * Terminals do not report that Enter is held down or released, so an Enter counts only when no other follows at once.
 */
export function createAnswerGuard(now: () => number = () => performance.now()) {
  let last = now()
  let ready = false
  let entered = -Infinity
  let pending: ReturnType<typeof setTimeout> | undefined

  const cancel = () => {
    clearTimeout(pending)
    pending = undefined
  }
  const early = () => {
    const time = now()
    if (!ready && time - last < ANSWER_QUIET) {
      last = time
      return true
    }
    ready = true
    return false
  }

  return {
    move(run: () => void) {
      cancel()
      if (!early()) run()
    },
    enter(run: () => void, repeated = false) {
      const time = now()
      const held = repeated || time - entered < ANSWER_REPEAT
      entered = time
      cancel()
      if (early() || held) return
      pending = setTimeout(run, ANSWER_REPEAT)
    },
    /** For the next question in the same place. */
    reset() {
      cancel()
      ready = false
      last = now()
    },
    /** Another answer came first, or the question is gone. */
    cancel,
  }
}
