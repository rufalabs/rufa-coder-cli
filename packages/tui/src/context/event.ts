import type { RufaCoderEvent } from "@rufa-coder/client"
import { useClient } from "./client"

type EventMetadata = {
  directory: string | undefined
}
type RufaCoderEventMap = { [Type in RufaCoderEvent["type"]]: Extract<RufaCoderEvent, { type: Type }> }

export function useEvent() {
  const client = useClient()

  function subscribe(handler: (event: RufaCoderEvent, metadata: EventMetadata) => void) {
    return client.event.listen(({ details }) => {
      if (details.type === "server.connected") return
      handler(details, { directory: details.location?.directory })
    })
  }

  function on<T extends RufaCoderEvent["type"]>(
    type: T,
    handler: (event: RufaCoderEventMap[T], metadata: EventMetadata) => void,
  ) {
    return client.event.on(type, (event) => {
      handler(event, { directory: event.location?.directory })
    })
  }

  return {
    subscribe,
    on,
  }
}
