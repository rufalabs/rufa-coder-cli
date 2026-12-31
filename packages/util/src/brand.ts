/**
 * Rufa Coder's names on disk, in a repository and on the network. Everything reads them here, so no two places can
 * disagree about one.
 */

/** The name of the config, data, cache, state and temporary directories. */
export const app = "rufa-coder"
/** What people type. */
export const command = "rufa"
export const title = "Rufa Coder"
/** Prefix of terminal titles that name a session. */
export const short = "RC"

/** Project configuration: `rufa-coder.json(c)` files and `.rufa-coder` directories. */
export const configNames = [`${app}.json`, `${app}.jsonc`]
export const configDirectory = `.${app}`

/** Managed configuration deployed by an administrator (MDM preferences domain and Windows policy key). */
export const preferenceDomain = "ai.rufa.coder.managed"

/** Managed service ports. */
export const servicePort = { release: 0xc2de, local: 0xc2df }

export const updateHelp =
  "To update: curl -fsSL https://rufalabs.ai/install.sh | sh"

export * as Brand from "./brand.js"
