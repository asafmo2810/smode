import { watch, type FSWatcher } from "node:fs";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { mergeToolPolicies } from "../policy.js";
import { loadRegistry } from "../registry.js";
import { executeInWorker } from "../sandbox/worker-executor.js";
import {
  resolveStatsPathFromRegistry,
  safeRecordExecutionStats,
  safeRecordSearchStats,
} from "../stats.js";
import { ToolPolicy, UpstreamServerConfig } from "../types.js";
import {
  buildServerCapabilitySummary,
  SearchDetail,
  searchToolCatalog,
} from "../upstream/catalog.js";
import {
  createEmbedderFromEnv,
  HybridSearchOptions,
  searchToolCatalogHybrid,
  SemanticEmbedder,
} from "../upstream/hybrid-search.js";
import { UpstreamManager } from "../upstream/manager.js";

export type SearchMode = "lexical" | "hybrid";

export interface SmodeServerOptions {
  registryPath?: string;
  sourceConfig?: string;
  servers?: Record<string, UpstreamServerConfig>;
  connectTimeoutMs?: number;
  callTimeoutMs?: number;
  searchMode?: SearchMode;
  hybridSearch?: HybridSearchOptions;
  statsPath?: string;
  disableStats?: boolean;
  policy?: ToolPolicy;
  watchRegistry?: boolean;
}

export const SEARCH_TOOL_DEF = {
  name: "search",
  _meta: { "anthropic/alwaysLoad": true },
  annotations: { readOnlyHint: true, openWorldHint: false },
  description:
    "Discover available wrapped MCP servers and tools. Returns compact TypeScript signatures (`mcp.<server>.<tool>(args)`) so you can call them inside `execute`. Start with a short keyword query or omit query with detail=\"summary\" to list servers.",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Keywords to match tool names, servers, descriptions, or parameters.",
      },
      queries: {
        type: "array",
        items: { type: "string" },
        description:
          "Optional list of separate keyword queries merged via Reciprocal Rank Fusion (useful for multi-domain tasks in one search call).",
      },
      server: {
        type: "string",
        description: "Optional server name to filter results.",
      },
      regex: {
        type: "string",
        description: "Optional case-insensitive regular expression to filter tool names/descriptions.",
      },
      detail: {
        type: "string",
        enum: ["summary", "signatures", "schema"],
        description:
          "Response verbosity: 'signatures' (default, compact TS types), 'summary' (names only), or 'schema' (full JSON Schema).",
      },
      limit: {
        type: "number",
        description: "Maximum number of tools to return (default 20, max 100).",
      },
      offset: {
        type: "number",
        description: "Optional 0-based result offset for paginating large catalogs.",
      },
    },
  },
} as const;

export const EXECUTE_TOOL_DEF = {
  name: "execute",
  _meta: { "anthropic/alwaysLoad": true },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  description:
    "Execute JavaScript or TypeScript code inside an isolated QuickJS WASM sandbox (no filesystem, network, or env access). Call upstream MCP tools via `await mcp.<server>.<tool>(args)` or `Promise.all([...])`. Always `await` async tool calls, filter/aggregate in code, and end with `return <result>` (do not rely on console.log for the final value).",
  inputSchema: {
    type: "object",
    properties: {
      code: {
        type: "string",
        description:
          "Async JS/TS body to run. Always `await mcp.<server>.<tool>(args)` and end with `return <value>`.",
      },
      timeoutMs: {
        type: "number",
        description: "Optional execution timeout in milliseconds (default 30000, max 120000).",
      },
    },
    required: ["code"],
  },
} as const;

async function loadRegistryConfigsAndPolicy(
  registryPath: string,
  sourceConfig?: string,
  overridePolicy?: ToolPolicy,
): Promise<{ configs: Record<string, UpstreamServerConfig>; policy?: ToolPolicy }> {
  const reg = await loadRegistry(registryPath);
  const configs: Record<string, UpstreamServerConfig> = Object.create(null);
  const resolvedSource = sourceConfig && path.resolve(sourceConfig);
  for (const [name, entry] of Object.entries(reg.servers)) {
    const isManual = entry.sourceClient === "manual";
    if (resolvedSource && !isManual && path.resolve(entry.sourcePath) !== resolvedSource) continue;
    configs[resolvedSource && !isManual ? entry.name : name] = entry.config;
  }
  return {
    configs,
    policy: mergeToolPolicies(reg.policy, overridePolicy),
  };
}

export async function createSmodeServer(options: SmodeServerOptions): Promise<{
  server: Server;
  upstream: UpstreamManager;
  reloadRegistry: () => Promise<boolean>;
}> {
  let configs: Record<string, UpstreamServerConfig> = Object.create(null);
  let effectivePolicy = options.policy;
  if (options.servers) {
    configs = options.servers;
  } else if (options.registryPath) {
    const loaded = await loadRegistryConfigsAndPolicy(
      options.registryPath,
      options.sourceConfig,
      options.policy,
    );
    configs = loaded.configs;
    effectivePolicy = loaded.policy;
  }

  const statsPath = options.disableStats
    ? undefined
    : options.statsPath ?? (options.registryPath ? resolveStatsPathFromRegistry(options.registryPath) : undefined);

  let cachedCapabilitySummary: string | null = null;
  let cachedEnvEmbedder: SemanticEmbedder | undefined | null = null;

  const resolveEmbedder = (): SemanticEmbedder | undefined => {
    if (options.hybridSearch?.embedder) {
      return options.hybridSearch.embedder;
    }
    if (cachedEnvEmbedder === null) {
      cachedEnvEmbedder = createEmbedderFromEnv();
    }
    return cachedEnvEmbedder;
  };

  const upstream = new UpstreamManager(configs, {
    connectTimeoutMs: options.connectTimeoutMs,
    callTimeoutMs: options.callTimeoutMs,
    policy: effectivePolicy,
    onToolsChanged: () => {
      cachedCapabilitySummary = null;
    },
  });

  const initialMappings = upstream.getServerMappings();
  const initialServerNames =
    initialMappings.length > 0
      ? `Wrapped MCP servers: ${initialMappings.map((m) => m.js).join(", ")}.`
      : "No upstream MCP servers configured.";

  const server = new Server(
    { name: "smode", version: "0.1.1" },
    {
      capabilities: { tools: { listChanged: true }, resources: {}, prompts: {} },
      instructions: `smode wraps upstream MCP servers behind two tools: \`search\` and \`execute\`. ${initialServerNames} Always call \`search\` first to discover \`mcp.<server>.<tool>\` TypeScript signatures, then run JS/TS in \`execute\`.`,
    },
  );

  let registryWatcher: FSWatcher | undefined;
  let reloadTimer: NodeJS.Timeout | undefined;

  const stopWatching = () => {
    if (reloadTimer) {
      clearTimeout(reloadTimer);
      reloadTimer = undefined;
    }
    if (registryWatcher) {
      try {
        registryWatcher.close();
      } catch {
        // ignore close errors
      }
      registryWatcher = undefined;
    }
  };

  const reloadRegistry = async (): Promise<boolean> => {
    if (!options.registryPath || options.servers) return false;
    try {
      const loaded = await loadRegistryConfigsAndPolicy(
        options.registryPath,
        options.sourceConfig,
        options.policy,
      );
      const { changed } = await upstream.updateConfigs(loaded.configs, loaded.policy);
      if (changed) {
        cachedCapabilitySummary = null;
        try {
          await server.sendToolListChanged();
        } catch {
          // Transport may not be connected yet.
        }
      }
      return changed;
    } catch {
      return false;
    }
  };

  if (options.registryPath && !options.servers && options.watchRegistry !== false) {
    const dir = path.dirname(path.resolve(options.registryPath));
    const targetFile = path.basename(options.registryPath);
    try {
      registryWatcher = watch(dir, { persistent: false }, (_eventType, filename) => {
        if (filename && filename.toString() !== targetFile) return;
        if (reloadTimer) clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => {
          reloadTimer = undefined;
          void reloadRegistry();
        }, 120);
        reloadTimer.unref?.();
      });
      registryWatcher.on("error", () => {
        stopWatching();
      });
    } catch {
      // Directory may not exist yet; skip watcher silently.
    }
  }

  const origCloseAll = upstream.closeAll.bind(upstream);
  upstream.closeAll = async () => {
    stopWatching();
    await origCloseAll();
  };

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    const resources = await upstream.listAllResources();
    return { resources };
  });

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    return upstream.readResource(request.params.uri);
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => {
    const prompts = await upstream.listAllPrompts();
    return { prompts };
  });

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    return upstream.getPrompt(request.params.name, request.params.arguments);
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const currentMappings = upstream.getServerMappings();
    if (cachedCapabilitySummary === null && currentMappings.length > 0) {
      let raceTimer: NodeJS.Timeout | undefined;
      try {
        const res = await Promise.race([
          upstream.discoverAllTools(),
          new Promise<null>((resolve) => {
            raceTimer = setTimeout(() => resolve(null), 3000);
            raceTimer.unref?.();
          }),
        ]);
        if (res) {
          cachedCapabilitySummary = buildServerCapabilitySummary(res.tools, res.statuses);
        }
      } catch {
        // fall back to configured server names
      } finally {
        if (raceTimer) clearTimeout(raceTimer);
      }
    }

    const summaryBlock = cachedCapabilitySummary
      ? `\n\nWrapped MCP servers & capabilities:\n${cachedCapabilitySummary}`
      : currentMappings.length > 0
        ? `\n\nWrapped MCP servers: ${currentMappings.map((m) => m.js).join(", ")}`
        : "";

    return {
      tools: [
        {
          ...SEARCH_TOOL_DEF,
          description: `${SEARCH_TOOL_DEF.description}${summaryBlock}`,
        },
        EXECUTE_TOOL_DEF,
      ],
    };
  });

  let activeExecutions = 0;
  server.setRequestHandler(CallToolRequestSchema, async (request, { signal }) => {
    const { name, arguments: args = {} } = request.params;

    if (name === "search") {
      const query = typeof args.query === "string" ? args.query : undefined;
      const queries = Array.isArray(args.queries)
        ? args.queries.filter((q): q is string => typeof q === "string")
        : undefined;
      const targetServer = typeof args.server === "string" ? args.server : undefined;
      const regex = typeof args.regex === "string" ? args.regex : undefined;
      const detail =
        args.detail === "summary" || args.detail === "signatures" || args.detail === "schema"
          ? (args.detail as SearchDetail)
          : "signatures";
      const limit = typeof args.limit === "number" ? args.limit : undefined;
      const offset = typeof args.offset === "number" ? args.offset : undefined;

      const { tools, statuses } = await upstream.discoverAllTools(targetServer);
      if (!cachedCapabilitySummary && !targetServer) {
        cachedCapabilitySummary = buildServerCapabilitySummary(tools, statuses);
      }

      const searchQuery = {
        query,
        queries,
        server: targetServer,
        regex,
        detail,
        limit,
        offset,
      };

      const useHybrid = options.searchMode === "hybrid" || Boolean(options.hybridSearch?.embedder);
      const output = useHybrid
        ? (
            await searchToolCatalogHybrid(tools, statuses, searchQuery, {
              ...options.hybridSearch,
              embedder: resolveEmbedder(),
            })
          ).text
        : searchToolCatalog(tools, statuses, searchQuery);

      if (statsPath) {
        void safeRecordSearchStats(statsPath);
      }

      return {
        content: [{ type: "text", text: output }],
      };
    }

    if (name === "execute") {
      const code = typeof args.code === "string" ? args.code : "";
      if (!code.trim()) {
        return {
          isError: true,
          content: [{ type: "text", text: "Missing required parameter: code (non-empty string)" }],
        };
      }
      const timeoutMs = typeof args.timeoutMs === "number" ? args.timeoutMs : undefined;
      if (activeExecutions >= 4) {
        return {
          isError: true,
          content: [{ type: "text", text: "Four executions are already running. Retry when one finishes." }],
        };
      }
      activeExecutions++;
      const execRes = await executeInWorker(code, upstream, timeoutMs, signal).finally(() => {
        activeExecutions--;
      });

      const warnings: string[] = [];
      if (execRes.ok && (execRes.result === undefined || execRes.result === null) && execRes.logs.length > 0) {
        warnings.push("Script returned null/undefined; end your code with 'return <value>' to return structured data.");
      }
      if (execRes.truncated) {
        warnings.push("Output exceeded the size limit and was truncated. Filter, map, or summarize large upstream responses inside execute() before returning.");
      }
      const warning = warnings.length > 0 ? warnings.join(" ") : undefined;

      const payload: Record<string, unknown> = {
        ok: execRes.ok,
        ...(execRes.ok ? { result: execRes.result ?? null } : { error: execRes.error }),
        ...(warning ? { warning } : {}),
        ...(execRes.logs.length > 0 ? { logs: execRes.logs } : {}),
        ...(execRes.truncated ? { truncated: true } : {}),
        _meta: {
          durationMs: Math.round(execRes.metrics.durationMs * 100) / 100,
          upstreamLatencyMs: Math.round(execRes.metrics.upstreamLatencyMs * 100) / 100,
          toolCallsCount: execRes.metrics.toolCallsCount,
          upstreamRawBytes: execRes.metrics.upstreamRawBytes,
          outputBytes: execRes.metrics.outputBytes,
          toolCallDetails: execRes.metrics.toolCallDetails,
        },
      };

      const serializedPayload = JSON.stringify(payload);
      if (statsPath) {
        const perServer: Record<string, { calls: number; rawBytes: number; returnedBytes?: number; errors?: number }> =
          Object.create(null);
        for (const detail of execRes.metrics.toolCallDetails) {
          const entry = perServer[detail.server] ?? { calls: 0, rawBytes: 0, errors: 0 };
          entry.calls += 1;
          if (!detail.ok) entry.errors = (entry.errors ?? 0) + 1;
          perServer[detail.server] = entry;
        }
        const totalCalls = execRes.metrics.toolCallsCount;
        if (totalCalls > 0) {
          for (const entry of Object.values(perServer)) {
            entry.rawBytes = Math.round((execRes.metrics.upstreamRawBytes * entry.calls) / totalCalls);
          }
        }
        void safeRecordExecutionStats(statsPath, {
          upstreamCalls: execRes.metrics.toolCallsCount,
          upstreamRawBytes: execRes.metrics.upstreamRawBytes,
          returnedBytes: Buffer.byteLength(serializedPayload, "utf8"),
          perServer,
        });
      }

      return {
        isError: !execRes.ok,
        content: [{ type: "text", text: serializedPayload }, ...(execRes.multimodal ?? [])],
      };
    }

    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `Unknown tool "${name}". Only "search" and "execute" are available.`,
        },
      ],
    };
  });

  return { server, upstream, reloadRegistry };
}

export async function runStdioSmodeServer(options: SmodeServerOptions): Promise<void> {
  const transport = new StdioServerTransport();
  const initializing = createSmodeServer(options);
  let shutdownStarted = false;
  const shutdown = () => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    const deadline = setTimeout(() => process.exit(0), process.platform === "win32" ? 275 : 450);
    void initializing.then(async ({ server, upstream }) => {
      await Promise.allSettled([server.close(), upstream.closeAll()]);
      await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
    }).finally(() => {
      clearTimeout(deadline);
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.stdin.on("end", shutdown);
  process.stdin.on("close", shutdown);

  const { server } = await initializing;
  if (!shutdownStarted) await server.connect(transport);
}
