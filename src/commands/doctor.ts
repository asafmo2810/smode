import { access } from "node:fs/promises";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { getDefaultRegistryPath, loadRegistry } from "../registry.js";
import { executeInWorker } from "../sandbox/worker-executor.js";
import { getDefaultStatsPath, loadStats } from "../stats.js";
import { ConfigScope, ToolPolicy, UpstreamServerConfig } from "../types.js";
import { UpstreamManager } from "../upstream/manager.js";

export interface DoctorCheckResult {
  name: string;
  status: "ok" | "warn" | "error";
  detail: string;
}

export interface DoctorServerResult {
  scope: ConfigScope;
  name: string;
  transport: string;
  status: "ok" | "error";
  toolCount: number;
  latencyMs: number;
  error?: string;
}

export interface DoctorReport {
  ok: boolean;
  nodeVersion: string;
  sandboxMs: number;
  checks: DoctorCheckResult[];
  servers: DoctorServerResult[];
}

export interface DoctorOptions {
  scopes?: ConfigScope[];
  connectTimeoutMs?: number;
  cwd?: string;
  homeDir?: string;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function summarizePolicy(policy?: ToolPolicy): string {
  if (!policy) return "none";
  const parts: string[] = [];
  if (policy.readOnly) parts.push("readOnly");
  if (policy.deny?.length) parts.push(`deny(${policy.deny.length})`);
  if (policy.allow?.length) parts.push(`allow(${policy.allow.length})`);
  return parts.length > 0 ? parts.join(", ") : "none";
}

export async function runDoctor(opts: DoctorOptions = {}): Promise<DoctorReport> {
  const cwd = opts.cwd ?? process.cwd();
  const homeDir = opts.homeDir ?? os.homedir();
  const scopes: ConfigScope[] =
    opts.scopes && opts.scopes.length > 0 ? opts.scopes : ["project", "global"];
  const connectTimeoutMs = opts.connectTimeoutMs ?? 8_000;

  const checks: DoctorCheckResult[] = [];
  const servers: DoctorServerResult[] = [];

  // 1. Node.js version check
  const nodeVersion = process.version;
  const major = Number(nodeVersion.replace(/^v/, "").split(".")[0]);
  if (Number.isFinite(major) && major >= 22) {
    checks.push({ name: "Node.js", status: "ok", detail: `${nodeVersion} (>= 22 required)` });
  } else {
    checks.push({
      name: "Node.js",
      status: "error",
      detail: `${nodeVersion} (Node.js >= 22 is required)`,
    });
  }

  // 2. QuickJS WASM sandbox self-test
  const sandboxStart = performance.now();
  let sandboxMs = 0;
  try {
    const emptyUpstream = new UpstreamManager(Object.create(null));
    const res = await executeInWorker("return 2 + 2;", emptyUpstream, 5_000, new AbortController().signal);
    sandboxMs = Math.round(performance.now() - sandboxStart);
    await emptyUpstream.closeAll();
    if (res.ok && res.result === 4) {
      checks.push({
        name: "QuickJS WASM sandbox",
        status: "ok",
        detail: `healthy (${sandboxMs} ms)`,
      });
    } else {
      checks.push({
        name: "QuickJS WASM sandbox",
        status: "error",
        detail: res.error ?? `unexpected result: ${String(res.result)}`,
      });
    }
  } catch (err) {
    sandboxMs = Math.round(performance.now() - sandboxStart);
    checks.push({
      name: "QuickJS WASM sandbox",
      status: "error",
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 3. Registry, wrapped servers, and stats checks per scope
  for (const scope of scopes) {
    const regPath = getDefaultRegistryPath(scope, cwd, homeDir);
    const hasReg = await fileExists(regPath);
    if (!hasReg) {
      checks.push({
        name: `Registry (${scope})`,
        status: "ok",
        detail: `not initialized (${regPath})`,
      });
    } else {
      try {
        const reg = await loadRegistry(regPath, scope);
        const entries = Object.entries(reg.servers);
        checks.push({
          name: `Registry (${scope})`,
          status: "ok",
          detail: `${entries.length} server(s), policy: ${summarizePolicy(reg.policy)} (${regPath})`,
        });

        if (entries.length > 0) {
          const configs: Record<string, UpstreamServerConfig> = Object.create(null);
          for (const [key, entry] of entries) {
            configs[key] = entry.config;
          }
          const manager = new UpstreamManager(configs, {
            connectTimeoutMs,
            policy: reg.policy,
          });
          try {
            const probeStart = performance.now();
            const { statuses } = await manager.discoverAllTools();
            const probeMs = Math.round(performance.now() - probeStart);
            for (const st of statuses) {
              servers.push({
                scope,
                name: st.name,
                transport: st.transport,
                status: st.status === "connected" ? "ok" : "error",
                toolCount: st.toolCount,
                latencyMs: probeMs,
                ...(st.error ? { error: st.error } : {}),
              });
            }
          } finally {
            await manager.closeAll();
          }
        }
      } catch (err) {
        checks.push({
          name: `Registry (${scope})`,
          status: "error",
          detail: `failed to load ${regPath}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    const statsPath = getDefaultStatsPath(scope, cwd, homeDir);
    if (await fileExists(statsPath)) {
      try {
        const stats = await loadStats(statsPath);
        checks.push({
          name: `Stats (${scope})`,
          status: "ok",
          detail: `${stats.totalExecutions} execution(s) recorded (${statsPath})`,
        });
      } catch (err) {
        checks.push({
          name: `Stats (${scope})`,
          status: "warn",
          detail: `unreadable stats file ${statsPath}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  }

  const hasError =
    checks.some((c) => c.status === "error") || servers.some((s) => s.status === "error");

  return {
    ok: !hasError,
    nodeVersion,
    sandboxMs,
    checks,
    servers,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [];
  lines.push("smode doctor\n");

  for (const c of report.checks) {
    const icon = c.status === "ok" ? "[OK]" : c.status === "warn" ? "[WARN]" : "[ERR]";
    lines.push(`${icon} ${c.name}: ${c.detail}`);
  }

  if (report.servers.length > 0) {
    lines.push("\nWrapped MCP servers:");
    for (const s of report.servers) {
      const icon = s.status === "ok" ? "[OK]" : "[ERR]";
      const info =
        s.status === "ok"
          ? `${s.toolCount} tool(s) (${s.transport})`
          : `${s.transport} — ${s.error ?? "unreachable"}`;
      lines.push(`  ${icon} [${s.scope}] ${s.name}: ${info}`);
    }
  } else {
    lines.push("\nNo wrapped MCP servers to probe. Run `smode enable` or `smode add` to wrap servers.");
  }

  lines.push(`\nOverall: ${report.ok ? "HEALTHY" : "ISSUES DETECTED"}`);
  return lines.join("\n");
}
