import { AccountUsage } from "@rufa-coder/core/account-usage"
import { Config } from "@rufa-coder/core/config"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"
import { response } from "../location"

export const UsageHandler = HttpApiBuilder.group(Api, "server.usage", (handlers) =>
  Effect.gen(function* () {
    const usage = yield* AccountUsage.Service
    return handlers.handle(
      "usage.account",
      Effect.fn("server.usage.account")(function* () {
        const config = yield* Config.Service
        return yield* response(
          config.entries().pipe(
            // Someone who works with a server of their own does not use the account.
            Effect.flatMap((entries) => (AccountUsage.applies(entries) ? usage.get() : Effect.undefined)),
            Effect.map((info) => info ?? null),
          ),
        )
      }),
    )
  }),
)
