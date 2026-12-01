import { ServerConnectionStatus, UpstreamToolInfo } from "./manager.js";

export type SearchDetail = "summary" | "signatures" | "schema";

export interface SearchQuery {
  query?: string;
  server?: string;
  detail?: SearchDetail;
  limit?: number;
}

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "of",
  "to",
  "in",
  "for",
  "with",
  "by",
  "on",
  "at",
  "from",
  "is",
  "are",
  "be",
  "all",
  "currently",
  "right",
  "now",
  "waiting",
  "need",
  "needs",
  "find",
  "check",
  "get",
  "list",
]);

const SYNONYM_GROUPS: string[][] = [
  ["invoice", "bill", "charge", "payment", "overdue", "unpaid", "past", "due", "billing", "finance"],
  ["incident", "outage", "downtime", "degradation", "ongoing", "active", "open"],
  ["alert", "alarm", "severe", "critical", "warning", "monitoring"],
  ["runbook", "playbook", "remediation", "mitigation", "procedure"],
  ["team", "squad", "group", "department", "roster"],
  ["pull", "request", "pr", "change", "merge", "git", "repo"],
  ["user", "account", "customer", "member", "owner", "person", "author", "handle"],
  ["subscription", "plan", "membership", "tier", "seat", "allowance", "enterprise", "top"],
  ["log", "trace", "audit", "event"],
  ["permission", "role", "rbac", "access"],
];

const SYNONYM_MAP = new Map<string, string[]>();
for (const group of SYNONYM_GROUPS) {
  const normalizedGroup = Array.from(new Set(group.map(stemWord)));
  for (const term of normalizedGroup) {
    const existing = SYNONYM_MAP.get(term) ?? [];
    for (const peer of normalizedGroup) {
      if (peer !== term && !existing.includes(peer)) {
        existing.push(peer);
      }
    }
    SYNONYM_MAP.set(term, existing);
  }
}

export function stemWord(raw: string): string {
  let w = raw.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (w.length <= 3) return w;
  if (w.endsWith("ies") && w.length > 4) w = w.slice(0, -3) + "y";
  else if (w.endsWith("sses") && w.length > 5) w = w.slice(0, -2);
  else if (w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us") && w.length > 3) {
    w = w.slice(0, -1);
  }
  if (w.endsWith("ing") && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith("ed") && w.length > 4) w = w.slice(0, -2);
  return w;
}

export function tokenizeText(text: string): string[] {
  // Split camelCase, snake_case, kebab-case, and whitespace
  const expanded = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-./:()[\]{},;]+/g, " ");
  const rawTokens = expanded
    .toLowerCase()
    .split(/\s+/)
    .map(stemWord)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
  return rawTokens;
}

export function jsonSchemaToTs(schema: unknown, depth = 0): string {
  if (!schema || typeof schema !== "object") return "unknown";
  if (depth > 3) return "unknown";

  const s = schema as Record<string, unknown>;

  if (Array.isArray(s.enum) && s.enum.length > 0) {
    return s.enum.map((v) => JSON.stringify(v)).join(" | ");
  }

  if (Array.isArray(s.anyOf) && s.anyOf.length > 0) {
    return s.anyOf.map((sub) => jsonSchemaToTs(sub, depth + 1)).join(" | ");
  }

  if (Array.isArray(s.oneOf) && s.oneOf.length > 0) {
    return s.oneOf.map((sub) => jsonSchemaToTs(sub, depth + 1)).join(" | ");
  }

  const type = Array.isArray(s.type) ? s.type[0] : s.type;

  if (type === "string") return "string";
  if (type === "number" || type === "integer") return "number";
  if (type === "boolean") return "boolean";
  if (type === "null") return "null";

  if (type === "array") {
    const itemType = s.items ? jsonSchemaToTs(s.items, depth + 1) : "unknown";
    return itemType.includes("|") ? `(${itemType})[]` : `${itemType}[]`;
  }

  if (type === "object" || s.properties) {
    const props = s.properties as Record<string, unknown> | undefined;
    if (!props || Object.keys(props).length === 0) {
      return "Record<string, unknown>";
    }
    const requiredSet = new Set(
      Array.isArray(s.required)
        ? s.required.filter((r): r is string => typeof r === "string")
        : [],
    );
    const entries = Object.entries(props).map(([key, propSchema]) => {
      const safeKey = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
      const opt = requiredSet.has(key) ? "" : "?";
      return `${safeKey}${opt}: ${jsonSchemaToTs(propSchema, depth + 1)}`;
    });
    return `{ ${entries.join("; ")} }`;
  }

  return "unknown";
}

export function formatToolSignature(tool: UpstreamToolInfo): string {
  const props = (tool.inputSchema?.properties ?? {}) as Record<string, unknown>;
  const hasProps = Object.keys(props).length > 0;
  const argType = hasProps ? jsonSchemaToTs(tool.inputSchema, 0) : "{}";
  const callArgs = hasProps ? `args: ${argType}` : `args?: {}`;
  const returnType = tool.observedOutputShape
    ? tool.observedOutputShape
    : tool.outputSchema
      ? jsonSchemaToTs(tool.outputSchema, 0)
      : "unknown";
  return `mcp.${tool.jsServer}.${tool.jsName}(${callArgs}): Promise<${returnType}>`;
}

interface IndexedTool {
  tool: UpstreamToolInfo;
  nameTokens: Set<string>;
  serverTokens: Set<string>;
  descTokens: Set<string>;
  paramTokens: Set<string>;
  allTokens: Set<string>;
  docLen: number;
}

function buildToolIndex(tools: UpstreamToolInfo[]): {
  docs: IndexedTool[];
  idf: Map<string, number>;
  avgDocLen: number;
} {
  const df = new Map<string, number>();
  const docs: IndexedTool[] = [];
  let totalLen = 0;

  for (const tool of tools) {
    const nameTokens = new Set(tokenizeText(tool.name));
    const serverTokens = new Set([...tokenizeText(tool.server), ...tokenizeText(tool.jsServer)]);
    const descTokens = new Set(tokenizeText(tool.description));
    const propText = Object.entries((tool.inputSchema?.properties ?? {}) as Record<string, unknown>)
      .map(([k, v]) => {
        if (!v || typeof v !== "object") return k;
        const propObj = v as { description?: unknown; enum?: unknown };
        const d = typeof propObj.description === "string" ? propObj.description : "";
        const enums = Array.isArray(propObj.enum) ? propObj.enum.map(String).join(" ") : "";
        return `${k} ${d} ${enums}`;
      })
      .join(" ");
    const paramTokens = new Set(tokenizeText(propText));

    const allTokens = new Set<string>([
      ...nameTokens,
      ...serverTokens,
      ...descTokens,
      ...paramTokens,
    ]);

    for (const tok of allTokens) {
      df.set(tok, (df.get(tok) ?? 0) + 1);
    }

    const docLen = Math.max(1, nameTokens.size * 2 + descTokens.size + paramTokens.size);
    totalLen += docLen;
    docs.push({
      tool,
      nameTokens,
      serverTokens,
      descTokens,
      paramTokens,
      allTokens,
      docLen,
    });
  }

  const N = Math.max(1, docs.length);
  const idf = new Map<string, number>();
  for (const [term, freq] of df.entries()) {
    // Smooth BM25 IDF
    idf.set(term, Math.log(1 + (N - freq + 0.5) / (freq + 0.5)));
  }

  return {
    docs,
    idf,
    avgDocLen: totalLen / Math.max(1, docs.length),
  };
}

function scoreDocBm25(
  doc: IndexedTool,
  queryTerms: Array<{ term: string; weight: number }>,
  idf: Map<string, number>,
  avgDocLen: number,
): number {
  if (queryTerms.length === 0) return 1;

  const k1 = 1.2;
  const b = 0.5;
  const normFactor = 1 - b + b * (doc.docLen / Math.max(1, avgDocLen));

  let score = 0;
  let matchedExactQueryRoots = 0;

  for (const { term, weight } of queryTerms) {
    let fieldWeight = 0;
    if (doc.nameTokens.has(term)) fieldWeight += 3.5;
    if (doc.serverTokens.has(term)) fieldWeight += 1.8;
    if (doc.paramTokens.has(term)) fieldWeight += 1.6;
    if (doc.descTokens.has(term)) fieldWeight += 1.2;

    // Substring fallback on tool name for partial roots (e.g. "sub" -> "subscription")
    if (fieldWeight === 0 && term.length >= 4 && doc.tool.name.toLowerCase().includes(term)) {
      fieldWeight += 2.0;
    }

    if (fieldWeight > 0) {
      const termIdf = idf.get(term) ?? 0.5;
      const bm25Tf = (fieldWeight * (k1 + 1)) / (fieldWeight + k1 * normFactor);
      score += weight * termIdf * bm25Tf;
      if (weight >= 1.0) matchedExactQueryRoots += 1;
    }
  }

  // Bonus for covering multiple distinct concepts from the user's query
  if (matchedExactQueryRoots > 1) {
    score *= 1 + 0.12 * (matchedExactQueryRoots - 1);
  }

  return score;
}

function expandQueryTerms(rawQuery: string): Array<{ term: string; weight: number }> {
  const roots = Array.from(new Set(tokenizeText(rawQuery)));
  const weighted = new Map<string, number>();

  for (const r of roots) {
    weighted.set(r, 1.0);
    const syns = SYNONYM_MAP.get(r) ?? [];
    for (const syn of syns) {
      if (!weighted.has(syn)) {
        weighted.set(syn, 0.65);
      }
    }
  }

  return Array.from(weighted.entries()).map(([term, weight]) => ({ term, weight }));
}

const GENERIC_VERBS = new Set([
  "list",
  "get",
  "create",
  "update",
  "delete",
  "sync",
  "export",
  "validate",
  "search",
  "fetch",
  "find",
  "set",
  "add",
  "remove",
  "run",
  "check",
  "tool",
  "tools",
  "data",
  "info",
  "item",
  "items",
]);

/**
 * Builds a compact, high-level domain capability summary per wrapped MCP server
 * (~10-15 tokens per server) for injection into MCP `instructions` and `search` description.
 */
export function buildServerCapabilitySummary(
  tools: UpstreamToolInfo[],
  statuses: ServerConnectionStatus[],
  maxCharsPerServer = 120,
): string {
  if (statuses.length === 0) return "";
  const lines: string[] = [];

  for (const s of statuses) {
    const serverTools = tools.filter((t) => t.server === s.name);
    if (serverTools.length === 0) {
      lines.push(`- ${s.jsName} (${s.status})`);
      continue;
    }

    const freq = new Map<string, number>();
    for (const t of serverTools) {
      const nameParts = t.name
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 2 && !GENERIC_VERBS.has(w) && !/^\d+$/.test(w));
      const seenInTool = new Set<string>();
      for (const p of nameParts) {
        if (seenInTool.has(p)) continue;
        seenInTool.add(p);
        freq.set(p, (freq.get(p) ?? 0) + 1);
      }
    }

    const topTopics = Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([word]) => word);

    let topicStr = "";
    for (const word of topTopics) {
      const next = topicStr ? `${topicStr}, ${word}` : word;
      if (next.length > maxCharsPerServer) break;
      topicStr = next;
    }

    lines.push(
      `- ${s.jsName} (${serverTools.length} tools): ${topicStr || serverTools.slice(0, 5).map((t) => t.jsName).join(", ")}`,
    );
  }

  return lines.join("\n");
}

export function rankToolsBm25(
  tools: UpstreamToolInfo[],
  rawQuery: string,
): Array<{ tool: UpstreamToolInfo; score: number }> {
  const { docs, idf, avgDocLen } = buildToolIndex(tools);
  const queryTerms = expandQueryTerms(rawQuery);
  return docs
    .map((doc) => ({
      tool: doc.tool,
      score: scoreDocBm25(doc, queryTerms, idf, avgDocLen),
    }))
    .filter((item) => queryTerms.length === 0 || item.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
}

export function formatSearchMatches(
  scored: Array<{ tool: UpstreamToolInfo; score: number }>,
  allTools: UpstreamToolInfo[],
  statuses: ServerConnectionStatus[],
  query: SearchQuery = {},
): string {
  const detail: SearchDetail = query.detail ?? "signatures";
  const limit = Math.max(1, Math.min(query.limit ?? 20, 100));
  const rawQuery = (query.query ?? "").trim();

  const lines: string[] = [];
  const errored = statuses.filter((s) => s.status === "error");
  if (errored.length > 0) {
    lines.push(
      `Upstream warnings: ${errored.map((e) => `${e.name} (${e.error ?? "error"})`).join("; ")}`,
    );
  }

  if (detail === "summary" && !rawQuery && !query.server) {
    lines.push(`Servers (${statuses.length}):`);
    for (const s of statuses) {
      const serverTools = allTools
        .filter((t) => t.server === s.name)
        .map((t) => t.jsName)
        .slice(0, 12);
      const more = s.toolCount > 12 ? `, +${s.toolCount - 12} more` : "";
      lines.push(
        `- ${s.jsName} [${s.status}, ${s.toolCount} tools]: ${serverTools.join(", ")}${more}`,
      );
    }
    return lines.join("\n");
  }

  if (scored.length === 0) {
    lines.push(
      `No direct matches for "${rawQuery}" across ${allTools.length} tools. Showing server overview (try broader terms or detail="summary"):`,
    );
    for (const s of statuses) {
      const sample = allTools
        .filter((t) => t.server === s.name)
        .slice(0, 10)
        .map((t) => t.jsName);
      const more = s.toolCount > 10 ? `, +${s.toolCount - 10} more` : "";
      lines.push(`- ${s.jsName} (${s.toolCount} tools): ${sample.join(", ")}${more}`);
    }
    return lines.join("\n");
  }

  const limited = scored.slice(0, limit).map((item) => item.tool);

  lines.push(
    `Matched ${limited.length} of ${scored.length} tools (total catalog: ${allTools.length}):`,
  );

  for (const t of limited) {
    const desc = t.description ? ` — ${t.description.replace(/\s+/g, " ").slice(0, 140)}` : "";
    if (detail === "summary") {
      lines.push(`- mcp.${t.jsServer}.${t.jsName}${desc}`);
    } else if (detail === "signatures") {
      lines.push(`${formatToolSignature(t)}${desc ? ` // ${desc.slice(3)}` : ""}`);
    } else {
      lines.push(`${formatToolSignature(t)}${desc ? ` // ${desc.slice(3)}` : ""}`);
      lines.push(`  schema: ${JSON.stringify(t.inputSchema)}`);
    }
  }

  if (scored.length > limit) {
    lines.push(`... ${scored.length - limit} more tools omitted. Narrow your query or increase limit.`);
  }

  return lines.join("\n");
}

export function searchToolCatalog(
  tools: UpstreamToolInfo[],
  statuses: ServerConnectionStatus[],
  query: SearchQuery = {},
): string {
  let filtered = tools;
  if (query.server) {
    const target = query.server.toLowerCase();
    filtered = filtered.filter(
      (t) => t.server.toLowerCase() === target || t.jsServer.toLowerCase() === target,
    );
  }
  const scored = rankToolsBm25(filtered, (query.query ?? "").trim());
  return formatSearchMatches(scored, tools, statuses, query);
}
