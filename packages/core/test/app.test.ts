import { expect, test } from "bun:test"
import { App } from "@rufa-coder/core/app"

test("formats app metadata as a user agent", () => {
  expect(App.useragent(App.make({ name: "sdk", version: "1.2.3", channel: "beta" }))).toBe("rufa-coder/1.2.3")
})
