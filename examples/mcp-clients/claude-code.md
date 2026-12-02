# Claude Code

Seal your rules first (this is the human step, see [../rulebooks](../rulebooks)):

```bash
node /path/to/killjoy/mcp/src/index.js rules set rules.json
```

Then register the server:

```bash
claude mcp add killjoy -- node /path/to/killjoy/mcp/src/index.js
```

Check it with `claude mcp list`. To store rules and the journal somewhere other than
`~/.killjoy`, set `KILLJOY_HOME`:

```bash
claude mcp add killjoy -e KILLJOY_HOME=/path/to/killjoy-data -- node /path/to/killjoy/mcp/src/index.js
```

Use the same `KILLJOY_HOME` when you run `rules set`, so the server reads the rules you sealed.

On Windows, use a full path with forward slashes or escaped backslashes, for example
`C:/Users/you/killjoy/mcp/src/index.js`.
