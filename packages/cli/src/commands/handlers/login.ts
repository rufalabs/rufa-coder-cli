import { Rufa } from "@rufa-coder/util/rufa"
import { Effect, Option } from "effect"
import { Runtime } from "../../framework/runtime"
import { handlePromptErrors } from "../../ui/prompt"
import { Commands } from "../commands"
import { login } from "./auth/login"

/** Without a target it signs in to Rufa; with one it connects that provider, as `auth login` does. */
export default Runtime.handler(
  Commands.commands.login,
  Effect.fn("cli.login")((input) => {
    const target = Option.getOrUndefined(input.target)
    return login({
      target: target ?? Rufa.providerID,
      method: Option.getOrUndefined(input.method) ?? (target === undefined ? Rufa.loginMethod : undefined),
      answer: input.answer,
    }).pipe(handlePromptErrors)
  }),
)
