import { expect, test } from "bun:test"
import { sandbox, variants } from "./cli"

for (const { name, source } of variants)
  test(`two accounts of one computer each run their own service (${name})`, async () => {
    await using one = await sandbox()
    await using two = await sandbox()
    const boxes = [one, two]
    try {
      for (const box of boxes) {
        const start = await box.run(["service", "start"], { source })
        expect(start.output).not.toContain("already in use")
        expect(start.code).toBe(0)
      }
      const urls = await Promise.all(
        boxes.map(async (box) => (await box.run(["service", "status"], { source })).output.match(/http:\S+:\d+/)?.[0]),
      )
      expect(urls[0]).toBeDefined()
      expect(urls[1]).toBeDefined()
      expect(urls[0]).not.toBe(urls[1])

      // The same account comes back to the same address.
      await one.run(["service", "stop"], { source })
      await one.run(["service", "start"], { source })
      expect((await one.run(["service", "status"], { source })).output).toContain(urls[0]!)
    } finally {
      await Promise.all(boxes.map((box) => box.run(["service", "stop"], { source })))
    }
  }, 120_000)
