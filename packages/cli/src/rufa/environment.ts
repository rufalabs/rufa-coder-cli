import { Rufa } from "@rufa-coder/util/rufa"

/** Prepares the `RUFA_*` settings before any other module reads them. */
export function apply(environment: Record<string, string | undefined>) {
  // A pasted key often ends in a newline, which is not allowed in a header.
  const key = environment[Rufa.variables.apiKey]
  if (key !== undefined) environment[Rufa.variables.apiKey] = key.trim()
  if (!environment[Rufa.variables.apiKey]) delete environment[Rufa.variables.apiKey]
  // Read when a process starts, so this reaches the background service and private servers, not this process.
  const certificate = environment[Rufa.variables.caCert]?.trim()
  if (certificate) environment.NODE_EXTRA_CA_CERTS ??= certificate
}

apply(process.env)

export * as RufaEnvironment from "./environment"
