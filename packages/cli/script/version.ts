/** Channel and version of a build. Channel `latest` is a release; every other channel turns experimental flags on. */
export const Script = {
  channel: process.env.RUFA_CODER_CHANNEL ?? "local",
  version: process.env.RUFA_CODER_VERSION ?? "0.0.0-local",
}
