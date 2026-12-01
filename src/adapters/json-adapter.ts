import { access, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  ClientName,
  ConfigScope,
  SmodeServerSpec,
  UpstreamServerConfig,
} from "../types.js";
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

export function normalizeServerEntry(raw: Record<string, unknown>): UpstreamServerConfig | null {
  if (typeof raw.command === "string" && raw.command.trim().length > 0) {
    const args = Array.isArray(raw.args)
      ? raw.args.filter((a): a is string => typeof a === "string")
      : undefined;
    const env =
      raw.env && typeof raw.env === "object" && !Array.isArray(raw.env)
        ? Object.fromEntries(
            Object.entries(raw.env as Record<string, unknown>).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          )
        : undefined;
    const cwd = typeof raw.cwd === "string" ? raw.cwd : undefined;
    return {
      transport: "stdio",
      command: raw.command,
      ...(args && args.length > 0 ? { args } : {}),
      ...(env && Object.keys(env).length > 0 ? { env } : {}),
      ...(cwd ? { cwd } : {}),
      raw: structuredClone(raw),
    };
  }

  const url =
    typeof raw.url === "string"
      ? raw.url
      : typeof raw.serverUrl === "string"
        ? raw.serverUrl
        : undefined;
  if (url && url.trim().length > 0) {
    const typeField = typeof raw.type === "string" ? raw.type.toLowerCase() : undefined;
    const transport: "http" | "sse" =
      typeField === "sse" || typeof raw.serverUrl === "string" ? "sse" : "http";
    const headers =
      raw.headers && typeof raw.headers === "object" && !Array.isArray(raw.headers)
        ? Object.fromEntries(
            Object.entries(raw.headers as Record<string, unknown>).filter(
              (entry): entry is [string, string] => typeof entry[1] === "string",
            ),
          )
        : undefined;
    return {
      transport,
      url,
      ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
      raw: structuredClone(raw),
    };
  }

  return null;
}

export function serializeServerForJson(
  config: UpstreamServerConfig,
  includeStdioType: boolean,
): Record<string, unknown> {
  if (config.raw) {
    return structuredClone(config.raw);
  }
  if (config.transport === "stdio") {
    return {
      ...(includeStdioType ? { type: "stdio" } : {}),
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

interface JsonLocationRule {
  scope: ConfigScope;
  rootKey: string;
  label: string;
  resolvePath: (cwd: string, homeDir: string) => string;
  includeWhenMissing?: boolean;
}

class JsonClientAdapter implements ClientAdapter {
  readonly client: ClientName;
  private readonly rules: JsonLocationRule[];

  constructor(client: ClientName, rules: JsonLocationRule[]) {
    this.client = client;
    this.rules = rules;
  }

  async discoverPaths(
    scope: ConfigScope,
    cwd: string,
    homeDir = os.homedir(),
  ): Promise<DiscoveredConfig[]> {
    const matching = this.rules.filter((r) => r.scope === scope);
    const out: DiscoveredConfig[] = [];
    for (const rule of matching) {
      const filePath = rule.resolvePath(cwd, homeDir);
      const exists = await fileExists(filePath);
      if (!exists && rule.includeWhenMissing === false) {
        continue;
      }
      out.push({
        client: this.client,
        scope,
        path: filePath,
        exists,
        rootKey: rule.rootKey,
        format: "json",
        label: rule.label,
      });
    }
    return out;
  }

  async readServers(
    filePath: string,
    rootKey: string,
  ): Promise<Record<string, UpstreamServerConfig>> {
    const rawText = await readFile(filePath, "utf8");
    const doc = JSON.parse(rawText) as Record<string, unknown>;
    const map = doc[rootKey];
    if (!map || typeof map !== "object" || Array.isArray(map)) {
      return {};
    }
    const result: Record<string, UpstreamServerConfig> = {};
    for (const [name, value] of Object.entries(map as Record<string, unknown>)) {
      if (name === "smode") continue;
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const obj = value as Record<string, unknown>;
      if (obj.disabled === true) continue;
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
    const doc = JSON.parse(rawText) as Record<string, unknown>;
    const existingMap =
      doc[rootKey] && typeof doc[rootKey] === "object" && !Array.isArray(doc[rootKey])
        ? ({ ...(doc[rootKey] as Record<string, unknown>) } as Record<string, unknown>)
        : {};

    const excludeSet = new Set(opts.exclude ?? []);
    const wrapped: Record<string, UpstreamServerConfig> = {};
    const skipped: string[] = [];
    const nextMap: Record<string, unknown> = {};

    for (const [name, value] of Object.entries(existingMap)) {
      if (name === "smode") {
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        nextMap[name] = value;
        continue;
      }
      const obj = value as Record<string, unknown>;
      if (excludeSet.has(name) || (!opts.includeDisabled && obj.disabled === true)) {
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

    const includeStdioType = this.client === "copilot" || this.client === "claude";
    nextMap.smode = {
      ...(includeStdioType ? { type: "stdio" } : {}),
      command: smodeSpec.command,
      args: smodeSpec.args,
    };

    const nextDoc: Record<string, unknown> = {
      ...doc,
      [rootKey]: nextMap,
    };

    const nextContent = JSON.stringify(nextDoc, null, 2) + "\n";
    const changed = Object.keys(wrapped).length > 0 || !("smode" in existingMap);
    return { wrapped, skipped, nextContent, changed };
  }

  async restoreServers(
    filePath: string,
    rootKey: string,
    servers: Record<string, UpstreamServerConfig>,
  ): Promise<RestoreResult> {
    const rawText = await readFile(filePath, "utf8");
    const doc = JSON.parse(rawText) as Record<string, unknown>;
    const existingMap =
      doc[rootKey] && typeof doc[rootKey] === "object" && !Array.isArray(doc[rootKey])
        ? ({ ...(doc[rootKey] as Record<string, unknown>) } as Record<string, unknown>)
        : {};

    const hadSmode = "smode" in existingMap;
    delete existingMap.smode;

    const restored: string[] = [];
    const includeStdioType = this.client === "copilot" || this.client === "claude";
    for (const [name, config] of Object.entries(servers)) {
      if (!(name in existingMap)) {
        existingMap[name] = serializeServerForJson(config, includeStdioType);
        restored.push(name);
      }
    }

    const nextDoc: Record<string, unknown> = {
      ...doc,
      [rootKey]: existingMap,
    };

    const nextContent = JSON.stringify(nextDoc, null, 2) + "\n";
    return {
      restored,
      nextContent,
      changed: hadSmode || restored.length > 0,
    };
  }
}

export const claudeAdapter = new JsonClientAdapter("claude", [
  {
    scope: "project",
    rootKey: "mcpServers",
    label: "Claude Code (.mcp.json)",
    resolvePath: (cwd) => path.join(cwd, ".mcp.json"),
  },
  {
    scope: "global",
    rootKey: "mcpServers",
    label: "Claude Code (~/.claude.json)",
    resolvePath: (_cwd, home) => path.join(home, ".claude.json"),
  },
]);

export const antigravityAdapter = new JsonClientAdapter("antigravity", [
  {
    scope: "project",
    rootKey: "mcpServers",
    label: "Antigravity (.agents/mcp_config.json)",
    resolvePath: (cwd) => path.join(cwd, ".agents", "mcp_config.json"),
  },
  {
    scope: "global",
    rootKey: "mcpServers",
    label: "Antigravity (~/.gemini/antigravity/mcp_config.json)",
    resolvePath: (_cwd, home) => path.join(home, ".gemini", "antigravity", "mcp_config.json"),
  },
  {
    scope: "global",
    rootKey: "mcpServers",
    label: "Gemini Config (~/.gemini/config/mcp_config.json)",
    resolvePath: (_cwd, home) => path.join(home, ".gemini", "config", "mcp_config.json"),
    includeWhenMissing: false,
  },
]);

export const copilotAdapter = new JsonClientAdapter("copilot", [
  {
    scope: "project",
    rootKey: "servers",
    label: "VS Code / Copilot (.vscode/mcp.json)",
    resolvePath: (cwd) => path.join(cwd, ".vscode", "mcp.json"),
  },
  {
    scope: "global",
    rootKey: "mcpServers",
    label: "Copilot CLI (~/.copilot/mcp-config.json)",
    resolvePath: (_cwd, home) => path.join(home, ".copilot", "mcp-config.json"),
  },
  {
    scope: "global",
    rootKey: "servers",
    label: "VS Code User (mcp.json)",
    resolvePath: (_cwd, home) =>
      process.platform === "darwin"
        ? path.join(home, "Library", "Application Support", "Code", "User", "mcp.json")
        : path.join(home, ".config", "Code", "User", "mcp.json"),
    includeWhenMissing: false,
  },
]);
