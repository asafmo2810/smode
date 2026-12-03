#!/usr/bin/env node
import os from "node:os";
import { ALL_CLIENTS } from "./adapters/index.js";
import { formatBenchmarkMarkdown } from "./bench/metrics.js";
import { BenchMode, LiveProvider, runBenchmark, runRealWorldStackBenchmark } from "./bench/runner.js";
import { formatAuditCard, formatAuditShareMarkdown, runAudit } from "./commands/audit.js";
import { disableSmode, enableSmode, scanConfigs } from "./commands/manage.js";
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
import { ClientName, ConfigScope } from "./types.js";

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx !== -1 && idx + 1 < args.length && !args[idx + 1].startsWith("--")) {
    return args[idx + 1];
  }
  const prefix = `${flag}=`;
  const eq = args.find((a) => a.startsWith(prefix));
  return eq ? eq.slice(prefix.length) : undefined;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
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

function printHelp(): void {
  console.log(`smode — Automatic Code-Mode MCP Wrapper (search + QuickJS sandboxed execute)

Usage:
  smode audit [--client all|${ALL_CLIENTS.join("|")}] [--scope all|project|global] [--timeout <ms>] [--json] [--markdown|--share] [--no-color]
  smode scan [--client all|${ALL_CLIENTS.join("|")}] [--scope all|project|global]
  smode enable [--client ...] [--scope all|project|global] [--exclude name1,name2] [--dry-run]
  smode disable [--client ...] [--scope all|project|global] [--dry-run]
  smode status [--scope all|project|global]
  smode stats [--scope all|project|global] [--json] [--markdown|--share] [--reset] [--no-color]
  smode serve --registry <path> [--search-mode lexical|hybrid]
  smode bench [--mode offline|live] [--provider openai|anthropic|gemini|openai-compatible] [--model <name>] [--models <m1,m2>] [--preset small|heavy|real-world] [--base-url <url>] [--scales 15,30,60,100] [--out <dir>]

Examples:
  smode audit
  smode audit --share
  smode scan
  smode enable --scope project --dry-run
  smode enable --client claude,codex --scope global
  smode disable --scope global
  smode stats
  smode bench --mode offline --scales 15,30,60,100
  smode bench --mode offline --preset heavy
  smode bench --preset real-world
  smode bench --mode live --provider openai --preset small
  smode bench --mode live --provider openai --models gpt-4o-mini,gpt-4o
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

  if (cmd === "enable") {
    const clients = parseClients(getFlagValue(args, "--client"));
    const scopes = parseScopes(getFlagValue(args, "--scope"));
    const excludeRaw = getFlagValue(args, "--exclude");
    const exclude = excludeRaw
      ? excludeRaw.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
    const dryRun = hasFlag(args, "--dry-run");

    const actions = await enableSmode({ clients, scopes, exclude, dryRun });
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
