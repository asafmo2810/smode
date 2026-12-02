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
import { executeInSandbox } from "../sandbox/quickjs.js";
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
} from "../upstream/hybrid-search.js";
import { UpstreamManager } from "../upstream/manager.js";

export type SearchMode = "lexical" | "hybrid";

export interface SmodeServerOptions {
  registryPath?: string;
  servers?: Record<string, UpstreamServerConfig>;
  connectTimeoutMs?: number;
  callTimeoutMs?: number;
  searchMode?: SearchMode;
  hybridSearch?: HybridSearchOptions;
}

export const SEARCH_TOOL_DEF = {
  name: "search",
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

function isMultimodalContentBlock(item: unknown): item is Record<string, unknown> {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const block = item as Record<string, unknown>;
  if ((block.type === "image" || block.type === "audio") && typeof block.data === "string" && typeof block.mimeType === "string") {
    return true;
  }
  if (
    block.type === "resource" &&
    block.resource &&
    typeof block.resource === "object" &&
    typeof (block.resource as Record<string, unknown>).uri === "string"
  ) {
    return true;
  }
  return false;
}

function extractMultimodalContentBlocks(result: unknown): Array<Record<string, unknown>> {
  if (isMultimodalContentBlock(result)) {
    return [result];
  }
  if (Array.isArray(result)) {
    return result.filter(isMultimodalContentBlock);
  }
  return [];
}

export async function createSmodeServer(options: SmodeServerOptions): Promise<{
  server: Server;
  upstream: UpstreamManager;
}> {
  let configs: Record<string, UpstreamServerConfig> = {};
  if (options.servers) {
    configs = options.servers;
  } else if (options.registryPath) {
    const reg = await loadRegistry(options.registryPath);
    for (const [name, entry] of Object.entries(reg.servers)) {
      configs[name] = entry.config;
    }
  }

  let cachedCapabilitySummary: string | null = null;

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
      instructions: `smode wraps upstream MCP servers behind two tools: \`search\` and \`execute\`. ${initialServerNames} Always call \`search\` first to discover \`mcp.<server>.<tool>\` TypeScript signatures, then run JS/TS in \`execute\`.`,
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

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    if (cachedCapabilitySummary === null && serverMappings.length > 0) {
      try {
        const res = await Promise.race([
          upstream.discoverAllTools(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
        ]);
        if (res) {
          cachedCapabilitySummary = buildServerCapabilitySummary(res.tools, res.statuses);
        }
      } catch {
        // fall back to configured server names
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

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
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
              embedder: options.hybridSearch?.embedder ?? createEmbedderFromEnv(),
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
      const execRes = await executeInSandbox(code, upstream, { timeoutMs });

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

      const extraBlocks = execRes.ok ? extractMultimodalContentBlocks(execRes.result) : [];

      return {
        isError: !execRes.ok,
        content: [
          { type: "text", text: JSON.stringify(payload, null, 2) },
          ...extraBlocks,
        ],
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
  const { server, upstream } = await createSmodeServer(options);
  const transport = new StdioServerTransport();

  const shutdown = async () => {
    try {
      await upstream.closeAll();
      await server.close();
    } catch {
      // ignore shutdown errors
    }
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.stdin.on("close", shutdown);

  await server.connect(transport);
}
