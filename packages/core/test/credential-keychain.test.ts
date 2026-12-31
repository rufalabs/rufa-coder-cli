import { expect } from "bun:test"
import { eq } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Bus } from "@rufa-coder/core/bus"
import { Credential } from "@rufa-coder/core/credential"
import { CredentialTable } from "@rufa-coder/core/credential/sql"
import { Database } from "@rufa-coder/core/database/database"
import { Integration } from "@rufa-coder/core/integration"
import { LayerNode } from "@rufa-coder/util/effect/layer-node"
import { testEffect } from "./lib/effect"

const rufa = Integration.ID.make("rufa")
const methodID = Integration.MethodID.make("browser")
const login = (access: string) =>
  Credential.OAuth.make({ type: "oauth", methodID, access, refresh: "", expires: 0, metadata: { email: "a@b.c" } })

function setup(works: boolean) {
  const items = new Map<string, string>()
  const state = { reads: 0, locked: false }
  const keychain = {
    write: async (account: string, secret: string) => {
      if (works) items.set(account, secret)
      return works
    },
    read: async (account: string) => {
      state.reads++
      return state.locked ? undefined : items.get(account)
    },
    remove: async (account: string) => void items.delete(account),
  }
  const layer = LayerNode.compile(LayerNode.group([Credential.node, Bus.node, Database.node])).pipe(
    Layer.provide(Layer.succeed(Credential.LoginKeychain, keychain)),
  )
  const row = Effect.fnUntraced(function* (id: Credential.ID) {
    const { db } = yield* Database.Service
    return JSON.stringify(
      yield* db.select().from(CredentialTable).where(eq(CredentialTable.id, id)).get().pipe(Effect.orDie),
    )
  })
  return { items, state, row, it: testEffect(layer) }
}

const kept = setup(true)
kept.it.effect("keeps the Rufa login in the keychain and only a marker in the database", () =>
  Effect.gen(function* () {
    const credentials = yield* Credential.Service
    const created = yield* credentials.create({ integrationID: rufa, value: login("rufa_sk_one") })
    expect(kept.items.get(created.id)).toBe("rufa_sk_one")
    expect(yield* kept.row(created.id)).not.toContain("rufa_sk_one")
    expect((yield* credentials.list(rufa))[0].value).toEqual(login("rufa_sk_one"))

    yield* credentials.update(created.id, { value: login("rufa_sk_two") })
    expect(yield* kept.row(created.id)).not.toContain("rufa_sk_two")
    expect((yield* credentials.get(created.id))?.value).toEqual(login("rufa_sk_two"))
    // The value is remembered: each read of the keychain would start a process.
    expect(kept.state.reads).toBe(0)

    const key = yield* credentials.create({
      integrationID: rufa,
      value: Credential.Key.make({ type: "key", key: "rufa_sk_three" }),
    })
    expect(yield* kept.row(key.id)).not.toContain("rufa_sk_three")
    expect((yield* credentials.get(key.id))?.value).toMatchObject({ key: "rufa_sk_three" })

    yield* credentials.remove(created.id)
    yield* credentials.remove(key.id)
    expect(kept.items.size).toBe(0)
  }),
)

const locked = setup(true)
locked.it.effect("a locked keychain asks for a new sign-in and is asked again later", () =>
  Effect.gen(function* () {
    const credentials = yield* Credential.Service
    const created = yield* credentials.create({ integrationID: rufa, value: login("rufa_sk_one") })
    // Another process saved a login: this one has to read it.
    const { db } = yield* Database.Service
    const other = Credential.ID.create()
    locked.items.set(other, "rufa_sk_other")
    const row = yield* db
      .select()
      .from(CredentialTable)
      .where(eq(CredentialTable.id, created.id))
      .get()
      .pipe(Effect.orDie)
    if (!row) throw new Error("missing row")
    yield* db
      .insert(CredentialTable)
      .values({ ...row, id: other })
      .run()
      .pipe(Effect.orDie)
    locked.state.locked = true
    const unavailable = (yield* credentials.get(other))?.value
    expect(unavailable && Credential.isInvalidated(unavailable)).toBe(true)
    locked.state.locked = false
    expect((yield* credentials.get(other))?.value).toEqual(login("rufa_sk_other"))
    expect(locked.state.reads).toBe(2)
  }),
)

const without = setup(false)
without.it.effect("without a keychain the login stays in the database", () =>
  Effect.gen(function* () {
    const credentials = yield* Credential.Service
    const created = yield* credentials.create({ integrationID: rufa, value: login("rufa_sk_one") })
    expect(yield* without.row(created.id)).toContain("rufa_sk_one")
    expect((yield* credentials.get(created.id))?.value).toEqual(login("rufa_sk_one"))
  }),
)

const others = setup(true)
others.it.effect("other providers' keys do not go to the keychain", () =>
  Effect.gen(function* () {
    const credentials = yield* Credential.Service
    const value = Credential.Key.make({ type: "key", key: "sk-other" })
    yield* credentials.create({ integrationID: Integration.ID.make("openai"), value })
    expect(others.items.size).toBe(0)
  }),
)
