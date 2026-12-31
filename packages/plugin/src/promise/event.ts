import type { RufaCoderEvent } from "@rufa-coder/client"
import type { SelectedEvent, SubscribeOptions } from "@rufa-coder/client/promise/api"

// Space events go only to event stream subscribers of their space, never to plugins.
type EventType = Exclude<RufaCoderEvent["type"], "server.connected" | `experimental.space.${string}`>

export interface EventDomain {
  readonly subscribe: <Type extends EventType = EventType>(
    options?: SubscribeOptions<Type>,
  ) => AsyncIterable<SelectedEvent<RufaCoderEvent, Type>>
}
