#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import os from "node:os";
import { ALL_CLIENTS } from "./adapters/index.js";
import { formatBenchmarkMarkdown } from "./bench/metrics.js";
import { BenchMode, LiveProvider, runBenchmark, runRealWorldStackBenchmark } from "./bench/runner.js";
import { formatAuditCard, formatAuditShareMarkdown, runAudit } from "./commands/audit.js";
import { formatDoctorReport, runDoctor } from "./commands/doctor.js";
import { disableSmode, enableSmode, scanConfigs } from "./commands/manage.js";
import { addServerToRegistry, removeServerFromRegistry } from "./commands/registry-manage.js";
import { runSandboxScript } from "./commands/run.js";
import { normalizeToolPolicy } from "./policy.js";
import { getDefaultRegistryPath, loadRegistry } from "./registry.js";
import { runStdioSmodeServer } from "./server/mcp-server.js";
import {
  formatStatsCard,
  formatStatsShareMarkdown,
  getDefaultStatsPath,
  loadStats,
  mergeStats,
  resetStats,
} from "./stats.js";
import { ClientName, ConfigScope, ToolPolicy, UpstreamServerConfig } from "./types.js";

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith("--")) {
    return args[idx + 1];
  }
  const prefix = `${flag}=`;
  const eq = args.find((a) => a.startsWith(prefix));
  return eq ? eq.slice(prefix.length) : undefined;
}

function getAllFlagValues(args: string[], flags: string[]): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (flags.includes(arg) && i + 1 < args.length) {
      values.push(args[i + 1]);
      i += 1;
      continue;
    }
    for (const f of flags) {
      if (arg.startsWith(`${f}=`)) {
        values.push(arg.slice(f.length + 1));
      }
    }
  }
  return values;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function parseCsvFlag(args: string[], flag: string): string[] {
  const raw = getFlagValue(args, flag);
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parsePolicyFlags(args: string[]): ToolPolicy | undefined {
  const readOnly = hasFlag(args, "--read-only");
  const deny = parseCsvFlag(args, "--deny");
  const allow = parseCsvFlag(args, "--allow");
  return normalizeToolPolicy({ readOnly, deny, allow });
}

function parseClients(raw?: string): ClientName[] {
  if (!raw || raw === "all") return ALL_CLIENTS;
  const parts = raw.split(",").map((s) => s.trim().toLowerCase());
  const valid: ClientName[] = [];
  for (const p of parts) {
    const client = ALL_CLIENTS.find((name) => name === p);
    if (client) {
      valid.push(client);
    } else {
      throw new Error(`Unknown client "${p}". Expected ${ALL_CLIENTS.join(", ")}, or all.`);
    }
  }
  return valid;
}

function parseScopes(raw?: string): ConfigScope[] {
  if (!raw || raw === "all") return ["project", "global"];
  if (raw === "project" || raw === "global") return [raw];
  throw new Error(`Unknown scope "${raw}". Expected project, global, or all.`);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function printHelp(): void {
  console.log(`smode — Automatic Code-Mode MCP Wrapper (search + QuickJS sandboxed execute)

Usage:
  smode audit [--client all|${ALL_CLIENTS.join("|")}] [--scope all|project|global] [--timeout <ms>] [--json] [--markdown|--share] [--no-color]
  smode doctor [--scope all|project|global] [--timeout <ms>] [--json]
  smode scan [--client all|${ALL_CLIENTS.join("|")}] [--scope all|project|global]
  smode enable [--client ...] [--scope all|project|global] [--exclude name1,name2] [--read-only] [--deny p1,p2] [--allow p1,p2] [--dry-run]
  smode disable [--client ...] [--scope all|project|global] [--dry-run]
  smode add <name> [--scope project|global] [--transport stdio|http|sse] [--url <url>] [-H "Key: Value"] [-e KEY=VAL] [--cwd <dir>] [-- <cmd> [args...]]
  smode remove <name> [--scope project|global]
  smode run (<file.js>|-|--code "<code>") [--scope all|project|global] [--registry <path>] [--timeout <ms>] [--read-only] [--deny p1,p2] [--allow p1,p2]
  smode status [--scope all|project|global]
  smode stats [--scope all|project|global] [--json] [--markdown|--share] [--reset] [--no-color]
  smode serve --registry <path> [--search-mode lexical|hybrid] [--read-only] [--deny p1,p2] [--allow p1,p2] [--no-watch]
  smode bench [--mode offline|live] [--provider openai|anthropic|gemini|openai-compatible] [--model <name>] [--models <m1,m2>] [--preset small|heavy|real-world] [--base-url <url>] [--scales 15,30,60,100] [--out <dir>]

Examples:
  smode audit
  smode audit --share
  smode doctor
  smode scan
  smode enable --scope project --dry-run
  smode enable --client claude,codex --scope global --read-only
  smode add github -- npx -y @modelcontextprotocol/server-github
  smode add docs --url https://mcp.example.com/mcp -H "Authorization: Bearer token"
  smode run --code "return await mcp.github.list_issues({ repo: 'org/repo' })"
  smode disable --scope global
  smode stats
  smode bench --mode offline --scales 15,30,60,100
  smode bench --mode offline --preset heavy
  smode bench --preset real-world
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    printHelp();
    return;
  }

  if (cmd === "serve") {
    const registryPath = getFlagValue(args, "--registry");
    if (!registryPath) {
      process.stderr.write("smode serve requires --registry <path>\n");
      process.exit(1);
    }
    const modeRaw = (getFlagValue(args, "--search-mode") ?? process.env.SMODE_SEARCH_MODE ?? "lexical").toLowerCase();
    if (modeRaw !== "lexical" && modeRaw !== "hybrid") {
      process.stderr.write(`Invalid --search-mode "${modeRaw}". Expected "lexical" or "hybrid".\n`);
      process.exit(1);
    }
    await runStdioSmodeServer({
      registryPath,
      sourceConfig: getFlagValue(args, "--source-config"),
      searchMode: modeRaw,
      policy: parsePolicyFlags(args),
      watchRegistry: !hasFlag(args, "--no-watch"),
    });
    return;
  }

  if (cmd === "audit") {
    const clients = parseClients(getFlagValue(args, "--client"));
    const scopes = parseScopes(getFlagValue(args, "--scope"));
    const timeoutRaw = getFlagValue(args, "--timeout");
    const connectTimeoutMs = timeoutRaw !== undefined ? Number(timeoutRaw) : undefined;
    if (connectTimeoutMs !== undefined && (!Number.isFinite(connectTimeoutMs) || connectTimeoutMs <= 0)) {
      throw new Error(`Invalid --timeout "${timeoutRaw}". Expected a positive number of milliseconds.`);
    }
    const asJson = hasFlag(args, "--json");
    const asShare = hasFlag(args, "--share") || hasFlag(args, "--markdown");
    const noColor = hasFlag(args, "--no-color") || Boolean(process.env.NO_COLOR) || !process.stdout.isTTY;

    const report = await runAudit({ clients, scopes, connectTimeoutMs });
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else if (asShare) {
      console.log(formatAuditShareMarkdown(report));
    } else {
      console.log(formatAuditCard(report, { color: !noColor }));
    }
    return;
  }

  if (cmd === "scan") {
    const clients = parseClients(getFlagValue(args, "--client"));
    const scopes = parseScopes(getFlagValue(args, "--scope"));
    const items = await scanConfigs({ clients, scopes });

    console.log("Discovered MCP configurations:\n");
    for (const item of items) {
      const status = !item.config.exists
        ? "missing"
        : item.error
          ? `error: ${item.error}`
          : item.hasSmode
            ? `smode enabled (+${item.servers.length} unwrapped)`
            : `${item.servers.length} MCP server(s)`;
      console.log(`- [${item.config.scope}] ${item.config.label}`);
      console.log(`  path:   ${item.config.path}`);
      console.log(`  status: ${status}`);
      if (item.servers.length > 0) {
        console.log(`  mcps:   ${item.servers.join(", ")}`);
      }
    }
    return;
  }

  if (cmd === "doctor") {
    const scopes = parseScopes(getFlagValue(args, "--scope"));
    const timeoutRaw = getFlagValue(args, "--timeout");
    const connectTimeoutMs = timeoutRaw !== undefined ? Number(timeoutRaw) : undefined;
    if (connectTimeoutMs !== undefined && (!Number.isFinite(connectTimeoutMs) || connectTimeoutMs <= 0)) {
      throw new Error(`Invalid --timeout "${timeoutRaw}". Expected a positive number of milliseconds.`);
    }
    const asJson = hasFlag(args, "--json");
    const report = await runDoctor({ scopes, connectTimeoutMs });
    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatDoctorReport(report));
    }
    if (!report.ok) process.exitCode = 1;
    return;
  }

  if (cmd === "add") {
    const name = args[1];
    if (!name || name.startsWith("-")) {
      throw new Error(
        "Usage: smode add <name> [--scope project|global] [--url <url>] [--transport stdio|http|sse] [-H 'K: V'] [-e K=V] [-- <cmd> [args...]]",
      );
    }
    const dashDashIdx = args.indexOf("--");
    const addOptions = dashDashIdx === -1 ? args : args.slice(0, dashDashIdx);
    const cmdTokens = dashDashIdx === -1 ? [] : args.slice(dashDashIdx + 1);
    const scopeRaw = getFlagValue(addOptions, "--scope") ?? "project";
    if (scopeRaw !== "project" && scopeRaw !== "global") {
      throw new Error(`Invalid --scope "${scopeRaw}". Expected project or global.`);
    }
    const url = getFlagValue(addOptions, "--url");
    const transportRaw = getFlagValue(addOptions, "--transport")?.toLowerCase();

    let config: UpstreamServerConfig;
    if (url) {
      const transport = transportRaw === "sse" ? "sse" : "http";
      const headerList = getAllFlagValues(addOptions, ["-H", "--header"]);
      const headers: Record<string, string> = {};
      for (const h of headerList) {
        const sep = h.indexOf(":");
        if (sep <= 0) {
          throw new Error(`Invalid header "${h}". Expected "Key: Value".`);
        }
        headers[h.slice(0, sep).trim()] = h.slice(sep + 1).trim();
      }
      config = {
        transport,
        url,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
      };
    } else if (cmdTokens.length > 0) {
      const envList = getAllFlagValues(addOptions, ["-e", "--env"]);
      const env: Record<string, string> = {};
      for (const e of envList) {
        const sep = e.indexOf("=");
        if (sep <= 0) {
          throw new Error(`Invalid env "${e}". Expected "KEY=VALUE".`);
        }
        env[e.slice(0, sep).trim()] = e.slice(sep + 1);
      }
      const cwdVal = getFlagValue(addOptions, "--cwd");
      config = {
        transport: "stdio",
        command: cmdTokens[0],
        ...(cmdTokens.length > 1 ? { args: cmdTokens.slice(1) } : {}),
        ...(Object.keys(env).length > 0 ? { env } : {}),
        ...(cwdVal ? { cwd: cwdVal } : {}),
      };
    } else {
      throw new Error(
        'Provide either --url <url> for a remote MCP server or "-- <command> [args...]" for a stdio MCP server.',
      );
    }

    const res = await addServerToRegistry({ name, config, scope: scopeRaw });
    console.log(
      `${res.replaced ? "Updated" : "Added"} MCP server "${res.name}" (${res.transport}) in ${res.registryPath}`,
    );
    return;
  }

  if (cmd === "remove") {
    const name = args[1];
    if (!name || name.startsWith("-")) {
      throw new Error("Usage: smode remove <name> [--scope project|global]");
    }
    const scopeRaw = getFlagValue(args, "--scope") ?? "project";
    if (scopeRaw !== "project" && scopeRaw !== "global") {
      throw new Error(`Invalid --scope "${scopeRaw}". Expected project or global.`);
    }
    const res = await removeServerFromRegistry({ name, scope: scopeRaw });
    if (res.removed) {
      console.log(`Removed MCP server "${res.name}" from ${res.registryPath}`);
    } else {
      console.log(`Server "${res.name}" was not found in ${res.registryPath}`);
    }
    return;
  }

  if (cmd === "run") {
    const inlineCode = getFlagValue(args, "--code") ?? getFlagValue(args, "-c");
    let code = inlineCode;
    if (!code) {
      const target = args[1];
      if (!target || (target.startsWith("-") && target !== "-")) {
        throw new Error(
          'Usage: smode run (<file.js>|-|--code "<code>") [--scope all|project|global] [--registry <path>] [--timeout <ms>] [--read-only] [--deny ...] [--allow ...]',
        );
      }
      code = target === "-" ? await readStdin() : await readFile(target, "utf8");
    }
    const registryPath = getFlagValue(args, "--registry");
    const scopes = parseScopes(getFlagValue(args, "--scope"));
    const timeoutRaw = getFlagValue(args, "--timeout");
    const timeoutMs = timeoutRaw !== undefined ? Number(timeoutRaw) : undefined;
    if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
      throw new Error(`Invalid --timeout "${timeoutRaw}". Expected a positive number of milliseconds.`);
    }
    const policy = parsePolicyFlags(args);
    const res = await runSandboxScript({ code, scopes, registryPath, policy, timeoutMs });
    if (res.logs.length > 0) {
      for (const line of res.logs) process.stderr.write(`${line}\n`);
    }
    if (!res.ok) {
      process.stderr.write(`Error: ${res.error ?? "execution failed"}\n`);
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify(res.result ?? null, null, 2));
    return;
  }

  if (cmd === "enable") {
    const clients = parseClients(getFlagValue(args, "--client"));
    const scopes = parseScopes(getFlagValue(args, "--scope"));
    const excludeRaw = getFlagValue(args, "--exclude");
    const exclude = excludeRaw
      ? excludeRaw.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
    const policy = parsePolicyFlags(args);
    const dryRun = hasFlag(args, "--dry-run");

    const actions = await enableSmode({ clients, scopes, exclude, policy, dryRun });
    if (actions.length === 0) {
      console.log("No matching MCP configurations needed changes.");
      return;
    }

    console.log(dryRun ? "Dry run — proposed changes:\n" : "smode enabled:\n");
    for (const act of actions) {
      console.log(`- [${act.scope}] ${act.client}: ${act.path}`);
      console.log(`  disabled & wrapped: ${act.wrappedServers.join(", ") || "(none)"}`);
      if (act.skippedServers.length > 0) {
        console.log(`  skipped: ${act.skippedServers.join(", ")}`);
      }
      console.log(`  registry: ${act.registryPath}`);
      if (act.backupPath) {
        console.log(`  backup:   ${act.backupPath}`);
      }
    }
    return;
  }

  if (cmd === "disable") {
    const clients = parseClients(getFlagValue(args, "--client"));
    const scopes = parseScopes(getFlagValue(args, "--scope"));
    const dryRun = hasFlag(args, "--dry-run");

    const actions = await disableSmode({ clients, scopes, dryRun });
    if (actions.length === 0) {
      console.log("No smode-managed configurations found to restore.");
      return;
    }

    console.log(dryRun ? "Dry run — proposed restore:\n" : "smode disabled & original MCPs restored:\n");
    for (const act of actions) {
      console.log(`- [${act.scope}] ${act.client}: ${act.path}`);
      console.log(`  restored: ${act.restoredServers.join(", ") || "(removed smode entry)"}`);
      if (act.backupPath) {
        console.log(`  backup:   ${act.backupPath}`);
      }
    }
    return;
  }

  if (cmd === "status") {
    const scopes = parseScopes(getFlagValue(args, "--scope"));
    for (const scope of scopes) {
      const regPath = getDefaultRegistryPath(scope, process.cwd(), os.homedir());
      const reg = await loadRegistry(regPath, scope);
      const entries = Object.entries(reg.servers);
      console.log(`[${scope}] registry: ${regPath}`);
      if (reg.policy) {
        const parts: string[] = [];
        if (reg.policy.readOnly) parts.push("readOnly");
        if (reg.policy.deny?.length) parts.push(`deny=[${reg.policy.deny.join(", ")}]`);
        if (reg.policy.allow?.length) parts.push(`allow=[${reg.policy.allow.join(", ")}]`);
        if (parts.length > 0) console.log(`  policy: ${parts.join(" ")}`);
      }
      if (entries.length === 0) {
        console.log("  (no wrapped servers)\n");
        continue;
      }
      for (const [key, entry] of entries) {
        console.log(
          `  - ${key} (${entry.config.transport}) <- ${entry.sourceClient} (${entry.sourcePath})`,
        );
      }
      console.log("");
    }
    return;
  }

  if (cmd === "stats") {
    const scopeArg = getFlagValue(args, "--scope");
    const scopes = parseScopes(scopeArg);
    const shouldReset = hasFlag(args, "--reset");
    const asJson = hasFlag(args, "--json");
    const asShare = hasFlag(args, "--share") || hasFlag(args, "--markdown");
    const noColor = hasFlag(args, "--no-color") || Boolean(process.env.NO_COLOR) || !process.stdout.isTTY;

    const paths = scopes.map((scope) => getDefaultStatsPath(scope, process.cwd(), os.homedir()));
    if (shouldReset) {
      await Promise.all(paths.map((p) => resetStats(p)));
      console.log(`Reset smode stats for scope: ${scopeArg ?? "all"}`);
      return;
    }

    const loaded = await Promise.all(paths.map((p) => loadStats(p)));
    const combined = mergeStats(loaded);
    const scopeLabel = scopes.length === 2 ? "project + global" : scopes[0];

    if (asJson) {
      console.log(JSON.stringify(combined, null, 2));
    } else if (asShare) {
      console.log(formatStatsShareMarkdown(combined));
    } else {
      console.log(formatStatsCard(combined, { color: !noColor, scopeLabel }));
    }
    return;
  }

  if (cmd === "bench") {
    const modeRaw = (getFlagValue(args, "--mode") ?? "offline").toLowerCase();
    if (modeRaw !== "offline" && modeRaw !== "live") {
      throw new Error(`Invalid --mode "${modeRaw}". Expected offline or live.`);
    }
    const providerRaw = getFlagValue(args, "--provider")?.toLowerCase() as LiveProvider | undefined;
    const model = getFlagValue(args, "--model");
    const modelsRaw = getFlagValue(args, "--models");
    const models = modelsRaw
      ? modelsRaw.split(",").map((s) => s.trim()).filter(Boolean)
      : undefined;
    const presetRaw = getFlagValue(args, "--preset")?.toLowerCase();
    const outDir = getFlagValue(args, "--out");
    if (presetRaw === "real-world") {
      if (modeRaw !== "offline" || getFlagValue(args, "--scales") !== undefined) {
        throw new Error("The real-world preset uses a fixed five-server catalog in offline mode.");
      }
      const { markdown, jsonPath, mdPath } = await runRealWorldStackBenchmark(outDir);
      console.log(markdown);
      console.log(`Saved JSON report: ${jsonPath}`);
      console.log(`Saved Markdown report: ${mdPath}`);
      return;
    }
    const preset =
      presetRaw === "small" || presetRaw === "heavy"
        ? (presetRaw as "small" | "heavy")
        : undefined;
    const baseUrl = getFlagValue(args, "--base-url");
    const scalesRaw = getFlagValue(args, "--scales");
    const scales = scalesRaw
      ? scalesRaw
          .split(",")
          .map((n) => Number(n.trim()))
          .filter((n) => Number.isFinite(n) && n > 0)
      : undefined;
    console.log(`Running smode benchmark (mode=${modeRaw})...`);
    const { report, jsonPath, mdPath } = await runBenchmark({
      mode: modeRaw as BenchMode,
      provider: providerRaw,
      model,
      models,
      preset,
      baseUrl,
      scales,
      outDir,
    });

    console.log("\n" + formatBenchmarkMarkdown(report));
    console.log(`Saved JSON report: ${jsonPath}`);
    console.log(`Saved Markdown report: ${mdPath}`);
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run "smode --help" for usage.`);
}

main().catch((err) => {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
