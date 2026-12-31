import { describe, expect, test } from "bun:test"
import path from "path"
import { Global } from "@rufa-coder/util/global"
import { Logging } from "@rufa-coder/util/observability/logging"

describe("Logging", () => {
  test("uses a local-specific log file for local installs", () => {
    expect(Logging.file(true, "local")).toBe(path.join(Global.Path.log, "rufa-coder-local.log"))
  })

  test("keeps non-local installs on the default log file", () => {
    expect(Logging.file(false, "next")).toBe(path.join(Global.Path.log, "rufa-coder.log"))
  })
})
