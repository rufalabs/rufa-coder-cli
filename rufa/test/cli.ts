import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

export const root = path.resolve(import.meta.dir, "../..")
export const binary = path.join(root, `dist/rufa-coder-${process.platform}-${process.arch}/rufa`)

/** The CLI from source, and the built executable when `bun run rufa/build.ts` has made one. */
export const variants = [
  { name: "source", source: true },
  ...(existsSync(binary) ? [{ name: "built executable", source: false }] : []),
]

/** A home and a project that no other test and no real installation shares. */
export async function sandbox() {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "rufa-coder-test-")))
  const home = path.join(directory, "home")
  const project = path.join(directory, "project")
  await Promise.all([home, project, path.join(directory, "tmp")].map((item) => mkdir(item, { recursive: true })))
  const environment = (extra: Record<string, string>, source: boolean) => ({
    PATH: [path.dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(path.delimiter),
    HOME: home,
    TMPDIR: path.join(directory, "tmp"),
    // Bun's transpiler cache would otherwise appear in the home, which the isolation test lists.
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: path.join(tmpdir(), "rufa-coder-test-transpiler-cache"),
    RUFA_CODER_DISABLE_MODELS_FETCH: "1",
    // No test may touch the keychain of whoever runs it.
    RUFA_CODER_DISABLE_KEYCHAIN: "1",
    ...(source ? { RUFA_CODER_FROM_SOURCE: "1" } : {}),
    ...extra,
  })
  return {
    directory,
    home,
    project,
    environment,
    async run(
      args: string[],
      options: { env?: Record<string, string>; source?: boolean; command?: string; cwd?: string } = {},
    ) {
      const child = Bun.spawn([path.join(root, "bin", options.command ?? "rufa"), ...args], {
        cwd: options.cwd ?? project,
        env: environment(options.env ?? {}, options.source ?? true),
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 45_000,
      })
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ])
      return { stdout, stderr, code, output: Bun.stripANSI(stdout + stderr) }
    },
    /** A server of its own and a client for its API, as the interfaces use it. */
    async serve(env: Record<string, string>) {
      const password = "test-password"
      const child = Bun.spawn([path.join(root, "bin/rufa"), "serve", "--port", "0"], {
        cwd: project,
        env: environment({ ...env, RUFA_CODER_PASSWORD: password }, true),
        stdio: ["ignore", "pipe", "pipe"],
      })
      let output = ""
      const url = await new Promise<string>((resolve, reject) => {
        const read = async (stream: ReadableStream<Uint8Array>) => {
          const decoder = new TextDecoder()
          for await (const bytes of stream) {
            output += decoder.decode(bytes)
            const found = output.match(/http:\/\/[\w.]+:\d+/)
            if (found) resolve(found[0])
          }
        }
        void read(child.stdout)
        void read(child.stderr)
        void child.exited.then(() => reject(new Error(`serve ended: ${output}`)))
      })
      const api = async (method: string, route: string, body?: unknown): Promise<any> => {
        const response = await fetch(url + route, {
          method,
          headers: {
            authorization: `Basic ${btoa(`rufa-coder:${password}`)}`,
            "content-type": "application/json",
            "x-rufa-coder-directory": encodeURIComponent(project),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        const text = await response.text()
        if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${text}`)
        return text ? JSON.parse(text) : undefined
      }
      return {
        api,
        output: () => output,
        [Symbol.asyncDispose]: async () => {
          child.kill()
          await child.exited
        },
      }
    },
    [Symbol.asyncDispose]: () => rm(directory, { recursive: true, force: true }),
  }
}
