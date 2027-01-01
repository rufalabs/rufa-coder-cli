import { TrustedExecutable } from "./trusted-executable.js"

export function openUrl(input: string) {
  const url = URL.canParse(input) ? new URL(input) : undefined
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:"))
    return Promise.reject(new Error(`Only http and https links can be opened in the browser: ${input}`))
  return start(url.href)
}

export function openPath(path: string) {
  return start(path)
}

/** With the program of the system, never one that the project's folder brings. The browser it starts gets no key. */
async function start(target: string) {
  // It starts the system's own by itself. Rufa Coder is not out for Windows yet.
  if (process.platform === "win32") return (await import("open")).default(target)
  const { spawn } = await import("node:child_process")
  const projects = [process.cwd()]
  const program =
    process.platform === "darwin"
      ? "/usr/bin/open"
      : // The last one is the way to the browser of Windows from a Linux inside it.
        ["xdg-open", "wslview", "explorer.exe"].flatMap((name) => TrustedExecutable.find(name, projects) ?? [])[0]
  if (program === undefined) throw new Error(`Open this address yourself: ${target}`)
  const child = spawn(program, [target], {
    stdio: "ignore",
    detached: true,
    env: { ...process.env, ...TrustedExecutable.environment(projects) },
  })
  await new Promise<void>((resolve, reject) => child.once("spawn", resolve).once("error", reject))
  child.unref()
  return child
}
