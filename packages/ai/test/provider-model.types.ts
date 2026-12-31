import { ai } from "../src/effect.js"
import { Anthropic } from "../src/providers/anthropic.js"
import { CloudflareAIGateway } from "../src/providers/cloudflare-ai-gateway.js"
import { ElevenLabs } from "../src/providers/elevenlabs.js"
import { Google } from "../src/providers/google.js"
import { Groq } from "../src/providers/groq.js"
import { OpenAI } from "../src/providers/openai.js"
import { OpenAICompatible } from "../src/providers/openai-compatible.js"
import { OpenRouter } from "../src/providers/openrouter.js"
import { TypeSafeAI } from "../src/providers/typesafe-ai.js"
import { VercelAIGateway } from "../src/providers/vercel-ai-gateway.js"
import { XAI } from "../src/providers/xai.js"
import { OpenAIChat } from "../src/protocols/openai-chat.js"
import { OpenAIDecisions } from "../src/protocols/openai-decisions.js"
import { OpenAIImages } from "../src/protocols/openai-images.js"
import { SystemOne } from "../src/protocols/system-one.js"
import { Provider } from "../src/provider.js"
import type { OpenAINativeOptionsInput } from "../src/providers/openai-options.js"
import type { NativeOptionsOf } from "../src/schema/index.js"

OpenAI.model("gpt-5")
OpenAI.openai().model("gpt-5", { api: "chat-completions" })
OpenAI.openai().image("gpt-image-1", { api: "openai-images" })
Anthropic.model("claude-sonnet-4-6")
Google.model("gemini-2.5-flash")
Groq.model("llama-3.3-70b-versatile")
OpenRouter.openrouter().decision("openai/gpt-5", { api: "system-one" })
XAI.model("grok-4")

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false

OpenAI.model("gpt-5", { apiKey: "key" })
Anthropic.model("claude-sonnet-4-6", { apiKey: "key" })

// @ts-expect-error OpenAI-compatible models still require a base URL.
OpenAICompatible.model("model")

const groqConfig: Groq.Settings = { apiKey: "key" }
const xaiConfig: XAI.Settings = { apiKey: "key" }
const gatewayConfig: VercelAIGateway.Settings = { apiKey: "key" }
const compatibleConfig: OpenAICompatible.Settings = { baseURL: "https://example.com/v1" }

Groq.groq(groqConfig)
XAI.xai(xaiConfig)
VercelAIGateway.vercelAIGateway(gatewayConfig)
OpenAICompatible.openaiCompatible(compatibleConfig)

const cfMessages = CloudflareAIGateway.cloudflareAIGateway({ accountId: "acc" }).model("claude-opus-5-5", {
  api: "messages",
})
true satisfies Same<NativeOptionsOf<typeof cfMessages>, Anthropic.AnthropicNativeOptionsInput>
ai.request({ model: cfMessages, prompt: "hi", native: { thinking: { type: "adaptive" } } })
// @ts-expect-error Cloudflare AI Gateway messages takes Anthropic options, not arbitrary thinking values.
ai.request({ model: cfMessages, prompt: "hi", native: { thinking: 123 } })

// Kind-scoped autocomplete: extract the literal suggestions (excluding `string & {}`) from the 1-arg overload.
type FirstArg<F> = F extends {
  (id: infer ID extends string): unknown
  (id: string, second: never): unknown
}
  ? ID
  : never
type Literals<T> = T extends string ? (string extends T ? never : T) : never
type Suggests<F, ID extends string> = ID extends Literals<FirstArg<F>> ? true : false

type OA = ReturnType<typeof OpenAI.openai>
true satisfies Suggests<OA["model"], "gpt-5.4">
false satisfies Suggests<OA["model"], "gpt-image-2">
true satisfies Suggests<OA["image"], "gpt-image-2">
false satisfies Suggests<OA["image"], "gpt-5.4">
true satisfies Suggests<OA["speech"], "tts-1">
false satisfies Suggests<OA["speech"], "whisper-1">
true satisfies Suggests<OA["transcription"], "whisper-1">
true satisfies Suggests<OA["embedding"], "text-embedding-3-small">
true satisfies Suggests<OA["model"], "gpt-6-luna">
true satisfies Suggests<OA["decision"], "gpt-6-luna">
false satisfies Suggests<OA["decision"], "gpt-5.4">
const luna = OpenAI.openai().model("gpt-6-luna")
true satisfies Same<NativeOptionsOf<typeof luna>, OpenAINativeOptionsInput>
const lunaDecision = OpenAI.openai().decision("gpt-6-luna")
true satisfies Same<NativeOptionsOf<typeof lunaDecision>, OpenAI.OpenAIDecisionOptions>

type GG = ReturnType<typeof Google.google>
true satisfies Suggests<GG["model"], "gemini-2.5-flash">
false satisfies Suggests<GG["model"], "gemini-embedding-001">
true satisfies Suggests<GG["embedding"], "gemini-embedding-001">
type EL = ReturnType<typeof ElevenLabs.elevenlabs>
true satisfies Suggests<EL["speech"], "eleven_multilingual_v2">
false satisfies Suggests<EL["speech"], "scribe_v2">
true satisfies Suggests<EL["transcription"], "scribe_v2">
true satisfies Suggests<ReturnType<typeof TypeSafeAI.typesafeAI>["decision"], "jev-1.14.0">

// A model ID bundled under two different kinds is suggested in both and resolves each kind's API.
const multi = Provider.make({
  id: "multi",
  baseURL: "https://example.test/v1",
  apis: {
    language: OpenAIChat.api.with<OpenAINativeOptionsInput>({}),
    image: OpenAIImages.api,
    decision: [SystemOne.api, OpenAIDecisions.api.with<{ readonly tag?: string }>({})],
  },
  catalog: {
    "chat-completions": { shared: {} },
    "openai-decisions": { shared: {} },
    "openai-images": { pic: {} },
  },
})()
true satisfies Suggests<typeof multi.model, "shared">
true satisfies Suggests<typeof multi.decision, "shared">
false satisfies Suggests<typeof multi.image, "shared">
true satisfies Suggests<typeof multi.image, "pic">
false satisfies Suggests<typeof multi.model, "pic">
const multiDecision = multi.decision("shared")
true satisfies Same<NativeOptionsOf<typeof multiDecision>, { readonly tag?: string }>
