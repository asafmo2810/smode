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
import { loadRegistry } from "../registry.js";
import { executeInWorker } from "../sandbox/worker-executor.js";
import { UpstreamServerConfig } from "../types.js";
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
import {
  buildEnrichedServerTocSummary,
  createTocEnricherFromEnv,
  TocEnricher,
} from "../upstream/toc.js";

export type SearchMode = "lexical" | "hybrid";
export type TocMode = "toc" | "flat";

export interface SmodeServerOptions {
  registryPath?: string;
  sourceConfig?: string;
  servers?: Record<string, UpstreamServerConfig>;
  connectTimeoutMs?: number;
  callTimeoutMs?: number;
  searchMode?: SearchMode;
  tocMode?: TocMode;
  hybridSearch?: HybridSearchOptions;
  tocEnricher?: TocEnricher;
  tocCachePath?: string | null;
}

export const SEARCH_TOOL_DEF = {
  name: "search",
  _meta: { "anthropic/alwaysLoad": true },
  annotations: { readOnlyHint: true, openWorldHint: false },
  description:
    "Discover available wrapped MCP servers and tools. Returns compact TypeScript signatures (`mcp.<server>.<tool>(args)`) so you can call them inside `execute`. Start with a short keyword query, or pass detail=\"toc\" (with optional `server`) to browse a server's full grouped Table of Contents. If no tool directly matches your goal, inspect the TOC for general-purpose primitives (e.g., SQL, script execution, generic search/read) that can solve it by reduction inside `execute`.",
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
        enum: ["summary", "toc", "signatures", "schema"],
        description:
          "Response verbosity: 'signatures' (default, compact TS types), 'toc' (full grouped Table of Contents for a server with 1-line descriptions, no truncation), 'summary' (names only), or 'schema' (full JSON Schema).",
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

export async function createSmodeServer(options: SmodeServerOptions): Promise<{
  server: Server;
  upstream: UpstreamManager;
}> {
  let configs: Record<string, UpstreamServerConfig> = Object.create(null);
  if (options.servers) {
    configs = options.servers;
  } else if (options.registryPath) {
    const reg = await loadRegistry(options.registryPath);
    const sourceConfig = options.sourceConfig && path.resolve(options.sourceConfig);
    for (const [name, entry] of Object.entries(reg.servers)) {
      if (sourceConfig && path.resolve(entry.sourcePath) !== sourceConfig) continue;
      configs[sourceConfig ? entry.name : name] = entry.config;
    }
  }

  let cachedCapabilitySummary: string | null = null;
  let cachedEnvEmbedder: SemanticEmbedder | undefined | null = null;
  let cachedEnvTocEnricher: TocEnricher | undefined | null = null;

  const resolveEmbedder = (): SemanticEmbedder | undefined => {
    if (options.hybridSearch?.embedder) {
      return options.hybridSearch.embedder;
    }
    if (cachedEnvEmbedder === null) {
      cachedEnvEmbedder = createEmbedderFromEnv();
    }
    return cachedEnvEmbedder;
  };

  const resolveTocEnricher = (): TocEnricher | undefined => {
    if (options.tocEnricher) {
      return options.tocEnricher;
    }
    if (cachedEnvTocEnricher === null) {
      cachedEnvTocEnricher = createTocEnricherFromEnv();
    }
    return cachedEnvTocEnricher;
  };

  const upstream = new UpstreamManager(configs, {
    connectTimeoutMs: options.connectTimeoutMs,
    callTimeoutMs: options.callTimeoutMs,
    onToolsChanged: () => {
      cachedCapabilitySummary = null;
    },
  });

  const serverMappings = upstream.getServerMappings();
  const initialServerNames =
    serverMappings.length > 0
      ? `Wrapped MCP servers: ${serverMappings.map((m) => m.js).join(", ")}.`
      : "No upstream MCP servers configured.";

  const server = new Server(
    { name: "smode", version: "0.1.0" },
    {
      capabilities: { tools: {}, resources: {}, prompts: {} },
      instructions: `smode wraps upstream MCP servers behind two tools: \`search\` and \`execute\`. ${initialServerNames} Always call \`search\` first to discover \`mcp.<server>.<tool>\` TypeScript signatures (or \`search\` with \`detail="toc"\` to browse a server's full grouped Table of Contents), then run JS/TS in \`execute\`.`,
    },
  );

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

  const formatCapabilitySummary = async (
    tools: Awaited<ReturnType<UpstreamManager["discoverAllTools"]>>["tools"],
    statuses: Awaited<ReturnType<UpstreamManager["discoverAllTools"]>>["statuses"],
  ): Promise<string> => {
    if (options.tocMode === "flat") {
      return statuses
        .map((s) =>
          s.status === "connected"
            ? `- ${s.jsName} (${s.toolCount} tools)`
            : `- ${s.jsName} (${s.status})`,
        )
        .join("\n");
    }
    const enricher = resolveTocEnricher();
    if (enricher) {
      const enriched = await buildEnrichedServerTocSummary(tools, statuses, {
        enricher,
        cachePath: options.tocCachePath,
      });
      return enriched.summary;
    }
    return buildServerCapabilitySummary(tools, statuses);
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    if (cachedCapabilitySummary === null && serverMappings.length > 0) {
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
          cachedCapabilitySummary = await formatCapabilitySummary(res.tools, res.statuses);
        }
      } catch {
        // fall back to configured server names
      } finally {
        if (raceTimer) clearTimeout(raceTimer);
      }
    }

    const summaryBlock = cachedCapabilitySummary
      ? `\n\nWrapped MCP servers & capabilities:\n${cachedCapabilitySummary}`
      : serverMappings.length > 0
        ? `\n\nWrapped MCP servers: ${serverMappings.map((m) => m.js).join(", ")}`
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
        args.detail === "summary" ||
        args.detail === "toc" ||
        args.detail === "signatures" ||
        args.detail === "schema"
          ? (args.detail as SearchDetail)
          : "signatures";
      const limit = typeof args.limit === "number" ? args.limit : undefined;
      const offset = typeof args.offset === "number" ? args.offset : undefined;

      const { tools, statuses } = await upstream.discoverAllTools(targetServer);
      if (!cachedCapabilitySummary && !targetServer) {
        cachedCapabilitySummary = await formatCapabilitySummary(tools, statuses);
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

      const missingReturnWarning =
        execRes.ok && (execRes.result === undefined || execRes.result === null) && execRes.logs.length > 0
          ? "Script returned null/undefined; end your code with 'return <value>' to return structured data."
          : undefined;

      const payload: Record<string, unknown> = {
        ok: execRes.ok,
        ...(execRes.ok ? { result: execRes.result ?? null } : { error: execRes.error }),
        ...(missingReturnWarning ? { warning: missingReturnWarning } : {}),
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

      return {
        isError: !execRes.ok,
        content: [{ type: "text", text: JSON.stringify(payload) }, ...(execRes.multimodal ?? [])],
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

  return { server, upstream };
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
