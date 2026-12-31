export * as ExternalTool from "./external.js"

/** A tool that is not part of Rufa Coder: whoever wrote it decides what a call does, so the user is asked first. */
export interface Source {
  readonly kind: "mcp" | "plugin"
  /** The MCP server's name as configured, or the plugin's ID. */
  readonly name: string
}

/** Escaped, since a saved answer is a pattern: a tool named `*` must not stand for every tool. */
const part = (value: string) => encodeURIComponent(value).replaceAll("*", "%2A")

/** One tool of one server or plugin, so that an answer for it says nothing about a tool of the same name elsewhere. */
export const resource = (source: Source, tool: string) => `${source.kind}://${part(source.name)}/${part(tool)}`

export const isResource = (resource: string) => /^(?:mcp|plugin):\/\//.test(resource)

/** What to ask before a call: `metadata` is what the question shows. */
export const request = (source: Source, tool: string, input: unknown) => ({
  resources: [resource(source, tool)],
  save: [resource(source, tool)],
  metadata: { [source.kind === "mcp" ? "server" : "plugin"]: source.name, tool, input: input ?? {} },
})
