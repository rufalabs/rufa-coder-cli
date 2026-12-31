**Rufa Coder 1.0.0**, the coding agent for your terminal by Rufa Labs, made for our model Rufa Dev.

Install or update, in one of two ways:

```sh
curl -fsSL https://rufalabs.ai/install.sh | sh
```

```sh
git clone https://github.com/rufalabs/rufa-coder-cli.git && cd rufa-coder-cli && ./install
```

Then run `rufa login`. You need a Rufa Coder package or the free trial.

**This version does not hide passwords or keys found in your files. Keep permission prompts on and don't use it with production secrets.**

**The model makes mistakes, and some do real damage.** Work in a git repository, commit first, and give it no production
access.

- **Log in with your Rufa account.** `rufa login` opens the browser, `rufa usage` shows what is left of your limits, and
  `rufa logout` signs out.
- **Commands and edits ask first**, unless you allow them with "always", a rule or `--auto`. So does each tool of an MCP
  server or a plugin, and each web page you did not name.
- **Undo.** `/undo` takes your last message back, together with the agent's edits. It never writes over a change that you
  made afterwards. It does not reach databases, servers or files that a command changed.
- **Long sessions cost less.** When your next message starts another task, Rufa Coder offers to compact the earlier work.
- **Did you use the first Rufa Coder?** Your settings and your key are copied at the first start. The old files stay.

Good to know:

- Scripts that the model writes to call several tools, and scheduled tasks, are not part of Rufa Coder.
- Linux needs glibc, so Alpine does not work. On Windows, use WSL.
