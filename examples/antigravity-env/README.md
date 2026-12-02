# Antigravity + `smode` Fake MCP Environment

This workspace is a runnable Antigravity project environment (`.agents/mcp_config.json`) pre-configured with 3 fake stdio MCP servers wrapped behind `smode`:

- **`ops_mock`** — 100-tool mock operations MCP server (`dist/bench/mock-mcp-server.js --tool-count 100`)
- **`parity_fake`** — multimodal / structuredContent / resources / prompts fake MCP server (`tests/fixtures/parity-mock-server.mjs --mode parity`)
- **`billing_fake`** — tagged fake MCP server (`tests/fixtures/parity-mock-server.mjs --mode simple-tag --tag billing`)

When `smode enable --client antigravity --scope project` is active:
- `.agents/mcp_config.json` disables all 3 direct fake MCP servers and exposes **only** `smode` (`search` + `execute`).
- The original servers are moved into `.smode/registry.json` (with a backup under `.smode/backups/`).

## Commands

```bash
# Inspect current Antigravity config & wrapped registry
node ../../dist/cli.js scan --client antigravity --scope project
node ../../dist/cli.js status --scope project

# Disable smode and restore direct fake MCP servers
node ../../dist/cli.js disable --client antigravity --scope project

# Re-enable smode for Antigravity
node ../../dist/cli.js enable --client antigravity --scope project
```
