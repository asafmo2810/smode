import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { normalizeToolPolicy } from "./policy.js";
import { BackupRecord, ClientName, ConfigScope, SmodeRegistry } from "./types.js";

export function getSmodeDir(scope: ConfigScope, cwd: string, homeDir = os.homedir()): string {
  return scope === "global" ? path.join(homeDir, ".smode") : path.join(cwd, ".smode");
}

export function getDefaultRegistryPath(
  scope: ConfigScope,
  cwd: string,
  homeDir = os.homedir(),
): string {
  return path.join(getSmodeDir(scope, cwd, homeDir), "registry.json");
}

export function getBackupDir(scope: ConfigScope, cwd: string, homeDir = os.homedir()): string {
  return path.join(getSmodeDir(scope, cwd, homeDir), "backups");
}

export function createEmptyRegistry(scope: ConfigScope): SmodeRegistry {
  return {
    version: 1,
    scope,
    updatedAt: new Date().toISOString(),
    servers: Object.create(null),
    backups: [],
  };
}

export async function loadRegistry(
  registryPath: string,
  fallbackScope: ConfigScope = "project",
): Promise<SmodeRegistry> {
  try {
    const raw = await readFile(registryPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<SmodeRegistry>;
    const policy = normalizeToolPolicy(parsed.policy);
    return {
      version: 1,
      scope: parsed.scope ?? fallbackScope,
      updatedAt: parsed.updatedAt ?? new Date().toISOString(),
      servers: Object.assign(Object.create(null), parsed.servers),
      backups: Array.isArray(parsed.backups) ? parsed.backups : [],
      ...(policy ? { policy } : {}),
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return createEmptyRegistry(fallbackScope);
    }
    throw err;
  }
}

export async function saveRegistry(registryPath: string, registry: SmodeRegistry): Promise<void> {
  const dir = path.dirname(registryPath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const policy = normalizeToolPolicy(registry.policy);
  const next: SmodeRegistry = {
    version: 1,
    scope: registry.scope,
    updatedAt: new Date().toISOString(),
    servers: registry.servers,
    backups: registry.backups,
    ...(policy ? { policy } : {}),
  };
  const tmpPath = `${registryPath}.tmp-${randomUUID()}`;
  try {
    await writeFile(tmpPath, JSON.stringify(next, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    await rename(tmpPath, registryPath);
  } finally {
    await rm(tmpPath, { force: true });
  }
}

export async function createBackup(
  filePath: string,
  scope: ConfigScope,
  cwd: string,
  client: ClientName,
  homeDir = os.homedir(),
): Promise<BackupRecord> {
  const backupDir = getBackupDir(scope, cwd, homeDir);
  await mkdir(backupDir, { recursive: true, mode: 0o700 });
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const baseName = path.basename(filePath);
  const backupPath = path.join(backupDir, `${client}-${timestamp}-${randomUUID()}-${baseName}`);
  await writeFile(backupPath, await readFile(filePath), { mode: 0o600, flag: "wx" });
  return {
    client,
    sourcePath: filePath,
    backupPath,
    createdAt: new Date().toISOString(),
  };
}
