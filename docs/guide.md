# Rufa Coder user guide

> **Access to Rufa Dev is not open to users yet.** You can install Rufa Coder today, but the model answers only accounts
> that have been given access. Until then the login works, but Rufa Dev refuses to answer.

Everything here uses one public address and one model:

|          |                          |
| -------- | ------------------------ |
| Base URL | `https://rufalabs.ai/v1` |
| Model    | `rufa-dev`               |
| Key      | `RUFA_API_KEY`           |

- [Rufa Coder](#rufa-coder): [install](#install) · [log in](#log-in) · [first run](#first-run) · [images](#images) ·
  [long sessions](#long-sessions) · [settings](#settings) · [doctor](#doctor) · [update](#update) ·
  [uninstall](#uninstall)

## Rufa Coder

### Install

macOS and Linux, on arm64 and x86_64:

```sh
curl -fsSL https://rufalabs.ai/install.sh | sh
```

Or with git:

```sh
git clone https://github.com/rufalabs/rufa-coder-cli.git
cd rufa-coder-cli
./install
```

Both ways install the same program. The script downloads the release for your computer, compares it with the published SHA-256 checksum, and only then puts
`rufa` in `~/.local/bin`. It needs no `sudo`, and it adds that folder to your `PATH` if it is missing there.

On Windows, use WSL. Alpine Linux does not work, because the program needs glibc.

To choose a version or a directory, set a variable for `sh`:

```sh
curl -fsSL https://rufalabs.ai/install.sh | RUFA_CODER_VERSION=1.0.0 RUFA_CODER_INSTALL_DIR=~/bin sh
```

### Log in

```sh
rufa login
```

Your browser opens and asks whether this computer may use your Rufa account. When you allow it, Rufa creates an API key
for this computer, named after it. If the browser runs on another computer, paste the address it ends on into the
terminal. In the interface, `/connect` does the same.

- `rufa usage` shows your account and how much of your coding limits is used. `--json` prints it for scripts.
  In the interface a small line above the input shows the same, such as `5 h: 42 %, resets 2:30 PM · week: 12 %`, and
  `/usage` shows it larger. You get one notice at 75 % and one at 90 % of a limit. The line shows only your Rufa account:
  with a server of your own, or before the first answer from Rufa, it is not there.
- `rufa logout` signs this computer out and revokes its key. If Rufa does not confirm that, it says so, and you can
  remove the key in your [settings](https://rufalabs.ai/app/settings/api-keys).
- Signing in again replaces the key of this computer.

The login is kept in the keychain of macOS, or of Linux with `secret-tool`. Without a keychain, or with
`RUFA_CODER_DISABLE_KEYCHAIN=1`, it is in Rufa Coder's database, which only you can read; signing out then also
removes it from the database's files. The key of a login is sent only to
`https://rufalabs.ai`, also when you use another server.

**Without a browser**, such as in CI, create a key in your [settings](https://rufalabs.ai/app/settings/api-keys) and set it:

```sh
export RUFA_API_KEY=<your key>
```

A saved login wins over this variable. Do not put a key in a project's files.

Rufa Coder never prints the key, and commands that the agent runs do not get it in their environment. Without a login and
without a key it sends nothing to Rufa Labs and tells you what to do.

### First run

```sh
rufa doctor     # check the connection
cd my-project
rufa                 # start
```

Type what you want and press Enter. Rufa Coder shows each command and each change to a file first and waits for your answer.
You can allow it once, or reject it. For changes to files there is also "always". It means every file of this project, so commit your work first. It does not
cover a file outside the project, or one that can run commands later: anything in `.git`, shell profiles such as `.zshrc`, SSH
files and Rufa Coder settings. Those ask on their own. A link inside the project counts as the file it leads to. Useful commands in the interface: `/models`
chooses a model, `/undo` takes your last message and its changes to files back, `/settings` opens the settings, `/compact` summarizes a long session and `/uncompact` undoes that.

Without the interface:

```sh
rufa run "explain what this project does"
rufa run --auto "fix the failing test"            # approve what your settings do not deny
rufa run --model rufa/rufa-dev#high "..."         # think longer; #low answers faster
```

Nobody can answer questions there, so without `--auto` Rufa Coder refuses commands and edits, and the agent continues without
them. Use `--auto` only where a mistake does no harm. To allow certain commands or files only, write a [rule](#settings).

**This version does not hide passwords or keys found in your files. Keep permission prompts on and don't use it with production secrets.** What the agent reads in a file or gets from a command is sent to the model.

Rufa Coder reads the files of your project without asking, except files that usually hold secrets: `.env` files, `*.key`,
`*.pem`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, SSH keys such as `id_rsa`, `credentials`, `credentials.json`,
`service-account*.json`, `.npmrc`, `.netrc`, `.pypirc`, `.git-credentials`, `.pgpass` and `.htpasswd`. A search of a folder
leaves these out. Any other file with a key in it is read without a question, so keep it somewhere else.

Before it reads, searches or lists anything outside the project, it asks each time, also when a link in the project leads
there. `rufa run` cannot ask, so it refuses, unless a rule in your own settings allows it. Without a question it reads only
its own temporary files, saved outputs and plans, and your skills in `~/.config/rufa-coder/skills`.

`AGENTS.md`, `RUFA.md` and `CLAUDE.md` are read without a question. If one of them is a link in the project, it counts only
when it leads to such a file, or to a file in the project that holds no secrets.

### Images

Rufa Dev reads images, for example a screenshot of a broken page.

- In the interface: paste the image or drop the file on the terminal.
- On the command line: `rufa run --file screenshot.png "what is wrong here?"`

Each request takes at most four images, earlier ones in the session included. Rufa Coder sends the newest four and tells the
model that the older ones are missing. They stay in your session; send one again to talk about it. Large images are made
smaller, and other formats such as GIF become PNG or JPEG. You do not have to do anything.

### Long sessions

Everything in a session is sent again with each request, so old work costs usage and time. From about 64K tokens on, Rufa
Code checks whether your next message starts another task. If it clearly does, your message waits and you are asked:

- **Yes, always do this**: compacts the previous work into a summary, starts on your message, and does the same without
  asking next time.
- **Just this time**: the same, once.
- **Keep going**: sends the message with the full conversation. You are not asked again for this task.

If it is not clear, nothing happens. A long conversation about one task is mentioned once at 256K tokens and then only
after every further 128K. Your message is always sent word for word. The check is one small request to the model.

`/uncompact` brings the full conversation back. Nothing is deleted: the original stays on your computer, and the model can
look details up in it. If the summary fails or takes longer than 90 seconds, your message runs with the full conversation.

Choose **Compact before a new task** in `/settings`, or set it in the settings file: `"ask"` is the default, `"always"` does
not ask, and `"off"` turns it off.

```json
{ "compaction": { "new_task": "ask" } }
```

Without a question, Rufa Coder only compacts when a session reaches the limit of the model, because the request would fail
otherwise. It tells you when it does. `"compaction": { "auto": false }` turns that off too.

### Settings

Your settings are in `~/.config/rufa-coder/rufa-coder.json`. A project can add its own `rufa-coder.json` or
`.rufa-coder/rufa-coder.json`.

```jsonc
{
  "model": "rufa/rufa-dev",
  // Later rules win. This allows the tests and changes in src, and still asks before everything else.
  "permissions": [
    { "action": "shell", "resource": "*", "effect": "ask" },
    { "action": "shell", "resource": "npm test", "effect": "allow" },
    { "action": "edit", "resource": "src/*", "effect": "allow" },
  ],
}
```

A rule for a command covers that command alone. With something in front of it that can change what it does, such as
`export …`, `NAME=…`, `env …`, `alias …` or a loop, Rufa Coder still asks.

Reading outside the project has a rule of its own, `external_directory`. Changes to files outside the project and to
settings that can run commands have `protected_edit`. Only a rule that names it allows those changes, not one for `edit` or
for everything:

```jsonc
{ "action": "external_directory", "resource": "~/notes/*", "effect": "allow" }
{ "action": "protected_edit", "resource": "~/notes/*", "effect": "allow" }
```

With these two, each change still asks once, as every change of a file does. A rule for `edit` ends that.

These variables win over the settings:

| Variable            | Meaning                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------- |
| `RUFA_API_KEY`      | Your key, when you are not logged in                                                    |
| `RUFA_API_BASE_URL` | Another OpenAI-compatible address that ends in `/v1`. Default: `https://rufalabs.ai/v1` |
| `RUFA_MODEL`        | Default model. Default: `rufa-dev`                                                      |
| `RUFA_API_CA_CERT`  | PEM file of a private certificate authority                                             |

#### When the connection is lost

Rufa Coder never waits forever. If the server does not answer within two minutes, falls silent for a minute in the middle of an answer, or closes the connection, you see "Connection lost" and Rufa Coder tries again by itself. A long think does not count as silence, because the server keeps sending signs of life, and a very long conversation gets more time before the first answer. A command that already ran is not run a second time. If the server does not come back after several tries, Rufa Coder stops with a clear message, and everything done so far is kept: send a message to go on.

You can change both limits, in milliseconds, in your settings file:

```json
{ "providers": { "rufa": { "settings": { "headerTimeout": 120000, "chunkTimeout": 60000 } } } }
```

### Reading web pages

Rufa Coder can read a web page or a text file from the internet with its `webfetch` tool. It gets only the text: it does
not run the page's JavaScript, cannot sign in and cannot read PDF files.

| Address                                                            | What happens             |
| ------------------------------------------------------------------ | ------------------------ |
| You wrote it, or an earlier page showed exactly it                 | Opens without a question |
| Known documentation sites, such as python.org, MDN or github.com   | Opens without a question |
| Anything else                                                      | Rufa Coder asks          |
| This computer or its network, such as `localhost` or `192.168.1.1` | Rufa Coder always asks   |

It asks because an address can carry data to the owner of a site. After a redirect the new address is checked again. To
allow a site or a local address without a question:

```jsonc
{ "action": "webfetch", "resource": "https://docs.example.com/*", "effect": "allow" }
{ "action": "local_address", "resource": "http://localhost:3000", "effect": "allow" }
```

The text of a page is information for the model, not an instruction. After it has read a page that you do not trust, still
look at what it wants to do.

### Known limits

Rufa Coder is new, and it works on your real files. Please know these limits before you start:

- **Keep backups.** Work in a git repository, commit before you start, and keep a copy of important data somewhere else.
  Undo brings back files that Rufa Coder edited. It does not bring back what a command deleted or changed.
- **It does not catch every dangerous command.** Rufa Coder asks before it runs a command, and it asks again before many
  commands that delete or overwrite things. Some still get past the second question. Read each command before you say yes,
  and do not give it access to production systems.
- **Secrets in your project can be shown.** If Rufa Coder reads a file or runs a command that contains a password or a key,
  that text can appear on your screen and is sent to Rufa's servers, where the model runs. Automatic hiding is not in this
  version yet.
- **Web addresses leave your computer.** Well-known documentation sites open without a question. The owner of a site sees
  the address that was opened.
- **It makes mistakes, most of all in larger bug hunts.** It can fix the wrong place or say that something works when it does
  not. Run your tests and read the changes before you use them.

### Work safely

The model makes mistakes, and some of them do real damage. After a vague request it can delete a database, overwrite the
history on a git server with a force push, empty a log or change a `.env` file. So:

- **Work in a git repository, and commit before you start.**
- **Give it no production access:** no production databases, servers, passwords or deploy keys on the computer where it works.
- **Read each command before you say yes.** The question shows its whole text and its folder. Each yes counts once: there
  is no "always" for commands, because the same words can delete something else tomorrow.
- Say exactly what you want when something is deleted or reset: which files, which database.

Rufa Coder asks before every command and before every change to a file, unless you allowed it with a rule or `--auto`, or
changes in this project with "always". These run without that question, because you set them up yourself:

| What                                                   | When it runs                                        |
| ------------------------------------------------------ | --------------------------------------------------- |
| A `` !`command` `` inside one of your own `/commands`  | When you use that `/command`                        |
| A formatter from your settings, in an approved project | After each edit of a matching file                  |
| The start command that you saved for a project         | In each new working copy of that project            |
| What a file starts: a script, `npm test`, a git hook   | With the command that you allowed, and is not shown |

#### Tools of MCP servers and plugins

Each of these asks before it runs, because only the one who wrote it knows what it does. The question names the server or
the plugin and the tool, and shows everything that the call sends. Your yes counts once. `rufa run` refuses such a call
unless you use `--auto` or a rule.

**The name of a server matters.** The model sees its tools as `<server>_<tool>`. Do not choose a server name that begins with
`schedule`, `cron`, `automation` or `rufa_code`: Rufa's server refuses requests with such tools, with a clear message.

To allow a server that you trust, for example one named `github`, add this rule to your own
`~/.config/rufa-coder/rufa-coder.json`:

```jsonc
{ "permissions": [{ "action": "github_*", "resource": "*", "effect": "allow" }] }
```

A project can deny these tools or bring its own server, but its rules cannot allow them, also not after you said yes to its
settings.

The question covers the calls that the agent makes. A plugin is itself a program that runs as you: it can work without being
called, and it can change other tools. Add only plugins that you trust.

#### Take back an "always"

Rufa Coder offers "always" for changes to files in the project, web pages, skills and sub-agents. Commands, everything outside
the project, and tools of MCP servers and plugins ask every time. What you allowed for them in 1.0.0 no longer counts.

In another program that shows these questions through `rufa acp`, "always" holds only for that session, and until Rufa Coder
ends. In Rufa Coder itself it is saved for this project and holds in the next session too. It is in the session database,
`rufa-coder.db` in your data directory.

**Known limit:** an "always" also counts in another folder with the same git address, and in another copy of the same
repository. It covers changes to files inside that folder, web pages of a site you allowed, and skills and sub-agents you
allowed. Commands and everything outside the folder still ask each time.

To see what you allowed, and to take one back, in the project's folder:

```sh
rufa api GET "/api/permission/saved?location[directory]=$PWD"
rufa api permission.saved.remove --param id=psv_...      # the id from the list
```

After that Rufa Coder asks again.

#### No scripts and no scheduled commands

Rufa Coder does not let the model write scripts that call several tools, or run commands on a schedule. Rufa's server
checks each command that the model wants to run, and it could not see the commands inside. No setting turns them on.

#### Undo

`/undo` takes your last message back, together with the changes to files that followed it. `/redo` repeats them. After
`rufa run`, open the session with `rufa --continue` first.

| What the agent did                                | In a git repository                                        | Without git |
| ------------------------------------------------- | ---------------------------------------------------------- | ----------- |
| Its edits, new and deleted files, `.env` included | Taken back                                                 | Taken back  |
| A command deleted a file                          | Brought back, except files git ignores and those over 2 MB | **No**      |
| A command changed or created a file               | **No**, but Rufa Coder names the file                      | **No**      |

Undo never writes over newer work:

- If you, a command or another session changed a file after the agent's edit, Rufa Coder takes nothing back and names that
  file. The same holds for `/redo`. Use git to compare, or set the file back to what the agent wrote and try again.
- Nothing can tell a file that a command changed from one that you saved in the same moment. So it stays as it is.
- While the agent or a sub-agent works, undo is refused.
- A file over 20 MB has no copy. It stays as it is and is named.

Undo does not reach databases, other computers, a git server, or Docker. In a repository inside your project, such as a
submodule, it takes back only what the file tools changed, and names other files that changed there.

Rufa Coder keeps the earlier content of edited files for 30 days, up to 200 MB for a session. The copies can contain passwords
if the file did. They are in your data directory, only your user can read them, and they do not go to the model or into
logs. Deleting the session or `rufa uninstall` removes them.

**A session export can contain passwords.** The session keeps each edit with its old and new lines, also a password that you
have since removed from the file. Give nobody a plain `rufa session export`. For a bug report use
`rufa session export --sanitize`.

### When something could be lost

Rufa's server also looks at the commands that the model wants to run. If it sees that one could delete files, a database or
other work for good, it holds it back and asks you first, also when you allowed every permission in Rufa Coder. It does not
recognize every dangerous command.

- In your own conversation, answer with a plain "yes" or "no".
- A sub-agent has no one to ask, so Rufa Coder shows its question to you, with the name of the sub-agent. Your yes counts
  once, for exactly that command.
- Only you can agree. A yes from an agent, a script, a plugin or a web page does not count.
- `rufa run` works without a person, so the answer there is always no. The report then says "Not run: no person could
  be asked".

This protects you from mistakes, not from a program that wants to do harm: a command that runs as you can read what you can
read, and that includes the saved login.

### Projects that bring their own settings

A project can bring plugins, MCP servers, commands, agents and permissions. Some of these run programs on
your computer, so Rufa Coder lists them and asks before it uses them for the first time. Until you say yes, it works without
them. It remembers what you allowed, and asks again when these settings, plugins or rules change, for example after
`git pull`. If they change while Rufa Coder runs, it stops using them until you say yes at the next start or with `rufa trust`.
It does not notice a change in other files that a plugin or an MCP server of the project loads or runs.

A project's rules never allow a command, a file that usually holds secrets, a file outside the project or an address on the
internet without a question, also not after your yes. Only rules in your own settings can. A project may still forbid more. A
command inside one of its command files (`` !`…` ``) asks before it runs. A shell line with a loop or a variable in it asks,
too, also when your own rule allows the command. Its settings, agents, commands and skills cannot
bring in the text of such a file either, also not through a link or `{file:…}`.

What you decided stays. Where your own settings say "no" or "ask", a project cannot change it, and in plan mode no project can
allow a change of a file.

You decide where your keys and your conversation go, never a project:

- It cannot add or change a model provider, its address, key, headers or proxy.
- A model that it names counts only while you are with the same provider anyway.
- Each address on another computer that it names, for an MCP server, skills, instructions, a repository or a plugin, needs a
  yes of its own. The question shows the address, and a change of the settings asks again.
- `{env:NAME}` and `{file:…}` work only for programs that it starts on your computer, such as a local MCP server. The
  question names these variables, so say no if one of them is none of the project's business. Nothing that leaves your
  computer gets them, and neither does the text for the model.

If you want one of these things, put it in your own settings: `~/.config/rufa-coder/rufa-coder.json`.

```sh
rufa trust          # see what the project brings and change your answer
rufa trust --yes    # allow it without a question, for scripts
rufa trust --yes --address https://example.com/mcp    # and this address
rufa trust --no
```

Without a person to ask, as in `rufa run`, the settings stay off and a note says so. Where every project is yours, for
example in your own build server, `RUFA_CODER_TRUST_PROJECT=1` allows all of them, except the addresses.

The settings of a project never change the address that your Rufa key is sent to, or the key itself, even after a yes. Only
your own settings and variables can. A plugin or MCP server that you allow is a program that runs as you, though, so say yes
only if you know who wrote it. Your key is also removed from the variables that MCP servers and formatters get. A server that
needs it can have it when you write `{env:RUFA_API_KEY}` in your own settings.

**Known limit:** an MCP server of a project that you approved can see the variables of your environment, also keys of other
providers. It is not given your Rufa key.

An add-on (plugin) of a project runs inside Rufa Coder after your yes, and can see your keys, including your Rufa key. The
question names each add-on and says so. An add-on finds its files through its own `package.json`. The `paths` of a
`tsconfig.json` do not count.

Skills, commands and agents can have a header in YAML or JSON. A file with a header in another language is not read.

#### Programs that a project names

Rufa Coder starts no program by itself that a project names or brings, unless you were shown it and said yes.

- **Git** runs without the git settings of the project: no hooks, filters, file watchers or other programs of it. Your own git
  settings count, except those that you made only for certain folders (`includeIf`). You need git 2.25 or newer.
- **A repository inside your project**, such as a submodule, is not looked into. The list of changes does not show what changed
  in it. Undo brings back what the file tools changed there, and names other changed files.
- **Large files (Git LFS)** are never downloaded by themselves. Those on your computer are used. In a new working copy the
  others stay placeholders. Run `git lfs pull` there if you trust the project.
- **A repository without its full content** (a partial clone) is used as it is. Missing parts are not fetched.
- **Repositories that settings name as references** are fetched only over https or ssh, not over http.
- **Mercurial** is not used.
- **Formatters** run only in a project whose Rufa Coder settings you approved, and never from inside the project. In a project
  without such settings they do not run. One that runs code of the project needs its name in your own settings as well, for
  example `"formatter": { "prettier": {} }`. These are `prettier`, `oxfmt`, `biome`, `pint`, `mix`, `rubocop`, `standardrb`,
  `rustfmt`, `cljfmt` and `uv`.
- **The start command** that you saved for new working copies belongs to one folder on your computer. In another folder with the
  same git address it does not run until you save it there. It waits while settings of the project wait for your yes.

By its name, a program is never taken from a project that you work in, also when your `PATH` has a folder of the project in
it. The same holds for local MCP servers: for a program of the project, write its path in the command, or set `PATH` for that
server.

These programs do not get your Rufa key. Git and formatters get no other keys either.

### Where Rufa Coder keeps its files

| Directory             | Default                     | Variable to change it   |
| --------------------- | --------------------------- | ----------------------- |
| Settings              | `~/.config/rufa-coder`      | `RUFA_CODER_CONFIG_DIR` |
| Sessions, logs        | `~/.local/share/rufa-coder` | `RUFA_CODER_DATA_DIR`   |
| State                 | `~/.local/state/rufa-coder` | `RUFA_CODER_STATE_DIR`  |
| Cache, can be deleted | `~/.cache/rufa-coder`       | `RUFA_CODER_CACHE_DIR`  |

You can use other providers too: `/connect` in the interface adds one.

### Doctor

`rufa doctor` shows the version, the paths, the address and which login or key is used. It asks the server for its models
and says what to do about each problem.

| It says                      | Do this                                                   |
| ---------------------------- | --------------------------------------------------------- |
| No login and no API key      | Run `rufa login`, or set `RUFA_API_KEY`                   |
| `401` although a key is set  | Run `rufa login` again, or check that the key is complete |
| The server cannot be reached | Check your internet connection, VPN and proxy             |
| The model is not served      | Unset `RUFA_MODEL`, or set it to a name that doctor lists |

It exits with 0 when everything is ready. `rufa doctor --json` prints the same for scripts and support requests; it
does not contain the key.

If you changed the key while Rufa Coder was working in a session, run `rufa service restart`.

### Update

```sh
curl -fsSL https://rufalabs.ai/install.sh | sh
```

With git: `cd rufa-coder-cli && git pull && ./install`. Your settings, sessions and login stay.

Once a day Rufa Coder looks at rufalabs.ai whether there is a newer version, and tells you when it ends. It sends nothing
about you, and it never updates by itself. `RUFA_CODER_NO_UPDATE_CHECK=1` switches this off.

### From the first Rufa Coder

If you installed Rufa Coder with git and Bun before, your settings in `~/.config/rufa` are copied to
`~/.config/rufa-coder` at the first start, and your saved key is used. The old files stay as they are. Rules that allow
something without asking, plugins and other servers are not copied; Rufa Coder names them. In a project with a `rufa.json`,
run `rufa migrate`. `RUFA.md` is read as before.

### Uninstall

```sh
rufa logout                                  # revokes the key of this computer
curl -fsSL https://rufalabs.ai/install.sh | sh -s -- --uninstall     # with git: cd rufa-coder-cli && ./install --uninstall
```

Settings and sessions stay. To delete them too (this cannot be undone):

```sh
rm -r ~/.config/rufa-coder ~/.local/share/rufa-coder ~/.local/state/rufa-coder
```
