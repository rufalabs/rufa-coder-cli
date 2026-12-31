export const available = true

export async function resolveBinary() {
  return process.env.RUFA_CODER_PTY_BIN || "rufa-coder-pty"
}
