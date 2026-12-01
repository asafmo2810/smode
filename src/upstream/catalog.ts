import { ServerConnectionStatus, UpstreamToolInfo } from "./manager.js";

export type SearchDetail = "summary" | "signatures" | "schema";

export interface SearchQuery {
  query?: string;
  server?: string;
  detail?: SearchDetail;
  limit?: number;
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
  return `mcp.${tool.jsServer}.${tool.jsName}(${callArgs}): Promise<unknown>`;
}

function scoreTool(tool: UpstreamToolInfo, tokens: string[]): number {
  if (tokens.length === 0) return 1;
  const serverLower = tool.server.toLowerCase();
  const jsServerLower = tool.jsServer.toLowerCase();
  const nameLower = tool.name.toLowerCase();
  const descLower = tool.description.toLowerCase();
  const props = Object.keys((tool.inputSchema?.properties ?? {}) as Record<string, unknown>)
    .join(" ")
    .toLowerCase();

  let score = 0;
  for (const tok of tokens) {
    if (nameLower === tok) score += 12;
    else if (nameLower.includes(tok)) score += 7;
    if (serverLower === tok || jsServerLower === tok) score += 6;
    else if (serverLower.includes(tok) || jsServerLower.includes(tok)) score += 3;
    if (descLower.includes(tok)) score += 2;
    if (props.includes(tok)) score += 2;
  }
  return score;
}

export function searchToolCatalog(
  tools: UpstreamToolInfo[],
  statuses: ServerConnectionStatus[],
  query: SearchQuery = {},
): string {
  const detail: SearchDetail = query.detail ?? "signatures";
  const limit = Math.max(1, Math.min(query.limit ?? 20, 100));
  const tokens = (query.query ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  let filtered = tools;
  if (query.server) {
    const target = query.server.toLowerCase();
    filtered = filtered.filter(
      (t) => t.server.toLowerCase() === target || t.jsServer.toLowerCase() === target,
    );
  }

  const scored = filtered
    .map((tool) => ({ tool, score: scoreTool(tool, tokens) }))
    .filter((item) => tokens.length === 0 || item.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));

  const limited = scored.slice(0, limit).map((item) => item.tool);

  const lines: string[] = [];
  const errored = statuses.filter((s) => s.status === "error");
  if (errored.length > 0) {
    lines.push(
      `Upstream warnings: ${errored.map((e) => `${e.name} (${e.error ?? "error"})`).join("; ")}`,
    );
  }

  if (detail === "summary" && tokens.length === 0 && !query.server) {
    lines.push(`Servers (${statuses.length}):`);
    for (const s of statuses) {
      const serverTools = tools
        .filter((t) => t.server === s.name)
        .map((t) => t.jsName)
        .slice(0, 8);
      const more = s.toolCount > 8 ? `, +${s.toolCount - 8} more` : "";
      lines.push(
        `- ${s.jsName} [${s.status}, ${s.toolCount} tools]: ${serverTools.join(", ")}${more}`,
      );
    }
    return lines.join("\n");
  }

  if (limited.length === 0) {
    lines.push(
      `No matching tools found (total available: ${tools.length} across ${statuses.length} servers).`,
    );
    lines.push(
      `Servers: ${statuses.map((s) => `${s.jsName}(${s.toolCount})`).join(", ")}`,
    );
    return lines.join("\n");
  }

  lines.push(
    `Matched ${limited.length} of ${scored.length} tools (total catalog: ${tools.length}):`,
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
