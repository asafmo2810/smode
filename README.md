# smode — Code-Mode MCP Wrapper

Wrap all your MCP servers behind 2 QuickJS WASM tools (`search` + `execute`). Cut live agent context by 92.6%, compress intermediate payloads 315x, and bypass 100-tool client caps—reversible in one command.

[![npm version](https://img.shields.io/npm/v/%40asafmo2810%2Fsmode)](https://www.npmjs.com/package/@asafmo2810/smode)
[![MIT License](https://img.shields.io/badge/license-MIT-blue)](https://github.com/asafmo2810/smode/blob/main/LICENSE)
[![Node ≥ 22](https://img.shields.io/badge/node-%3E%3D%2022-brightgreen)](https://nodejs.org/)
[![GitHub Actions CI](https://img.shields.io/github/actions/workflow/status/asafmo2810/smode/ci.yml?label=CI)](https://github.com/asafmo2810/smode/actions/workflows/ci.yml)

![smode terminal demo](https://raw.githubusercontent.com/asafmo2810/smode/main/docs/demo.gif)

## Installation

Requires **Node.js 22 or newer**.

### Install via npm

```bash
npm install -g @asafmo2810/smode
# or run a read-only token-tax audit directly without a global install:
npx @asafmo2810/smode audit
```

Verify the installation:

```bash
smode --help
```

### Install from source

```bash
git clone https://github.com/asafmo2810/smode.git
cd smode
npm install && npm run build && npm link
```

## Quickstart

```bash
smode audit                     # Measure your real MCP tool count & schema token tax (read-only)
smode enable --dry-run          # Preview config backup & wrapping without writing changes
smode enable                    # Wrap servers behind search + execute (undo anytime: smode disable)
smode stats                     # Track cumulative payload compression & tokens saved locally
```

Reload your MCP client after enabling or disabling. Add `--scope project` to limit the change to the current workspace. Use `--share` on `smode audit` or `smode stats` for a compact summary card. The dry run lists the servers to be wrapped and the registry path. Running without `--dry-run` creates the backup and prints its path.

## Live Blind Agent Benchmark

Two blind Antigravity agents ran the same six tasks on a 100-tool mock MCP catalog. The baseline exposed the tools directly. Wall-clock time was measured and context size was estimated.

| Metric | Direct MCP | smode | Change |
| --- | ---: | ---: | --- |
| Estimated total context tokens | ~113,827 | ~8,426 | **−92.6%** |
| Elapsed time | 144.9 s | 55.9 s | **−61.4% / 2.6x faster** |
| Estimated input cost at $3 per million tokens | $0.34 | $0.025 | **−92.6%** |
| Estimated input cost at $15 per million tokens | $1.71 | $0.126 | **−92.6%** |

**6/6 tasks correct in both runs.** With `smode`, the agent recovered in **5/5 cases** where the required tool started below rank #1, including ranks **#2, #3, #4, and #11**.

The cost estimates use flat rates for input tokens.

## Offline Protocol Benchmark

Scripted tasks against local MCP fixtures averaged **315.3x intermediate payload compression**. In these tasks, QuickJS filtered and aggregated API responses before returning the result to the agent. The `Promise.all` and batching workflows took **3.0 model round-trips per task**, down from **5.0**.

| Upstream tools | Initial schema tokens (direct → smode) | Avg. cumulative input tokens (direct → smode) |
| ---: | ---: | ---: |
| 100 | 17,634 → 634 (−96.4%) | 95,299 → 3,683 (−96.1%) |
| 250 | 49,578 → 634 (−98.7%) | 255,019 → 3,684 (−98.6%) |

```bash
npx @asafmo2810/smode bench --mode offline --scales 100,250
```

The offline benchmark needs no model credentials. It writes Markdown and JSON reports to `benchmarks/results/` by default.

Run `smode bench --preset real-world` to compare `tools/list` JSON bytes and estimated tokens for 103 tools across five local fixtures against the two-tool smode response. The preset runs locally without a browser or upstream accounts. The fixtures model these published catalogs. [Supabase](https://github.com/supabase/mcp) · [Chrome DevTools](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/docs/tool-reference.md) · [GitHub](https://github.com/github/github-mcp-server) · [Repomix](https://repomix.com/guide/mcp-server) · [Context7](https://github.com/upstash/context7)

## Why Not Just Native Tool Search?

Tool Search saves context by loading schemas on demand. `smode` also keeps raw intermediate payloads inside QuickJS, where one `execute` can filter results, run independent calls in parallel, and pass intermediate values to later calls.

| Capability | Native MCP Tool Search (Claude / Codex / Copilot) | Claude Code Experimental Code Mode | `smode` (QuickJS WASM Gateway) |
| --- | --- | --- | --- |
| Upfront schema reduction | Defers schemas until discovery. Claude Code uses `defer_loading: true`. | Exposes a code runner and discovers tools on demand | Exposes two fixed schemas for wrapped servers. `search` returns compact signatures or full schemas on request. |
| Intermediate payload compression | Discovery only. Tool results follow the client’s usual result path. | Scripts can filter tool results before returning them | QuickJS filters and combines results before returning a value to the model |
| Parallel and multi-step orchestration | The client can schedule independent calls. Tool Search itself only discovers tools. | JavaScript can chain and batch calls | `Promise.all`, dependent calls, and conditional logic in one `execute` |
| Supported clients and surfaces | Client, model, and provider support vary | Interactive Claude Code terminal, v2.1.323+. Supported cloud providers, including Bedrock, require v2.1.331+. | Any client that can launch a stdio MCP server, including Claude Code IDE and `-p` sessions and eligible Bedrock setups, Codex, Antigravity, and VS Code Copilot |
| Hard client tool caps | Client and version policies determine how many tools can be registered | Applies to Claude Code sessions | Wrapped catalogs count as two tools per gateway, fitting versions of Antigravity and Windsurf that impose a 100-tool cap |
| Prompt cache stability | Depends on the client. VS Code can keep a stable prefix with deferred tools. | Uses a compact code-tool interface. Cache behavior depends on the provider. | The input schemas stay fixed. Catalog changes can update the `search` description. Cache hits depend on the client and provider. |

[Claude Code Tool Search](https://code.claude.com/docs/en/mcp#scale-with-mcp-tool-search) · [Codex Tool Search](https://github.com/openai/codex/blob/main/codex-rs/core/src/tools/handlers/tool_search_spec.rs) · [VS Code Tool Search](https://code.visualstudio.com/updates/v1_118#_tool-search-tool) · [Claude Code Experimental Code Mode](https://code.claude.com/docs/en/code-mode)

> **Use one Code Mode layer.** Turn off Claude Code’s `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` before using `smode` in the same session. Claude Code’s regular MCP Tool Search can stay enabled.

> [!IMPORTANT]
> **Security.** QuickJS WASM isolates the generated script from direct filesystem, network, and environment access. Wrapped upstream tools still run with their configured credentials and privileges. Keep high-privilege servers under direct client control with `smode enable --exclude server-name`, or enforce tool-level governance with `--read-only`, `--deny "github.delete_*,*.drop_*"`, or `--allow`. Claude Code’s `alwaysLoad` keeps the gateway tools visible alongside native Tool Search. See [SECURITY.md](https://github.com/asafmo2810/smode/blob/main/SECURITY.md).

## Supported Clients & Config Paths

| Client | Project scope | Global scope |
| --- | --- | --- |
| **Claude Code** | `.mcp.json` | `~/.claude.json` |
| **Codex** | `.codex/config.toml` | `~/.codex/config.toml` |
| **Antigravity / Gemini** | `.agents/mcp_config.json` | `~/.gemini/antigravity/mcp_config.json`, `~/.gemini/config/mcp_config.json` |
| **GitHub Copilot / VS Code** | `.vscode/mcp.json` | `~/.copilot/mcp-config.json`, VS Code User `mcp.json` |
| **Cursor** | `.cursor/mcp.json` | `~/.cursor/mcp.json` |
| **Windsurf** | — | `~/.codeium/windsurf/mcp_config.json` |

For other stdio MCP clients, register `smode serve --registry <path>` manually with a populated registry.

## How It Works

When enabled, `smode` backs up each changed config under `.smode/backups/` for that scope, moves the selected server entries into `.smode/registry.json`, and registers a stdio gateway for the client. Running gateways hot-reload `.smode/registry.json` automatically when you add, remove, or update servers or policies.

Generated entries use absolute paths to Node and the installed CLI, so GUI clients can start smode without a shell PATH. Run `smode enable` again if you move the installation or change the Node binary.

1. **`search`** finds wrapped tools by keyword or server. Use `query` for a single query or `queries` for a batch merged via reciprocal rank fusion. Use `server` or `regex` to filter results and `offset` and `limit` to paginate. The default `signatures` detail returns compact TypeScript signatures such as `mcp.<server>.<tool>(args)`. Set `--search-mode hybrid` or `SMODE_SEARCH_MODE=hybrid` to opt into hybrid semantic search.
2. **`execute`** runs an async JavaScript or TypeScript body in QuickJS WASM. Pass `code` and an optional `timeoutMs` (default 30,000, max 120,000). Use `await` or `Promise.all` to call upstream tools, then `return` the values the model needs.

`smode disable` restores the original MCP server entries from the registry and removes the gateway entry.

## CLI Usage

Use `npx @asafmo2810/smode` in place of `smode` if the CLI is not on your PATH. `--client` accepts a comma-separated list, and the default scope includes both project and global configs.

```text
smode audit [--client all|claude|codex|antigravity|copilot|cursor|windsurf] [--scope all|project|global] [--timeout <ms>] [--json] [--markdown|--share] [--no-color]
smode doctor [--scope all|project|global] [--timeout <ms>] [--json]
smode scan [--client all|claude|codex|antigravity|copilot|cursor|windsurf] [--scope all|project|global]
smode enable [--client ...] [--scope all|project|global] [--exclude name1,name2] [--read-only] [--deny p1,p2] [--allow p1,p2] [--dry-run]
smode disable [--client ...] [--scope all|project|global] [--dry-run]
smode add <name> [--scope project|global] [--transport stdio|http|sse] [--url <url>] [-H "Key: Value"] [-e KEY=VAL] [--cwd <dir>] [-- <cmd> [args...]]
smode remove <name> [--scope project|global]
smode run (<file.js>|-|--code "<code>") [--scope all|project|global] [--registry <path>] [--timeout <ms>] [--read-only] [--deny p1,p2] [--allow p1,p2]
smode status [--scope all|project|global]
smode stats [--scope all|project|global] [--json] [--markdown|--share] [--reset] [--no-color]
smode serve --registry <path> [--search-mode lexical|hybrid] [--read-only] [--deny p1,p2] [--allow p1,p2] [--no-watch]
smode bench [--mode offline|live] [--provider openai|anthropic|gemini|openai-compatible] [--model <name>] [--models <m1,m2>] [--preset small|heavy|real-world] [--base-url <url>] [--scales 15,30,60,100] [--out <dir>]
```

`smode add` and `smode remove` manage manually registered servers. To restore a server wrapped by `smode enable`, use `smode disable`. For a stdio server, put smode options before `--` and the server command and its arguments after it.

`--read-only` requires upstream tools to declare `readOnlyHint: true`. When registry and command-line policies are combined, a tool must match each configured allowlist. With `smode run --scope all`, both registry allowlists apply.

```bash
smode audit --share
smode doctor
smode enable --scope project --dry-run
smode enable --client claude,codex --scope global --read-only --deny "github.delete_*"
smode add github -- npx -y @modelcontextprotocol/server-github
smode run --code "return await mcp.github.list_issues({ repo: 'org/repo' })"
smode disable --scope global
smode stats
smode bench --mode offline --preset heavy
```

## Contributing / Build from Source

```bash
npm install && npm run build && npm link
npm run typecheck
npm test
```

Browse open [issues](https://github.com/asafmo2810/smode/issues) or run `npm run bench` and `npm run bench:heavy` to explore the benchmarks.
