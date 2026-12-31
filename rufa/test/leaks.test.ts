import { expect, test } from "bun:test"
import { scan } from "../leaks"

const machine = { folders: ["/Users/lena_9"], names: ["lena", "lena_9", "Office-Mac"] }
const kinds = (text: string) => scan(Buffer.from(text), machine).map((leak) => leak.kind)

test("finds this machine's folder, names and other people's folders", () => {
  expect(kinds("x/Users/lena_9/Downloads/a.ts")).toContain("a folder of this machine")
  expect(kinds("built by lena on office-mac.")).toEqual([
    "the name of this user or computer",
    "the name of this user or computer",
  ])
  expect(kinds("/Users/maria/code/open-source/")).toEqual(["a home folder"])
  expect(kinds("/home/maria/project/")).toEqual(["a home folder"])
  expect(kinds("C:\\Users\\silvi\\Desktop\\")).toEqual(["a home folder"])
})

test("lets words, examples, build machines and one named library through", () => {
  expect(kinds("Magdalena calendar /Users/me/code/ /home/user/monorepo/ /Users/runner/.cargo/ /home/runner/x/")).toEqual([])
  expect(kinds("C:\\Users\\silvi\\.cargo\\registry\\src")).toEqual([])
})

test("finds keys", () => {
  for (const key of [`rk_${"a1".repeat(16)}`, `ghp_${"a".repeat(36)}`, `AKIA${"A".repeat(16)}`, `sk-${"a1".repeat(24)}`])
    expect(kinds(` ${key} `).length).toBeGreaterThan(0)
})
