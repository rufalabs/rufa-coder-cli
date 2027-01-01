import { describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { Effect } from "effect"
import { ModelsDev } from "@rufa-coder/core/models-dev"
import { Provider } from "@rufa-coder/core/provider"
import { ProviderPackages } from "@rufa-coder/core/provider-packages"
import { Npm } from "@rufa-coder/util/npm"
import { check } from "../script/provider-packages.js"

describe("Provider", () => {
  test("generated provider package registry matches @rufa-coder/ai", async () => {
    expect(await check()).toEqual([])
  })

  test("derives auth, provider/api metadata, and legacy aliases from ProviderPackages", () => {
    expect(ProviderPackages.get("@rufa-coder/ai/providers/google-vertex/transcriptions")?.auth).toBe("access-token")
    expect(ProviderPackages.usesAPIKeyAuth("@rufa-coder/ai/providers/anthropic")).toBe(true)
    expect(ProviderPackages.usesAPIKeyAuth("@rufa-coder/ai/providers/amazon-bedrock")).toBe(false)
    expect(ProviderPackages.usesAPIKeyAuth("@rufa-coder/ai/providers/google-vertex/gemini")).toBe(false)
    expect(ProviderPackages.get("@rufa-coder/ai/providers/openai-compatible-responses")?.api).toBe("responses")
    expect(ProviderPackages.load("@rufa-coder-ai/ai/providers/openai")).toBeFunction()
    expect(ProviderPackages.usesAPIKeyAuth("@rufa-coder/ai/providers/google/images")).toBe(false)
  })

  test("bundles every native provider entrypoint that exports model()", async () => {
    const manifest = await Bun.file(path.join(import.meta.dir, "../../ai/package.json")).json()
    const entrypoints = await Promise.all(
      Object.keys(manifest.exports)
        .filter((key) => key.startsWith("./providers/"))
        .map(async (key) => {
          const specifier = `@rufa-coder/ai${key.slice(1)}`
          const module = await import(specifier)
          return typeof module.model === "function" ? specifier : undefined
        }),
    )
    const packages = entrypoints.filter((specifier) => specifier !== undefined).toSorted()
    // Core keeps loading removed hyphenated paths mapped onto their replacement entrypoints.
    const legacy = ["@rufa-coder/ai/providers/openai-compatible-responses"]

    expect(packages.filter((specifier) => !Provider.builtinPackages.has(specifier))).toEqual([])
    expect(Array.from(Provider.builtinPackages).toSorted()).toEqual([...packages, ...legacy].toSorted())
    for (const specifier of [...packages, ...legacy]) {
      const loaded = await Effect.runPromise(Provider.loadPackage(specifier))
      expect(loaded.model).toBeFunction()
    }
  })

  test("loads every @rufa-coder/ai entrypoint core routes from the bundled models.dev snapshot", async () => {
    const snapshots = await Effect.runPromise(
      ModelsDev.decodeSnapshot(await Bun.file(path.join(import.meta.dir, "../src/models-dev/snapshot.txt")).text()),
    )
    // Only what routing keeps: models whose entrypoint this build can't load are skipped, not listed.
    const specifiers = new Set(
      snapshots
        .flatMap((snapshot) => [snapshot.info.package, ...snapshot.models.map((model) => model.package)])
        .filter((specifier): specifier is string => specifier?.startsWith("@rufa-coder/ai/") === true),
    )

    expect([...specifiers].filter((specifier) => !Provider.builtinPackages.has(specifier)).toSorted()).toEqual([])
    for (const specifier of specifiers) {
      const loaded = await Effect.runPromise(Provider.loadPackage(specifier))
      expect(loaded.model).toBeFunction()
    }
  })

  // In the packed program a bare name would be looked up from the folder it runs in, so a project could supply the code.
  test("a provider package comes only from its own installation", async () => {
    const asked: string[] = []
    const npm = {
      add: (name: string) => {
        asked.push(name)
        return Effect.fail(new Npm.InstallFailedError({ add: [name], dir: "/nowhere" }))
      },
    } as unknown as Npm.Interface
    // Both can be found from this file without an installation.
    for (const name of ["effect", "@rufa-coder/ai/effect"])
      expect((await Effect.runPromiseExit(Provider.loadPackage(name, npm)))._tag).toBe("Failure")
    expect(asked).toEqual(["effect"])
  })

  test("retries a provider package whose earlier load failed", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "rufa-coder-provider-"))
    const file = path.join(dir, "provider.mjs")
    const specifier = pathToFileURL(file).href
    try {
      const failed = await Effect.runPromiseExit(Provider.loadPackage(specifier))
      expect(failed._tag).toBe("Failure")
      await Bun.write(file, "export function model() {}")
      const loaded = await Effect.runPromise(Provider.loadPackage(specifier))
      expect(loaded.model).toBeFunction()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("keeps loading the hyphenated provider paths existing configs reference", async () => {
    for (const name of ["google-vertex-messages", "openai-compatible-responses"]) {
      const specifier = `@rufa-coder/ai/providers/${name}`
      expect(Provider.builtinPackages.has(specifier)).toBe(true)
      const loaded = await Effect.runPromise(Provider.loadPackage(specifier))
      expect(loaded.model).toBeFunction()
    }
  })

  test("lets either SAP AI Core package build its own URL instead of using the catalog template", async () => {
    const catalog = await Bun.file(path.join(import.meta.dir, "plugin/fixtures/models-dev-reasoning.json")).text()
    const snapshots = await Effect.runPromise(ModelsDev.decodeSnapshot(catalog))
    const sap = snapshots.find((item) => item.info.id === "sap-ai-core")
    if (!sap) throw new Error("Missing SAP AI Core catalog entry")
    expect(sap.info.settings?.baseURL).toBeUndefined()
    for (const [id, packageName] of [
      ["gemini-2.5-flash", "@jerome-benoit/sap-ai-provider-v2"],
      ["amazon--nova-lite", "@jerome-benoit/sap-ai-provider"],
    ]) {
      const model = sap.models.find((item) => item.id === id)
      if (!model) throw new Error(`Missing SAP AI Core model ${id}`)
      expect(model.package ?? sap.info.package).toBe(Provider.aisdk(packageName))
      expect(model.settings?.baseURL).toBeUndefined()
    }
  })

  test("passes flat settings to native packages without Core settings", () => {
    expect(
      Provider.nativeSettings({
        apiKey: "secret",
        reasoningEffort: "high",
        chunkTimeout: 1000,
        compaction: { type: "native" },
        cache: { ttl: "1h" },
        encoding: "gzip",
        transport: "websocket",
      }),
    ).toEqual({
      apiKey: "secret",
      reasoningEffort: "high",
    })
  })

  test("inherits shared and loose settings without provider-only policies", () => {
    expect(
      Provider.modelSettings({
        timeout: 60_000,
        chunkTimeout: 30_000,
        transport: "websocket",
        compaction: { type: "native" },
        reasoningEffort: "high",
      }),
    ).toEqual({
      compaction: { type: "native" },
      reasoningEffort: "high",
    })
  })
})
