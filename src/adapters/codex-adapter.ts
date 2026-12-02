import { access, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { ConfigScope, SmodeServerSpec, UpstreamServerConfig } from "../types.js";
import { normalizeServerEntry } from "./json-adapter.js";
import {
  ApplySmodeOptions,
  ApplySmodeResult,
  ClientAdapter,
  DiscoveredConfig,
  RestoreResult,
} from "./types.js";

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

function serializeServerForToml(config: UpstreamServerConfig): Record<string, unknown> {
  if (config.raw) {
    return structuredClone(config.raw);
  }
  if (config.transport === "stdio") {
    return {
      command: config.command,
      ...(config.args ? { args: config.args } : {}),
      ...(config.env ? { env: config.env } : {}),
      ...(config.cwd ? { cwd: config.cwd } : {}),
    };
  }
  return {
    type: config.transport,
    url: config.url,
    ...(config.headers ? { headers: config.headers } : {}),
  };
}

export class CodexClientAdapter implements ClientAdapter {
  readonly client = "codex" as const;

  async discoverPaths(
    scope: ConfigScope,
    cwd: string,
    homeDir = os.homedir(),
  ): Promise<DiscoveredConfig[]> {
    const filePath =
      scope === "project"
        ? path.join(cwd, ".codex", "config.toml")
        : path.join(homeDir, ".codex", "config.toml");
    const exists = await fileExists(filePath);
    return [
      {
        client: "codex",
        scope,
        path: filePath,
        exists,
        rootKey: "mcp_servers",
        format: "toml",
        label: scope === "project" ? "Codex (.codex/config.toml)" : "Codex (~/.codex/config.toml)",
      },
    ];
  }

  async readServers(
    filePath: string,
    rootKey = "mcp_servers",
  ): Promise<Record<string, UpstreamServerConfig>> {
    const rawText = await readFile(filePath, "utf8");
    const doc = parseToml(rawText) as Record<string, unknown>;
    const map = doc[rootKey];
    if (!map || typeof map !== "object" || Array.isArray(map)) {
      return {};
    }
    const result: Record<string, UpstreamServerConfig> = Object.create(null);
    for (const [name, value] of Object.entries(map as Record<string, unknown>)) {
      if (name === "smode") continue;
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const obj = value as Record<string, unknown>;
      if (obj.enabled === false || obj.disabled === true) continue;
      const normalized = normalizeServerEntry(obj);
      if (normalized) {
        result[name] = normalized;
      }
    }
    return result;
  }

  async applySmode(
    filePath: string,
    rootKey: string,
    smodeSpec: SmodeServerSpec,
    opts: ApplySmodeOptions = {},
  ): Promise<ApplySmodeResult> {
    const rawText = await readFile(filePath, "utf8");
    const doc = parseToml(rawText) as Record<string, unknown>;
    const existingMap =
      doc[rootKey] && typeof doc[rootKey] === "object" && !Array.isArray(doc[rootKey])
        ? ({ ...(doc[rootKey] as Record<string, unknown>) } as Record<string, unknown>)
        : {};

    const excludeSet = new Set(opts.exclude ?? []);
    const wrapped: Record<string, UpstreamServerConfig> = Object.create(null);
    const skipped: string[] = [];
    const nextMap: Record<string, unknown> = Object.create(null);

    for (const [name, value] of Object.entries(existingMap)) {
      if (name === "smode") continue;
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        nextMap[name] = value;
        continue;
      }
      const obj = value as Record<string, unknown>;
      if (
        excludeSet.has(name) ||
        (!opts.includeDisabled && (obj.enabled === false || obj.disabled === true))
      ) {
        nextMap[name] = value;
        skipped.push(name);
        continue;
      }
      const normalized = normalizeServerEntry(obj);
      if (!normalized) {
        nextMap[name] = value;
        skipped.push(name);
        continue;
      }
      wrapped[name] = normalized;
    }

    for (const [name, config] of Object.entries(opts.restore ?? {})) {
      if (!Object.hasOwn(nextMap, name)) {
        nextMap[name] = serializeServerForToml(config);
        skipped.push(name);
      }
    }

    const previousSmode = existingMap.smode;
    nextMap.smode = {
      ...(previousSmode && typeof previousSmode === "object" && !Array.isArray(previousSmode)
        ? previousSmode
        : {}),
      command: smodeSpec.command,
      args: smodeSpec.args,
    };

    const nextDoc: Record<string, unknown> = {
      ...doc,
      [rootKey]: nextMap,
    };

    const nextContent = stringifyToml(nextDoc) + "\n";
    const changed = Object.keys(wrapped).length > 0 ||
      !isDeepStrictEqual(previousSmode && { ...(previousSmode as object) }, nextMap.smode);
    return { wrapped, skipped, nextContent, changed };
  }

  async restoreServers(
    filePath: string,
    rootKey: string,
    servers: Record<string, UpstreamServerConfig>,
  ): Promise<RestoreResult> {
    const rawText = await readFile(filePath, "utf8");
    const doc = parseToml(rawText) as Record<string, unknown>;
    const existingMap: Record<string, unknown> =
      doc[rootKey] && typeof doc[rootKey] === "object" && !Array.isArray(doc[rootKey])
        ? { __proto__: null, ...(doc[rootKey] as Record<string, unknown>) }
        : Object.create(null);

    const hadSmode = "smode" in existingMap;
    delete existingMap.smode;

    const restored: string[] = [];
    for (const [name, config] of Object.entries(servers)) {
      if (!(name in existingMap)) {
        existingMap[name] = serializeServerForToml(config);
        restored.push(name);
      }
    }

    const nextDoc: Record<string, unknown> = {
      ...doc,
      [rootKey]: existingMap,
    };

    const nextContent = stringifyToml(nextDoc) + "\n";
    return {
      restored,
      nextContent,
      changed: hadSmode || restored.length > 0,
    };
  }
}

export const codexAdapter = new CodexClientAdapter();
