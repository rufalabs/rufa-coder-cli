**Rufa Coder 1.0.3**, the coding agent for your terminal by Rufa Labs, made for our model Rufa Dev.

**Open only projects from people you trust. Do not open folders you downloaded from strangers.**

Install or update, in one of two ways:

```sh
curl -fsSL https://rufalabs.ai/install.sh | sh
```

```sh
git clone https://github.com/rufalabs/rufa-coder-cli.git && cd rufa-coder-cli && ./install
```

Then run `rufa login`. You need a Rufa Coder package or the free trial.

**After the update, close all Rufa Coder windows and restart programs that use Rufa Coder, such as T3 Code. Until then, they
can go on with the old version. Let running tasks finish first.**

**In 1.0.0 and 1.0.1, a prepared project could run its own code on your computer as soon as you opened it, without a question.
1.0.2 closes every way that we know of. Please update now.**

If you have opened projects from people you don't trust with 1.0.0 or 1.0.1, update first. Then run `rufa logout` and
`rufa login` on that computer: your old key stops working. If `rufa logout` says that Rufa did not confirm this, or if you
made a key yourself, revoke the key in the Arena under Settings → Authentication → API keys. Such code could also read other
keys and files on that computer, so change those keys too.

**New in 1.0.3**

- **Clearer keys in the permission question.**

**New in 1.0.2**

- **Code of a project.** Opening a project no longer runs code from its files. Skills, commands and agents can only have a
  header in YAML or JSON. Add-ons of a project still run only after your yes.
- **Programs by their name.** A program that Rufa Coder starts by itself is never taken from a project that you work in, also
  when your `PATH` has a folder of the project in it. This also holds for local MCP servers: for a program of the project,
  write its path in the command.
- **Path aliases in add-ons.** An add-on can no longer use the `paths` of a `tsconfig.json`. Use `imports` in its
  `package.json` instead.
- **The start command that you saved for new working copies** belongs to the folder where you saved it. If it does not run any
  more, save it once more there.
- **The installer** says when there were too many downloads at the same time, and which computers have no version yet.

**New in 1.0.1.** Rufa Coder now checks a file again right before it writes. If you changed it in the
meantime, it leaves your version alone and asks again.

- **Full disk.** If a file cannot be written completely, the old file stays as it was. If that is not possible, the
  message says where the copy of the old text is.
- **Files outside your project.** Version 1.0.0 read files outside your project without asking. Version 1.0.1 asks each
  time, also for a link in the project that leads outside. Only a few of Rufa Coder's own files are read without a question:
  its temporary files, saved outputs, plans and your skills.
- **`.env` files and keys.** In 1.0.0, a search in your project could show the contents of `.env` files to the model
  without a question. Version 1.0.1 does not do that any more. It also asks before it reads other files that usually hold
  secrets, such as `*.key`, `*.pem`, `id_rsa` or `.npmrc`, and leaves them out of a search.
- **Every command asks.** "Always allow" is gone for commands, for files outside the project and for tools of MCP servers and
  plugins, because the same words can do something else later. In 1.0.0, "always" for one `rm` also allowed other
  deletions. What you allowed there for these no longer counts. Rules in your own settings still do.
- **The question shows more:** the whole text of the command and the folder where it runs. Read the question before you
  answer it.
- **Settings of a project.** Rufa Coder asks again when settings, plugins or rules that you allowed have changed, for
  example after `git pull`. Projects that you allowed in 1.0.0 are asked about once more. A project can no longer allow
  commands, or anything outside its folder, without a question. What you forbid, and plan mode, always win over it.
  Known limit: Rufa Coder does not notice a change in other files that a plugin or an MCP server of the project loads or runs.
- **Known limit: add-ons (plugins) of a project.** They start only after your yes. If you say yes, the code of the add-on runs
  inside Rufa Coder and can see your keys, including your Rufa key. The question tells you so.
- **Known limit: MCP servers of a project.** This is about a server of a project that you approved. It runs as you and can see
  your environment variables, including other programs' keys. It is not given your Rufa key.
- **Known limit: "always" in another copy.** An "always" also counts in another folder with the same git address, and in
  another copy of the same repository. It covers changes to files inside that folder, web pages of a site you allowed, and
  skills and sub-agents you allowed. Commands and everything outside the folder still ask each time.
  Allow only web sites that you would also trust with what you type.
- **Programs of a project.** In 1.0.0, a downloaded project could start its own programs on your computer as soon as you
  opened it, through its own settings. Version 1.0.1 stopped this for git settings, Mercurial settings and formatters.
  This changes a few things:
  - Mercurial is off. Rufa Coder treats such a folder like one without version control.
  - Git runs without the project's own git settings. Rufa Coder needs git 2.25 or newer. Your own git settings still count,
    but not those that you made only for certain folders (`includeIf`).
  - A repository inside your project, such as a submodule, is not looked into. The list of changes does not show what changed
    in it. Undo takes back only what the file tools changed there, and names other files that changed.
  - Large files (Git LFS) are never downloaded by themselves. In a new working copy, those that are not on your computer stay
    placeholders, and Rufa Coder says so.
  - In a repository that you cloned without its full content, Rufa Coder does not fetch the missing parts.
  - Repositories that settings name as references are fetched only over https or ssh, not over http.
- **Formatters** run only in a project whose Rufa Coder settings you have approved. In a project without such settings they
  do not run. A formatter that runs code of the project, such as Prettier, needs its name in your own
  settings as well.
- **Your Rufa key** is no longer given to the programs that Rufa Coder starts.
- **You decide where things go.** A project can no longer choose a model provider or change its address. Each address of an
  MCP server, a skill or a plugin that it names needs your yes. A project can no longer put variables or files of
  your computer into these addresses or into the text for the model. If a project you use stops working because of
  this, put the setting in your own settings file. The address of a skill must start with `https://`.
- **Known limit: skills.** A skill address can move from https to http. Use skill addresses only from sites you trust.
- **The installer shows how far it is** and goes on where a broken connection stopped.
- **Two sessions, one file.** A second session no longer waits without a word. It asks its own question and tells you
  that another session waits for your answer about the same file.

**This version does not hide passwords or keys found in your files. Keep permission prompts on and don't use it with production secrets.**

**The model makes mistakes, and some do real damage.** Work in a git repository, commit first, and give it no production
access.

- **Log in with your Rufa account.** `rufa login` opens the browser, `rufa usage` shows what is left of your limits, and
  `rufa logout` signs out.
- **Commands and edits ask first**, unless you allow them with a rule or `--auto`. So does each tool of an MCP server or a
  plugin, and each web page you did not name. For edits inside the project there is also "always".
- **Undo.** `/undo` takes your last message back, together with the agent's edits. It never writes over a change that you
  made afterwards. It does not reach databases, servers or files that a command changed.
- **Long sessions cost less.** When your next message starts another task, Rufa Coder offers to compact the earlier work.
- **Did you use the first Rufa Coder?** Your settings and your key are copied at the first start. The old files stay.

Good to know:

- Scripts that the model writes to call several tools, and scheduled tasks, are not part of Rufa Coder.
- For Mac with Apple chip and Linux x64. Not yet for Windows, Intel Macs, Linux on ARM or Alpine Linux. On Windows, use WSL.
