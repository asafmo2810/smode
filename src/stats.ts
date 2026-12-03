import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { getSmodeDir } from "./registry.js";
import type { ConfigScope } from "./types.js";

export interface ServerStatEntry {
  calls: number;
  rawBytes: number;
  returnedBytes: number;
  errors: number;
}

export interface SmodeStats {
  version: 1;
  firstSeenAt: string;
  lastUpdatedAt: string;
  totalExecutions: number;
  totalSearchCalls: number;
  totalUpstreamCalls: number;
  batchedExecutions: number;
  totalUpstreamRawBytes: number;
  totalReturnedBytes: number;
  estimatedTokensSaved: number;
  byServer: Record<string, ServerStatEntry>;
}

export interface ExecutionStatEvent {
  upstreamCalls: number;
  upstreamRawBytes: number;
  returnedBytes: number;
  perServer?: Record<
    string,
    {
      calls: number;
      rawBytes: number;
      returnedBytes?: number;
      errors?: number;
    }
  >;
}

export interface FormatStatsCardOptions {
  color?: boolean;
  scopeLabel?: string;
}

const DISALLOWED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const STATS_LOCK_TIMEOUT_MS = 5_000;
const STATS_LOCK_RETRY_MS = 15;

// Queue writes within each process before competing with other processes for the file lock.
const writeQueues = new Map<string, Promise<unknown>>();

function enqueuePathWrite<T>(statsPath: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(statsPath);
  const prev = writeQueues.get(key) ?? Promise.resolve();
  const write = () => withStatsLock(key, fn);
  const next = prev.then(write, write);
  const tracked = next.then(
    () => undefined,
    () => undefined,
  );
  writeQueues.set(key, tracked);
  tracked.finally(() => {
    if (writeQueues.get(key) === tracked) {
      writeQueues.delete(key);
    }
  });
  return next;
}

async function removeEmptyLock(lockPath: string): Promise<void> {
  try {
    await rmdir(lockPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
  }
}

async function recoverStatsLock(lockPath: string): Promise<void> {
  let owners: string[];
  try {
    owners = await readdir(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }

  if (owners.length === 1) {
    const pid = /^pid-([1-9][0-9]*)-[a-f0-9-]+$/.exec(owners[0])?.[1];
    if (!pid) return;
    try {
      process.kill(Number(pid), 0);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") return;
    }
    await rm(path.join(lockPath, owners[0]), { force: true });
  }

  // A new owner arrives with its own marker already present, so rmdir cannot remove its lock.
  await removeEmptyLock(lockPath);
}

async function withStatsLock<T>(statsPath: string, write: () => Promise<T>): Promise<T> {
  const lockPath = `${statsPath}.lock`;
  await mkdir(path.dirname(statsPath), { recursive: true, mode: 0o700 });
  const candidatePath = await mkdtemp(`${lockPath}-`, { encoding: "utf8" });
  const owner = `pid-${process.pid}-${randomUUID()}`;
  try {
    await writeFile(path.join(candidatePath, owner), "", { mode: 0o600 });
    const deadline = performance.now() + STATS_LOCK_TIMEOUT_MS;
    while (true) {
      try {
        // A populated directory cannot be replaced by another writer's rename.
        await rename(candidatePath, lockPath);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EEXIST" && code !== "ENOTEMPTY" && code !== "EPERM" && code !== "EACCES") {
          throw error;
        }
        await recoverStatsLock(lockPath);
        if (performance.now() >= deadline) throw new Error(`Timed out waiting for stats lock: ${lockPath}`);
        await delay(STATS_LOCK_RETRY_MS);
      }
    }

    try {
      return await write();
    } finally {
      await rm(path.join(lockPath, owner), { force: true });
      await removeEmptyLock(lockPath);
    }
  } finally {
    await rm(candidatePath, { recursive: true, force: true });
  }
}

function toNonNegativeNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return value;
}

function isValidIsoDate(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !Number.isNaN(Date.parse(value));
}

function normalizeServerMap(raw: unknown): Record<string, ServerStatEntry> {
  const result: Record<string, ServerStatEntry> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return result;
  }
  for (const [name, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!name || DISALLOWED_KEYS.has(name)) continue;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    result[name] = {
      calls: toNonNegativeNumber(obj.calls),
      rawBytes: toNonNegativeNumber(obj.rawBytes),
      returnedBytes: toNonNegativeNumber(obj.returnedBytes),
      errors: toNonNegativeNumber(obj.errors),
    };
  }
  return result;
}

function hasActivity(stats: SmodeStats): boolean {
  return (
    stats.totalExecutions > 0 ||
    stats.totalSearchCalls > 0 ||
    stats.totalUpstreamCalls > 0 ||
    stats.totalUpstreamRawBytes > 0 ||
    stats.totalReturnedBytes > 0 ||
    Object.keys(stats.byServer).length > 0
  );
}

export function getDefaultStatsPath(
  scope: ConfigScope,
  cwd = process.cwd(),
  homeDir = os.homedir(),
): string {
  return path.join(getSmodeDir(scope, cwd, homeDir), "stats.json");
}

export function resolveStatsPathFromRegistry(
  registryPath?: string,
  fallbackScope: ConfigScope = "project",
  cwd = process.cwd(),
  homeDir = os.homedir(),
): string {
  if (registryPath && registryPath.trim().length > 0) {
    return path.join(path.dirname(registryPath), "stats.json");
  }
  return getDefaultStatsPath(fallbackScope, cwd, homeDir);
}

export function createEmptyStats(now = new Date().toISOString()): SmodeStats {
  return {
    version: 1,
    firstSeenAt: now,
    lastUpdatedAt: now,
    totalExecutions: 0,
    totalSearchCalls: 0,
    totalUpstreamCalls: 0,
    batchedExecutions: 0,
    totalUpstreamRawBytes: 0,
    totalReturnedBytes: 0,
    estimatedTokensSaved: 0,
    byServer: {},
  };
}

export async function readStatsFile(statsPath: string): Promise<SmodeStats | undefined> {
  const now = new Date().toISOString();
  let raw: string;
  try {
    raw = await readFile(statsPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Expected a JSON object in the stats file.");
  }
  const obj = parsed as Record<string, unknown>;
  const firstSeenAt = isValidIsoDate(obj.firstSeenAt) ? obj.firstSeenAt : now;
  const lastUpdatedAt = isValidIsoDate(obj.lastUpdatedAt) ? obj.lastUpdatedAt : firstSeenAt;

  return {
    version: 1,
    firstSeenAt,
    lastUpdatedAt,
    totalExecutions: toNonNegativeNumber(obj.totalExecutions),
    totalSearchCalls: toNonNegativeNumber(obj.totalSearchCalls),
    totalUpstreamCalls: toNonNegativeNumber(obj.totalUpstreamCalls),
    batchedExecutions: toNonNegativeNumber(obj.batchedExecutions),
    totalUpstreamRawBytes: toNonNegativeNumber(obj.totalUpstreamRawBytes),
    totalReturnedBytes: toNonNegativeNumber(obj.totalReturnedBytes),
    estimatedTokensSaved: toNonNegativeNumber(obj.estimatedTokensSaved),
    byServer: normalizeServerMap(obj.byServer),
  };
}

export async function loadStats(statsPath: string): Promise<SmodeStats> {
  try {
    return (await readStatsFile(statsPath)) ?? createEmptyStats();
  } catch {
    return createEmptyStats();
  }
}

export function saveStats(statsPath: string, stats: SmodeStats): Promise<void> {
  return enqueuePathWrite(statsPath, () => writeStatsFile(statsPath, stats));
}

async function writeStatsFile(statsPath: string, stats: SmodeStats): Promise<void> {
  const now = new Date().toISOString();
  const next: SmodeStats = {
    version: 1,
    firstSeenAt: isValidIsoDate(stats.firstSeenAt) ? stats.firstSeenAt : now,
    lastUpdatedAt: isValidIsoDate(stats.lastUpdatedAt) ? stats.lastUpdatedAt : now,
    totalExecutions: toNonNegativeNumber(stats.totalExecutions),
    totalSearchCalls: toNonNegativeNumber(stats.totalSearchCalls),
    totalUpstreamCalls: toNonNegativeNumber(stats.totalUpstreamCalls),
    batchedExecutions: toNonNegativeNumber(stats.batchedExecutions),
    totalUpstreamRawBytes: toNonNegativeNumber(stats.totalUpstreamRawBytes),
    totalReturnedBytes: toNonNegativeNumber(stats.totalReturnedBytes),
    estimatedTokensSaved: toNonNegativeNumber(stats.estimatedTokensSaved),
    byServer: normalizeServerMap(stats.byServer),
  };

  const tmpPath = `${statsPath}.tmp-${randomUUID()}`;
  try {
    await writeFile(tmpPath, JSON.stringify(next, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    await rename(tmpPath, statsPath);
  } finally {
    await rm(tmpPath, { force: true });
  }
}

export function estimateTokensSaved(upstreamRawBytes: number, returnedBytes: number): number {
  const raw = toNonNegativeNumber(upstreamRawBytes);
  const ret = toNonNegativeNumber(returnedBytes);
  return Math.max(0, Math.ceil((raw - ret) / 4));
}

export async function recordExecutionStats(
  statsPath: string,
  event: ExecutionStatEvent,
): Promise<SmodeStats> {
  return enqueuePathWrite(statsPath, async () => {
    const current = await loadStats(statsPath);
    const now = new Date().toISOString();
    const upstreamCalls = toNonNegativeNumber(event.upstreamCalls);
    const upstreamRawBytes = toNonNegativeNumber(event.upstreamRawBytes);
    const returnedBytes = toNonNegativeNumber(event.returnedBytes);
    const tokensSaved = estimateTokensSaved(upstreamRawBytes, returnedBytes);

    const byServer: Record<string, ServerStatEntry> = { ...current.byServer };
    if (event.perServer) {
      for (const [serverName, delta] of Object.entries(event.perServer)) {
        if (!serverName || DISALLOWED_KEYS.has(serverName)) continue;
        const prev = byServer[serverName] ?? { calls: 0, rawBytes: 0, returnedBytes: 0, errors: 0 };
        byServer[serverName] = {
          calls: prev.calls + toNonNegativeNumber(delta.calls),
          rawBytes: prev.rawBytes + toNonNegativeNumber(delta.rawBytes),
          returnedBytes: prev.returnedBytes + toNonNegativeNumber(delta.returnedBytes),
          errors: prev.errors + toNonNegativeNumber(delta.errors),
        };
      }
    }

    const next: SmodeStats = {
      version: 1,
      firstSeenAt: hasActivity(current) ? current.firstSeenAt : now,
      lastUpdatedAt: now,
      totalExecutions: current.totalExecutions + 1,
      totalSearchCalls: current.totalSearchCalls,
      totalUpstreamCalls: current.totalUpstreamCalls + upstreamCalls,
      batchedExecutions: current.batchedExecutions + (upstreamCalls > 1 ? 1 : 0),
      totalUpstreamRawBytes: current.totalUpstreamRawBytes + upstreamRawBytes,
      totalReturnedBytes: current.totalReturnedBytes + returnedBytes,
      estimatedTokensSaved: current.estimatedTokensSaved + tokensSaved,
      byServer,
    };

    await writeStatsFile(statsPath, next);
    return next;
  });
}

export async function safeRecordExecutionStats(
  statsPath: string,
  event: ExecutionStatEvent,
): Promise<SmodeStats | undefined> {
  try {
    return await recordExecutionStats(statsPath, event);
  } catch {
    return undefined;
  }
}

export async function recordSearchStats(statsPath: string): Promise<SmodeStats> {
  return enqueuePathWrite(statsPath, async () => {
    const current = await loadStats(statsPath);
    const now = new Date().toISOString();
    const next: SmodeStats = {
      ...current,
      version: 1,
      firstSeenAt: hasActivity(current) ? current.firstSeenAt : now,
      lastUpdatedAt: now,
      totalSearchCalls: current.totalSearchCalls + 1,
    };
    await writeStatsFile(statsPath, next);
    return next;
  });
}

export async function safeRecordSearchStats(statsPath: string): Promise<SmodeStats | undefined> {
  try {
    return await recordSearchStats(statsPath);
  } catch {
    return undefined;
  }
}

export async function resetStats(statsPath: string): Promise<void> {
  return enqueuePathWrite(statsPath, async () => {
    await rm(statsPath, { force: true });
  });
}

export function mergeStats(list: SmodeStats[]): SmodeStats {
  if (list.length === 0) {
    return createEmptyStats();
  }

  const active = list.filter(hasActivity);
  const timestampSource = active.length > 0 ? active : list;

  let firstSeenAt = timestampSource[0].firstSeenAt;
  let lastUpdatedAt = timestampSource[0].lastUpdatedAt;

  for (const item of timestampSource) {
    if (isValidIsoDate(item.firstSeenAt) && Date.parse(item.firstSeenAt) < Date.parse(firstSeenAt)) {
      firstSeenAt = item.firstSeenAt;
    }
    if (
      isValidIsoDate(item.lastUpdatedAt) &&
      Date.parse(item.lastUpdatedAt) > Date.parse(lastUpdatedAt)
    ) {
      lastUpdatedAt = item.lastUpdatedAt;
    }
  }

  const byServer: Record<string, ServerStatEntry> = {};
  let totalExecutions = 0;
  let totalSearchCalls = 0;
  let totalUpstreamCalls = 0;
  let batchedExecutions = 0;
  let totalUpstreamRawBytes = 0;
  let totalReturnedBytes = 0;
  let estimatedTokensSaved = 0;

  for (const item of list) {
    totalExecutions += toNonNegativeNumber(item.totalExecutions);
    totalSearchCalls += toNonNegativeNumber(item.totalSearchCalls);
    totalUpstreamCalls += toNonNegativeNumber(item.totalUpstreamCalls);
    batchedExecutions += toNonNegativeNumber(item.batchedExecutions);
    totalUpstreamRawBytes += toNonNegativeNumber(item.totalUpstreamRawBytes);
    totalReturnedBytes += toNonNegativeNumber(item.totalReturnedBytes);
    estimatedTokensSaved += toNonNegativeNumber(item.estimatedTokensSaved);

    for (const [serverName, entry] of Object.entries(item.byServer ?? {})) {
      if (!serverName || DISALLOWED_KEYS.has(serverName)) continue;
      const prev = byServer[serverName] ?? { calls: 0, rawBytes: 0, returnedBytes: 0, errors: 0 };
      byServer[serverName] = {
        calls: prev.calls + toNonNegativeNumber(entry.calls),
        rawBytes: prev.rawBytes + toNonNegativeNumber(entry.rawBytes),
        returnedBytes: prev.returnedBytes + toNonNegativeNumber(entry.returnedBytes),
        errors: prev.errors + toNonNegativeNumber(entry.errors),
      };
    }
  }

  return {
    version: 1,
    firstSeenAt,
    lastUpdatedAt,
    totalExecutions,
    totalSearchCalls,
    totalUpstreamCalls,
    batchedExecutions,
    totalUpstreamRawBytes,
    totalReturnedBytes,
    estimatedTokensSaved,
    byServer,
  };
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\x1b\[[0-9;]*m/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

function formatNumber(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

function formatBytes(bytes: number): string {
  const value = toNonNegativeNumber(bytes);
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatUsd(amount: number): string {
  if (amount > 0 && amount < 0.01) return "<$0.01";
  return `$${amount.toFixed(2)}`;
}

function computeCompressionRatio(rawBytes: number, returnedBytes: number): number | null {
  if (rawBytes <= 0) return null;
  return rawBytes / Math.max(1, returnedBytes);
}

function formatDateShort(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso.slice(0, 10);
  return new Date(parsed).toISOString().slice(0, 10);
}

interface Palette {
  bold: (s: string) => string;
  dim: (s: string) => string;
  cyan: (s: string) => string;
  green: (s: string) => string;
  yellow: (s: string) => string;
  red: (s: string) => string;
}

function makePalette(color: boolean): Palette {
  if (!color) {
    const id = (s: string) => s;
    return { bold: id, dim: id, cyan: id, green: id, yellow: id, red: id };
  }
  return {
    bold: (s) => `\x1b[1m${s}\x1b[0m`,
    dim: (s) => `\x1b[2m${s}\x1b[0m`,
    cyan: (s) => `\x1b[36m${s}\x1b[0m`,
    green: (s) => `\x1b[32m${s}\x1b[0m`,
    yellow: (s) => `\x1b[33m${s}\x1b[0m`,
    red: (s) => `\x1b[31m${s}\x1b[0m`,
  };
}

function buildBox(sections: string[][], palette: Palette, minInnerWidth = 58): string {
  const allLines = sections.flat();
  let innerWidth = minInnerWidth;
  for (const line of allLines) {
    const visibleLen = stripAnsi(line).length;
    if (visibleLen > innerWidth) {
      innerWidth = visibleLen;
    }
  }

  const border = (s: string) => palette.dim(s);
  const top = border(`╭${"─".repeat(innerWidth + 2)}╮`);
  const divider = border(`├${"─".repeat(innerWidth + 2)}┤`);
  const bottom = border(`╰${"─".repeat(innerWidth + 2)}╯`);

  const output: string[] = [top];
  sections.forEach((section, idx) => {
    if (idx > 0) {
      output.push(divider);
    }
    for (const line of section) {
      const pad = Math.max(0, innerWidth - stripAnsi(line).length);
      output.push(`${border("│")} ${line}${" ".repeat(pad)} ${border("│")}`);
    }
  });
  output.push(bottom);
  return output.join("\n");
}

function formatKeyValue(label: string, value: string, labelWidth = 22, palette?: Palette): string {
  const padded = label.padEnd(labelWidth);
  return `${palette ? palette.dim(padded) : padded}${value}`;
}

export function formatStatsCard(stats: SmodeStats, opts: FormatStatsCardOptions = {}): string {
  const palette = makePalette(Boolean(opts.color));
  const titleParts = [palette.bold(palette.cyan("smode stats"))];
  if (opts.scopeLabel) {
    titleParts.push(palette.dim(`(${opts.scopeLabel})`));
  }
  const header = [titleParts.join(" ")];

  if (stats.totalExecutions === 0 && stats.totalSearchCalls === 0) {
    const emptyBody = [
      palette.yellow("No smode executions recorded yet."),
      "",
      "Run `smode enable` and use MCP tools through your AI client",
      "to start tracking local payload compression and token savings.",
    ];
    return buildBox([header, emptyBody], palette);
  }

  const batchPct =
    stats.totalExecutions > 0
      ? Math.round((stats.batchedExecutions / stats.totalExecutions) * 100)
      : 0;

  const ratio = computeCompressionRatio(stats.totalUpstreamRawBytes, stats.totalReturnedBytes);
  const payloadSummary =
    ratio !== null
      ? `${palette.bold(palette.green(`${ratio.toFixed(1)}x`))} (${formatBytes(stats.totalUpstreamRawBytes)} → ${formatBytes(stats.totalReturnedBytes)})`
      : `— (${formatBytes(stats.totalUpstreamRawBytes)} → ${formatBytes(stats.totalReturnedBytes)})`;

  const savedAt3 = (stats.estimatedTokensSaved / 1_000_000) * 3;
  const savedAt15 = (stats.estimatedTokensSaved / 1_000_000) * 15;

  const metricsSection = [
    formatKeyValue(
      "Executions",
      `${palette.bold(formatNumber(stats.totalExecutions))} (${formatNumber(stats.batchedExecutions)} batched, ${batchPct}%)`,
      22,
      palette,
    ),
    formatKeyValue("Search calls", palette.bold(formatNumber(stats.totalSearchCalls)), 22, palette),
    formatKeyValue(
      "Upstream calls",
      palette.bold(formatNumber(stats.totalUpstreamCalls)),
      22,
      palette,
    ),
    formatKeyValue("Payload compression", payloadSummary, 22, palette),
    formatKeyValue(
      "Est. tokens saved",
      palette.bold(palette.green(`~${formatNumber(stats.estimatedTokensSaved)}`)),
      22,
      palette,
    ),
    formatKeyValue(
      "Est. USD saved",
      `${palette.green(formatUsd(savedAt3))} ${palette.dim("@ $3/M")} · ${palette.green(formatUsd(savedAt15))} ${palette.dim("@ $15/M")}`,
      22,
      palette,
    ),
  ];

  const sections: string[][] = [header, metricsSection];

  const topServers = Object.entries(stats.byServer)
    .sort((a, b) => b[1].calls - a[1].calls || b[1].rawBytes - a[1].rawBytes || a[0].localeCompare(b[0]))
    .slice(0, 5);

  if (topServers.length > 0) {
    const serverLines: string[] = [palette.bold("Top servers")];
    const maxNameLen = Math.min(20, Math.max(...topServers.map(([name]) => name.length)));
    for (const [name, entry] of topServers) {
      const displayName = name.length > 20 ? `${name.slice(0, 19)}…` : name.padEnd(maxNameLen);
      const callsStr = `${formatNumber(entry.calls)} call${entry.calls === 1 ? "" : "s"}`;
      const bytesStr = `${formatBytes(entry.rawBytes)} → ${formatBytes(entry.returnedBytes)}`;
      const errStr =
        entry.errors > 0 ? ` · ${palette.red(`${formatNumber(entry.errors)} err`)}` : "";
      serverLines.push(`  ${palette.cyan(displayName)}  ${callsStr} · ${bytesStr}${errStr}`);
    }
    sections.push(serverLines);
  }

  const footer = [
    palette.dim(
      `Local-only stats · since ${formatDateShort(stats.firstSeenAt)} · updated ${formatDateShort(stats.lastUpdatedAt)}`,
    ),
  ];
  sections.push(footer);

  return buildBox(sections, palette);
}

export function formatStatsShareMarkdown(stats: SmodeStats): string {
  if (stats.totalExecutions === 0 && stats.totalSearchCalls === 0) {
    return [
      "No `smode` executions recorded yet — run `smode enable` and use your MCP tools first.",
      "Once you have some runs, use `smode stats --share` to generate a shareable summary.",
    ].join("\n");
  }

  const savedAt3 = (stats.estimatedTokensSaved / 1_000_000) * 3;
  const savedAt15 = (stats.estimatedTokensSaved / 1_000_000) * 15;
  const ratio = computeCompressionRatio(stats.totalUpstreamRawBytes, stats.totalReturnedBytes);
  const serverCount = Object.keys(stats.byServer).length;

  const line1 = `**smode** saved **~${formatNumber(stats.estimatedTokensSaved)} tokens** (${formatUsd(savedAt3)} @ $3/M · ${formatUsd(savedAt15)} @ $15/M) across **${formatNumber(stats.totalExecutions)}** executions (**${formatNumber(stats.totalUpstreamCalls)}** upstream MCP calls, **${formatNumber(stats.batchedExecutions)}** batched).`;

  const compressionPart =
    ratio !== null
      ? `Payload compression: **${ratio.toFixed(1)}x** (\`${formatBytes(stats.totalUpstreamRawBytes)}\` → \`${formatBytes(stats.totalReturnedBytes)}\`)`
      : `Payload processed: \`${formatBytes(stats.totalUpstreamRawBytes)}\` → \`${formatBytes(stats.totalReturnedBytes)}\``;
  const serverPart =
    serverCount > 0 ? ` across **${formatNumber(serverCount)}** MCP server${serverCount === 1 ? "" : "s"}` : "";
  const line2 = `${compressionPart}${serverPart}.`;

  const line3 = `Check your own local savings with \`smode stats --share\`.`;

  return [line1, line2, line3].join("\n");
}
