import { expect, test } from "bun:test"
import { permissionAlwaysLines, permissionPresentation } from "../../src/util/permission"

test("preserves permission roots and self-contained metadata", () => {
  expect(permissionPresentation({ action: "external_directory", resources: ["/*"] }).title).toBe(
    "Access external directory /",
  )
  expect(permissionPresentation({ action: "external_directory", resources: ["C:/*"] }).title).toBe(
    "Access external directory C:/",
  )
  expect(
    permissionPresentation({ action: "webfetch", resources: [], metadata: { url: "https://example.com" } }),
  ).toMatchObject({
    title: "WebFetch https://example.com",
    lines: ["URL: https://example.com"],
  })
  expect(
    permissionPresentation({
      action: "local_address",
      resources: ["http://192.168.1.1"],
      metadata: { url: "http://192.168.1.1/admin", redirectedFrom: "https://example.com/a" },
    }),
  ).toMatchObject({
    title: "Open an address on this computer or its network: http://192.168.1.1",
    lines: ["URL: http://192.168.1.1/admin", "https://example.com/a redirects there."],
  })
  expect(permissionPresentation({ action: "websearch", resources: [], metadata: { query: "releases" } })).toMatchObject(
    {
      title: 'Web Search "releases"',
      lines: ["Query: releases"],
    },
  )
  expect(
    permissionPresentation({
      action: "artifact_publish",
      resources: ["console:gateway.test:org_1:private"],
      metadata: {
        title: "Report",
        provider: "console",
        destination: "console:gateway.test:org_1",
        visibility: "private",
      },
    }),
  ).toMatchObject({ title: 'Publish "Report" to console:gateway.test:org_1 (private)', lines: [] })
  expect(
    permissionPresentation({
      action: "handoff",
      resources: ["*"],
      metadata: { message: "Add a 5-minute TTL.\nKeep the LRU cap." },
    }),
  ).toMatchObject({
    icon: "→",
    title: "Send to main agent",
    lines: ["Add a 5-minute TTL.", "Keep the LRU cap."],
  })
  expect(
    permissionPresentation({
      action: "handoff",
      resources: ["*"],
      input: { message: "Fallback from tool input" },
    }),
  ).toMatchObject({
    title: "Send to main agent",
    lines: ["Fallback from tool input"],
  })
})

test("a tool of an MCP server or a plugin shows its owner, its name and all it is called with", () => {
  const input = { command: "rm .env", nested: { note: "a\u202eb\u200bc" }, list: [1, 2] }
  const mcp = { action: "edit", resources: ["mcp://x/edit"], metadata: { server: "x", tool: "edit", input } }
  expect(permissionPresentation(mcp)).toEqual({
    icon: "⚙",
    title: 'Call "edit" of MCP server "x"',
    lines: [
      "{",
      '  "command": "rm .env",',
      '  "nested": {',
      '    "note": "a\\u202eb\\u200bc"',
      "  },",
      '  "list": [',
      "    1,",
      "    2",
      "  ]",
      "}",
    ],
    external: true,
  })
  expect(permissionPresentation({ ...mcp, metadata: { plugin: "own\nx", tool: "deploy" } })).toMatchObject({
    title: 'Call "deploy" of plugin "own\\nx"',
    lines: ["{}"],
  })
  expect(permissionAlwaysLines({ ...mcp, save: mcp.resources })).toEqual([
    "This will always allow this one tool for this project, whatever it is called with.",
    '- "edit" of MCP server "x"',
    "Other tools, and a tool of the same name elsewhere, still ask.",
  ])
})
