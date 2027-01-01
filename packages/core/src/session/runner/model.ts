export * as SessionRunnerModel from "./model.js"

import { makeLocationNode } from "@rufa-coder/util/effect/app-node"
import type { Model as AIModel } from "@rufa-coder/ai/effect"
import { Model } from "@rufa-coder/schema/model"
import { Context, Effect, Layer, Schema } from "effect"
import type { SessionRequestKind } from "@rufa-coder/plugin/effect/session"
import { Agent } from "../../agent.js"
import { Identity } from "../../identity.js"
import { Integration } from "../../integration.js"
import { ModelResolver } from "../../model-resolver.js"
import { PluginHooks } from "../../plugin/hooks.js"
import { Provider } from "../../provider.js"
import { SessionSchema } from "../schema.js"
import { SessionStore } from "../store.js"

export class ModelNotSelectedError extends Schema.TaggedError<ModelNotSelectedError>()(
  "SessionRunnerModel.ModelNotSelectedError",
  { sessionID: SessionSchema.ID },
) {
  override get message() {
    return `No model is available for session ${this.sessionID}`
  }
}

export class ModelUnavailableError extends Schema.TaggedError<ModelUnavailableError>()(
  "SessionRunnerModel.ModelUnavailableError",
  { providerID: Provider.ID, modelID: Model.ID },
) {
  override get message() {
    if (this.providerID === "azure-cognitive-services")
      return `Model unavailable: ${this.providerID}/${this.modelID}. This provider has been deprecated; use azure/${this.modelID} instead.`
    if (this.providerID === "google-vertex-anthropic")
      return `Model unavailable: ${this.providerID}/${this.modelID}. This provider has been deprecated; use google-vertex/${this.modelID} instead.`
    return `Model unavailable: ${this.providerID}/${this.modelID}`
  }
}
export type Error = ModelNotSelectedError | ModelUnavailableError | ModelResolver.Error
export type Resolved = ModelResolver.Resolved

export interface Interface {
  readonly select: (
    session: SessionSchema.Info,
    available: () => Effect.Effect<ReadonlyArray<Model.Info>>,
  ) => Effect.Effect<
    { readonly info: Model.Info; readonly variant: Model.VariantID | undefined },
    ModelNotSelectedError | ModelUnavailableError | Integration.AuthorizationError
  >
  /** Availability is sampled lazily for each explicitly selected model resolution. */
  readonly resolve: (
    session: SessionSchema.Info,
    available: () => Effect.Effect<ReadonlyArray<Model.Info>>,
    request: { readonly kind: SessionRequestKind; readonly agent: Agent.ID },
  ) => Effect.Effect<Resolved, Error>
}

export class Service extends Context.Service<Service, Interface>()("@rufa-coder/SessionRunnerModel") {}

/** Per pre-hook route (provider/model/baseURL), so state learned on one Session is shared by every Session on it. */
export const routeKey = (resolved: Resolved) =>
  `${resolved.ref.providerID}/${resolved.ref.id}/${typeof resolved.model.api.baseURL === "string" ? resolved.model.api.baseURL : ""}`

/** Builds a Resolved whose catalog identity mirrors the route model. Test or embedding seam. */
export const resolved = (
  model: AIModel,
  options: {
    readonly capabilities: Model.Capabilities
    readonly variant?: Model.VariantID
    readonly credentialID?: Resolved["credentialID"]
    readonly cost: Model.Info["cost"]
    readonly limit: Model.Info["limit"]
    readonly compaction?: Provider.Compaction
    readonly transport?: Provider.Transport
  },
): Resolved => ({
  model,
  ref: Model.Ref.make({
    id: Model.ID.make(model.id),
    providerID: Provider.ID.make(model.provider),
    ...(options.variant === undefined ? {} : { variant: options.variant }),
  }),
  credentialID: options.credentialID,
  capabilities: options.capabilities,
  cost: options.cost,
  limit: options.limit,
  compaction: options.compaction,
  transport: options.transport,
})

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const resolver = yield* ModelResolver.Service
    const agents = yield* Agent.Service
    const hooks = yield* PluginHooks.Service
    const store = yield* SessionStore.Service
    const providers = yield* Provider.Service
    const identities = yield* Identity.Service
    // Location plugins populate and filter the catalog asynchronously during layer startup.
    const select = Effect.fn("SessionRunnerModel.select")(function* (
      session: SessionSchema.Info,
      available: () => Effect.Effect<ReadonlyArray<Model.Info>>,
    ) {
      const find = (ref: Model.Ref) =>
        available().pipe(
          Effect.map((models) => models.find((model) => model.providerID === ref.providerID && model.id === ref.id)),
        )
      if (session.model) {
        const info = yield* find(session.model)
        if (info) return { info, variant: session.model.variant }
        // A provider that uses an identity has no models while it is signed out, so it asks for the sign-in, as chat does.
        const named = (yield* providers.get(session.model.providerID))?.experimental?.identity
        if (named !== undefined)
          yield* identities.token(named).pipe(Effect.mapError((cause) => new Integration.AuthorizationError({ cause })))
        return yield* new ModelUnavailableError({ providerID: session.model.providerID, modelID: session.model.id })
      }
      const agent = (yield* agents.select(session.agent)).info
      const usual = yield* unsuggested(session, agent, find)
      const suggested = Model.suggested(usual?.info, agent?.suggested)
      const info = agent?.suggested && suggested === agent.suggested ? yield* find(agent.suggested) : undefined
      if (info) return { info, variant: agent?.suggested?.variant }
      return usual ?? (yield* new ModelNotSelectedError({ sessionID: session.id }))
    })
    /** The model of a session without one of its own, whatever a project's agent names. */
    const unsuggested = Effect.fnUntraced(function* (
      session: SessionSchema.Info,
      agent: Agent.Info | undefined,
      find: (ref: Model.Ref) => Effect.Effect<Model.Info | undefined>,
    ) {
      const preferred = agent?.model && (yield* find(agent.model))
      if (preferred) return { info: preferred, variant: agent.model?.variant }
      // The server default follows the latest Session used anywhere, so a Session without a model stays on the model
      // its last step ran on instead of moving to a newer default mid-conversation.
      const ran = yield* store.lastModel(session.id)
      const previous = ran && (yield* find(ran))
      if (previous) return { info: previous, variant: ran.variant }
      const info = yield* resolver.fallback()
      return info && { info, variant: undefined }
    })
    return Service.of({
      select,
      resolve: Effect.fn("SessionRunnerModel.resolve")(function* (session, available, request) {
        const selected = yield* select(session, available)
        const ref = Model.Ref.make({
          providerID: selected.info.providerID,
          id: selected.info.id,
          ...(selected.variant === undefined ? {} : { variant: selected.variant }),
        })
        const model = (yield* hooks.trigger("session", "experimental.model.resolve", {
          sessionID: session.id,
          agent: request.agent,
          kind: request.kind,
          model: ref,
        })).model
        if (model.providerID === ref.providerID && model.id === ref.id && model.variant === ref.variant)
          return yield* resolver.resolveModel(selected.info, selected.variant)
        // Same provider only: the model may be hidden from the picker, and its credentials and hooks stay the selection's.
        const resolved = model.providerID === ref.providerID ? yield* resolver.resolve(model) : undefined
        if (resolved) return resolved
        return yield* new ModelUnavailableError({ providerID: model.providerID, modelID: model.id })
      }),
    })
  }),
)

/**
 * The model that a session is with, also when it names none of its own, so that what a project or the model asks for stays
 * with its provider. Undefined while there is no model at all.
 */
export const refOf = (
  service: Interface,
  models: { readonly available: () => Effect.Effect<ReadonlyArray<Model.Info>> },
  session: SessionSchema.Info,
) =>
  session.model
    ? Effect.succeed(session.model)
    : service.select(session, models.available).pipe(
        Effect.map(({ info, variant }) =>
          Model.Ref.make({ providerID: info.providerID, id: info.id, ...(variant === undefined ? {} : { variant }) }),
        ),
        Effect.orElseSucceed(() => undefined),
      )

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [ModelResolver.node, Agent.node, PluginHooks.node, SessionStore.node, Provider.node, Identity.node],
})
