import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { evaluateToolPolicy, normalizeToolPolicy } from "../policy.js";
import { ToolPolicy, UpstreamServerConfig } from "../types.js";

export interface UpstreamToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface UpstreamToolInfo {
  server: string;
  jsServer: string;
  name: string;
  jsName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  observedOutputShape?: string;
  annotations?: UpstreamToolAnnotations;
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
  connectRetryCooldownMs?: number;
  onToolsChanged?: (server: string) => void;
  policy?: ToolPolicy;
}

function sanitizeBase(raw: string): string {
  if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(raw)) {
    return raw;
  }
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

/**
 * Two-pass identifier allocation:
 * Pass 1 reserves raw names that are already valid JS identifiers (and not reserved),
 * so a literal name like `foo_bar_2` always keeps its own identifier instead of being
 * shadowed by a suffixed collision from `foo.bar`.
 * Pass 2 allocates sanitized (and suffixed if needed) identifiers for remaining names.
 */
function allocateUniqueIdentifiers(
  rawNames: string[],
  reserved: Iterable<string> = [],
): Map<string, string> {
  const used = new Set<string>(reserved);
  const rawToJs = new Map<string, string>();

  for (const raw of rawNames) {
    if (sanitizeBase(raw) === raw && !used.has(raw)) {
      used.add(raw);
      rawToJs.set(raw, raw);
    }
  }

  for (const raw of rawNames) {
    if (!rawToJs.has(raw)) {
      rawToJs.set(raw, allocateUniqueIdentifier(raw, used));
    }
  }

  return rawToJs;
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

function unwrapTextBlock(block: Record<string, unknown>): unknown {
  const text = block.text as string;
  const trimmed = text.trim();
  let value: unknown = text;
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      value = JSON.parse(trimmed);
    } catch {
      value = text;
    }
  }
  if (block.annotations && typeof block.annotations === "object") {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return { ...(value as Record<string, unknown>), annotations: block.annotations };
    }
    return { text: value, annotations: block.annotations };
  }
  return value;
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
    const hasContent = Array.isArray(res.content) && res.content.length > 0;
    if (hasContent) {
      if (
        res.structuredContent &&
        typeof res.structuredContent === "object" &&
        !Array.isArray(res.structuredContent)
      ) {
        return {
          parsed: { ...(res.structuredContent as Record<string, unknown>), _content: res.content },
          isError,
          rawBytes,
        };
      }
      return {
        parsed: { structuredContent: res.structuredContent, content: res.content },
        isError,
        rawBytes,
      };
    }
    return { parsed: res.structuredContent, isError, rawBytes };
  }

  const content = res.content;
  if (!Array.isArray(content)) {
    return { parsed: result, isError, rawBytes };
  }

  if (content.length === 1 && content[0] && typeof content[0] === "object") {
    const block = content[0] as Record<string, unknown>;
    if (block.type === "text" && typeof block.text === "string") {
      return { parsed: unwrapTextBlock(block), isError, rawBytes };
    }
  }

  const mapped = content.map((item) => {
    if (item && typeof item === "object") {
      const block = item as Record<string, unknown>;
      if (block.type === "text" && typeof block.text === "string") {
        return unwrapTextBlock(block);
      }
    }
    return item;
  });

  return { parsed: mapped, isError, rawBytes };
}

export class UpstreamManager {
  private configs: Record<string, UpstreamServerConfig>;
  private readonly connectTimeoutMs: number;
  private readonly callTimeoutMs: number;
  private readonly connectRetryCooldownMs: number;
  private readonly onToolsChanged?: (server: string) => void;
  private policy?: ToolPolicy;

  private readonly clients = new Map<string, Client>();
  private readonly transports = new Map<Client, StdioClientTransport | SSEClientTransport | StreamableHTTPClientTransport>();
  private readonly connecting = new Map<string, { client: Client; promise: Promise<Client> }>();
  private readonly refreshingTools = new Map<string, Promise<void>>();
  private readonly failedConnectAt = new Map<string, number>();
  private closed = false;
  private readonly rawToolsByServer = new Map<string, UpstreamToolInfo[]>();
  private readonly toolsByServer = new Map<string, UpstreamToolInfo[]>();
  private readonly statusByServer = new Map<string, ServerConnectionStatus>();

  private readonly serverJsToRaw = new Map<string, string>();
  private readonly serverRawToJs = new Map<string, string>();
  private readonly toolJsToRaw = new Map<string, Map<string, string>>();
  private readonly resourceUriToServer = new Map<string, string>();
  private readonly promptNameToServer = new Map<string, string>();

  constructor(
    configs: Record<string, UpstreamServerConfig>,
    options: UpstreamManagerOptions = {},
  ) {
    this.configs = Object.assign(Object.create(null), configs);
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
    this.callTimeoutMs = options.callTimeoutMs ?? 30_000;
    this.connectRetryCooldownMs = options.connectRetryCooldownMs ?? 15_000;
    this.onToolsChanged = options.onToolsChanged;
    this.policy = normalizeToolPolicy(options.policy);

    this.rebuildServerMappings();
  }

  private rebuildServerMappings(): void {
    this.serverJsToRaw.clear();
    this.serverRawToJs.clear();
    const serverRawToJs = allocateUniqueIdentifiers(Object.keys(this.configs), ["call"]);
    for (const [serverName, cfg] of Object.entries(this.configs)) {
      const jsName = serverRawToJs.get(serverName) ?? sanitizeBase(serverName);
      this.serverJsToRaw.set(jsName, serverName);
      this.serverRawToJs.set(serverName, jsName);
      const existingStatus = this.statusByServer.get(serverName);
      if (existingStatus) {
        this.statusByServer.set(serverName, { ...existingStatus, jsName, transport: cfg.transport });
      } else {
        this.statusByServer.set(serverName, {
          name: serverName,
          jsName,
          transport: cfg.transport,
          status: "idle",
          toolCount: 0,
        });
      }
      // Keep jsServer in sync on cached tool entries.
      for (const map of [this.rawToolsByServer, this.toolsByServer]) {
        const list = map.get(serverName);
        if (list) {
          for (const t of list) t.jsServer = jsName;
        }
      }
    }
  }

  getPolicy(): ToolPolicy | undefined {
    return this.policy;
  }

  setPolicy(policy?: ToolPolicy): void {
    this.policy = normalizeToolPolicy(policy);
    for (const rawServer of this.rawToolsByServer.keys()) {
      this.applyPolicyToServer(rawServer);
    }
  }

  private applyPolicyToServer(rawServer: string): void {
    const rawTools = this.rawToolsByServer.get(rawServer);
    if (!rawTools) return;
    const allowedTools = rawTools.filter((t) => evaluateToolPolicy(this.policy, t).allowed);
    this.toolsByServer.set(rawServer, allowedTools);
    const curStatus = this.statusByServer.get(rawServer);
    if (curStatus) {
      this.statusByServer.set(rawServer, {
        ...curStatus,
        toolCount: allowedTools.length,
      });
    }
  }

  async updateConfigs(
    nextConfigs: Record<string, UpstreamServerConfig>,
    nextPolicy?: ToolPolicy,
  ): Promise<{ changed: boolean }> {
    const normalizedNext: Record<string, UpstreamServerConfig> = Object.assign(
      Object.create(null),
      nextConfigs,
    );
    const prevNames = new Set(Object.keys(this.configs));
    const nextNames = new Set(Object.keys(normalizedNext));

    const toClose: string[] = [];
    let configsChanged = false;

    for (const name of prevNames) {
      if (!nextNames.has(name)) {
        toClose.push(name);
        configsChanged = true;
      } else if (JSON.stringify(this.configs[name]) !== JSON.stringify(normalizedNext[name])) {
        toClose.push(name);
        configsChanged = true;
      }
    }
    for (const name of nextNames) {
      if (!prevNames.has(name)) {
        configsChanged = true;
      }
    }

    const normalizedPolicy = normalizeToolPolicy(nextPolicy);
    const policyChanged = JSON.stringify(this.policy ?? null) !== JSON.stringify(normalizedPolicy ?? null);

    if (!configsChanged && !policyChanged) {
      return { changed: false };
    }

    const clientsToClose = new Set<Client>();
    for (const name of toClose) {
      const client = this.clients.get(name);
      if (client) clientsToClose.add(client);
      const pending = this.connecting.get(name);
      if (pending) clientsToClose.add(pending.client);
      this.clients.delete(name);
      this.connecting.delete(name);
      this.refreshingTools.delete(name);
      this.rawToolsByServer.delete(name);
      this.toolsByServer.delete(name);
      this.toolJsToRaw.delete(name);
      this.failedConnectAt.delete(name);
      this.statusByServer.delete(name);
    }

    this.configs = normalizedNext;
    this.rebuildServerMappings();

    if (policyChanged) {
      this.setPolicy(normalizedPolicy);
    }

    await Promise.allSettled(Array.from(clientsToClose, (client) => this.closeClient(client)));

    this.onToolsChanged?.("*");
    return { changed: true };
  }

  getServerMappings(): Array<{ raw: string; js: string }> {
    return Array.from(this.serverRawToJs.entries()).map(([raw, js]) => ({ raw, js }));
  }

  resolveServerName(nameOrJs: string): string | undefined {
    if (Object.hasOwn(this.configs, nameOrJs)) return nameOrJs;
    return this.serverJsToRaw.get(nameOrJs);
  }

  resolveToolName(rawServer: string, toolOrJs: string): string {
    const tools = this.toolsByServer.get(rawServer);
    if (tools?.some((t) => t.name === toolOrJs)) {
      return toolOrJs;
    }
    const map = this.toolJsToRaw.get(rawServer);
    if (!map) return toolOrJs;
    return map.get(toolOrJs) ?? toolOrJs;
  }

  getServerStatuses(): ServerConnectionStatus[] {
    return Array.from(this.statusByServer.values());
  }

  private isInConnectCooldown(rawServer: string): boolean {
    const failedAt = this.failedConnectAt.get(rawServer);
    if (failedAt === undefined) return false;
    return Date.now() - failedAt < this.connectRetryCooldownMs;
  }

  private async refreshServerTools(rawServer: string, client: Client): Promise<void> {
    const listRes = await withTimeout(
      client.listTools(),
      this.connectTimeoutMs,
      `Listing tools from MCP "${rawServer}"`,
    );

    if (this.closed || this.clients.get(rawServer) !== client) return;

    const cfg = this.configs[rawServer];
    const jsServer = this.serverRawToJs.get(rawServer) ?? sanitizeBase(rawServer);
    const rawTools = listRes.tools ?? [];
    const rawToJs = allocateUniqueIdentifiers(rawTools.map((t) => t.name));
    const toolMap = new Map<string, string>();
    const prevByName = new Map(
      (this.toolsByServer.get(rawServer) ?? []).map((t) => [t.name, t]),
    );

    const tools: UpstreamToolInfo[] = rawTools.map((t) => {
      const jsTool = rawToJs.get(t.name) ?? sanitizeBase(t.name);
      toolMap.set(jsTool, t.name);
      const maybeOutput = (t as { outputSchema?: Record<string, unknown> }).outputSchema;
      const maybeAnnotations = (t as { annotations?: UpstreamToolAnnotations }).annotations;
      const prev = prevByName.get(t.name);
      return {
        server: rawServer,
        jsServer,
        name: t.name,
        jsName: jsTool,
        description: t.description ?? "",
        inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: "object" },
        ...(maybeOutput ? { outputSchema: maybeOutput } : {}),
        ...(prev?.observedOutputShape ? { observedOutputShape: prev.observedOutputShape } : {}),
        ...(maybeAnnotations ? { annotations: maybeAnnotations } : {}),
      };
    });

    this.rawToolsByServer.set(rawServer, tools);
    this.toolJsToRaw.set(rawServer, toolMap);
    if (cfg) {
      this.statusByServer.set(rawServer, {
        name: rawServer,
        jsName: jsServer,
        transport: cfg.transport,
        status: "connected",
        toolCount: tools.length,
      });
    }
    this.applyPolicyToServer(rawServer);
    this.onToolsChanged?.(rawServer);
  }

  async ensureConnected(serverName: string): Promise<Client> {
    if (this.closed) throw new Error("Upstream MCP connections are closed.");
    const rawServer = this.resolveServerName(serverName);
    if (!rawServer) {
      throw new Error(`Unknown upstream MCP server: ${serverName}`);
    }

    const inflight = this.connecting.get(rawServer);
    if (inflight) return inflight.promise;

    const existing = this.clients.get(rawServer);
    if (existing) return existing;

    const client = new Client(
      { name: "smode-upstream-client", version: "0.1.0" },
      { capabilities: {} },
    );
    const promise = Promise.resolve()
      .then(() => this.connectServer(rawServer, client))
      .finally(() => {
        if (this.connecting.get(rawServer)?.client === client) {
          this.connecting.delete(rawServer);
        }
      });
    this.connecting.set(rawServer, { client, promise });
    return promise;
  }

  private async connectServer(rawServer: string, client: Client): Promise<Client> {
    const assertCurrentConnection = () => {
      if (this.closed) throw new Error("Upstream MCP connections are closed.");
      if (this.connecting.get(rawServer)?.client !== client) {
        throw new Error(`Configuration changed while connecting to MCP "${rawServer}".`);
      }
    };
    assertCurrentConnection();
    const cfg = this.configs[rawServer];

    try {
      let transport;
      if (cfg.transport === "stdio") {
        const mergedEnv: Record<string, string> = Object.create(null);
        for (const [k, v] of Object.entries(process.env)) {
          if (v !== undefined) mergedEnv[k] = v;
        }
        if (cfg.env) {
          for (const [k, v] of Object.entries(cfg.env)) {
            mergedEnv[k] = v;
          }
        }
        const pathKey = process.platform === "win32" ? "Path" : "PATH";
        const isPath = (key: string) => process.platform === "win32" ? key.toLowerCase() === "path" : key === "PATH";
        const explicitPath = Object.entries(cfg.env ?? {}).find(([key]) => isPath(key))?.[1];
        const inheritedPath = Object.entries(process.env).find(([key]) => isPath(key))?.[1];
        for (const key of Object.keys(mergedEnv).filter(isPath)) delete mergedEnv[key];
        mergedEnv[pathKey] = explicitPath ??
          [path.dirname(process.execPath), inheritedPath].filter(Boolean).join(path.delimiter);
        transport = new StdioClientTransport({
          command: cfg.command,
          args: cfg.args ?? [],
          env: mergedEnv,
          cwd: cfg.cwd,
          stderr: "ignore",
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

      client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        if (this.clients.get(rawServer) !== client) return;
        const refreshPromise = this.refreshServerTools(rawServer, client)
          .catch(() => {
            // ignore background refresh error
          })
          .finally(() => {
            if (this.refreshingTools.get(rawServer) === refreshPromise) {
              this.refreshingTools.delete(rawServer);
            }
          });
        this.refreshingTools.set(rawServer, refreshPromise);
      });

      client.onclose = () => {
        this.transports.delete(client);
        if (this.clients.get(rawServer) === client) {
          this.clients.delete(rawServer);
          this.failedConnectAt.delete(rawServer);
          const cur = this.statusByServer.get(rawServer);
          if (cur) {
            this.statusByServer.set(rawServer, {
              ...cur,
              status: "idle",
            });
          }
        }
      };

      this.transports.set(client, transport);
      await withTimeout(
        client.connect(transport),
        this.connectTimeoutMs,
        `Connecting to MCP "${rawServer}"`,
      );

      assertCurrentConnection();
      this.clients.set(rawServer, client);
      this.failedConnectAt.delete(rawServer);
      await this.refreshServerTools(rawServer, client);
      assertCurrentConnection();
      if (this.clients.get(rawServer) !== client) {
        throw new Error(`MCP "${rawServer}" disconnected while loading its tools.`);
      }

      return client;
    } catch (err) {
      if (!this.closed && this.connecting.get(rawServer)?.client === client) {
        this.clients.delete(rawServer);
        this.rawToolsByServer.delete(rawServer);
        const hadTools = this.toolsByServer.delete(rawServer);
        this.toolJsToRaw.delete(rawServer);
        this.failedConnectAt.set(rawServer, Date.now());
        this.statusByServer.set(rawServer, {
          name: rawServer,
          jsName: this.serverRawToJs.get(rawServer) ?? sanitizeBase(rawServer),
          transport: cfg.transport,
          status: "error",
          toolCount: 0,
          error: err instanceof Error ? err.message : String(err),
        });
        if (hadTools) {
          this.onToolsChanged?.(rawServer);
        }
      }
      try {
        await this.closeClient(client);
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
        if (!Object.hasOwn(this.configs, name)) return;
        if (!targetServer && !this.clients.has(name) && this.isInConnectCooldown(name)) return;
        await this.ensureConnected(name);
        const pendingRefresh = this.refreshingTools.get(name);
        if (pendingRefresh) {
          await pendingRefresh;
        }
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

  async getConnectedBindings(): Promise<
    Array<{
      jsServer: string;
      rawServer: string;
      jsTools: string[];
      tools: Array<{ jsName: string; rawName: string }>;
    }>
  > {
    await this.discoverAllTools();
    const out: Array<{
      jsServer: string;
      rawServer: string;
      jsTools: string[];
      tools: Array<{ jsName: string; rawName: string }>;
    }> = [];
    for (const [rawServer, jsServer] of this.serverRawToJs.entries()) {
      const tools = this.toolsByServer.get(rawServer) ?? [];
      out.push({
        jsServer,
        rawServer,
        jsTools: tools.map((t) => t.jsName),
        tools: tools.map((t) => ({ jsName: t.jsName, rawName: t.name })),
      });
    }
    return out;
  }

  async callTool(
    serverNameOrJs: string,
    toolNameOrJs: string,
    args: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<ToolCallOutput> {
    signal?.throwIfAborted();
    const rawServer = this.resolveServerName(serverNameOrJs);
    if (!rawServer) {
      throw new Error(`Unknown MCP server "${serverNameOrJs}". Run search() to see available servers.`);
    }
    const client = await this.ensureConnected(rawServer);
    signal?.throwIfAborted();
    if (this.clients.get(rawServer) !== client) {
      throw new Error(`Connection to MCP "${rawServer}" changed. Retry the tool call.`);
    }
    const rawTool = this.resolveToolName(rawServer, toolNameOrJs);

    if (this.policy) {
      const jsServer = this.serverRawToJs.get(rawServer);
      const rawToolMeta = this.rawToolsByServer.get(rawServer)?.find((t) => t.name === rawTool);
      const policyCheck = evaluateToolPolicy(this.policy, {
        server: rawServer,
        jsServer,
        name: rawTool,
        jsName: rawToolMeta?.jsName,
        annotations: rawToolMeta?.annotations,
      });
      if (!policyCheck.allowed) {
        throw new Error(
          `Tool "${rawServer}.${rawTool}" is blocked by smode policy (${policyCheck.reason ?? "denied"}).`,
        );
      }
    }

    const raw = await client.callTool({ name: rawTool, arguments: args }, undefined, {
      signal,
      ...(this.callTimeoutMs > 0 ? { timeout: this.callTimeoutMs } : {}),
    });

    const { parsed, isError, rawBytes } = unwrapMcpResult(raw);
    const resultValue = isError
      ? parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? { isError: true, ...(parsed as Record<string, unknown>) }
        : { isError: true, error: parsed }
      : parsed;

    const responseShape = inferCompactTsShape(resultValue, 0);
    if (!isError) {
      const serverTools = this.toolsByServer.get(rawServer);
      const toolEntry = serverTools?.find((t) => t.name === rawTool);
      if (toolEntry && !toolEntry.observedOutputShape) {
        toolEntry.observedOutputShape = responseShape;
      }
    }

    return { raw, parsed: resultValue, rawBytes, isError, responseShape };
  }

  async listAllResources(): Promise<Array<Record<string, unknown>>> {
    await this.discoverAllTools();
    const entries = Array.from(this.clients.entries());

    const settled = await Promise.allSettled(
      entries.map(async ([rawServer, client]) => {
        const caps = client.getServerCapabilities();
        if (!caps?.resources) return { rawServer, resources: [] as Array<Record<string, unknown>> };
        try {
          const res = await withTimeout(
            client.listResources(),
            this.callTimeoutMs,
            `Listing resources from MCP "${rawServer}"`,
          );
          return {
            rawServer,
            resources: (res.resources ?? []) as Array<Record<string, unknown>>,
          };
        } catch {
          // ignore servers that do not implement resources/list
          return { rawServer, resources: [] as Array<Record<string, unknown>> };
        }
      }),
    );

    const nextMap = new Map<string, string>();
    const allResources: Array<Record<string, unknown>> = [];
    for (const item of settled) {
      if (item.status !== "fulfilled") continue;
      const { rawServer, resources } = item.value;
      for (const r of resources) {
        const uri = typeof r.uri === "string" ? r.uri : undefined;
        if (uri && !nextMap.has(uri)) {
          nextMap.set(uri, rawServer);
        }
        allResources.push(r);
      }
    }

    this.resourceUriToServer.clear();
    for (const [uri, srv] of nextMap) {
      this.resourceUriToServer.set(uri, srv);
    }

    return allResources;
  }

  async readResource(uri: string): Promise<Awaited<ReturnType<Client["readResource"]>>> {
    let rawServer = this.resourceUriToServer.get(uri);
    if (!rawServer) {
      await this.listAllResources();
      rawServer = this.resourceUriToServer.get(uri);
    }
    if (!rawServer) {
      throw new Error(`Resource not found: ${uri}`);
    }
    const client = await this.ensureConnected(rawServer);
    return withTimeout(
      client.readResource({ uri }),
      this.callTimeoutMs,
      `Reading resource ${uri} from MCP "${rawServer}"`,
    );
  }

  async listAllPrompts(): Promise<Array<Record<string, unknown>>> {
    await this.discoverAllTools();
    const entries = Array.from(this.clients.entries());

    const settled = await Promise.allSettled(
      entries.map(async ([rawServer, client]) => {
        const caps = client.getServerCapabilities();
        if (!caps?.prompts) return { rawServer, prompts: [] as Array<Record<string, unknown>> };
        try {
          const res = await withTimeout(
            client.listPrompts(),
            this.callTimeoutMs,
            `Listing prompts from MCP "${rawServer}"`,
          );
          return {
            rawServer,
            prompts: (res.prompts ?? []) as Array<Record<string, unknown>>,
          };
        } catch {
          // ignore servers that do not implement prompts/list
          return { rawServer, prompts: [] as Array<Record<string, unknown>> };
        }
      }),
    );

    const nextMap = new Map<string, string>();
    const allPrompts: Array<Record<string, unknown>> = [];
    for (const item of settled) {
      if (item.status !== "fulfilled") continue;
      const { rawServer, prompts } = item.value;
      for (const p of prompts) {
        const name = typeof p.name === "string" ? p.name : undefined;
        if (name && !nextMap.has(name)) {
          nextMap.set(name, rawServer);
        }
        allPrompts.push(p);
      }
    }

    this.promptNameToServer.clear();
    for (const [name, srv] of nextMap) {
      this.promptNameToServer.set(name, srv);
    }

    return allPrompts;
  }

  async getPrompt(
    name: string,
    args?: Record<string, string>,
  ): Promise<Awaited<ReturnType<Client["getPrompt"]>>> {
    let rawServer = this.promptNameToServer.get(name);
    if (!rawServer) {
      await this.listAllPrompts();
      rawServer = this.promptNameToServer.get(name);
    }
    if (!rawServer) {
      throw new Error(`Prompt not found: ${name}`);
    }
    const client = await this.ensureConnected(rawServer);
    return withTimeout(
      client.getPrompt({ name, arguments: args }),
      this.callTimeoutMs,
      `Getting prompt ${name} from MCP "${rawServer}"`,
    );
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

  private async closeClient(client: Client): Promise<void> {
    const transport = this.transports.get(client);
    if (!transport) return;
    this.transports.delete(client);
    if (transport instanceof StreamableHTTPClientTransport && transport.sessionId) {
      // Release the remote session while the transport can still send a DELETE.
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          transport.terminateSession(),
          new Promise<void>((resolve) => { timer = setTimeout(resolve, 100); }),
        ]);
      } catch {
        // Servers may decline session deletion.
      } finally {
        clearTimeout(timer);
      }
    }
    const pid = transport instanceof StdioClientTransport ? transport.pid : null;
    const sendSignal = (signal: NodeJS.Signals) => {
      if (pid === null) return;
      try {
        process.kill(pid, signal);
      } catch {
        // The child may have already exited after receiving EOF.
      }
    };
    const terminate = pid === null ? undefined : setTimeout(sendSignal, 100, "SIGTERM");
    const kill = pid === null ? undefined : setTimeout(sendSignal, 200, "SIGKILL");
    try {
      await client.close();
    } finally {
      clearTimeout(terminate);
      clearTimeout(kill);
    }
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    this.clients.clear();
    await Promise.allSettled(Array.from(this.transports.keys(), (client) => this.closeClient(client)));
  }
}
