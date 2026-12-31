import { expect, test } from "bun:test"
import { Env } from "../src/env"

test("session environment omits server credentials", () => {
  const previousPassword = process.env.RUFA_CODER_PASSWORD
  const previousLegacyPassword = process.env.RUFA_CODER_SERVER_PASSWORD
  const previousValue = process.env.RUFA_CODER_SESSION_ENV_TEST
  process.env.RUFA_CODER_PASSWORD = "password"
  process.env.RUFA_CODER_SERVER_PASSWORD = "legacy"
  process.env.RUFA_CODER_SESSION_ENV_TEST = "included"

  const environment = Env.session()

  if (previousPassword === undefined) delete process.env.RUFA_CODER_PASSWORD
  else process.env.RUFA_CODER_PASSWORD = previousPassword
  if (previousLegacyPassword === undefined) delete process.env.RUFA_CODER_SERVER_PASSWORD
  else process.env.RUFA_CODER_SERVER_PASSWORD = previousLegacyPassword
  if (previousValue === undefined) delete process.env.RUFA_CODER_SESSION_ENV_TEST
  else process.env.RUFA_CODER_SESSION_ENV_TEST = previousValue

  expect(environment.RUFA_CODER_PASSWORD).toBeUndefined()
  expect(environment.RUFA_CODER_SERVER_PASSWORD).toBeUndefined()
  expect(environment.RUFA_CODER_SESSION_ENV_TEST).toBe("included")
})
