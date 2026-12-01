import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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
    servers: {},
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
    return {
      version: 1,
      scope: parsed.scope ?? fallbackScope,
      updatedAt: parsed.updatedAt ?? new Date().toISOString(),
      servers: parsed.servers ?? {},
      backups: Array.isArray(parsed.backups) ? parsed.backups : [],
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
  await mkdir(dir, { recursive: true });
  const next: SmodeRegistry = {
    ...registry,
    version: 1,
    updatedAt: new Date().toISOString(),
  };
  const tmpPath = `${registryPath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmpPath, JSON.stringify(next, null, 2) + "\n", "utf8");
  await rename(tmpPath, registryPath);
}

export async function createBackup(
  filePath: string,
  scope: ConfigScope,
  cwd: string,
  client: ClientName,
  homeDir = os.homedir(),
): Promise<BackupRecord> {
  const backupDir = getBackupDir(scope, cwd, homeDir);
  await mkdir(backupDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const baseName = path.basename(filePath);
  const backupPath = path.join(backupDir, `${client}-${timestamp}-${baseName}`);
  await copyFile(filePath, backupPath);
  return {
    client,
    sourcePath: filePath,
    backupPath,
    createdAt: new Date().toISOString(),
  };
}
