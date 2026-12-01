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
import {
  createBackup,
  getDefaultRegistryPath,
  loadRegistry,
  saveRegistry,
} from "../registry.js";
import { ClientName, ConfigScope, ManagedServerEntry, SmodeServerSpec } from "../types.js";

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

export function resolveDefaultSmodeSpec(registryPath: string): SmodeServerSpec {
  const thisFile = fileURLToPath(import.meta.url);
  const cliJsPath = path.resolve(path.dirname(thisFile), "..", "cli.js");
  return {
    command: process.execPath,
    args: [cliJsPath, "serve", "--registry", registryPath],
  };
}

async function hasSmodeEntry(cfg: DiscoveredConfig): Promise<boolean> {
  const raw = await readFile(cfg.path, "utf8");
  if (cfg.format === "json") {
    const doc = JSON.parse(raw) as Record<string, unknown>;
    const map = doc[cfg.rootKey];
    return Boolean(map && typeof map === "object" && !Array.isArray(map) && "smode" in map);
  }
  const { parse } = await import("smol-toml");
  const doc = parse(raw) as Record<string, unknown>;
  const map = doc[cfg.rootKey];
  return Boolean(map && typeof map === "object" && !Array.isArray(map) && "smode" in map);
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

  const actions: EnableActionRecord[] = [];

  for (const scope of scopes) {
    const discovered = await discoverAllConfigs({ clients, scopes: [scope], cwd, homeDir });
    const existingConfigs = discovered.filter((d) => d.exists);
    if (existingConfigs.length === 0) continue;

    const registryPath = getDefaultRegistryPath(scope, cwd, homeDir);
    const registry = await loadRegistry(registryPath, scope);
    const smodeSpec = opts.smodeSpec ?? resolveDefaultSmodeSpec(registryPath);

    let registryDirty = false;

    for (const cfg of existingConfigs) {
      const adapter = ADAPTERS[cfg.client];
      const applyRes = await adapter.applySmode(cfg.path, cfg.rootKey, smodeSpec, {
        exclude: opts.exclude,
      });

      const wrappedNames = Object.keys(applyRes.wrapped);
      if (!applyRes.changed && wrappedNames.length === 0) {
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
        registryDirty = true;
        await writeFile(cfg.path, applyRes.nextContent, "utf8");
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

    if (registryDirty && !opts.dryRun) {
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

      const serversForFile: Record<string, ManagedServerEntry["config"]> = {};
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
