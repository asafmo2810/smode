import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { loadRegistry } from "../registry.js";
import { executeInWorker } from "../sandbox/worker-executor.js";
import { createSearchBackend, SearchMode } from "../search/index.js";
import { UpstreamServerConfig } from "../types.js";
import {
  buildServerCapabilitySummary,
  formatSearchMatches,
  SearchDetail,
} from "../upstream/catalog.js";
import { UpstreamManager } from "../upstream/manager.js";

export interface SmodeServerOptions {
  registryPath?: string;
  sourceConfig?: string;
  servers?: Record<string, UpstreamServerConfig>;
  connectTimeoutMs?: number;
  callTimeoutMs?: number;
  searchMode?: SearchMode;
  layaUrl?: string;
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
      server: {
        type: "string",
        description: "Optional server name to filter results.",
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

  const upstream = new UpstreamManager(configs, {
    connectTimeoutMs: options.connectTimeoutMs,
    callTimeoutMs: options.callTimeoutMs,
  });

  const searchBackend = createSearchBackend(options.searchMode ?? "bm25", {
    layaUrl: options.layaUrl,
  });

  const serverMappings = upstream.getServerMappings();
  const initialServerNames =
    serverMappings.length > 0
      ? `Wrapped MCP servers: ${serverMappings.map((m) => m.js).join(", ")}.`
      : "No upstream MCP servers configured.";

  const server = new Server(
    { name: "smode", version: "0.1.0" },
    {
      capabilities: { tools: {} },
      instructions: `smode wraps upstream MCP servers behind two tools: \`search\` and \`execute\`. ${initialServerNames} Always call \`search\` first to discover \`mcp.<server>.<tool>\` TypeScript signatures, then run JS/TS in \`execute\`.`,
    },
  );

  let cachedCapabilitySummary: string | null = null;

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    if (cachedCapabilitySummary === null && serverMappings.length > 0) {
      try {
        const res = await Promise.race([
          upstream.discoverAllTools(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000).unref()),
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

  let activeExecutions = 0;
  server.setRequestHandler(CallToolRequestSchema, async (request, { signal }) => {
    const { name, arguments: args = {} } = request.params;

    if (name === "search") {
      const query = typeof args.query === "string" ? args.query : undefined;
      const targetServer = typeof args.server === "string" ? args.server : undefined;
      const detail =
        args.detail === "summary" || args.detail === "signatures" || args.detail === "schema"
          ? (args.detail as SearchDetail)
          : "signatures";
      const limit = typeof args.limit === "number" ? args.limit : undefined;

      const { tools, statuses } = await upstream.discoverAllTools(targetServer);
      if (!cachedCapabilitySummary) {
        cachedCapabilitySummary = buildServerCapabilitySummary(tools, statuses);
      }

      const rawQuery = (query ?? "").trim();
      const effectiveLimit = Math.max(1, Math.min(limit ?? 20, 100));
      const filteredTools = targetServer
        ? tools.filter(
            (t) =>
              t.server.toLowerCase() === targetServer.toLowerCase() ||
              t.jsServer.toLowerCase() === targetServer.toLowerCase(),
          )
        : tools;
      const ranked =
        detail === "summary" && !rawQuery && !targetServer
          ? []
          : await searchBackend.rank(filteredTools, rawQuery, effectiveLimit);

      const output = formatSearchMatches(ranked, tools, statuses, {
        query,
        server: targetServer,
        detail,
        limit,
      });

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
        content: [{ type: "text", text: JSON.stringify(payload) }],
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
