import { expect, test } from "bun:test"
import { arena } from "./arena"
import { sandbox } from "./cli"
import { mock } from "./mock"

const route = "/api/experimental/usage/account"

test("the usage comes from the account, then from every answer", async () => {
  await using box = await sandbox()
  const reset = new Date(Date.now() + 3_600_000).toISOString()
  await using site = await arena({
    usageHeaders: {
      "X-Rufa-Usage-5h-Percent": "35",
      "X-Rufa-Usage-5h-Reset": reset,
      "X-Rufa-Usage-Weekly-Percent": "13",
    },
  })
  site.keys.add("rufa-test-key")
  await using cli = await box.serve({ RUFA_CODER_SITE_URL: site.url, RUFA_API_KEY: "rufa-test-key" })
  const asked = () => site.calls.filter((call) => call.path === "/v1/usage")
  expect((await cli.api("GET", route)).data).toMatchObject({ fiveHour: { percent: 34 }, weekly: { percent: 12 } })

  const id = (await cli.api("POST", "/api/session", {})).data.id
  await cli.api("POST", `/api/session/${id}/prompt`, { text: "hello" })
  await cli.api("POST", `/api/experimental/session/${id}/wait`)
  expect((await cli.api("GET", route)).data).toEqual({
    fiveHour: { percent: 35, resetsAt: Date.parse(reset) },
    weekly: { percent: 13 },
  })
  // At most once a minute for the line, and once for the account's context window.
  for (let i = 0; i < 3; i++) await cli.api("GET", route)
  expect(asked().map((call) => call.authorization)).toEqual(["Bearer rufa-test-key", "Bearer rufa-test-key"])
}, 60_000)

test("with a server of one's own the account is not asked and nothing is shown", async () => {
  await using box = await sandbox()
  await using site = await arena()
  await using own = mock()
  await using cli = await box.serve({
    RUFA_CODER_SITE_URL: site.url,
    RUFA_API_KEY: "own-server-key",
    RUFA_API_BASE_URL: own.url,
  })
  expect((await cli.api("GET", route)).data).toBeNull()
  expect(site.calls).toEqual([])
  expect(own.seen.filter((item) => item.path.includes("usage"))).toEqual([])
}, 60_000)
