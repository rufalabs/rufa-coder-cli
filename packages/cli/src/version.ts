declare const RUFA_CODER_VERSION: string
declare const RUFA_CODER_CHANNEL: string
declare const RUFA_CODER_ARTIFACT: string

const version = typeof RUFA_CODER_VERSION === "string" ? RUFA_CODER_VERSION : "local"
const channel = typeof RUFA_CODER_CHANNEL === "string" ? RUFA_CODER_CHANNEL : "local"
const artifact = typeof RUFA_CODER_ARTIFACT === "string" ? RUFA_CODER_ARTIFACT : "cli"

export { version as RUFA_CODER_VERSION, channel as RUFA_CODER_CHANNEL, artifact as RUFA_CODER_ARTIFACT }
export const RUFA_CODER_LOCAL = channel === "local"
