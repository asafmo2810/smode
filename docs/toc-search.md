# Table-of-Contents (TOC) Tool Discovery

`smode` uses a **2-tier Table of Contents (TOC)** per wrapped MCP server so models can navigate capabilities and perform **problem reductions** without loading hundreds of raw JSON schemas.

## Why TOC Discovery?

Keyword search (BM25F) and semantic embeddings work well when the model already knows what kind of tool to look for. They struggle when solving a task requires **reducing** it to a general-purpose primitive:

- *"Which CSS rule is hiding the submit button?"* → reduce to `chrome_devtools.evaluate_script`
- *"Count users with expired tokens"* → reduce to `supabase.execute_sql`
- *"Find where a symbol is defined in a GitHub repo"* → reduce to `github.search_code`

If a server summary only lists high-frequency nouns (e.g., `project, branch, migration, ...`), rare one-off power tools like `execute_sql` or `evaluate_script` get dropped, leaving the model blind to the reduction.

## 2-Tier Architecture

### Tier 1 — Compact Grouped TOC in `search` Description (Always Visible)

On `tools/list`, `smode` injects a deterministic, verb-folded TOC per wrapped server into `search.description` (via [`buildServerTocSummary`](../src/upstream/toc.ts)):

1. **Position-aware entity clustering:** Strips leading/trailing CRUD verbs while preserving compound nouns (`pull_request`, `network_request`, `edge_function`, `console_message`).
2. **Prefix & compound merging:** Consolidates sibling groups (e.g., `performance_trace` + `performance` → `performance`).
3. **Distinctive parameter clustering:** Groups tools that share non-generic input schema keys (e.g., `uid` for browser element interactions) while ignoring generic parameters (`type`, `name`, `page`, `limit`).
4. **Escape-hatch primitive promotion:** General-purpose execution, query, evaluation, snapshot, and emulation tools (`execute_sql`, `evaluate_script`, `emulate`, `take_snapshot`, `take_screenshot`, `grep_*`) are explicitly surfaced and prioritized when budgets are tight.
5. **Adaptive budget:** Small/medium catalogs (≤ 150 tools) show the full verb-folded TOC (~350–450 tokens total); larger catalogs (300+ tools) tighten per-server budgets automatically so `tools/list` stays compact and cache-friendly.

### Tier 2 — Full Server TOC on Demand (`detail="toc"`)

When the model wants to inspect an entire MCP server (or narrow down a reduction), it calls `search` with `detail="toc"`:

```json
{
  "server": "chrome_devtools",
  "detail": "toc"
}
```

Unlike `detail="summary"` (which truncates at 12 tools per server), `detail="toc"` returns **every tool** in the requested server(s), grouped by section with a concise 1-line description and annotation badges (`[read-only]`, `[destructive]`). The model can then fetch exact TypeScript signatures only for the 1–3 tools it will compose in `execute`.

## Optional Hash-Cached LLM TOC Enrichment

By default, TOC generation is **100% local, zero-dependency, and deterministic**.

If you also want conceptual groupings and short inline reduction hints (e.g., `execute_sql [run arbitrary SQL]`, `file_system_read_file [with token count]`), you can opt into LLM-enriched Tier 1 TOCs backed by a SHA-256 disk cache (`~/.smode/cache/toc.json`):

| Environment Variable | Default | Description |
| --- | --- | --- |
| `SMODE_TOC_PROVIDER` | *(disabled)* | Set to `openai` or `openai-compatible` to enable. Set `none` to disable. |
| `SMODE_TOC_MODEL` | `gpt-4o-mini` | Chat model name at the configured endpoint. |
| `SMODE_TOC_API_KEY` | `OPENAI_API_KEY` | Bearer token for the OpenAI-compatible endpoint. |
| `SMODE_TOC_BASE_URL` | `https://api.openai.com/v1` | Custom endpoint (Ollama, vLLM, LiteLLM, etc.). |
| `SMODE_TOC_TIMEOUT_MS` | `12000` | Request timeout in milliseconds. |

Each server's TOC is keyed by `SHA-256(enricherId, server, sorted tools + params)`:
- **Warm startup:** 0 API calls (served from `~/.smode/cache/toc.json`).
- **Tool catalog change:** Only the modified server is re-summarized.
- **Network/API failure:** Falls back seamlessly per-server to the deterministic TOC.
