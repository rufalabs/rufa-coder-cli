export * as App from "./app.js"

import { Context, Layer } from "effect"
import { Brand } from "@rufa-coder/util/brand"
import { makeGlobalNode } from "@rufa-coder/util/effect/app-node"

export interface Info {
  readonly name: string
  readonly version: string
  readonly channel: string
}

export class Service extends Context.Service<Service, Info>()("@rufa-coder/App") {}

export function make(input: Partial<Info> = {}): Info {
  return {
    name: input.name ?? Brand.app,
    version: input.version ?? "unknown",
    channel: input.channel ?? "unknown",
  }
}

export function useragent(app: Info) {
  return `${Brand.app}/${app.version}`
}

export const layer = (input?: Partial<Info>) => Layer.succeed(Service, make(input))

export const configured = (input?: Partial<Info>) => makeGlobalNode({ service: Service, layer: layer(input), deps: [] })

export const node = configured()
