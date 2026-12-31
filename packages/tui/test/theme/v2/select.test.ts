import { expect, test } from "bun:test"
import { selectTheme, selectThemeMode, supportsThemeMode, themeModes } from "@rufa-coder/theme/tui"
import { getRufaCoderClassicTheme } from "../../../src/theme"

test("selects complete light and dark themes independently", () => {
  const light = selectTheme(getRufaCoderClassicTheme(), "light")
  const dark = selectTheme(getRufaCoderClassicTheme(), "dark")
  expect(selectTheme(getRufaCoderClassicTheme())).toEqual(light)
  expect(light.hue).toEqual(getRufaCoderClassicTheme().light.hue)
  expect(dark.text).toEqual(getRufaCoderClassicTheme().base.text)
  expect(dark.hue).toEqual(getRufaCoderClassicTheme().dark.hue)
  expect(selectThemeMode(getRufaCoderClassicTheme(), "dark")).toEqual({ theme: dark, mode: "dark" })
})

test("selects the available mode when the requested mode is missing", () => {
  const lightOnly = { base: getRufaCoderClassicTheme().base, light: getRufaCoderClassicTheme().light } as const
  const darkOnly = { base: getRufaCoderClassicTheme().base, dark: getRufaCoderClassicTheme().dark } as const

  expect(themeModes(lightOnly)).toEqual(["light"])
  expect(themeModes(darkOnly)).toEqual(["dark"])
  expect(supportsThemeMode(lightOnly, "light")).toBeTrue()
  expect(supportsThemeMode(lightOnly, "dark")).toBeFalse()
  expect(selectThemeMode(lightOnly, "dark")).toEqual({
    theme: selectTheme(getRufaCoderClassicTheme(), "light"),
    mode: "light",
  })
  expect(selectThemeMode(darkOnly, "light")).toEqual({
    theme: selectTheme(getRufaCoderClassicTheme(), "dark"),
    mode: "dark",
  })
})
