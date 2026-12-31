import { Database as Sqlite } from "bun:sqlite"
import { afterAll, describe, expect } from "bun:test"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect, Layer } from "effect"
import { Bus } from "@rufa-coder/core/bus"
import { Credential } from "@rufa-coder/core/credential"
import { Database } from "@rufa-coder/core/database/database"
import { Integration } from "@rufa-coder/core/integration"
import { LayerNode } from "@rufa-coder/util/effect/layer-node"
import { testEffect } from "./lib/effect"

const directories: string[] = []
afterAll(() => directories.forEach((directory) => rmSync(directory, { recursive: true, force: true })))

// A computer without a keychain: every secret stays in the database file.
const none = { write: async () => false, read: async () => undefined, remove: async () => {} }

function setup() {
  const directory = mkdtempSync(path.join(tmpdir(), "rufa-erase-"))
  directories.push(directory)
  const file = path.join(directory, "rufa-coder.db")
  const layer = LayerNode.compile(LayerNode.group([Credential.node, Bus.node, Database.node]), {
    replacements: [Database.node.replace(Database.configured({ path: file }))],
  }).pipe(Layer.provide(Layer.succeed(Credential.LoginKeychain, none)))
  /** The files of the database, the write-ahead log included, that contain the text. */
  const holding = (text: string) =>
    readdirSync(directory).filter((name) => readFileSync(path.join(directory, name)).includes(text))
  return { file, holding, it: testEffect(layer) }
}

const values = {
  "a Rufa login": {
    integrationID: Integration.ID.make("rufa"),
    make: (secret: string) =>
      Credential.OAuth.make({
        type: "oauth",
        methodID: Integration.MethodID.make("browser"),
        access: secret,
        refresh: "",
        expires: 0,
      }),
  },
  "a pasted Rufa key": {
    integrationID: Integration.ID.make("rufa"),
    make: (secret: string) => Credential.Key.make({ type: "key", key: secret }),
  },
  "another provider's key": {
    integrationID: Integration.ID.make("openai"),
    make: (secret: string) => Credential.Key.make({ type: "key", key: secret }),
  },
}

describe("a removed secret is gone from the database files", () => {
  for (const [name, { integrationID, make }] of Object.entries(values)) {
    const box = setup()
    box.it.live(name, () =>
      Effect.gen(function* () {
        const credentials = yield* Credential.Service
        const kept = yield* credentials.create({ integrationID, value: make("secret-that-stays-0") })
        const created = yield* credentials.create({ integrationID, value: make("secret-to-remove-1") })
        // The search finds a secret that is there.
        expect(box.holding("secret-to-remove-1")).not.toEqual([])

        yield* credentials.update(created.id, { value: make("secret-to-remove-2") })
        expect(box.holding("secret-to-remove-1")).toEqual([])
        expect(box.holding("secret-to-remove-2")).not.toEqual([])

        yield* credentials.remove(created.id)
        expect(box.holding("secret-to-remove-2")).toEqual([])
        expect((yield* credentials.get(kept.id))?.value).toEqual(make("secret-that-stays-0"))
      }),
    )
  }

  const shared = setup()
  shared.it.live("as soon as another program has finished reading the database", () =>
    Effect.gen(function* () {
      const credentials = yield* Credential.Service
      const { integrationID, make } = values["a pasted Rufa key"]
      const created = yield* credentials.create({ integrationID, value: make("secret-in-use") })
      const reader = new Sqlite(shared.file, { readonly: true })
      reader.run("BEGIN")
      reader.query("SELECT count(*) FROM credential").get()

      // The reader does not hold up the removal, and the program's own writes wait for a lock as before.
      const started = performance.now()
      yield* credentials.remove(created.id)
      expect(performance.now() - started).toBeLessThan(2_000)
      expect(yield* credentials.get(created.id)).toBeUndefined()
      const { db } = yield* Database.Service
      expect(yield* db.get<{ timeout: number }>("PRAGMA busy_timeout")).toEqual({ timeout: 5000 })
      expect(shared.holding("secret-in-use")).not.toEqual([])

      reader.run("COMMIT")
      reader.close()
      const deadline = performance.now() + 10_000
      while (shared.holding("secret-in-use").length && performance.now() < deadline) yield* Effect.sleep("100 millis")
      expect(shared.holding("secret-in-use")).toEqual([])
    }),
  )
})
