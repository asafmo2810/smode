import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ServerConnectionStatus, UpstreamToolInfo } from "./manager.js";

// ---------------------------------------------------------------------------
// Deterministic TOC Clustering (Tier 1 & Tier 2)
// ---------------------------------------------------------------------------

/**
 * Verbs that commonly appear as leading/trailing actions in MCP tool names.
 * Note: words like "request" or "review" are intentionally excluded here so
 * compound nouns such as `pull_request` and `network_request` stay intact.
 */
const EDGE_ACTION_VERBS = new Set([
  "list",
  "get",
  "create",
  "update",
  "delete",
  "remove",
  "add",
  "set",
  "read",
  "write",
  "search",
  "find",
  "fetch",
  "check",
  "run",
  "execute",
  "apply",
  "deploy",
  "pause",
  "restore",
  "merge",
  "reset",
  "fork",
  "push",
  "close",
  "new",
  "select",
  "open",
  "start",
  "stop",
  "take",
  "fill",
  "press",
  "type",
  "handle",
  "wait",
  "resize",
  "navigate",
  "analyze",
  "generate",
  "confirm",
  "resolve",
  "query",
  "pack",
  "grep",
  "sync",
  "export",
  "validate",
  "send",
  "post",
  "put",
  "patch",
  "edit",
  "show",
  "view",
  "cancel",
  "retry",
  "rerun",
  "submit",
  "approve",
  "dismiss",
  "enable",
  "disable",
]);

const CONNECTOR_WORDS = new Set(["or", "by", "to", "for", "from", "of", "in", "on", "at", "with", "and"]);

/**
 * Generic parameter names that appear across unrelated tools and should NOT be
 * used as entity-clustering keys (e.g., `type` in both `get_cost` and `get_advisors`).
 */
const GENERIC_PARAM_NAMES = new Set([
  "id",
  "type",
  "types",
  "name",
  "names",
  "filter",
  "filters",
  "status",
  "state",
  "limit",
  "offset",
  "page",
  "perpage",
  "per_page",
  "pageidx",
  "pagesize",
  "cursor",
  "after",
  "before",
  "since",
  "sort",
  "order",
  "query",
  "body",
  "title",
  "description",
  "message",
  "content",
  "text",
  "value",
  "data",
  "sha",
  "ref",
  "path",
  "format",
  "timeout",
  "filepath",
  "verbose",
  "action",
  "method",
  "mode",
  "options",
  "config",
  "args",
]);

/**
 * Signals that identify general-purpose "escape-hatch" primitives (SQL runners,
 * script evaluators, DOM snapshots, regex/code search, emulators, etc.) that
 * models frequently use as reductions when no dedicated tool exists.
 */
const PRIMITIVE_NAME_SIGNALS = new Set([
  "execute",
  "eval",
  "evaluate",
  "script",
  "sql",
  "grep",
  "emulate",
  "snapshot",
  "screenshot",
  "raw",
  "shell",
  "bash",
  "command",
]);

const PRIMITIVE_DESC_PATTERN =
  /\b(run a sql|sql query|evaluate a function|arbitrary|regular expression|accessibility tree|execute\s+\w*\s*(code|script|sql|command))\b/i;

function splitIdentifier(text: string): string {
  return text
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-./:()[\]{},;]+/g, " ");
}

function tokenizeToolName(name: string): string[] {
  return splitIdentifier(name)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0);
}

function singularize(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith("ies") && word.length > 4) return word.slice(0, -3) + "y";
  if (word.endsWith("ches") || word.endsWith("shes") || word.endsWith("xes") || word.endsWith("sses")) {
    return word.slice(0, -2);
  }
  if (
    word.endsWith("s") &&
    !word.endsWith("ss") &&
    !word.endsWith("us") &&
    !word.endsWith("is")
  ) {
    return word.slice(0, -1);
  }
  return word;
}

/**
 * Extracts entity tokens from a tool name by stripping action verbs only at
 * action positions (leading/trailing) and connector words, keeping noun
 * compounds like `pull_request` or `network_request` intact.
 */
function extractEntityTokens(name: string): string[] {
  const raw = tokenizeToolName(name);
  if (raw.length === 0) return [];

  let start = 0;
  let end = raw.length;

  // Strip leading action verbs (and connectors like "create_or_update" -> skip "create", "or", "update")
  while (start < end && (EDGE_ACTION_VERBS.has(raw[start]) || CONNECTOR_WORDS.has(raw[start]))) {
    start++;
  }
  // Strip trailing action verbs/connectors (e.g., `issue_read`, `pull_request_review_write`, `wait_for`)
  while (end > start && (EDGE_ACTION_VERBS.has(raw[end - 1]) || CONNECTOR_WORDS.has(raw[end - 1]))) {
    end--;
  }

  // Keep remaining non-connector tokens, singularized
  const core = raw
    .slice(start, end)
    .filter((w) => !CONNECTOR_WORDS.has(w) && !EDGE_ACTION_VERBS.has(w) && w.length > 1)
    .map(singularize);

  return core;
}

export function isEscapeHatchPrimitive(tool: UpstreamToolInfo): boolean {
  const nameTokens = tokenizeToolName(tool.name);
  if (nameTokens.some((t) => PRIMITIVE_NAME_SIGNALS.has(t))) {
    return true;
  }
  if (tool.description && PRIMITIVE_DESC_PATTERN.test(tool.description)) {
    return true;
  }
  return false;
}

function getSchemaParamKeys(tool: UpstreamToolInfo): string[] {
  const props = tool.inputSchema?.properties as Record<string, unknown> | undefined;
  if (!props || typeof props !== "object") return [];
  return Object.keys(props);
}

export interface TocGroup {
  label: string;
  tools: UpstreamToolInfo[];
  isPrimitiveGroup?: boolean;
}

/**
 * Deterministically clusters a single MCP server's tools into semantic-like
 * TOC sections using:
 * 1. Compound & single entity stems from tool names (position-aware verb stripping)
 * 2. Prefix/compound group merging (e.g. `performance_trace` + `performance` -> `performance`)
 * 3. Distinctive shared input-schema parameters (e.g. `uid`, `pullNumber`, `outputId`)
 * 4. Explicit promotion of unclustered escape-hatch primitives (`execute_sql`, `evaluate_script`, ...)
 */
export function clusterServerTools(serverTools: UpstreamToolInfo[]): TocGroup[] {
  if (serverTools.length === 0) return [];
  if (serverTools.length <= 4) {
    return [{ label: "tools", tools: [...serverTools] }];
  }

  const nounFreq = new Map<string, number>();
  const bigramFreq = new Map<string, number>();
  const toolNouns = new Map<UpstreamToolInfo, string[]>();

  for (const t of serverTools) {
    const nouns = extractEntityTokens(t.name);
    toolNouns.set(t, nouns);
    for (const n of new Set(nouns)) {
      nounFreq.set(n, (nounFreq.get(n) ?? 0) + 1);
    }
    const seenBg = new Set<string>();
    for (let i = 0; i < nouns.length - 1; i++) {
      const bg = `${nouns[i]}_${nouns[i + 1]}`;
      if (!seenBg.has(bg)) {
        seenBg.add(bg);
        bigramFreq.set(bg, (bigramFreq.get(bg) ?? 0) + 1);
      }
    }
  }

  const groups = new Map<string, UpstreamToolInfo[]>();
  const unassigned: UpstreamToolInfo[] = [];

  for (const t of serverTools) {
    const nouns = toolNouns.get(t) ?? [];
    let bestKey: string | null = null;

    // Prefer recurring compound entity (e.g. `pull_request`, `edge_function`, `console_message`, `network_request`)
    let bestBgCount = 0;
    for (let i = 0; i < nouns.length - 1; i++) {
      const bg = `${nouns[i]}_${nouns[i + 1]}`;
      const c = bigramFreq.get(bg) ?? 0;
      if (c >= 2 && c > bestBgCount) {
        bestBgCount = c;
        bestKey = bg;
      }
    }

    // Fallback to recurring single entity stem
    if (!bestKey) {
      const candidates = nouns.filter((n) => (nounFreq.get(n) ?? 0) >= 2);
      if (candidates.length > 0) {
        candidates.sort((a, b) => (nounFreq.get(b) ?? 0) - (nounFreq.get(a) ?? 0));
        bestKey = candidates[0];
      }
    }

    if (bestKey) {
      const list = groups.get(bestKey) ?? [];
      list.push(t);
      groups.set(bestKey, list);
    } else {
      unassigned.push(t);
    }
  }

  // Merge prefix/compound sibling groups when one is a strict prefix of another
  // e.g., `performance_trace` + `performance` -> `performance`, or `pull_request` + `pull` -> `pull_request`
  const groupKeys = Array.from(groups.keys());
  for (const key of groupKeys) {
    if (!groups.has(key)) continue;
    if (!key.includes("_")) continue;
    const prefix = key.split("_")[0];
    if (groups.has(prefix)) {
      const compoundTools = groups.get(key)!;
      const prefixTools = groups.get(prefix)!;
      if (compoundTools.length >= prefixTools.length) {
        // Merge smaller prefix group into compound group (e.g. `pull` -> `pull_request`)
        compoundTools.push(...prefixTools);
        groups.delete(prefix);
      } else {
        // Merge smaller compound group into prefix group (e.g. `performance_trace` -> `performance`)
        prefixTools.push(...compoundTools);
        groups.delete(key);
      }
    }
  }

  // Also merge compound groups that share a leading stem when one has size <= 2
  // e.g., `performance_trace` (2) and `performance_insight` (1) -> `performance`
  const byLeadingStem = new Map<string, string[]>();
  for (const key of groups.keys()) {
    const stem = key.split("_")[0];
    const arr = byLeadingStem.get(stem) ?? [];
    arr.push(key);
    byLeadingStem.set(stem, arr);
  }
  for (const [stem, keys] of byLeadingStem.entries()) {
    if (keys.length >= 2) {
      const merged: UpstreamToolInfo[] = [];
      for (const k of keys) {
        merged.push(...(groups.get(k) ?? []));
        groups.delete(k);
      }
      groups.set(stem, merged);
    }
  }

  // Re-attach unassigned tools whose distinctive schema parameter maps cleanly to an existing group
  // or form a parameter-based cluster (e.g., `uid` -> element interaction in chrome_devtools)
  const paramFreq = new Map<string, number>();
  for (const t of serverTools) {
    for (const p of getSchemaParamKeys(t)) {
      paramFreq.set(p, (paramFreq.get(p) ?? 0) + 1);
    }
  }
  const boilerplateThreshold = Math.max(3, Math.floor(serverTools.length * 0.5));
  const isDistinctiveParam = (p: string): boolean => {
    const lower = p.toLowerCase();
    if (GENERIC_PARAM_NAMES.has(lower)) return false;
    const pf = paramFreq.get(p) ?? 0;
    return pf >= 2 && pf <= boilerplateThreshold;
  };

  // Map each distinctive parameter to its dominant entity group (only if >=60% of its tools are in one group)
  const paramGroupCounts = new Map<string, Map<string, number>>();
  for (const [label, list] of groups.entries()) {
    for (const t of list) {
      for (const p of getSchemaParamKeys(t)) {
        if (!isDistinctiveParam(p)) continue;
        let counts = paramGroupCounts.get(p);
        if (!counts) {
          counts = new Map<string, number>();
          paramGroupCounts.set(p, counts);
        }
        counts.set(label, (counts.get(label) ?? 0) + 1);
      }
    }
  }

  const paramToGroup = new Map<string, string>();
  for (const [p, counts] of paramGroupCounts.entries()) {
    const total = Array.from(counts.values()).reduce((a, b) => a + b, 0);
    let bestLabel = "";
    let bestCount = 0;
    for (const [label, c] of counts.entries()) {
      if (c > bestCount) {
        bestCount = c;
        bestLabel = label;
      }
    }
    if (bestLabel && bestCount / Math.max(1, total) >= 0.6) {
      paramToGroup.set(p, bestLabel);
    }
  }

  const stillUnassigned: UpstreamToolInfo[] = [];
  const paramBuckets = new Map<string, UpstreamToolInfo[]>();

  for (const t of unassigned) {
    // Keep escape-hatch primitives out of parameter-only buckets so they stay prominent
    if (isEscapeHatchPrimitive(t)) {
      stillUnassigned.push(t);
      continue;
    }

    const params = getSchemaParamKeys(t).filter(isDistinctiveParam);
    const matchedGroup = params.map((p) => paramToGroup.get(p)).find(Boolean);
    if (matchedGroup && groups.has(matchedGroup)) {
      groups.get(matchedGroup)!.push(t);
      continue;
    }

    if (params.length > 0) {
      const key = params[0];
      const bucket = paramBuckets.get(key) ?? [];
      bucket.push(t);
      paramBuckets.set(key, bucket);
    } else {
      stillUnassigned.push(t);
    }
  }

  for (const [paramKey, list] of paramBuckets.entries()) {
    if (list.length >= 2) {
      groups.set(`input[${paramKey}]`, list);
    } else {
      stillUnassigned.push(...list);
    }
  }

  // Dissolve any accidental size-1 entity groups back into unassigned
  for (const [label, list] of Array.from(groups.entries())) {
    if (list.length < 2) {
      stillUnassigned.push(...list);
      groups.delete(label);
    }
  }

  const primitives: UpstreamToolInfo[] = [];
  const others: UpstreamToolInfo[] = [];
  for (const t of stillUnassigned) {
    if (isEscapeHatchPrimitive(t)) {
      primitives.push(t);
    } else {
      others.push(t);
    }
  }

  const result: TocGroup[] = Array.from(groups.entries())
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([label, tools]) => ({ label, tools }));

  if (primitives.length > 0) {
    result.push({ label: "primitives", tools: primitives, isPrimitiveGroup: true });
  }
  if (others.length > 0) {
    result.push({ label: "other", tools: others });
  }

  return result;
}

function foldGroupCompact(group: TocGroup): string {
  if (
    group.label === "tools" ||
    group.label === "primitives" ||
    group.label === "other" ||
    group.label.startsWith("input[")
  ) {
    return `${group.label} (${group.tools.map((t) => t.jsName).join(", ")})`;
  }

  const entityTokens = new Set(group.label.split("_").map(singularize));
  const foldedActions: string[] = [];
  const fullNames: string[] = [];

  for (const t of group.tools) {
    const toks = tokenizeToolName(t.name);
    const hasEntity = toks.some((w) => entityTokens.has(singularize(w)));
    const remainder = toks.filter((w) => !entityTokens.has(singularize(w)));
    if (hasEntity && remainder.length > 0 && remainder.length <= 2) {
      const action = remainder.join("_");
      if (!foldedActions.includes(action)) {
        foldedActions.push(action);
      }
    } else {
      fullNames.push(t.jsName);
    }
  }

  const parts: string[] = [];
  if (foldedActions.length > 0) parts.push(foldedActions.join("/"));
  if (fullNames.length > 0) parts.push(fullNames.join(", "));
  return `${group.label} (${parts.join("; ")})`;
}

function fitGroupsToCharBudget(groups: TocGroup[], maxChars: number): string {
  if (groups.length === 0) return "";

  const fullStr = groups.map(foldGroupCompact).join(" | ");
  if (fullStr.length <= maxChars) return fullStr;

  // Always reserve space for primitives first so escape-hatch tools never get truncated away
  const primitiveGroups = groups.filter((g) => g.isPrimitiveGroup);
  const nonPrimitiveGroups = groups.filter((g) => !g.isPrimitiveGroup);

  const selected: string[] = [];
  let used = 0;

  for (const pg of primitiveGroups) {
    const seg = foldGroupCompact(pg);
    if (used + seg.length + (selected.length > 0 ? 3 : 0) <= maxChars) {
      selected.push(seg);
      used += seg.length + (selected.length > 1 ? 3 : 0);
    }
  }

  const remainingLabels: string[] = [];
  for (const g of nonPrimitiveGroups) {
    const seg = foldGroupCompact(g);
    const sep = selected.length > 0 ? 3 : 0;
    if (used + sep + seg.length <= maxChars) {
      selected.push(seg);
      used += sep + seg.length;
    } else {
      // Compact fallback: just `label(N)` when tight on budget
      const compact = `${g.label}(${g.tools.length})`;
      if (used + sep + compact.length <= maxChars) {
        selected.push(compact);
        used += sep + compact.length;
      } else {
        remainingLabels.push(g.label);
      }
    }
  }

  if (selected.length === 0) {
    // Ultra-tight budget fallback: list group labels up to maxChars
    let acc = "";
    for (const g of groups) {
      const next = acc ? `${acc}, ${g.label}` : g.label;
      if (next.length > maxChars) break;
      acc = next;
    }
    return acc || groups[0].label.slice(0, maxChars);
  }

  const result = selected.join(" | ");
  if (remainingLabels.length > 0) {
    const suffix = ` | +${remainingLabels.length} more`;
    if (result.length + suffix.length <= maxChars) {
      return result + suffix;
    }
  }
  return result;
}

/**
 * Computes an adaptive per-server character budget so small/medium catalogs
 * (<= 150 tools) show the full verb-folded TOC while huge catalogs (300+ tools)
 * stay compact and rely on Tier 2 (`detail="toc"`) for drilling down.
 */
function resolveDefaultMaxCharsPerServer(totalTools: number, serverCount: number): number {
  if (totalTools <= 150) return 520;
  if (totalTools <= 300) return Math.max(180, Math.floor(2200 / Math.max(1, serverCount)));
  return Math.max(120, Math.floor(1800 / Math.max(1, serverCount)));
}

/**
 * Builds the Tier 1 TOC summary per wrapped MCP server for injection into
 * `search.description` and zero-hit search fallbacks.
 *
 * Keeps the `- <jsName> (<N> tools): ...` line format for backwards compatibility.
 */
export function buildServerTocSummary(
  tools: UpstreamToolInfo[],
  statuses: ServerConnectionStatus[],
  maxCharsPerServer?: number,
): string {
  if (statuses.length === 0) return "";

  const effectiveBudget =
    maxCharsPerServer ?? resolveDefaultMaxCharsPerServer(tools.length, statuses.length);
  const lines: string[] = [];

  for (const s of statuses) {
    const serverTools = tools.filter((t) => t.server === s.name);
    if (serverTools.length === 0) {
      lines.push(`- ${s.jsName} (${s.status})`);
      continue;
    }

    const groups = clusterServerTools(serverTools);
    const body = fitGroupsToCharBudget(groups, effectiveBudget);
    lines.push(`- ${s.jsName} (${serverTools.length} tools): ${body}`);
  }

  return lines.join("\n");
}

function formatAnnotationBadge(tool: UpstreamToolInfo): string {
  const ann = tool.annotations;
  if (!ann) return "";
  const tags: string[] = [];
  if (ann.destructiveHint === true) tags.push("destructive");
  else if (ann.readOnlyHint === true) tags.push("read-only");
  if (ann.idempotentHint === true && ann.readOnlyHint !== true) tags.push("idempotent");
  return tags.length > 0 ? ` [${tags.join(", ")}]` : "";
}

function conciseDescription(raw: string, maxLen = 110): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  const sentenceEnd = normalized.search(/\.\s/);
  const firstSentence = sentenceEnd > 0 && sentenceEnd <= maxLen ? normalized.slice(0, sentenceEnd) : normalized;
  return firstSentence.length > maxLen ? `${firstSentence.slice(0, maxLen - 1)}…` : firstSentence;
}

/**
 * Builds the Tier 2 full grouped TOC for one or more servers (never truncating
 * at 12 tools), intended for `search(detail="toc", server=...)`.
 */
export function formatServerToc(
  tools: UpstreamToolInfo[],
  statuses: ServerConnectionStatus[],
  options: { server?: string } = {},
): string {
  const lines: string[] = [];

  const errored = statuses.filter((s) => s.status === "error");
  if (errored.length > 0) {
    lines.push(
      `Upstream warnings: ${errored.map((e) => `${e.name} (${e.error ?? "error"})`).join("; ")}`,
    );
  }

  let targetStatuses = statuses;
  if (options.server?.trim()) {
    const target = options.server.trim().toLowerCase();
    targetStatuses = statuses.filter(
      (s) => s.name.toLowerCase() === target || s.jsName.toLowerCase() === target,
    );
    if (targetStatuses.length === 0) {
      lines.push(`Unknown server "${options.server}". Available servers (${statuses.length}):`);
      lines.push(buildServerTocSummary(tools, statuses));
      return lines.join("\n");
    }
  }

  for (const s of targetStatuses) {
    const serverTools = tools.filter((t) => t.server === s.name);
    if (serverTools.length === 0) {
      lines.push(`## ${s.jsName} (${s.status}, 0 tools)`);
      continue;
    }

    lines.push(`## ${s.jsName} (${serverTools.length} tools)`);
    const groups = clusterServerTools(serverTools);
    for (const g of groups) {
      lines.push(`### ${g.label} (${g.tools.length})`);
      for (const t of g.tools) {
        const badge = formatAnnotationBadge(t);
        const desc = conciseDescription(t.description);
        lines.push(`- mcp.${t.jsServer}.${t.jsName}${badge}${desc ? ` — ${desc}` : ""}`);
      }
    }
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Optional Hash-Cached LLM TOC Enrichment (Pure Opt-In)
// ---------------------------------------------------------------------------

export interface TocEnricher {
  /** Stable identifier used for SHA-256 disk cache keying (e.g., "openai:gpt-4o-mini"). */
  readonly id: string;
  /**
   * Produces a compact single-line grouped TOC body (without the `- <server> (N tools): ` prefix)
   * for one MCP server, optionally highlighting general-purpose primitives and reduction hints.
   */
  summarizeServer(server: string, tools: UpstreamToolInfo[]): Promise<string>;
}

export interface OpenAICompatibleTocEnricherOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

const DEFAULT_TOC_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_TOC_MODEL = "gpt-4o-mini";
const DEFAULT_TOC_TIMEOUT_MS = 12_000;

function sanitizeUrlForId(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return u.toString().replace(/\/+$/, "");
  } catch {
    return rawUrl.split(/[?#]/)[0].replace(/\/\/[^/@]+@/, "//").replace(/\/+$/, "");
  }
}

/**
 * Zero-dependency opt-in LLM TOC enricher calling any OpenAI-compatible
 * `/chat/completions` endpoint (OpenAI, Ollama, vLLM, LiteLLM, etc.).
 */
export class OpenAICompatibleTocEnricher implements TocEnricher {
  readonly id: string;
  private readonly apiKey?: string;
  private readonly endpointUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly headers: Record<string, string>;

  constructor(options: OpenAICompatibleTocEnricherOptions = {}) {
    this.apiKey = options.apiKey;
    const rawBase = (options.baseUrl ?? DEFAULT_TOC_BASE_URL).replace(/\/+$/, "");
    this.endpointUrl = rawBase.endsWith("/chat/completions")
      ? rawBase
      : `${rawBase}/chat/completions`;
    this.model = options.model ?? DEFAULT_TOC_MODEL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TOC_TIMEOUT_MS;
    this.headers = { ...(options.headers ?? {}) };
    const safeBase = sanitizeUrlForId(rawBase);
    this.id =
      safeBase === DEFAULT_TOC_BASE_URL
        ? `openai:${this.model}`
        : `openai:${this.model}@${safeBase}`;
  }

  async summarizeServer(server: string, tools: UpstreamToolInfo[]): Promise<string> {
    const toolLines = tools
      .map((t) => `- ${t.jsName}: ${conciseDescription(t.description, 140)}`)
      .join("\n");

    const prompt = [
      `Summarize all ${tools.length} tools of MCP server "${server}" into a single compact Table of Contents line.`,
      `Rules:`,
      `1. Group related tools by domain/entity separated by " | ", folding repeated CRUD verbs like "branches (list/create/delete/merge/reset)".`,
      `2. Explicitly include EVERY general-purpose or escape-hatch tool (SQL, script eval, search, snapshot, grep, emulate) with a 2-4 word hint in [brackets] if non-obvious (e.g., "evaluate_script [run JS in page]").`,
      `3. Output ONLY the single TOC body line (no markdown, no server name prefix, under 450 characters).`,
      ``,
      `Tools:`,
      toolLines,
    ].join("\n");

    const controller = new AbortController();
    const timer =
      this.timeoutMs > 0 ? setTimeout(() => controller.abort(), this.timeoutMs) : undefined;

    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        ...this.headers,
      };
      if (this.apiKey) {
        headers.authorization = `Bearer ${this.apiKey}`;
      }

      const response = await fetch(this.endpointUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: this.model,
          temperature: 0,
          max_tokens: 220,
          messages: [
            {
              role: "system",
              content: "You produce ultra-compact, accurate Table of Contents summaries for MCP tool catalogs.",
            },
            { role: "user", content: prompt },
          ],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(
          `TOC enrichment request failed (${response.status} ${response.statusText}): ${body.slice(0, 200)}`,
        );
      }

      const json = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const raw = json?.choices?.[0]?.message?.content?.trim() ?? "";
      if (!raw) {
        throw new Error("TOC enricher returned empty content");
      }
      return raw.replace(/\s+/g, " ").trim();
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new Error(`TOC enrichment timed out after ${this.timeoutMs}ms`);
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export interface CreateTocEnricherFromEnvOptions {
  env?: Record<string, string | undefined>;
  provider?: string;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
}

/**
 * Pure opt-in factory for LLM TOC enrichment:
 * - `SMODE_TOC_PROVIDER`: "openai" | "openai-compatible" | "none" (default: disabled)
 * - `SMODE_TOC_MODEL`: model name (default: "gpt-4o-mini")
 * - `SMODE_TOC_API_KEY` (fallback `OPENAI_API_KEY`): API key
 * - `SMODE_TOC_BASE_URL`: OpenAI-compatible base URL (Ollama, vLLM, LiteLLM, etc.)
 * - `SMODE_TOC_TIMEOUT_MS`: timeout in ms (default: 12000)
 */
export function createTocEnricherFromEnv(
  options: CreateTocEnricherFromEnvOptions = {},
): TocEnricher | undefined {
  const env = options.env ?? process.env;
  const rawProvider = (options.provider ?? env.SMODE_TOC_PROVIDER ?? "").trim().toLowerCase();
  if (!rawProvider || rawProvider === "none" || rawProvider === "off" || rawProvider === "false") {
    return undefined;
  }

  if (
    rawProvider === "openai" ||
    rawProvider === "openai-compatible" ||
    rawProvider === "openai_compatible"
  ) {
    const model = options.model ?? env.SMODE_TOC_MODEL?.trim() ?? undefined;
    const apiKey =
      options.apiKey ??
      env.SMODE_TOC_API_KEY?.trim() ??
      env.OPENAI_API_KEY?.trim() ??
      undefined;
    const baseUrl = options.baseUrl ?? env.SMODE_TOC_BASE_URL?.trim() ?? undefined;
    const parsedTimeout =
      options.timeoutMs ??
      (env.SMODE_TOC_TIMEOUT_MS ? Number(env.SMODE_TOC_TIMEOUT_MS) : undefined);
    const timeoutMs =
      parsedTimeout !== undefined && Number.isFinite(parsedTimeout) && parsedTimeout > 0
        ? parsedTimeout
        : undefined;
    return new OpenAICompatibleTocEnricher({ apiKey, baseUrl, model, timeoutMs });
  }

  return undefined;
}

// ---------------------------------------------------------------------------
// SHA-256 Disk Cache for Enriched Server TOCs
// ---------------------------------------------------------------------------

interface TocCacheEntry {
  toc: string;
  updatedAt: number;
}

interface TocCacheFile {
  version: 1;
  entries: Record<string, TocCacheEntry>;
}

const MAX_TOC_CACHE_ENTRIES = 500;

export function getDefaultTocCachePath(): string {
  return path.join(os.homedir(), ".smode", "cache", "toc.json");
}

export function computeServerTocHash(
  enricherId: string,
  server: string,
  tools: UpstreamToolInfo[],
): string {
  const normalized = [...tools]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => ({
      name: t.name,
      jsName: t.jsName,
      description: t.description,
      params: Object.keys((t.inputSchema?.properties as Record<string, unknown>) ?? {}).sort(),
    }));
  const payload = JSON.stringify({ enricherId, server, tools: normalized });
  return createHash("sha256").update(payload).digest("hex");
}

async function readTocDiskCache(cachePath: string): Promise<Record<string, TocCacheEntry>> {
  try {
    await stat(cachePath);
    const raw = await readFile(cachePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<TocCacheFile>;
    if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === "object") {
      return { ...parsed.entries };
    }
    return {};
  } catch {
    return {};
  }
}

async function writeTocDiskCacheAtomic(
  cachePath: string,
  entries: Record<string, TocCacheEntry>,
): Promise<void> {
  const keys = Object.keys(entries);
  let trimmed = entries;
  if (keys.length > MAX_TOC_CACHE_ENTRIES) {
    const sorted = keys.sort(
      (a, b) => (entries[b]?.updatedAt ?? 0) - (entries[a]?.updatedAt ?? 0),
    );
    trimmed = {};
    for (const k of sorted.slice(0, MAX_TOC_CACHE_ENTRIES)) {
      trimmed[k] = entries[k];
    }
  }

  const payload: TocCacheFile = { version: 1, entries: trimmed };
  const tmpPath = `${cachePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await mkdir(path.dirname(cachePath), { recursive: true, mode: 0o700 });
    await writeFile(tmpPath, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
    await rename(tmpPath, cachePath);
  } catch {
    try {
      await unlink(tmpPath);
    } catch {
      // Ignore cleanup error
    }
  }
}

export interface EnrichedTocOptions {
  enricher?: TocEnricher;
  cachePath?: string | null;
  maxCharsPerServer?: number;
}

export interface EnrichedTocResult {
  summary: string;
  cacheHits: number;
  cacheMisses: number;
  fallbackServers: string[];
}

/**
 * Builds the Tier 1 server TOC using an optional `TocEnricher` backed by a
 * SHA-256 disk cache, falling back seamlessly per-server to the deterministic
 * TOC if no enricher is configured or if enrichment fails.
 */
export async function buildEnrichedServerTocSummary(
  tools: UpstreamToolInfo[],
  statuses: ServerConnectionStatus[],
  options: EnrichedTocOptions = {},
): Promise<EnrichedTocResult> {
  if (!options.enricher || statuses.length === 0) {
    return {
      summary: buildServerTocSummary(tools, statuses, options.maxCharsPerServer),
      cacheHits: 0,
      cacheMisses: 0,
      fallbackServers: [],
    };
  }

  const enricher = options.enricher;
  const resolvedCachePath =
    options.cachePath === null ? null : (options.cachePath ?? getDefaultTocCachePath());
  const diskEntries = resolvedCachePath ? await readTocDiskCache(resolvedCachePath) : {};

  let cacheHits = 0;
  let cacheMisses = 0;
  let dirty = false;
  const fallbackServers: string[] = [];
  const lines: string[] = [];

  for (const s of statuses) {
    const serverTools = tools.filter((t) => t.server === s.name);
    if (serverTools.length === 0) {
      lines.push(`- ${s.jsName} (${s.status})`);
      continue;
    }

    const hash = computeServerTocHash(enricher.id, s.name, serverTools);
    const cached = diskEntries[hash];
    if (cached && typeof cached.toc === "string" && cached.toc.trim()) {
      cacheHits += 1;
      lines.push(`- ${s.jsName} (${serverTools.length} tools): ${cached.toc.trim()}`);
      continue;
    }

    cacheMisses += 1;
    try {
      const toc = (await enricher.summarizeServer(s.jsName, serverTools)).replace(/\s+/g, " ").trim();
      if (!toc) throw new Error("Empty TOC");
      diskEntries[hash] = { toc, updatedAt: Date.now() };
      dirty = true;
      lines.push(`- ${s.jsName} (${serverTools.length} tools): ${toc}`);
    } catch {
      fallbackServers.push(s.jsName);
      const fallbackLine = buildServerTocSummary(serverTools, [s], options.maxCharsPerServer);
      lines.push(fallbackLine);
    }
  }

  if (dirty && resolvedCachePath) {
    await writeTocDiskCacheAtomic(resolvedCachePath, diskEntries);
  }

  return {
    summary: lines.join("\n"),
    cacheHits,
    cacheMisses,
    fallbackServers,
  };
}
