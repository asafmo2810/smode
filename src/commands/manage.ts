import { readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ADAPTERS,
  ALL_CLIENTS,
  DiscoveredConfig,
  discoverAllConfigs,
} from "../adapters/index.js";
import { parseJsonConfig } from "../adapters/json-adapter.js";
import { normalizeToolPolicy } from "../policy.js";
import {
  createBackup,
  getDefaultRegistryPath,
  loadRegistry,
  saveRegistry,
} from "../registry.js";
import { ClientName, ConfigScope, ManagedServerEntry, SmodeServerSpec, ToolPolicy } from "../types.js";

export interface ScanReportItem {
  config: DiscoveredConfig;
  servers: string[];
  hasSmode: boolean;
  error?: string;
}

export interface EnableOptions {
  clients?: ClientName[];
  scopes?: ConfigScope[];
  exclude?: string[];
  policy?: ToolPolicy;
  dryRun?: boolean;
  cwd?: string;
  homeDir?: string;
  smodeSpec?: SmodeServerSpec;
}

export interface EnableActionRecord {
  client: ClientName;
  scope: ConfigScope;
  path: string;
  wrappedServers: string[];
  skippedServers: string[];
  backupPath?: string;
  registryPath: string;
}

export interface DisableOptions {
  clients?: ClientName[];
  scopes?: ConfigScope[];
  dryRun?: boolean;
  cwd?: string;
  homeDir?: string;
}

export interface DisableActionRecord {
  client: ClientName;
  scope: ConfigScope;
  path: string;
  restoredServers: string[];
  backupPath?: string;
}

export function resolveDefaultSmodeSpec(registryPath: string, sourceConfig?: string): SmodeServerSpec {
  const thisFile = fileURLToPath(import.meta.url);
  const cliJsPath = path.resolve(path.dirname(thisFile), "..", "cli.js");
  return {
    command: process.execPath,
    args: [
      cliJsPath, "serve", "--registry", path.resolve(registryPath),
      ...(sourceConfig ? ["--source-config", path.resolve(sourceConfig)] : []),
    ],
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

export async function scanConfigs(opts: {
  clients?: ClientName[];
  scopes?: ConfigScope[];
  cwd?: string;
  homeDir?: string;
} = {}): Promise<ScanReportItem[]> {
  const discovered = await discoverAllConfigs(opts);
  const items: ScanReportItem[] = [];

  for (const cfg of discovered) {
    if (!cfg.exists) {
      items.push({ config: cfg, servers: [], hasSmode: false });
      continue;
    }
    try {
      const adapter = ADAPTERS[cfg.client];
      const servers = await adapter.readServers(cfg.path, cfg.rootKey);
      const smodePresent = await hasSmodeEntry(cfg);
      items.push({
        config: cfg,
        servers: Object.keys(servers),
        hasSmode: smodePresent,
      });
    } catch (err) {
      items.push({
        config: cfg,
        servers: [],
        hasSmode: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return items;
}

function resolveUniqueRegistryKey(
  baseName: string,
  client: ClientName,
  existing: Record<string, ManagedServerEntry>,
  sourcePath: string,
): string {
  const prev = existing[baseName];
  if (!prev || prev.sourcePath === sourcePath) {
    return baseName;
  }
  const clientScoped = `${client}_${baseName}`;
  if (!existing[clientScoped] || existing[clientScoped].sourcePath === sourcePath) {
    return clientScoped;
  }
  let idx = 2;
  while (existing[`${clientScoped}_${idx}`] && existing[`${clientScoped}_${idx}`].sourcePath !== sourcePath) {
    idx += 1;
  }
  return `${clientScoped}_${idx}`;
}

export async function enableSmode(opts: EnableOptions = {}): Promise<EnableActionRecord[]> {
  const cwd = opts.cwd ?? process.cwd();
  const homeDir = opts.homeDir ?? os.homedir();
  const scopes: ConfigScope[] =
    opts.scopes && opts.scopes.length > 0 ? opts.scopes : ["project", "global"];
  const clients = opts.clients && opts.clients.length > 0 ? opts.clients : ALL_CLIENTS;
  const exclude = new Set(opts.exclude);

  const actions: EnableActionRecord[] = [];

  for (const scope of scopes) {
    const discovered = await discoverAllConfigs({ clients, scopes: [scope], cwd, homeDir });
    const existingConfigs = discovered.filter((d) => d.exists);
    if (existingConfigs.length === 0) continue;

    const registryPath = getDefaultRegistryPath(scope, cwd, homeDir);
    const registry = await loadRegistry(registryPath, scope);
    const normalizedPolicy = normalizeToolPolicy(opts.policy);
    let registryPolicyUpdated = false;
    if (normalizedPolicy && !opts.dryRun) {
      registry.policy = normalizedPolicy;
      registryPolicyUpdated = true;
    }

    let savedRegistryForScope = false;
    for (const cfg of existingConfigs) {
      const adapter = ADAPTERS[cfg.client];
      const smodeSpec = opts.smodeSpec ?? resolveDefaultSmodeSpec(registryPath, cfg.path);
      const excluded = Object.entries(registry.servers).filter(
        ([, entry]) => entry.sourcePath === cfg.path && exclude.has(entry.name),
      );
      const applyRes = await adapter.applySmode(cfg.path, cfg.rootKey, smodeSpec, {
        exclude: opts.exclude,
        restore: Object.fromEntries(excluded.map(([, entry]) => [entry.name, entry.config])),
      });

      const wrappedNames = Object.keys(applyRes.wrapped);
      if (!applyRes.changed && excluded.length === 0) {
        continue;
      }

      let backupPath: string | undefined;
      if (!opts.dryRun) {
        const backup = await createBackup(cfg.path, scope, cwd, cfg.client, homeDir);
        backupPath = backup.backupPath;
        registry.backups.push(backup);

        for (const [serverName, serverConfig] of Object.entries(applyRes.wrapped)) {
          const key = resolveUniqueRegistryKey(serverName, cfg.client, registry.servers, cfg.path);
          registry.servers[key] = {
            name: serverName,
            config: serverConfig,
            sourceClient: cfg.client,
            sourcePath: cfg.path,
            sourceKey: cfg.rootKey,
            addedAt: new Date().toISOString(),
          };
        }
        // Make the wrapped entries recoverable before removing them from the client file.
        await saveRegistry(registryPath, registry);
        savedRegistryForScope = true;
        await writeFile(cfg.path, applyRes.nextContent, "utf8");
        if (excluded.length > 0) {
          for (const [key] of excluded) delete registry.servers[key];
          await saveRegistry(registryPath, registry);
        }
      }

      actions.push({
        client: cfg.client,
        scope,
        path: cfg.path,
        wrappedServers: wrappedNames,
        skippedServers: applyRes.skipped,
        backupPath,
        registryPath,
      });
    }

    if (registryPolicyUpdated && !savedRegistryForScope && Object.keys(registry.servers).length > 0) {
      await saveRegistry(registryPath, registry);
    }

  }

  return actions;
}

export async function disableSmode(opts: DisableOptions = {}): Promise<DisableActionRecord[]> {
  const cwd = opts.cwd ?? process.cwd();
  const homeDir = opts.homeDir ?? os.homedir();
  const scopes: ConfigScope[] =
    opts.scopes && opts.scopes.length > 0 ? opts.scopes : ["project", "global"];
  const clients = opts.clients && opts.clients.length > 0 ? opts.clients : ALL_CLIENTS;

  const actions: DisableActionRecord[] = [];

  for (const scope of scopes) {
    const registryPath = getDefaultRegistryPath(scope, cwd, homeDir);
    const registry = await loadRegistry(registryPath, scope);
    const discovered = await discoverAllConfigs({ clients, scopes: [scope], cwd, homeDir });

    let registryDirty = false;

    for (const cfg of discovered) {
      if (!cfg.exists) continue;
      const adapter = ADAPTERS[cfg.client];

      const serversForFile: Record<string, ManagedServerEntry["config"]> = Object.create(null);
      const keysToRemove: string[] = [];

      for (const [regKey, entry] of Object.entries(registry.servers)) {
        if (entry.sourcePath === cfg.path) {
          serversForFile[entry.name] = entry.config;
          keysToRemove.push(regKey);
        }
      }

      const restoreRes = await adapter.restoreServers(cfg.path, cfg.rootKey, serversForFile);
      if (!restoreRes.changed) continue;

      let backupPath: string | undefined;
      if (!opts.dryRun) {
        const backup = await createBackup(cfg.path, scope, cwd, cfg.client, homeDir);
        backupPath = backup.backupPath;
        await writeFile(cfg.path, restoreRes.nextContent, "utf8");
        for (const k of keysToRemove) {
          delete registry.servers[k];
        }
        registryDirty = true;
      }

      actions.push({
        client: cfg.client,
        scope,
        path: cfg.path,
        restoredServers: restoreRes.restored,
        backupPath,
      });
    }

    if (registryDirty && !opts.dryRun) {
      await saveRegistry(registryPath, registry);
    }
  }

  return actions;
}
