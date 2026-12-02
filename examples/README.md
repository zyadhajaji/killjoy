# Examples

Copy-and-adapt files for connecting to KILLJOY.

| Folder | What is in it |
|---|---|
| [`mcp-clients/`](mcp-clients) | Config for adding `killjoy-mcp` to Claude Desktop, Cursor and Claude Code |
| [`agent-loop/`](agent-loop) | A runnable Node trading-agent loop (fake broker) that asks KILLJOY before every order |
| [`http-api/`](http-api) | PowerShell and curl scripts for the desktop agent's local HTTP API on `127.0.0.1:47600`, plus a rulebook that fits the free edition's 3-rule limit |
| [`rulebooks/`](rulebooks) | Four `rules.json` files for `killjoy-mcp`: prop firm evaluation, scalper, swing, strict AI agent |

## Using a rulebook

```bash
cd mcp && npm install && cd ..
node mcp/src/index.js rules set examples/rulebooks/ai-agent-strict.json
```

The first rulebook seals at once. After that, the server applies a tighter change straight
away and queues a looser one for 24 hours. All limits in these files are sample numbers in account
currency. Change them to fit your account before you seal them.

The MCP rulebooks (`rulebooks/`) and the desktop agent's rulebook
(`http-api/example-rulebook-3-rules.json`) are different formats for different programs. See
[`mcp/README.md`](../mcp/README.md) and the main [README](../README.md).
