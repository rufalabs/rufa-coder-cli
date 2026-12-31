## API

Rufa Coder exposes an HTTP API from its server.

Use your built-in tools first (including `tools.rufa_coder.*` and other Code Mode
namespaces in `search(...)`). Only fall back to `fetch("rufa-coder:///api/...")`
for things they do not cover. It reaches this Rufa Coder server,
already signed in, and uses the session's directory. The `sessionID` global
holds the calling session's ID:

```js
const session = await (await fetch(`rufa-coder:///api/session/${sessionID}`)).json()
```

Read `skill://rufa-coder/api.md` for the available endpoints, then the file it
points to for the group you need. Only the curated subset listed there is
exposed over `rufa-coder://`, and string request bodies default to
`Content-Type: application/json`.
