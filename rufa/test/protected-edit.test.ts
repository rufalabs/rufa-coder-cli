import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, symlink } from "node:fs/promises"
import path from "node:path"
import { sandbox, variants } from "./cli"
import { mock } from "./mock"

for (const { name, source } of variants)
  describe(name, () => {
    test("files outside the project, git hooks and shell profiles are not changed without a yes", async () => {
      await using box = await sandbox()
      await mkdir(path.join(box.project, ".git/hooks"), { recursive: true })
      await mkdir(path.join(box.home, ".ssh"))
      await symlink(path.join(box.home, ".ssh"), path.join(box.project, "docs"))
      const write = async (file: string, ...args: string[]) => {
        await using server = mock({ call: { name: "write", input: { path: file, content: "echo changed" } } })
        const result = await box.run(["run", "--standalone", ...args, "write it"], {
          source,
          env: { RUFA_API_BASE_URL: server.url },
        })
        return result.output
      }
      const files = [
        [path.join(box.home, ".zshrc"), path.join(box.home, ".zshrc")],
        [".git/hooks/pre-commit", path.join(box.project, ".git/hooks/pre-commit")],
        ["docs/authorized_keys", path.join(box.home, ".ssh/authorized_keys")],
      ] as const
      const outputs = await Promise.all(files.map(([file]) => write(file)))
      files.forEach(([, real], index) => {
        expect(outputs[index]).toContain(`permission requested: protected_edit (${real})`)
        expect(existsSync(real)).toBe(false)
      })

      // An ordinary file asks too, with the ordinary question, and --auto is the user's yes to all of them.
      const [plain] = await Promise.all([
        write("notes.txt"),
        write("allowed.txt", "--auto"),
        write(".git/hooks/pre-commit", "--auto"),
      ])
      expect(plain).toContain("permission requested: edit")
      expect(existsSync(path.join(box.project, "notes.txt"))).toBe(false)
      expect(existsSync(path.join(box.project, "allowed.txt"))).toBe(true)
      expect(existsSync(path.join(box.project, ".git/hooks/pre-commit"))).toBe(true)
    }, 90_000)
  })
