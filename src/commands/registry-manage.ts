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
  const existing = registry.servers[name];
  if (existing && existing.sourceClient !== "manual") {
    throw new Error(`Cannot replace wrapped MCP server "${name}". Run smode disable to restore its client configuration first.`);
  }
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
    replaced: Boolean(existing),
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
  const existing = registry.servers[name];
  if (!existing) {
    return { name, registryPath, removed: false };
  }
  if (existing.sourceClient !== "manual") {
    throw new Error(`Cannot remove wrapped MCP server "${name}". Run smode disable to restore its client configuration first.`);
  }

  delete registry.servers[name];
  await saveRegistry(registryPath, registry);
  return { name, registryPath, removed: true };
}
