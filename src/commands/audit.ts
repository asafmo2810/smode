import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  ADAPTERS,
  ALL_CLIENTS,
  DiscoveredConfig,
  discoverAllConfigs,
} from "../adapters/index.js";
import { parseJsonConfig } from "../adapters/json-adapter.js";
import { estimateTokens } from "../bench/metrics.js";
import { getDefaultRegistryPath, loadRegistry } from "../registry.js";
import { EXECUTE_TOOL_DEF, SEARCH_TOOL_DEF } from "../server/mcp-server.js";
import { ClientName, ConfigScope, UpstreamServerConfig } from "../types.js";
import { UpstreamManager } from "../upstream/manager.js";

export interface AuditOptions {
  clients?: ClientName[];
  scopes?: ConfigScope[];
  cwd?: string;
  homeDir?: string;
  connectTimeoutMs?: number;
  includeWrapped?: boolean;
}

export interface AuditedServer {
  name: string;
  transport: UpstreamServerConfig["transport"];
  clients: ClientName[];
  scopes: ConfigScope[];
  wrapped: boolean;
  status: "ok" | "error";
  toolCount: number;
  schemaBytes: number;
  estimatedTokens: number;
  error?: string;
}

export interface AuditedConfig {
  client: ClientName;
  scope: ConfigScope;
  path: string;
  label: string;
  hasSmode: boolean;
  unwrappedServerCount: number;
  wrappedServerCount: number;
  error?: string;
}

export interface AuditSummary {
  totalClientsWithServers: number;
  totalServers: number;
  connectedServers: number;
  failedServers: number;
  totalTools: number;
  totalSchemaBytes: number;
  totalSchemaTokens: number;
  smodeToolCount: number;
  smodeSchemaBytes: number;
  smodeSchemaTokens: number;
  tokensSavedPerPrompt: number;
  reductionPct: number;
  exceeds100ToolCap: boolean;
  estCostPer100PromptsAt3PerM: number;
  estCostPer100PromptsAt15PerM: number;
}

export interface AuditReport {
  generatedAt: string;
  smodeEnabled: boolean;
  configs: AuditedConfig[];
  servers: AuditedServer[];
  summary: AuditSummary;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 5000;
const SMODE_BASELINE_TOOLS = [SEARCH_TOOL_DEF, EXECUTE_TOOL_DEF] as const;

export function getSmodeBaselineMetrics(): {
  toolCount: number;
  schemaBytes: number;
  estimatedTokens: number;
} {
  const json = JSON.stringify(SMODE_BASELINE_TOOLS);
  return {
    toolCount: SMODE_BASELINE_TOOLS.length,
    schemaBytes: Buffer.byteLength(json, "utf8"),
    estimatedTokens: estimateTokens(json),
  };
}

async function hasSmodeEntry(cfg: DiscoveredConfig): Promise<boolean> {
  const raw = await readFile(cfg.path, "utf8");
  if (cfg.format === "json") {
    const doc = parseJsonConfig(raw, cfg.rootKey);
    const map = doc[cfg.rootKey];
    return Boolean(map && typeof map === "object" && !Array.isArray(map) && Object.hasOwn(map, "smode"));
  }
  const { parse } = await import("smol-toml");
  const doc = parse(raw) as Record<string, unknown>;
  const map = doc[cfg.rootKey];
  return Boolean(map && typeof map === "object" && !Array.isArray(map) && Object.hasOwn(map, "smode"));
}

function getServerDedupeKey(name: string, config: UpstreamServerConfig): string {
  if (config.transport === "stdio") {
    return `stdio::${name}::${config.command}::${JSON.stringify(config.args ?? [])}::${config.cwd ?? ""}`;
  }
  return `${config.transport}::${name}::${config.url}`;
}

interface CandidateServer {
  dedupeKey: string;
  managerKey: string;
  name: string;
  config: UpstreamServerConfig;
  clients: Set<ClientName>;
  scopes: Set<ConfigScope>;
  seenWrapped: boolean;
  seenUnwrapped: boolean;
}

export async function runAudit(options: AuditOptions = {}): Promise<AuditReport> {
  const cwd = options.cwd ?? process.cwd();
  const homeDir = options.homeDir ?? os.homedir();
  const scopes: ConfigScope[] =
    options.scopes && options.scopes.length > 0 ? options.scopes : ["project", "global"];
  const clients: ClientName[] =
    options.clients && options.clients.length > 0 ? options.clients : ALL_CLIENTS;
  const clientSet = new Set<ClientName>(clients);
  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const includeWrapped = options.includeWrapped ?? true;

  const discovered = await discoverAllConfigs({ clients, scopes, cwd, homeDir });
  const existingConfigs = discovered.filter((cfg) => cfg.exists);

  const auditedConfigs: AuditedConfig[] = [];
  const configByPath = new Map<string, AuditedConfig>();
  const candidatesByDedupe = new Map<string, CandidateServer>();
  const usedManagerKeys = new Set<string>();
  const clientsWithServers = new Set<ClientName>();

  let smodeEnabled = false;

  const allocateManagerKey = (name: string): string => {
    if (!usedManagerKeys.has(name)) {
      usedManagerKeys.add(name);
      return name;
    }
    let idx = 2;
    while (usedManagerKeys.has(`${name}#${idx}`)) {
      idx += 1;
    }
    const key = `${name}#${idx}`;
    usedManagerKeys.add(key);
    return key;
  };

  const addCandidate = (
    name: string,
    config: UpstreamServerConfig,
    client: ClientName,
    scope: ConfigScope,
    wrapped: boolean,
  ) => {
    clientsWithServers.add(client);
    const dedupeKey = getServerDedupeKey(name, config);
    const existing = candidatesByDedupe.get(dedupeKey);
    if (existing) {
      existing.clients.add(client);
      existing.scopes.add(scope);
      if (wrapped) {
        existing.seenWrapped = true;
      } else {
        existing.seenUnwrapped = true;
      }
      return;
    }
    candidatesByDedupe.set(dedupeKey, {
      dedupeKey,
      managerKey: allocateManagerKey(name),
      name,
      config,
      clients: new Set([client]),
      scopes: new Set([scope]),
      seenWrapped: wrapped,
      seenUnwrapped: !wrapped,
    });
  };

  // 1. Read unwrapped servers from all existing client configs.
  for (const cfg of existingConfigs) {
    try {
      const adapter = ADAPTERS[cfg.client];
      const servers = await adapter.readServers(cfg.path, cfg.rootKey);
      const hasSmode = await hasSmodeEntry(cfg);
      if (hasSmode) {
        smodeEnabled = true;
      }
      const entries = Object.entries(servers);
      for (const [serverName, serverConfig] of entries) {
        addCandidate(serverName, serverConfig, cfg.client, cfg.scope, false);
      }
      const auditedCfg: AuditedConfig = {
        client: cfg.client,
        scope: cfg.scope,
        path: cfg.path,
        label: cfg.label,
        hasSmode,
        unwrappedServerCount: entries.length,
        wrappedServerCount: 0,
      };
      auditedConfigs.push(auditedCfg);
      configByPath.set(path.resolve(cfg.path), auditedCfg);
    } catch (err) {
      const auditedCfg: AuditedConfig = {
        client: cfg.client,
        scope: cfg.scope,
        path: cfg.path,
        label: cfg.label,
        hasSmode: false,
        unwrappedServerCount: 0,
        wrappedServerCount: 0,
        error: err instanceof Error ? err.message : String(err),
      };
      auditedConfigs.push(auditedCfg);
      configByPath.set(path.resolve(cfg.path), auditedCfg);
    }
  }

  // 2. Read wrapped servers from .smode/registry.json for each requested scope.
  for (const scope of scopes) {
    const scopeHasSmodeConfig = auditedConfigs.some((c) => c.scope === scope && c.hasSmode);
    if (!includeWrapped && !scopeHasSmodeConfig) {
      continue;
    }
    const registryPath = getDefaultRegistryPath(scope, cwd, homeDir);
    try {
      const registry = await loadRegistry(registryPath, scope);
      const entries = Object.values(registry.servers);
      for (const entry of entries) {
        if (entry.sourceClient === "manual" || !clientSet.has(entry.sourceClient)) continue;
        smodeEnabled = true;
        addCandidate(entry.name, entry.config, entry.sourceClient, scope, true);
        const resolvedSource = path.resolve(entry.sourcePath);
        const matchedCfg = configByPath.get(resolvedSource);
        if (matchedCfg) {
          matchedCfg.wrappedServerCount += 1;
          matchedCfg.hasSmode = true;
        }
      }
    } catch {
      // Ignore corrupt or unreadable registry during audit so other configs still report.
    }
  }

  // 3. Connect to deduplicated upstream servers and measure exact tool schemas.
  const candidates = Array.from(candidatesByDedupe.values());
  const managerConfigs: Record<string, UpstreamServerConfig> = Object.create(null);
  for (const c of candidates) {
    managerConfigs[c.managerKey] = c.config;
  }

  const auditedServers: AuditedServer[] = [];
  if (candidates.length > 0) {
    const manager = new UpstreamManager(managerConfigs, { connectTimeoutMs });
    try {
      const { tools, statuses } = await manager.discoverAllTools();
      const statusByKey = new Map(statuses.map((s) => [s.name, s]));
      const toolsByKey = new Map<string, typeof tools>();
      for (const tool of tools) {
        const list = toolsByKey.get(tool.server) ?? [];
        list.push(tool);
        toolsByKey.set(tool.server, list);
      }

      for (const c of candidates) {
        const st = statusByKey.get(c.managerKey);
        if (st && st.status === "connected") {
          const serverTools = toolsByKey.get(c.managerKey) ?? [];
          const mcpToolSchemas = serverTools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
            ...(t.annotations ? { annotations: t.annotations } : {}),
          }));
          const schemaJson = mcpToolSchemas.length > 0 ? JSON.stringify(mcpToolSchemas) : "";
          const schemaBytes = Buffer.byteLength(schemaJson, "utf8");
          const estimatedTokens = estimateTokens(schemaJson);
          auditedServers.push({
            name: c.name,
            transport: c.config.transport,
            clients: Array.from(c.clients),
            scopes: Array.from(c.scopes),
            wrapped: c.seenWrapped && !c.seenUnwrapped,
            status: "ok",
            toolCount: mcpToolSchemas.length,
            schemaBytes,
            estimatedTokens,
          });
        } else {
          auditedServers.push({
            name: c.name,
            transport: c.config.transport,
            clients: Array.from(c.clients),
            scopes: Array.from(c.scopes),
            wrapped: c.seenWrapped && !c.seenUnwrapped,
            status: "error",
            toolCount: 0,
            schemaBytes: 0,
            estimatedTokens: 0,
            error: st?.error ?? "Failed to connect",
          });
        }
      }
    } finally {
      await manager.closeAll();
    }
  }

  // Sort servers descending by estimatedTokens, then toolCount, then name.
  auditedServers.sort(
    (a, b) =>
      b.estimatedTokens - a.estimatedTokens ||
      b.toolCount - a.toolCount ||
      a.name.localeCompare(b.name),
  );

  // 4. Compute baseline & summary metrics.
  const baseline = getSmodeBaselineMetrics();
  const connectedServers = auditedServers.filter((s) => s.status === "ok").length;
  const failedServers = auditedServers.filter((s) => s.status === "error").length;
  const totalTools = auditedServers.reduce((sum, s) => sum + s.toolCount, 0);
  const totalSchemaBytes = auditedServers.reduce((sum, s) => sum + s.schemaBytes, 0);
  const totalSchemaTokens = auditedServers.reduce((sum, s) => sum + s.estimatedTokens, 0);
  const tokensSavedPerPrompt = Math.max(0, totalSchemaTokens - baseline.estimatedTokens);
  const reductionPct =
    totalSchemaTokens > 0
      ? Math.max(0, ((totalSchemaTokens - baseline.estimatedTokens) / totalSchemaTokens) * 100)
      : 0;

  const estCostPer100PromptsAt3PerM = ((totalSchemaTokens * 100) / 1_000_000) * 3;
  const estCostPer100PromptsAt15PerM = ((totalSchemaTokens * 100) / 1_000_000) * 15;

  return {
    generatedAt: new Date().toISOString(),
    smodeEnabled,
    configs: auditedConfigs,
    servers: auditedServers,
    summary: {
      totalClientsWithServers: clientsWithServers.size,
      totalServers: auditedServers.length,
      connectedServers,
      failedServers,
      totalTools,
      totalSchemaBytes,
      totalSchemaTokens,
      smodeToolCount: baseline.toolCount,
      smodeSchemaBytes: baseline.schemaBytes,
      smodeSchemaTokens: baseline.estimatedTokens,
      tokensSavedPerPrompt,
      reductionPct,
      exceeds100ToolCap: totalTools > 100,
      estCostPer100PromptsAt3PerM,
      estCostPer100PromptsAt15PerM,
    },
  };
}

// ---------------------------------------------------------------------------
// Formatters
// ---------------------------------------------------------------------------

const ANSI_REGEX = /\x1b\[[0-9;]*m/g;

function stripAnsi(str: string): string {
  return str.replace(ANSI_REGEX, "");
}

function visibleLength(str: string): number {
  return stripAnsi(str).length;
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  if (maxLen <= 1) return text.slice(0, maxLen);
  return `${text.slice(0, maxLen - 1)}…`;
}

function formatNumber(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

function formatUsd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

function renderBar(value: number, maxValue: number, width: number): string {
  if (width <= 0) return "";
  if (maxValue <= 0 || value <= 0) return "░".repeat(width);
  const filled = Math.max(1, Math.min(width, Math.round((value / maxValue) * width)));
  return "█".repeat(filled) + "░".repeat(width - filled);
}

export function formatAuditCard(
  report: AuditReport,
  opts?: { color?: boolean },
): string {
  const useColor = opts?.color ?? Boolean(process.stdout.isTTY && !process.env.NO_COLOR);

  const c = {
    reset: useColor ? "\x1b[0m" : "",
    bold: useColor ? "\x1b[1m" : "",
    dim: useColor ? "\x1b[2m" : "",
    cyan: useColor ? "\x1b[36m" : "",
    green: useColor ? "\x1b[32m" : "",
    yellow: useColor ? "\x1b[33m" : "",
    red: useColor ? "\x1b[31m" : "",
    magenta: useColor ? "\x1b[35m" : "",
  };

  const paint = (code: string, text: string): string => (useColor ? `${code}${text}${c.reset}` : text);

  const INNER_WIDTH = 66;
  const hr = (left: string, fill: string, right: string) =>
    paint(c.dim, `${left}${fill.repeat(INNER_WIDTH + 2)}${right}`);

  const row = (content = ""): string => {
    const len = visibleLength(content);
    const pad = Math.max(0, INNER_WIDTH - len);
    return `${paint(c.dim, "│")} ${content}${" ".repeat(pad)} ${paint(c.dim, "│")}`;
  };

  const { summary, servers } = report;
  const lines: string[] = [];

  lines.push(hr("╭", "─", "╮"));

  // Title bar
  const titleLeft = `${paint(c.bold + c.cyan, "smode audit")} ${paint(c.dim, "· MCP Schema Tax Report")}`;
  const statusBadge = report.smodeEnabled
    ? paint(c.bold + c.green, "[smode enabled]")
    : "";
  if (statusBadge) {
    const gap = Math.max(1, INNER_WIDTH - visibleLength(titleLeft) - visibleLength(statusBadge));
    lines.push(row(`${titleLeft}${" ".repeat(gap)}${statusBadge}`));
  } else {
    lines.push(row(titleLeft));
  }

  lines.push(hr("├", "─", "┤"));

  // Empty state
  if (summary.totalServers === 0) {
    lines.push(row(paint(c.dim, "No MCP servers found in discovered client configurations.")));
    lines.push(row(paint(c.dim, "Run `smode scan` to inspect config paths.")));
    lines.push(hr("╰", "─", "╯"));
    return lines.join("\n");
  }

  // Overview line
  const clientWord = summary.totalClientsWithServers === 1 ? "client" : "clients";
  const serverWord = summary.totalServers === 1 ? "server" : "servers";
  const toolWord = summary.totalTools === 1 ? "tool" : "tools";
  lines.push(
    row(
      `${paint(c.bold, String(summary.totalClientsWithServers))} ${clientWord} · ` +
        `${paint(c.bold, String(summary.totalServers))} ${serverWord} ` +
        `${paint(c.dim, `(${summary.connectedServers} ok${summary.failedServers > 0 ? `, ${summary.failedServers} failed` : ""})`)} · ` +
        `${paint(c.bold, formatNumber(summary.totalTools))} ${toolWord}`,
    ),
  );

  // 100-tool cap warning badge
  if (summary.exceeds100ToolCap) {
    lines.push(
      row(
        paint(
          c.bold + c.yellow,
          `⚠ EXCEEDS 100-TOOL CAP (${formatNumber(summary.totalTools)} tools loaded per prompt)`,
        ),
      ),
    );
  }

  lines.push(row());

  // Schema comparison block
  const currentLabel = report.smodeEnabled ? "Unwrapped tax:" : "Current tax:  ";
  const currentTokensStr = `${formatNumber(summary.totalSchemaTokens)} tok/prompt`;
  const smodeTokensStr = `${formatNumber(summary.smodeSchemaTokens)} tok/prompt`;
  const savingsBadge =
    summary.totalSchemaTokens > 0
      ? paint(c.bold + c.green, `-${summary.reductionPct.toFixed(1)}%`)
      : paint(c.dim, "0.0%");

  lines.push(
    row(
      `${paint(c.dim, currentLabel)} ${paint(c.bold + c.red, currentTokensStr)} ` +
        `${paint(c.dim, `(${formatNumber(summary.totalTools)} tools)`)}`,
    ),
  );
  lines.push(
    row(
      `${paint(c.dim, "With smode:   ")} ${paint(c.bold + c.green, smodeTokensStr)} ` +
        `${paint(c.dim, `(${summary.smodeToolCount} tools)`)}  ${savingsBadge}`,
    ),
  );
  lines.push(
    row(
      `${paint(c.dim, "Savings:      ")} ${paint(c.bold + c.cyan, `${formatNumber(summary.tokensSavedPerPrompt)} tok/prompt`)}`,
    ),
  );
  lines.push(
    row(
      `${paint(c.dim, "100 prompts:  ")} ${paint(c.bold, formatUsd(summary.estCostPer100PromptsAt3PerM))} ` +
        `${paint(c.dim, "(@ $3/M) ·")} ${paint(c.bold, formatUsd(summary.estCostPer100PromptsAt15PerM))} ` +
        `${paint(c.dim, "(@ $15/M)")}`,
    ),
  );

  // Top offending servers
  const okServers = servers.filter((s) => s.status === "ok");
  const failedServersList = servers.filter((s) => s.status === "error");

  if (okServers.length > 0) {
    lines.push(hr("├", "─", "┤"));
    lines.push(row(paint(c.bold, "Top Schema Offenders")));
    const maxTokens = Math.max(1, ...okServers.map((s) => s.estimatedTokens));
    const shown = okServers.slice(0, 8);
    const barWidth = 14;
    const nameWidth = 20;

    for (const srv of shown) {
      const displayName = truncateText(srv.name, nameWidth).padEnd(nameWidth);
      const bar = renderBar(srv.estimatedTokens, maxTokens, barWidth);
      const toolsCol = `${srv.toolCount}t`.padStart(5);
      const tokCol = `${formatNumber(srv.estimatedTokens)} tok`.padStart(12);
      const pct =
        summary.totalSchemaTokens > 0
          ? `${Math.round((srv.estimatedTokens / summary.totalSchemaTokens) * 100)}%`.padStart(4)
          : "  0%";
      const wrappedTag = srv.wrapped ? paint(c.dim, " *") : "";
      lines.push(
        row(
          `${paint(c.bold, displayName)} ${paint(c.magenta, bar)} ${paint(c.dim, toolsCol)} ${tokCol} ${paint(c.dim, pct)}${wrappedTag}`,
        ),
      );
    }

    if (okServers.length > shown.length) {
      lines.push(row(paint(c.dim, `… +${okServers.length - shown.length} more servers`)));
    }
  }

  // Unreachable servers summary
  if (failedServersList.length > 0) {
    lines.push(hr("├", "─", "┤"));
    const header = paint(c.yellow, `Unreachable (${failedServersList.length}):`);
    const names = failedServersList.map((s) => s.name).join(", ");
    const maxNamesWidth = Math.max(10, INNER_WIDTH - visibleLength(header) - 1);
    lines.push(row(`${header} ${paint(c.dim, truncateText(names, maxNamesWidth))}`));
    const firstErr = failedServersList[0];
    if (firstErr?.error) {
      const errLine = `${firstErr.name}: ${firstErr.error.replace(/\s+/g, " ").trim()}`;
      lines.push(row(paint(c.dim, truncateText(errLine, INNER_WIDTH))));
    }
  }

  // CTA footer
  lines.push(hr("├", "─", "┤"));
  const hasUnwrapped = servers.some((s) => !s.wrapped);
  const cta =
    report.smodeEnabled && !hasUnwrapped
      ? `${paint(c.green, "✓")} All discovered servers are wrapped by smode · ${paint(c.cyan, "smode status")}`
      : `${paint(c.bold, "Next:")} preview with ${paint(c.bold + c.cyan, "smode enable --dry-run")} or run ${paint(c.bold + c.green, "smode enable")}`;
  lines.push(row(cta));
  lines.push(hr("╰", "─", "╯"));

  return lines.join("\n");
}

export function formatAuditShareMarkdown(report: AuditReport): string {
  const { summary } = report;
  if (summary.totalServers === 0) {
    return [
      "Ran `smode audit` on my MCP setup: 0 MCP servers found.",
      "Try it: `npx @asafmo2810/smode audit`",
    ].join("\n");
  }

  const capNote = summary.exceeds100ToolCap ? " (⚠️ exceeds 100-tool cap)" : "";
  const statusNote = report.smodeEnabled ? " *(smode enabled)*" : "";
  const serverWord = summary.totalServers === 1 ? "server" : "servers";
  const toolWord = summary.totalTools === 1 ? "tool" : "tools";

  return [
    `Just ran \`smode audit\` on my MCP setup${statusNote}:`,
    `- **${summary.totalServers} ${serverWord} / ${formatNumber(summary.totalTools)} ${toolWord}** → **${formatNumber(summary.totalSchemaTokens)} tokens** of tool schemas loaded on every prompt${capNote}`,
    `- With **smode** (${summary.smodeToolCount} tools): **${formatNumber(summary.smodeSchemaTokens)} tokens** (**-${summary.reductionPct.toFixed(1)}%**, saving **${formatNumber(summary.tokensSavedPerPrompt)} tok/prompt**)`,
    `- Est. schema tax per 100 prompts: **${formatUsd(summary.estCostPer100PromptsAt3PerM)}** (@ $3/M) · **${formatUsd(summary.estCostPer100PromptsAt15PerM)}** (@ $15/M)`,
    `Try it: \`npx @asafmo2810/smode audit\``,
  ].join("\n");
}
