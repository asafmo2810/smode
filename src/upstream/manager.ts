import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UpstreamServerConfig } from "../types.js";

export interface UpstreamToolInfo {
  server: string;
  jsServer: string;
  name: string;
  jsName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  observedOutputShape?: string;
}

export interface ServerConnectionStatus {
  name: string;
  jsName: string;
  transport: string;
  status: "idle" | "connected" | "error";
  toolCount: number;
  error?: string;
}

export interface ToolCallOutput {
  raw: unknown;
  parsed: unknown;
  rawBytes: number;
  isError: boolean;
  responseShape: string;
}

export function inferCompactTsShape(value: unknown, depth = 0): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return "string";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (Array.isArray(value)) {
    if (value.length === 0) return "unknown[]";
    const elemType = depth >= 3 ? "unknown" : inferCompactTsShape(value[0], depth);
    return elemType.includes("|") ? `(${elemType})[]` : `${elemType}[]`;
  }
  if (typeof value === "object") {
    if (depth >= 2) return "Record<string, unknown>";
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return "{}";
    const shown = entries.slice(0, 8).map(([k, v]) => {
      const safeKey = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
      return `${safeKey}: ${inferCompactTsShape(v, depth + 1)}`;
    });
    if (entries.length > 8) {
      shown.push(`/* +${entries.length - 8} keys */`);
    }
    return `{ ${shown.join("; ")} }`;
  }
  return "unknown";
}

export interface UpstreamManagerOptions {
  connectTimeoutMs?: number;
  callTimeoutMs?: number;
}

function sanitizeBase(raw: string): string {
  let id = raw.replace(/[^a-zA-Z0-9_]/g, "_").replace(/_+/g, "_");
  if (!id) id = "_";
  if (/^[0-9]/.test(id)) {
    id = `_${id}`;
  }
  return id;
}

function allocateUniqueIdentifier(raw: string, used: Set<string>): string {
  const base = sanitizeBase(raw);
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base}_${n}`;
    n += 1;
  }
  used.add(candidate);
  return candidate;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  if (ms <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export function unwrapMcpResult(result: unknown): { parsed: unknown; isError: boolean; rawBytes: number } {
  const rawStr = JSON.stringify(result ?? null);
  const rawBytes = Buffer.byteLength(rawStr, "utf8");
  if (!result || typeof result !== "object") {
    return { parsed: result, isError: false, rawBytes };
  }
  const res = result as Record<string, unknown>;
  const isError = res.isError === true;

  if (res.structuredContent !== undefined) {
    return { parsed: res.structuredContent, isError, rawBytes };
  }

  const content = res.content;
  if (!Array.isArray(content)) {
    return { parsed: result, isError, rawBytes };
  }

  if (content.length === 1 && content[0] && typeof content[0] === "object") {
    const block = content[0] as Record<string, unknown>;
    if (block.type === "text" && typeof block.text === "string") {
      const trimmed = block.text.trim();
      if (
        (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]"))
      ) {
        try {
          return { parsed: JSON.parse(trimmed), isError, rawBytes };
        } catch {
          return { parsed: block.text, isError, rawBytes };
        }
      }
      return { parsed: block.text, isError, rawBytes };
    }
  }

  const mapped = content.map((item) => {
    if (item && typeof item === "object") {
      const block = item as Record<string, unknown>;
      if (block.type === "text" && typeof block.text === "string") {
        const trimmed = block.text.trim();
        if (
          (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
          (trimmed.startsWith("[") && trimmed.endsWith("]"))
        ) {
          try {
            return JSON.parse(trimmed);
          } catch {
            return block.text;
          }
        }
        return block.text;
      }
    }
    return item;
  });

  return { parsed: mapped, isError, rawBytes };
}

export class UpstreamManager {
  private readonly configs: Record<string, UpstreamServerConfig>;
  private readonly connectTimeoutMs: number;
  private readonly callTimeoutMs: number;

  private readonly clients = new Map<string, Client>();
  private readonly connecting = new Map<string, Promise<Client>>();
  private readonly toolsByServer = new Map<string, UpstreamToolInfo[]>();
  private readonly statusByServer = new Map<string, ServerConnectionStatus>();

  private readonly serverJsToRaw = new Map<string, string>();
  private readonly serverRawToJs = new Map<string, string>();
  private readonly toolJsToRaw = new Map<string, Map<string, string>>();

  constructor(
    configs: Record<string, UpstreamServerConfig>,
    options: UpstreamManagerOptions = {},
  ) {
    this.configs = configs;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
    this.callTimeoutMs = options.callTimeoutMs ?? 30_000;

    const usedServerIds = new Set<string>(["call"]);
    for (const [serverName, cfg] of Object.entries(configs)) {
      const jsName = allocateUniqueIdentifier(serverName, usedServerIds);
      this.serverJsToRaw.set(jsName, serverName);
      this.serverRawToJs.set(serverName, jsName);
      this.statusByServer.set(serverName, {
        name: serverName,
        jsName,
        transport: cfg.transport,
        status: "idle",
        toolCount: 0,
      });
    }
  }

  getServerMappings(): Array<{ raw: string; js: string }> {
    return Array.from(this.serverRawToJs.entries()).map(([raw, js]) => ({ raw, js }));
  }

  resolveServerName(nameOrJs: string): string | undefined {
    if (nameOrJs in this.configs) return nameOrJs;
    return this.serverJsToRaw.get(nameOrJs);
  }

  resolveToolName(rawServer: string, toolOrJs: string): string {
    const map = this.toolJsToRaw.get(rawServer);
    if (!map) return toolOrJs;
    return map.get(toolOrJs) ?? toolOrJs;
  }

  getServerStatuses(): ServerConnectionStatus[] {
    return Array.from(this.statusByServer.values());
  }

  async ensureConnected(serverName: string): Promise<Client> {
    const rawServer = this.resolveServerName(serverName);
    if (!rawServer) {
      throw new Error(`Unknown upstream MCP server: ${serverName}`);
    }

    const existing = this.clients.get(rawServer);
    if (existing) return existing;

    const inflight = this.connecting.get(rawServer);
    if (inflight) return inflight;

    const connectPromise = this.connectServer(rawServer).finally(() => {
      this.connecting.delete(rawServer);
    });
    this.connecting.set(rawServer, connectPromise);
    return connectPromise;
  }

  private async connectServer(rawServer: string): Promise<Client> {
    const cfg = this.configs[rawServer];
    const jsServer = this.serverRawToJs.get(rawServer) ?? sanitizeBase(rawServer);
    const client = new Client(
      { name: "smode-upstream-client", version: "0.1.0" },
      { capabilities: {} },
    );

    try {
      let transport;
      if (cfg.transport === "stdio") {
        const mergedEnv: Record<string, string> = {};
        for (const [k, v] of Object.entries(process.env)) {
          if (v !== undefined) mergedEnv[k] = v;
        }
        if (cfg.env) {
          for (const [k, v] of Object.entries(cfg.env)) {
            mergedEnv[k] = v;
          }
        }
        transport = new StdioClientTransport({
          command: cfg.command,
          args: cfg.args ?? [],
          env: mergedEnv,
          cwd: cfg.cwd,
          stderr: "pipe",
        });
      } else if (cfg.transport === "sse") {
        transport = new SSEClientTransport(new URL(cfg.url), {
          requestInit: cfg.headers ? { headers: cfg.headers } : undefined,
        });
      } else {
        transport = new StreamableHTTPClientTransport(new URL(cfg.url), {
          requestInit: cfg.headers ? { headers: cfg.headers } : undefined,
        });
      }

      await withTimeout(
        client.connect(transport),
        this.connectTimeoutMs,
        `Connecting to MCP "${rawServer}"`,
      );

      const listRes = await withTimeout(
        client.listTools(),
        this.connectTimeoutMs,
        `Listing tools from MCP "${rawServer}"`,
      );

      const usedToolIds = new Set<string>();
      const toolMap = new Map<string, string>();
      const tools: UpstreamToolInfo[] = (listRes.tools ?? []).map((t) => {
        const jsTool = allocateUniqueIdentifier(t.name, usedToolIds);
        toolMap.set(jsTool, t.name);
        const maybeOutput = (t as { outputSchema?: Record<string, unknown> }).outputSchema;
        return {
          server: rawServer,
          jsServer,
          name: t.name,
          jsName: jsTool,
          description: t.description ?? "",
          inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: "object" },
          ...(maybeOutput ? { outputSchema: maybeOutput } : {}),
        };
      });

      this.clients.set(rawServer, client);
      this.toolsByServer.set(rawServer, tools);
      this.toolJsToRaw.set(rawServer, toolMap);
      this.statusByServer.set(rawServer, {
        name: rawServer,
        jsName: jsServer,
        transport: cfg.transport,
        status: "connected",
        toolCount: tools.length,
      });

      return client;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.statusByServer.set(rawServer, {
        name: rawServer,
        jsName: jsServer,
        transport: cfg.transport,
        status: "error",
        toolCount: 0,
        error: message,
      });
      try {
        await client.close();
      } catch {
        // ignore close error on failed connect
      }
      throw err;
    }
  }

  async discoverAllTools(targetServer?: string): Promise<{
    tools: UpstreamToolInfo[];
    statuses: ServerConnectionStatus[];
  }> {
    const serverNames = targetServer
      ? [this.resolveServerName(targetServer) ?? targetServer]
      : Object.keys(this.configs);

    await Promise.allSettled(
      serverNames.map(async (name) => {
        if (!(name in this.configs)) return;
        await this.ensureConnected(name);
      }),
    );

    const tools: UpstreamToolInfo[] = [];
    for (const name of serverNames) {
      const list = this.toolsByServer.get(name);
      if (list) tools.push(...list);
    }

    return {
      tools,
      statuses: this.getServerStatuses(),
    };
  }

  async getConnectedBindings(): Promise<Array<{ jsServer: string; rawServer: string; jsTools: string[] }>> {
    await this.discoverAllTools();
    const out: Array<{ jsServer: string; rawServer: string; jsTools: string[] }> = [];
    for (const [rawServer, jsServer] of this.serverRawToJs.entries()) {
      const tools = this.toolsByServer.get(rawServer) ?? [];
      out.push({
        jsServer,
        rawServer,
        jsTools: tools.map((t) => t.jsName),
      });
    }
    return out;
  }

  async callTool(
    serverNameOrJs: string,
    toolNameOrJs: string,
    args: Record<string, unknown> = {},
  ): Promise<ToolCallOutput> {
    const rawServer = this.resolveServerName(serverNameOrJs);
    if (!rawServer) {
      throw new Error(`Unknown MCP server "${serverNameOrJs}". Run search() to see available servers.`);
    }
    const client = await this.ensureConnected(rawServer);
    const rawTool = this.resolveToolName(rawServer, toolNameOrJs);

    const raw = await withTimeout(
      client.callTool({ name: rawTool, arguments: args }),
      this.callTimeoutMs,
      `MCP call ${rawServer}.${rawTool}`,
    );

    const { parsed, isError, rawBytes } = unwrapMcpResult(raw);
    if (isError) {
      const errMsg = typeof parsed === "string" ? parsed : JSON.stringify(parsed);
      throw new Error(`MCP tool ${rawServer}.${rawTool} returned error: ${errMsg}`);
    }

    const responseShape = inferCompactTsShape(parsed, 0);
    const serverTools = this.toolsByServer.get(rawServer);
    const toolEntry = serverTools?.find((t) => t.name === rawTool);
    if (toolEntry && !toolEntry.observedOutputShape) {
      toolEntry.observedOutputShape = responseShape;
    }

    return { raw, parsed, rawBytes, isError, responseShape };
  }

  getCatalogOverview(): string {
    const parts: string[] = [];
    for (const [rawServer, jsServer] of this.serverRawToJs.entries()) {
      const tools = this.toolsByServer.get(rawServer) ?? [];
      if (tools.length === 0) {
        parts.push(jsServer);
        continue;
      }
      const sampleNames = tools.slice(0, 6).map((t) => t.jsName).join(", ");
      const more = tools.length > 6 ? `, +${tools.length - 6} more` : "";
      parts.push(`${jsServer}(${tools.length}: ${sampleNames}${more})`);
    }
    return parts.join("; ");
  }

  async closeAll(): Promise<void> {
    const entries = Array.from(this.clients.entries());
    this.clients.clear();
    await Promise.allSettled(entries.map(([, client]) => client.close()));
  }
}
