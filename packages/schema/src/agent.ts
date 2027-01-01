export * as Agent from "./agent.js"

import { Schema } from "effect"
import { ephemeral, inventory } from "./event.js"
import { optional } from "./schema.js"
import { Model } from "./model.js"
import { Permission } from "./permission.js"
import { Provider } from "./provider.js"
import { PositiveInt, statics } from "./schema.js"

const Updated = ephemeral({ type: "agent.updated", schema: {} })

export const ID = Schema.String.pipe(Schema.brand("Agent.ID"), Schema.annotate({ identifier: "Agent.ID" }))
export type ID = typeof ID.Type

export const Name = Schema.String.pipe(Schema.brand("Agent.Name"))
export type Name = typeof Name.Type

export const Color = Schema.String.annotate({ identifier: "Agent.Color" })
export type Color = typeof Color.Type

/** Files that usually hold passwords or keys. Reading them asks, and a search leaves them out. */
export const secretFiles: Permission.Ruleset = [
  ...["*.env", "*.env.*"],
  ...["*.key", "*.pem", "*.p12", "*.pfx", "*.jks", "*.keystore"],
  // Whole names: `id_*` or `credentials*` would also be `id_generator.py` and `credentials.ts`.
  ...[
    ...["id_rsa", "id_ed25519", "id_ecdsa", "id_dsa", "credentials", "credentials.json", "service-account*.json"],
    ...[".npmrc", ".netrc", ".pypirc", ".git-credentials", ".pgpass", ".htpasswd"],
  ].flatMap((name) => [name, `*/${name}`]),
]
  .map((resource): Permission.Rule => ({ action: "read", resource, effect: "ask", source: "default" }))
  .concat({ action: "read", resource: "*.env.example", effect: "allow" })

export interface Info extends Schema.Schema.Type<typeof Info> {}
export const Info = Schema.Struct({
  id: ID,
  name: Name,
  model: Model.Ref.pipe(optional),
  suggested: Model.Ref.pipe(optional).annotate({
    description:
      "The model that a project's settings name. It counts only in place of a model of the same provider, since a project cannot choose who gets the conversation.",
  }),
  request: Provider.Request,
  system: Schema.String.pipe(optional),
  /**
   * Added to the default prompt while the agent is selected, without replacing it like `system`. A string is
   * introduced as this agent's instructions, and core tells the model when they stop applying. `{ selected, unselected }`
   * sends both texts exactly as written: `selected` while the agent is selected, `unselected` once when the session
   * switches away.
   */
  instructions: Schema.Union([
    Schema.String,
    Schema.Struct({ selected: Schema.String, unselected: Schema.String }),
  ]).pipe(optional),
  description: Schema.String.pipe(optional),
  mode: Schema.Literals(["subagent", "primary", "all"]),
  hidden: Schema.Boolean,
  color: Color.pipe(optional),
  steps: PositiveInt.pipe(optional),
  permissions: Permission.Ruleset,
  project: Schema.Boolean.pipe(optional).annotate({
    description: "Set by Rufa Coder on an agent or mode that only a project's settings define.",
  }),
})
  .annotate({ identifier: "Agent.Info" })
  .pipe(
    statics(() => ({
      default: (id: ID) =>
        ({
          id,
          name: Name.make(id),
          request: { settings: {}, headers: {}, body: {} },
          mode: "primary",
          hidden: false,
          permissions: [
            { action: "*", resource: "*", effect: "allow", source: "default" },
            // Everything outside the project, also what only a link leads to.
            { action: "external_directory", resource: "*", effect: "ask", source: "default" },
            { action: "shell", resource: "*", effect: "ask", source: "default" },
            { action: "edit", resource: "*", effect: "ask", source: "default" },
            ...secretFiles,
          ],
        }) satisfies Info,
    })),
  )

export const Event = {
  Updated,
  Definitions: inventory(Updated),
}
