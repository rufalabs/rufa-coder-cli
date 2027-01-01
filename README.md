# Rufa Coder

Rufa Coder is the coding agent for your terminal by [Rufa Labs](https://rufalabs.ai/code). It reads your project, edits
files, runs commands and works with **Rufa Dev**, our model for software development.

> **Rufa Coder changes and deletes files and runs commands on your computer, and it can make mistakes.** Work in a git
> repository, commit before you start, and keep backups of important data. Please read the
> [known limits](docs/guide.md#known-limits) first.

You need a Rufa account with a Rufa Coder package or the free trial.

## Install

```sh
curl -fsSL https://rufalabs.ai/install.sh | sh
```

Or with git:

```sh
git clone https://github.com/rufalabs/rufa-coder-cli.git && cd rufa-coder-cli && ./install
```

Both install the same program: one file, `rufa`, in `~/.local/bin`, after its download has been checked against the
published SHA-256 checksum. No `sudo` is needed.

|           | With curl                                                           | With git                                     |
| --------- | ------------------------------------------------------------------- | -------------------------------------------- |
| Update    | `curl -fsSL https://rufalabs.ai/install.sh \| sh`                   | `cd rufa-coder-cli && git pull && ./install` |
| Uninstall | `curl -fsSL https://rufalabs.ai/install.sh \| sh -s -- --uninstall` | `cd rufa-coder-cli && ./install --uninstall` |

Uninstalling keeps your settings and sessions.

**Systems:** Macs with an Apple chip, and Linux on x86_64 with glibc, such as Debian, Ubuntu and Fedora. Windows works only
inside WSL. Alpine Linux does not work. Macs with an Intel chip and Linux on arm64 follow.

## Log in

```sh
rufa login         # opens your browser; allow access there
rufa usage         # shows your account and how much of your limits is used
rufa logout        # signs this computer out
```

On a server or in CI, create an API key at <https://rufalabs.ai/app/settings/api-keys> and set it instead:
`export RUFA_API_KEY=<your key>`. `rufa doctor` checks the login, the connection and the model.

## First run

```sh
cd my-project
rufa
```

Type what you want and press Enter. You can paste a screenshot, choose a model with `/models` and open the settings with
`/settings`. Without the interface:

```sh
rufa run "explain what this project does"
rufa run --auto "fix the failing test"      # may edit and run commands without asking
```

When you start another task in a long session, Rufa Coder offers to compact the earlier work, so that the session costs less.
`/uncompact` brings it back.

The [user guide](docs/guide.md) covers settings, long sessions and problems.

## Safety

- **This version does not hide passwords or keys found in your files.** Keep permission prompts on and don't use it with production secrets.
  What the agent reads in a file or gets from a command is sent to the model. Rufa Coder reads the files of
  your project without asking, except files that usually hold secrets, such as `.env`, `*.key` and `*.pem`. Before it reads
  anything outside the project, it asks each time.
- **Commands and edits ask first.** Rufa Coder shows each command and each change and waits for your answer. `--auto` turns
  the questions off, so use it only where a mistake does no harm. Each tool of an MCP server or a plugin asks as well.
- **MCP servers:** do not give a server a name that begins with `schedule`, `cron`, `automation` or `rufa_code`. Rufa's
  server refuses requests with such tools, with a clear message.
- **The model makes mistakes, and some do real damage.** Work in a git repository, commit first, and give it no production
  access. `/undo` brings files back, but not a database or a git server. See [Work safely](docs/guide.md#work-safely).
- **Some files ask on their own.** "Always allow" for edits does not cover files outside the project, git hooks, shell
  profiles, SSH files and the settings of Rufa Coder.
- **Projects cannot switch things on by themselves.** When a project brings its own Rufa Coder settings, such as plugins,
  MCP servers, permissions or another model provider, Rufa Coder lists them and asks whether to use them. It asks again
  when they change, but does not notice a change in other files that a plugin or an MCP server of the project loads or
  runs. Settings of a project never change where your Rufa key is sent, and never allow a command, a file
  that usually holds secrets or an address on the internet without a question. Say yes only if you know who wrote them: a plugin is a program that runs as you, inside Rufa Coder, and it
  can see your keys, including your Rufa key.
- **Your login** is kept in the keychain of macOS or Linux, or else in a file that only you can read. It is never
  printed, and commands that the agent runs do not get it in their environment. A command you allow runs as you, though,
  and could read it like any other of your files.

## Support

Run `rufa doctor` first: it says what to do about each problem. For bugs and questions, open an
[issue](https://github.com/rufalabs/rufa-coder-cli/issues) with the output of `rufa doctor --json`, which does not
contain your key.

For questions about your account or a payment, write to <hello@rufalabs.ai>. Please report security problems there too, or
through <https://rufalabs.ai>, not in an issue.

## Build from source

With the [Bun](https://bun.sh) version that [package.json](package.json) names:

```sh
./install --from-source     # builds and installs it
./bin/rufa                  # or starts it from these files, after `bun install`
```

## Licence

Rufa Coder is not open source. You may install and use it; you may not change it, copy it into other products, sell it or
pass it on. See [LICENSE](LICENSE). It contains open-source software made by others, which stays under its own licences:
[THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES), or `rufa licenses`.
