import { expect, test } from "bun:test"
import { EOL } from "node:os"
import type { IntegrationInfo } from "@rufa-coder/client"
import { formatConnections } from "../src/commands/handlers/auth/list"
import { loginChoices } from "../src/commands/handlers/auth/login"

const integration = (value: Partial<IntegrationInfo> & Pick<IntegrationInfo, "id" | "name">): IntegrationInfo => ({
  methods: [{ type: "key" }],
  connections: [],
  ...value,
})

test("ranks popular providers ahead of MCP servers while keeping stable login IDs", () => {
  expect(
    loginChoices([
      integration({ id: "mistral", name: "Mistral" }),
      integration({ id: "github-copilot", name: "GitHub Copilot" }),
      integration({ id: "anthropic", name: "Anthropic" }),
      integration({ id: "openai", name: "OpenAI" }),
      integration({ id: "google-ai-plan", name: "Google AI Ultra plan" }),
      integration({ id: "linear", name: "Linear", metadata: { source: "mcp" } }),
      integration({ id: "github", name: "GitHub", metadata: { source: "mcp" } }),
      integration({ id: "unused", name: "Unused", methods: [{ type: "env", names: ["UNUSED_KEY"] }] }),
    ]),
  ).toEqual([
    { value: "google-ai-plan", label: "Google AI Ultra plan", category: "Popular", connected: false },
    { value: "openai", label: "OpenAI", category: "Popular", connected: false },
    { value: "anthropic", label: "Anthropic", category: "Popular", connected: false },
    { value: "github-copilot", label: "GitHub Copilot", category: "Popular", connected: false },
    { value: "github", label: "GitHub", category: "MCP", connected: false },
    { value: "linear", label: "Linear", category: "MCP", connected: false },
    { value: "mistral", label: "Mistral", category: "Services", connected: false },
  ])
})

test("formats active markers and needs_auth status in auth list output", () => {
  const lines = formatConnections([
    integration({
      id: "rufa-coder",
      name: "Rufa Coder",
      connections: [
        { type: "credential", id: "cred_1", label: "Acme", method: "oauth" },
        {
          type: "credential",
          id: "cred_2",
          label: "Personal",
          method: "oauth",
          status: { status: "needs_auth", message: "Session expired" },
        },
      ],
    }),
    integration({
      id: "anthropic",
      name: "Anthropic",
      connections: [{ type: "credential", id: "cred_3", label: "Anthropic", method: "key" }],
    }),
  ]).split(EOL)

  expect(lines[0]).toMatch(/^Rufa Coder\s+Acme\s+stored \(active\)$/)
  expect(lines[1]).toMatch(/^Rufa Coder\s+Personal\s+stored \(re-auth required: Session expired\)$/)
  expect(lines[2]).toMatch(/^Anthropic\s+Anthropic\s+stored$/)
})
