export * as ConfigVariable from "./variable.js"

import path from "path"
import { Effect } from "effect"
import { type ParseError, parse } from "jsonc-parser"
import { FSUtil } from "@rufa-coder/util/fs-util"
import { Global } from "@rufa-coder/util/global"
import { Rufa } from "@rufa-coder/util/rufa"

type ParseSource =
  | {
      type: "path"
      path: string
    }
  | {
      type: "virtual"
      source: string
      dir: string
    }

type SubstituteInput = ParseSource & {
  text: string
  env?: Record<string, string | undefined>
  /** A project's settings get no variable that holds Rufa Coder's own secrets. Until the user trusts the project, they
   * get no variable and no file at all. */
  access?: "all" | "project" | "none"
  /** Whether a project's settings may take the content of a file, which no question is asked about. */
  readable?: (file: string) => Effect.Effect<boolean>
  /** Collects the resolved path of every {file:path} the text reads. */
  references?: Set<string>
}

type Access = NonNullable<SubstituteInput["access"]>

const read = (name: string, env: Record<string, string | undefined> | undefined, access: Access) =>
  access === "none" || (access === "project" && Rufa.isSecret(name)) ? "" : (env?.[name] ?? process.env[name]) || ""

const replaceEnv = (
  text: string,
  env: Record<string, string | undefined> | undefined,
  escape: boolean,
  access: Access = "all",
) =>
  text.replace(/\{env:([^}]+)\}/g, (_, name: string) => {
    const value = read(name, env, access)
    return escape ? JSON.stringify(value).slice(1, -1) : value
  })

/** Apply {env:VAR} substitutions to JSON/JSONC config text, escaping only when raw values break JSON. */
export function substituteEnv(text: string, env?: Record<string, string | undefined>, access: Access = "all"): string {
  if (!text.includes("{env:")) return text
  const raw = replaceEnv(text, env, false, access)
  const errors: ParseError[] = []
  parse(raw, errors, { allowTrailingComma: true })
  if (!errors.length) return raw
  return replaceEnv(text, env, true, access)
}

/** Apply {env:VAR} and {file:path} substitutions to config text. */
export const substitute = Effect.fn("ConfigVariable.substitute")(function* (input: SubstituteInput) {
  if (!input.text.includes("{file:")) return substituteEnv(input.text, input.env, input.access)
  // Build both env variants in one pass so substituted values cannot introduce new tokens.
  // Escape only when raw values break the JSON (e.g. Windows paths), so configs that parse today keep their meaning.
  const result = yield* substituteTokens(input)
  const errors: ParseError[] = []
  if (input.text.includes("{env:")) parse(result.raw, errors, { allowTrailingComma: true })
  if (!errors.length) return result.raw
  return result.escaped
})

const substituteTokens = Effect.fnUntraced(function* (input: SubstituteInput) {
  const fs = yield* FSUtil.Service
  const configDir = input.type === "path" ? path.dirname(input.path) : input.dir
  const configSource = input.type === "path" ? input.path : input.source
  const access = input.access ?? "all"
  let raw = ""
  let escaped = ""
  let cursor = 0

  for (const match of input.text.matchAll(/\{file:((?:\{env:[^}]+\}|[^}])+)\}|\{env:([^}]+)\}/g)) {
    const token = match[0]
    const index = match.index
    const preceding = input.text.slice(cursor, index)
    raw += preceding
    escaped += preceding

    if (match[2] !== undefined) {
      const value = read(match[2], input.env, access)
      raw += value
      escaped += JSON.stringify(value).slice(1, -1)
      cursor = index + token.length
      continue
    }

    const lineStart = input.text.lastIndexOf("\n", index - 1) + 1
    const prefix = input.text.slice(lineStart, index).trimStart()
    if (prefix.startsWith("//")) {
      raw += token
      escaped += token
      cursor = index + token.length
      continue
    }

    if (access === "none") {
      cursor = index + token.length
      continue
    }

    const filePath = replaceEnv(match[1], input.env, false, access)
    const resolvedPath = path.resolve(configDir, FSUtil.expandHome(filePath, Global.Path.home))
    if (access === "project" && !(yield* input.readable?.(resolvedPath) ?? Effect.succeed(false))) {
      cursor = index + token.length
      continue
    }
    input.references?.add(resolvedPath)
    // Like a missing {env:VAR}, a missing or unreadable file substitutes empty so one stale secret
    // reference cannot take down every Location that loads this config.
    const fileContent = yield* fs.readFileString(resolvedPath).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("config file reference is missing or unreadable", {
          source: configSource,
          reference: token,
          path: resolvedPath,
          cause,
        }).pipe(Effect.as("")),
      ),
    )

    const content = JSON.stringify(fileContent.trim()).slice(1, -1)
    raw += content
    escaped += content
    cursor = index + token.length
  }

  const remaining = input.text.slice(cursor)
  return { raw: raw + remaining, escaped: escaped + remaining }
})
