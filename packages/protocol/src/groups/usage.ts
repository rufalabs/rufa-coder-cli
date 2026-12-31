import { AccountUsage } from "@rufa-coder/schema/account-usage"
import { Location } from "@rufa-coder/schema/location"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { LocationQuery, locationQueryOpenApi } from "./location.js"

export const UsageGroup = HttpApiGroup.make("server.usage")
  .add(
    HttpApiEndpoint.get("usage.account", "/api/experimental/usage/account", {
      query: LocationQuery,
      success: Location.response(Schema.NullOr(AccountUsage.Info)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "experimental.usage.account",
          summary: "Get account usage",
          description:
            "Return how much of the Rufa account's 5-hour and weekly limits is used, or null when that is not known. Rufa is asked at most once a minute.",
        }),
      ),
  )
  .annotateMerge(OpenApi.annotations({ title: "usage", description: "Experimental account usage routes." }))
