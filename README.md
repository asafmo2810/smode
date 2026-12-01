# smode

Automatic Code-Mode MCP wrapper for Claude Code, Codex, Antigravity, and GitHub Copilot / VS Code.

`smode` wraps your configured Model Context Protocol (MCP) servers behind two compact tools—`search` and `execute`—backed by an isolated QuickJS WebAssembly sandbox (`quickjs-emscripten`). Instead of exposing dozens or hundreds of upstream tool JSON schemas directly to the model context, `smode` enables progressive tool discovery and multi-step orchestration in sandboxed JavaScript/TypeScript.

## Requirements

- Node.js `>= 22.0.0`

## Installation & Build

```bash
npm install
npm run build
```

Optionally link the CLI globally:

```bash
npm link
```

## How It Works

When enabled for a client configuration, `smode` backs up the original config, moves the existing MCP servers into a managed `smode` registry, and registers `smode serve --registry <path>` as the active MCP server exposing two tools:

1. **`search`**: Discover available wrapped MCP servers and tools.
   - Parameters: `query` (optional keyword filter), `server` (optional server filter), `detail` (`"summary"` | `"signatures"` | `"schema"`, default `"signatures"`), `limit` (default `20`, max `100`).
   - Returns compact TypeScript signatures (`mcp.<server>.<tool>(args)`) or full schemas on demand.
2. **`execute`**: Run async JavaScript/TypeScript inside an isolated QuickJS WASM sandbox (no filesystem, network, or environment variable access).
   - Parameters: `code` (async JS/TS body), `timeoutMs` (optional timeout in ms, default `30000`, max `120000`).
   - Call upstream MCP tools via `await mcp.<server>.<tool>(args)` or `Promise.all([...])`, filter/aggregate payloads in code, and `return` the concise result.

## Supported Clients & Config Paths

| Client | Project Scope | Global Scope |
| --- | --- | --- |
| **Claude Code** | `.mcp.json` | `~/.claude.json` |
| **Codex** | `.codex/config.toml` | `~/.codex/config.toml` |
| **Antigravity / Gemini** | `.agents/mcp_config.json` | `~/.gemini/antigravity/mcp_config.json`, `~/.gemini/config/mcp_config.json` |
| **GitHub Copilot / VS Code** | `.vscode/mcp.json` | `~/.copilot/mcp-config.json`, VS Code User `mcp.json` |

## CLI Usage

```bash
# Discover MCP configs across supported clients
smode scan [--client all|claude|codex|antigravity|copilot] [--scope all|project|global]

# Wrap configured MCP servers with smode (supports --dry-run and --exclude)
smode enable [--client ...] [--scope all|project|global] [--exclude name1,name2] [--dry-run]

# Restore original MCP server entries from the registry
smode disable [--client ...] [--scope all|project|global] [--dry-run]

# Inspect wrapped servers in the smode registry
smode status [--scope all|project|global]

# Run the stdio MCP server for a given registry
smode serve --registry <path>

# Run offline or live benchmarks
smode bench [--mode offline|live] [--provider openai|anthropic|gemini|openai-compatible] [--model <name>] [--models <m1,m2>] [--preset small|heavy] [--base-url <url>] [--scales 15,30,60,100] [--out <dir>]
```

### Examples

```bash
smode scan
smode enable --scope project --dry-run
smode enable --client claude,codex --scope global
smode disable --scope global
smode bench --mode offline --scales 15,30,60,100
smode bench --mode offline --preset heavy
```

## Development Scripts

```bash
npm run typecheck    # Run TypeScript type checking (tsc --noEmit)
npm test             # Run Vitest test suite
npm run build        # Compile TypeScript to dist/ and set executable bit on dist/cli.js
npm run bench        # Run default benchmark
npm run bench:heavy  # Run offline heavy preset benchmark
```
