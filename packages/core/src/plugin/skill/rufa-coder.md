# Rufa Coder

Rufa Coder is the coding agent for the terminal by Rufa Labs. Its default model is `rufa/rufa-dev`. This skill is the
reference for questions about Rufa Coder and for editing its configuration. If it does not answer a question, read
`rufa --help` or `rufa <command> --help`, and say what you could not confirm instead of guessing. The user
guide is at <https://github.com/rufalabs/rufa-coder-cli/blob/main/docs/guide.md>.

## Access

The key comes from `RUFA_API_KEY`. Never ask for a key in the chat, print it, or write it into a project's files.
`rufa doctor` checks the address, the key and the model, and says what to do about each problem.

## CLI

Terminal and TUI preferences (`run`, `mini`, themes, input, sessions, tabs, diffs, alerts, keybindings, terminal
plugins, debugging) live in the global `~/.config/rufa-coder/cli.json` (or `$XDG_CONFIG_HOME/rufa-coder/cli.json`). There
is no project-local CLI config. `RUFA_CODER_CLI_CONFIG_CONTENT` merges inline JSON over it. Most settings are also under
`Ctrl+P` → **Open settings**.

- Do not put terminal-only settings in `rufa-coder.json(c)`.
- Keybinds are configured under `keybinds` in `cli.json`: `keybinds.leader` for the leader key, `leader.timeout` for
  timing. A value can be a string, a string array, or an object with `preventDefault`; `"none"` or `false` disables it.
  Never guess command IDs, defaults, or key syntax.

## Configuration

Server and project configuration uses JSON or JSONC. The global config is `~/.config/rufa-coder/rufa-coder.json(c)`.
Project config lives in any directory as `rufa-coder.json(c)` or `.rufa-coder/rufa-coder.json(c)`. Discovery walks from the
filesystem root down to the current directory and merges direct `rufa-coder.json(c)` files first, then
`.rufa-coder/rufa-coder.json(c)` files, so any `.rufa-coder` config overrides any direct config, and both override the
global config.

Common fields: `model`, `default_agent`, `permissions`, `agents`, `commands`, `plugins`, `providers`, `mcp`, `skills`,
`instructions`, `references`, `formatter`, `lsp`.

Config changes apply live. Rufa Coder watches config files and reloads agents, commands, skills, MCP servers, and plugins
on save, and the TUI watches `cli.json`. `/reload` forces a full reload. Don't tell the user to restart Rufa Coder after
editing config.

Preserve unrelated settings when editing, and never guess field shapes.

## MCP servers

Configured under `mcp.servers`. Prefer the CLI so unrelated config is preserved; pass `--global` unless the user wants
project-local config:

```sh
rufa mcp add <name> --global --url <remote-url>
rufa mcp list
```

Remote servers use OAuth by default. If `mcp list` shows that a server needs auth, tell the user to run `/mcps`, select
it, and sign in. Do not run `rufa mcp auth` through the shell tool: its interactive auth link can be hidden. Report
the server as awaiting sign-in until its status confirms it is connected.

Do not ask for or store an API key when OAuth is supported. For header-based auth, use `{env:MCP_API_KEY}` instead of
inline secrets.

## Plugins

Plugins add hooks, transforms, tools and TUI extensions. They are listed under `plugins`, and `rufa plugin list`,
`add`, `check`, `update` and `remove` manage them. A plugin runs with the user's permissions, so only add one the user
asked for and trusts.

## Service

Clients such as the TUI connect to a shared background service that owns sessions, config, plugins, permissions, and
tool execution. It starts automatically. Only restart it if it is stuck or unhealthy, not for config changes:

```sh
rufa service restart
rufa service status
```

## Troubleshooting

First determine whether the problem is in the client, the shared server, or one project:

- Run `rufa doctor` and `rufa service status`.
- Run `rufa --standalone` (private server) to isolate shared-service issues.
- Inspect `~/.local/share/rufa-coder/log/rufa-coder.log` (`role=cli` for client startup, `role=server` for sessions,
  providers, plugins, permissions, tools).
- Reproduce once with `RUFA_CODER_LOG_LEVEL=DEBUG` when normal logs aren't enough.
- Do not delete or edit the database, service registration, or service config while diagnosing; back up persistent data
  before inspecting it externally.
- Redact API keys, auth headers, prompts, file contents, and other sensitive data before sharing diagnostics.
