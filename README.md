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
   - Parameters: `query` (optional keyword filter), `queries` (optional multi-query batch merged via RRF), `server` (optional server filter), `regex` (optional regex filter), `detail` (`"summary"` | `"signatures"` | `"schema"`, default `"signatures"`), `limit` (default `20`, max `100`), `offset` (optional pagination offset).
   - Returns compact TypeScript signatures (`mcp.<server>.<tool>(args)`) or full schemas on demand. Supports opt-in confidence-gated hybrid semantic search via `smode serve --search-mode hybrid` (or `SMODE_SEARCH_MODE=hybrid`).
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
smode serve --registry <path> [--search-mode lexical|hybrid]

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

## Benchmark Results (Tokens, Time & Price)

### Offline Protocol Benchmark (`smode` vs. Native MCP)

Measured with `npm run bench` (100 tools) and `npm run bench:heavy` (250 tools) across 5 multi-step tasks:

| Metric | 100 Tools (Native → `smode`) | 250 Tools (Native → `smode`) |
| --- | :---: | :---: |
| **Task Pass@1 / Tool Accuracy / Param Validity** | 100% → **100%** | 100% → **100%** |
| **Initial Schema Footprint (tokens)** | 17,634 → **576 (-96.7%)** | 49,578 → **576 (-98.8%)** |
| **Avg Cumulative Context (tokens / task)** | 95,299 → **3,509 (-96.3%)** | 255,019 → **3,510 (-98.6%)** |
| **Avg LLM Round-Trips / Tool Calls** | 5.0 / 4.0 → **3.0 / 2.0** | 5.0 / 4.0 → **3.0 / 2.0** |
| **Avg Payload Compression Ratio** | 1.0x → **315.3x** | 1.0x → **315.3x** |
| **Est. E2E Time w/ Small LLM** | 4.40s → **2.67s (-39.3%)** | 7.27s → **2.73s (-62.5%)** |
| **Est. Cost per 1,000 Task Runs** | $14.34 → **$0.60 (-95.8%)** | $38.29 → **$0.60 (-98.4%)** |

### Live Blind Agent Benchmark (100-Tool Fake MCP vs. `smode` Antigravity Environment)

Two blind Antigravity agents solved the same 6 tasks (indirect billing queries, near-miss lookalikes like archived vs. active invoices and postmortems vs. incidents, N+1 joins, cross-domain PR × user joins, and idiomatic SLO/runbook lookups):

| Metric | Regular MCP (100 Tools) | `smode` (`search` + `execute`) | Delta |
| --- | :---: | :---: | :---: |
| **Task Accuracy** | 6 / 6 (100%) | **6 / 6 (100%)** | Identical answers |
| **Search → Model Pick Recovery (Non-#1 Ranks)** | — | **5 / 5 (100%)** | Recovered from ranks `#2`, `#3`, `#4`, `#11` |
| **Total Context (est. tokens)** | ~113,827 | **~8,426** | **-92.6%** |
| **Wall-Clock Time (Live LLM)** | 144.9s | **55.9s** | **-61.4% (2.6x faster)** |
| **Est. Input Cost per 6-Task Run ($3 / 1M tok)** | $0.34 | **$0.025** | **-92.6%** |
| **Est. Input Cost per 6-Task Run ($15 / 1M tok)** | $1.71 | **$0.126** | **-92.6%** |

## Development Scripts

```bash
npm run typecheck    # Run TypeScript type checking (tsc --noEmit)
npm test             # Run Vitest test suite
npm run build        # Compile TypeScript to dist/ and set executable bit on dist/cli.js
npm run bench        # Run default benchmark
npm run bench:heavy  # Run offline heavy preset benchmark
```
