import { expect, test } from "bun:test"
import { currentUsage, resetTime, usageLine, usageNotices } from "../../src/util/account-usage"
import { Locale } from "../../src/util/locale"

const now = new Date(2026, 11, 31, 10, 0).getTime()
const hour = 60 * 60_000
const reset = now + 2 * hour
const usage = { fiveHour: { percent: 42, resetsAt: reset }, weekly: { percent: 12 } }

test("the line names both limits, and the reset times when there is room", () => {
  expect(usageLine(usage, now, 80)).toBe(`5 h: 42 %, resets ${Locale.time(reset)} · week: 12 %`)
  expect(usageLine(usage, now, 24)).toBe("5 h: 42 % · week: 12 %")
  expect(usageLine(usage, now, 10)).toBe("")
  expect(usageLine({ weekly: { percent: 0 } }, now, 80)).toBe("week: 0 %")
  expect(usageLine(undefined, now, 80)).toBe("")
  expect(usageLine({}, now, 80)).toBe("")
})

test("a number from before the reset does not count any more", () => {
  expect(currentUsage(usage, reset - 1)).toHaveLength(2)
  expect(currentUsage(usage, reset).map((window) => window.id)).toEqual(["weekly"])
})

test("a reset on another day names the day", () => {
  expect(resetTime(now + 26 * hour, now)).toBe(`Fri ${Locale.time(now + 26 * hour)}`)
  expect(resetTime(now + 10 * 24 * hour, now)).toBe("Jan 10")
})

test("one notice at 75 % and one at 90 %, for each limit and each period", () => {
  let noticed = {}
  const say = (percent: number, resetsAt: number | undefined = reset, at = now) => {
    const result = usageNotices({ fiveHour: { percent, resetsAt }, weekly: { percent: 10 } }, noticed, at)
    noticed = result.noticed
    return result.messages
  }
  expect(say(74)).toEqual([])
  expect(say(76)).toEqual([`You have used 76 % of your 5-hour limit. It starts over at ${Locale.time(reset)}.`])
  expect(say(80)).toEqual([])
  // The time of the reset differs a little between two answers.
  expect(say(85, reset + 30_000)).toEqual([])
  expect(say(91)).toHaveLength(1)
  expect(say(100)).toEqual([])
  // After the reset it starts again, and a jump over both marks says it once.
  expect(say(5, reset + 5 * hour, reset + 1)).toEqual([])
  expect(say(93, reset + 5 * hour, reset + 1)).toHaveLength(1)
  expect(say(78, reset + 10 * hour, reset + 5 * hour + 1)).toHaveLength(1)
  expect(
    usageNotices({ fiveHour: { percent: 100, resetsAt: reset }, weekly: { percent: 75 } }, {}, now).messages,
  ).toEqual([
    `Your 5-hour limit is used up. It starts over at ${Locale.time(reset)}.`,
    "You have used 75 % of your weekly limit.",
  ])
})
