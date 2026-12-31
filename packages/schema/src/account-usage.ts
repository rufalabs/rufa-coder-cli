export * as AccountUsage from "./account-usage.js"

import { Schema } from "effect"
import { ephemeral, inventory } from "./event.js"
import { NonNegativeInt, optional } from "./schema.js"

export interface Window extends Schema.Schema.Type<typeof Window> {}
export const Window = Schema.Struct({
  percent: NonNegativeInt.annotate({ description: "How much of the limit is used, 0 to 100." }),
  resetsAt: optional(NonNegativeInt).annotate({
    description: "When the limit starts over, in milliseconds since 1970. Missing while nothing of it is used.",
  }),
}).annotate({ identifier: "AccountUsage.Window" })

export interface Info extends Schema.Schema.Type<typeof Info> {}
export const Info = Schema.Struct({
  fiveHour: optional(Window),
  weekly: optional(Window),
}).annotate({ identifier: "AccountUsage.Info" })

// The usage of the Rufa account in use. Null: it is not known, for example after signing out.
const Updated = ephemeral({ type: "usage.updated", schema: { usage: Schema.NullOr(Info) } })
export const Event = { Updated, Definitions: inventory(Updated) }
