import { Context } from "effect"

/** Set for a request that a Code Mode script made with `rufa-coder://`, so a model wrote it and not a person. */
export const InternalRequest = Context.Reference<boolean>("@rufa-coder/server/InternalRequest", {
  defaultValue: () => false,
})
