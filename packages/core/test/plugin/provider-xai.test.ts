import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { App } from "@rufa-coder/core/app"
import { Credential } from "@rufa-coder/core/credential"
import { Integration } from "@rufa-coder/core/integration"
import { Plugin } from "@rufa-coder/core/plugin"
import { PluginHost } from "@rufa-coder/core/plugin/host"
import { revoke, XAIPlugin } from "@rufa-coder/core/plugin/provider/xai"
import { Model } from "@rufa-coder/core/model"
import { Provider } from "@rufa-coder/core/provider"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)

const addPlugin = Effect.fn(function* () {
  const plugin = yield* Plugin.Service
  const host = yield* PluginHost.make(plugin, "test")
  yield* XAIPlugin.effect(host)
})

describe("XAIPlugin", () => {
  it.effect("registers device OAuth and API key methods", () =>
    Effect.gen(function* () {
      yield* addPlugin()
      const integrations = yield* Integration.Service
      const integration = yield* integrations.get(Integration.ID.make("xai"))
      expect(integration?.name).toBe("xAI")
      expect(integration?.methods).toEqual([
        {
          id: Integration.MethodID.make("device"),
          type: "oauth",
          label: "SuperGrok Subscription",
        },
        { type: "key", label: "Manually enter API Key" },
      ])
    }),
  )

  it.effect("migrates browser OAuth credentials to the device method", () =>
    Effect.gen(function* () {
      const credentials = yield* Credential.Service
      const original = yield* credentials.create({
        integrationID: Integration.ID.make("xai"),
        label: "personal",
        value: Credential.OAuth.make({
          type: "oauth",
          methodID: Integration.MethodID.make("browser"),
          access: "access",
          refresh: "refresh",
          expires: 123,
          metadata: { account: "account" },
        }),
      })

      yield* addPlugin()

      expect(yield* credentials.get(original.id)).toEqual({
        ...original,
        value: Credential.OAuth.make({
          type: "oauth",
          methodID: Integration.MethodID.make("device"),
          access: "access",
          refresh: "refresh",
          expires: 123,
          metadata: { account: "account" },
        }),
      })
    }),
  )

  it.live("revokes the refresh token on sign-out", () =>
    Effect.gen(function* () {
      const requests = new Array<{ method: string; type: string | null; form: Record<string, string> }>()
      const statuses = [200, 400]
      const server = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({
            port: 0,
            fetch: async (request) => {
              requests.push({
                method: request.method,
                type: request.headers.get("content-type"),
                form: Object.fromEntries(new URLSearchParams(await request.text())),
              })
              return new Response(null, { status: statuses.shift() })
            },
          }),
        ),
        (server) => Effect.sync(() => server.stop()),
      )
      const url = `http://localhost:${server.port}/oauth2/revoke`
      const value = Credential.OAuth.make({
        type: "oauth",
        methodID: Integration.MethodID.make("device"),
        access: "access",
        refresh: "refresh-token",
        expires: 1,
      })

      yield* revoke(value, App.make(), url)
      expect(requests).toEqual([
        {
          method: "POST",
          type: "application/x-www-form-urlencoded",
          form: {
            token: "refresh-token",
            token_type_hint: "refresh_token",
            client_id: "xai-client",
          },
        },
      ])

      expect(yield* Effect.flip(revoke(value, App.make(), url))).toBeInstanceOf(Error)
    }),
  )

  it.effect("enables xAI Responses WebSockets", () =>
    Effect.gen(function* () {
      const providers = yield* Provider.Service
      const models = yield* Model.Service
      const providerID = Provider.ID.make("xai")
      yield* providers.transform((editor) => {
        editor.update(providerID, (provider) => {
          provider.package = "@rufa-coder/ai/providers/xai"
          provider.activation = "enabled"
        })
        editor.models.update(providerID, Model.ID.make("grok-4.6"), () => {})
      })

      yield* addPlugin()

      const provider = yield* providers.get(providerID)
      const model = yield* models.get(providerID, Model.ID.make("grok-4.6"))
      expect(provider?.settings?.transport).toBe("websocket")
      expect(model?.settings?.transport).toBeUndefined()
    }),
  )
})
