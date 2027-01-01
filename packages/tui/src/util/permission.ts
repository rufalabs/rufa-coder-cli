import { visible } from "@rufa-coder/util/visible"
import { SubagentLabel } from "@rufa-coder/util/subagent-label"
import { Locale } from "./locale"
import { canonicalToolName, finiteNumber, webSearchProviderLabel } from "./tool-display"

type Dict = Record<string, unknown>

export type PermissionPresentation = {
  icon: string
  title: string
  lines: string[]
  diff?: string
  patch?: string
  file?: string
  /** A call of a tool that is not part of Rufa Coder, whatever its name says. */
  external?: boolean
}

export type PermissionPresentationInput = {
  action: string
  resources: ReadonlyArray<unknown>
  metadata?: unknown
  input?: unknown
  toolMetadata?: unknown
}

/**
 * What a question about a file has to say beyond the change itself: that the file changed while the last question was
 * open, and which other sessions wait for an answer about the same file.
 */
export function permissionNotes(request: { readonly metadata?: unknown }) {
  const metadata = externalTool(request.metadata) ? {} : dict(request.metadata)
  return {
    notice: text(metadata.notice) || undefined,
    alsoWaiting: Array.isArray(metadata.alsoWaiting)
      ? metadata.alsoWaiting.filter((item): item is string => typeof item === "string")
      : [],
  }
}

export const ALSO_WAITING = "Another session is waiting for your answer about this file."

export function permissionPresentation(
  source: PermissionPresentationInput,
  formatPath: (value: string) => string = (value) => value,
): PermissionPresentation {
  const external = externalTool(source.metadata)
  if (external)
    return {
      icon: "⚙",
      title: `Call ${external.title}`,
      lines: visible(JSON.stringify(dict(source.metadata).input ?? {}, null, 2)).split("\n"),
      external: true,
    }

  const action = canonicalToolName(source.action)
  const input = normalizeInput(action, source.input)
  const metadata = { ...dict(source.toolMetadata), ...dict(source.metadata) }
  const resources = source.resources.filter((item): item is string => typeof item === "string")

  if (action === "edit" || action === "protected_edit") {
    // The file that changes: for a link this is where it leads, not the path the tool was given.
    const file = action === "edit" ? text(input.path) || resources[0] || "" : resources[0] || ""
    const more = resources.length > 1 ? ` and ${resources.length - 1} more` : ""
    const title =
      action === "edit"
        ? `Edit ${formatPath(file)}${more}`
        : metadata.reason === "settings"
          ? `Change settings that can run commands: ${file}${more}`
          : `Change files outside this project: ${file}${more}`
    const changes = (Array.isArray(metadata.files) ? metadata.files : [])
      .map(dict)
      .map((item) => ({ file: text(item.file), diff: text(item.patch) || text(item.diff) }))
      .filter((item) => item.diff)
    // Several files are shown as one text, so that a change to one of them cannot hide behind the first.
    const patch =
      changes.length > 1 ? changes.map((item) => `${item.file}\n${item.diff}`).join("\n\n") : text(input.patchText)
    const diff = changes.length > 1 ? undefined : changes[0]?.diff || text(metadata.diff) || undefined
    return {
      icon: "→",
      title,
      lines: action === "protected_edit" && !diff && !patch ? resources.map((item) => `- ${item}`) : [],
      diff,
      patch: diff ? undefined : patch || undefined,
      file,
    }
  }

  if (action === "read" || action === "list") {
    const value = text(input.path) || resources[0] || ""
    const title = action === "read" ? "Read" : "List"
    return {
      icon: "→",
      title: `${title} ${formatPath(value)}`,
      lines: [
        ...(value ? [`Path: ${formatPath(value)}`] : []),
        // The path as written, then the file a link leads to.
        ...(action === "read" ? resources.slice(1).map((item) => `This is a link to: ${visible(item)}`) : []),
      ],
    }
  }

  if (action === "glob" || action === "grep") {
    const pattern = text(input.pattern) || resources[0] || ""
    const title = action === "glob" ? "Glob" : "Grep"
    return {
      icon: "✱",
      title: `${title} "${pattern}"`,
      lines: pattern ? [`Pattern: ${pattern}`] : [],
    }
  }

  if (action === "shell") {
    // What the server is about to run counts, not what the tool was given.
    const command = text(dict(source.metadata).command) || text(input.command)
    const folder = text(dict(source.metadata).folder)
    return {
      icon: "#",
      title: "Shell command",
      lines: [
        ...(folder ? [`In ${visible(folder)}:`] : []),
        ...(command ? [`$ ${visible(command)}`] : resources.map((item) => `- ${visible(item)}`)),
      ],
    }
  }

  if (action === "subagent") {
    const agent = text(input.agent) || "general"
    const description = SubagentLabel.of({ description: text(input.description), prompt: text(input.prompt) })
    return {
      icon: "#",
      title: `${Locale.titlecase(agent)} Subagent`,
      lines: description ? [`◉ ${description}`] : [],
    }
  }

  if (action === "webfetch") {
    const url = text(input.url) || text(metadata.url)
    return {
      icon: "%",
      title: `WebFetch ${url}`,
      lines: url ? [`URL: ${url}`] : [],
    }
  }

  if (action === "local_address") {
    const url = text(metadata.url) || resources[0] || ""
    const from = text(metadata.redirectedFrom)
    return {
      icon: "%",
      title: `Open an address on this computer or its network: ${resources[0] ?? url}`,
      lines: [...(url ? [`URL: ${url}`] : []), ...(from ? [`${from} redirects there.`] : [])],
    }
  }

  if (action === "websearch") {
    const query = text(input.query) || text(metadata.query)
    const title = webSearchProviderLabel(metadata.provider)
    return {
      icon: "◈",
      title: query ? `${title} "${query}"` : title,
      lines: query ? [`Query: ${query}`] : [],
    }
  }

  if (action === "lsp") {
    const file = text(input.path)
    const operation = text(input.operation) || "request"
    const line = finiteNumber(input.line)
    const character = finiteNumber(input.character)
    const position = line !== undefined && character !== undefined ? `${line}:${character}` : undefined
    return {
      icon: "→",
      title: `LSP ${operation}${file ? ` ${formatPath(file)}${position ? `:${position}` : ""}` : ""}`,
      lines: [
        ...(input.operation ? [`Operation: ${operation}`] : []),
        ...(file ? [`Path: ${formatPath(file)}`] : []),
        ...(position ? [`Position: ${position}`] : []),
      ],
    }
  }

  if (action === "external_directory") {
    const raw = text(metadata.parentDir) || text(metadata.filepath) || resources[0] || ""
    const directory = wildcardDirectory(raw)
    // What is meant to be reached; the resource is only its folder.
    const paths = Array.isArray(metadata.paths) ? metadata.paths.filter((item) => typeof item === "string") : []
    return {
      icon: "←",
      title: `Access external directory ${formatPath(directory)}`,
      lines: (paths.length > 0 ? paths : resources).map((item) => `- ${visible(item)}`),
    }
  }

  if (action === "rufa_coder_api") {
    const req = dict(metadata.input)
    const target = text(req.method) && text(req.url) ? `${text(req.method)} ${text(req.url)}` : resources[0] || ""
    const directory = text(req.directory)
    const body = text(req.body)
    return {
      icon: "%",
      title: target ? `Rufa Coder API ${target}` : "Rufa Coder API",
      lines: [
        ...(target ? [`Request: ${target}`] : []),
        ...(directory ? [`Directory: ${formatPath(directory)}`] : []),
        ...(body ? [`Body: ${body}`] : []),
      ],
    }
  }

  if (action === "handoff") {
    const message = text(metadata.message) || text(input.message)
    return {
      icon: "→",
      title: "Send to main agent",
      lines: message ? message.split("\n") : [],
    }
  }

  if (action === "artifact_publish") {
    return {
      icon: "↑",
      title: `Publish "${text(metadata.title)}" to ${text(metadata.destination)} (${text(metadata.visibility)})`,
      lines: [],
    }
  }

  if (action === "doom_loop") {
    return {
      icon: "⟳",
      title: "Continue after repeated failures",
      lines: ["This keeps the session running despite repeated failures."],
    }
  }

  return {
    icon: "⚙",
    title: `Call tool ${source.action}`,
    lines: [`Tool: ${source.action}`],
  }
}

function wildcardDirectory(value: string) {
  const wildcard = value.indexOf("*")
  if (wildcard === -1) return value
  const prefix = value.slice(0, wildcard)
  if (/^[\\/]+$/.test(prefix) || /^[A-Za-z]:[\\/]$/.test(prefix)) return prefix
  return prefix.replace(/[\\/]+$/, "")
}

/** The tool of an MCP server or a plugin that a question is about; see ExternalTool in core. */
function externalTool(value: unknown) {
  const metadata = dict(value)
  const tool = text(metadata.tool)
  const owner = text(metadata.server)
    ? `MCP server ${name(metadata.server)}`
    : text(metadata.plugin)
      ? `plugin ${name(metadata.plugin)}`
      : undefined
  if (!tool || !owner) return
  return { title: `${name(tool)} of ${owner}` }
}

const name = (value: unknown) => visible(JSON.stringify(text(value)))

export function permissionAlwaysLines(input: {
  action: string
  save?: ReadonlyArray<string>
  metadata?: unknown
}): string[] {
  const save = input.save ?? []
  const external = externalTool(input.metadata)
  if (external)
    return [
      "This will always allow this one tool for this project, whatever it is called with.",
      `- ${external.title}`,
      "Other tools, and a tool of the same name elsewhere, still ask.",
    ]
  if (input.action === "protected_edit")
    return ["This will always allow changes to these files for this project.", ...save.map((item) => `- ${item}`)]
  if (save.length === 1 && save[0] === "*") {
    return [`This will always allow ${input.action} for this project.`]
  }
  return ["This will always allow the following patterns for this project.", ...save.map((item) => `- ${item}`)]
}

export function permissionOptionLabel(option: "once" | "always" | "reject" | "confirm" | "cancel") {
  if (option === "once") return "Allow once"
  if (option === "always") return "Always allow"
  if (option === "reject") return "Reject"
  if (option === "confirm") return "Confirm"
  return "Cancel"
}

function normalizeInput(action: string, value: unknown): Dict {
  const input = dict(value)
  const path = text(input.path) || text(input.filePath) || text(input.filepath)
  const agent = text(input.agent) || text(input.subagent_type)
  return {
    ...input,
    ...(["read", "edit", "protected_edit", "list", "lsp"].includes(action) && path ? { path } : {}),
    ...(action === "subagent" && agent ? { agent } : {}),
  }
}

function dict(value: unknown): Dict {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  return value as Dict
}

function text(value: unknown) {
  return typeof value === "string" ? value : ""
}
