import { EOL } from "os"
import { Effect } from "effect"
import { RufaCoder } from "@rufa-coder/client"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { Service } from "@rufa-coder/client/effect/service"
import { ServerConnection } from "../../../services/server-connection"
import { reportPluginsNotLoaded, waitForPlugins } from "../../../services/plugin-startup"

export default Runtime.handler(
  Commands.commands.debug.commands.agents,
  Effect.fn("cli.debug.agents")(
    function* () {
      const { endpoint } = yield* ServerConnection.resolve()
      const client = RufaCoder.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) })
      yield* waitForPlugins(client, process.cwd())
      const response = yield* Effect.promise(() => client.agent.list({ location: { directory: process.cwd() } }))
      process.stdout.write(
        JSON.stringify(
          response.data.toSorted((a, b) => a.id.localeCompare(b.id)),
          null,
          2,
        ) + EOL,
      )
    },
    Effect.catchTag("PluginsNotLoadedError", reportPluginsNotLoaded),
  ),
)
