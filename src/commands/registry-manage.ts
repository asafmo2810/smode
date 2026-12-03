import os from "node:os";
import { getDefaultRegistryPath, loadRegistry, saveRegistry } from "../registry.js";
import { ConfigScope, UpstreamServerConfig } from "../types.js";

export interface AddServerOptions {
  name: string;
  config: UpstreamServerConfig;
  scope?: ConfigScope;
  registryPath?: string;
  cwd?: string;
  homeDir?: string;
}

export interface AddServerResult {
  name: string;
  registryPath: string;
  replaced: boolean;
  transport: UpstreamServerConfig["transport"];
}

export interface RemoveServerOptions {
  name: string;
  scope?: ConfigScope;
  registryPath?: string;
  cwd?: string;
  homeDir?: string;
}

export interface RemoveServerResult {
  name: string;
  registryPath: string;
  removed: boolean;
}

export async function addServerToRegistry(opts: AddServerOptions): Promise<AddServerResult> {
  const name = opts.name.trim();
  if (!name) {
    throw new Error("Server name must be non-empty.");
  }
  if (name === "smode") {
    throw new Error('Cannot add a server named "smode".');
  }

  const scope: ConfigScope = opts.scope ?? "project";
  const cwd = opts.cwd ?? process.cwd();
  const homeDir = opts.homeDir ?? os.homedir();
  const registryPath = opts.registryPath ?? getDefaultRegistryPath(scope, cwd, homeDir);

  const registry = await loadRegistry(registryPath, scope);
  const replaced = Object.hasOwn(registry.servers, name);
  registry.servers[name] = {
    name,
    config: opts.config,
    sourceClient: "manual",
    sourcePath: "manual",
    sourceKey: "manual",
    addedAt: new Date().toISOString(),
  };

  await saveRegistry(registryPath, registry);
  return {
    name,
    registryPath,
    replaced,
    transport: opts.config.transport,
  };
}

export async function removeServerFromRegistry(opts: RemoveServerOptions): Promise<RemoveServerResult> {
  const name = opts.name.trim();
  if (!name) {
    throw new Error("Server name must be non-empty.");
  }

  const scope: ConfigScope = opts.scope ?? "project";
  const cwd = opts.cwd ?? process.cwd();
  const homeDir = opts.homeDir ?? os.homedir();
  const registryPath = opts.registryPath ?? getDefaultRegistryPath(scope, cwd, homeDir);

  const registry = await loadRegistry(registryPath, scope);
  if (!Object.hasOwn(registry.servers, name)) {
    return { name, registryPath, removed: false };
  }

  delete registry.servers[name];
  await saveRegistry(registryPath, registry);
  return { name, registryPath, removed: true };
}
