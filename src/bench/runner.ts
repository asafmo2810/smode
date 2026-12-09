import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { SearchMode, TocMode } from "../server/mcp-server.js";
import { unwrapMcpResult } from "../upstream/manager.js";
import {
  BenchmarkReport,
  computeModelComparison,
  computeSummary,
  DEFAULT_PRICING,
  estimateCostUsd,
  estimateOfflineLlmDurationMs,
  estimateTokens,
  formatBenchmarkMarkdown,
  resolvePricingForModel,
  ScalabilityPoint,
  SearchDetailCounts,
  TaskModeRun,
} from "./metrics.js";
import { REAL_WORLD_STACK, type StackServer } from "./real-world-stack.js";
import { validateToolCall } from "./schema-validator.js";
import { STACK_BENCH_TASKS, type StackBenchTask } from "./stack-tasks.js";
import { BENCH_TASKS, BenchTask } from "./tasks.js";

export type BenchMode = "offline" | "live";
export type LiveProvider = "openai" | "anthropic" | "gemini" | "openai-compatible";

export interface RunBenchmarkOptions {
  mode: BenchMode;
  provider?: LiveProvider;
  model?: string;
  models?: string[];
  preset?: "small" | "heavy" | "default";
  searchMode?: SearchMode;
  tocMode?: TocMode;
  baseUrl?: string;
  scales?: number[];
  outDir?: string;
}

export function isEmptySearchResult(text: string): boolean {
  return (
    text.includes("No matching tools found") ||
    text.includes("No exact matches for") ||
    text.includes("No direct matches for") ||
    text.includes("Unknown server ")
  );
}

export function extractSearchDetail(args: Record<string, unknown>): keyof SearchDetailCounts {
  if (
    args.detail === "toc" ||
    args.detail === "summary" ||
    args.detail === "signatures" ||
    args.detail === "schema"
  ) {
    return args.detail;
  }
  return "signatures";
}

export function buildLiveSystemPrompt(mode: "native" | "smode", serverInstructions?: string): string {
  const trimmedInstructions = serverInstructions?.trim();
  if (mode === "smode") {
    const base =
      trimmedInstructions ||
      'You have `search` and `execute` tools. First use `search` to inspect `mcp.<server>.<tool>` signatures (or pass `detail="toc"` to browse a server\'s full grouped Table of Contents), then use `execute` to run JS in the sandbox.';
    return `${base} Return only the required JSON from \`execute\`, and reply with ONLY the final JSON value.`;
  }
  const base = trimmedInstructions
    ? `${trimmedInstructions} Use the available MCP tools to solve the user's request.`
    : "Use the available MCP tools to solve the user's request.";
  return `${base} Reply with ONLY the final JSON value.`;
}

export const SMALL_MODEL_PRESETS: Record<LiveProvider, string> = {
  openai: "gpt-4o-mini",
  anthropic: "claude-3-5-haiku-latest",
  gemini: "gemini-2.5-flash-lite",
  "openai-compatible": "llama3.2:3b",
};

export const DEFAULT_MODEL_PRESETS: Record<LiveProvider, string> = {
  openai: "gpt-4o-mini",
  anthropic: "claude-sonnet-4-20250514",
  gemini: "gemini-2.5-flash",
  "openai-compatible": "qwen2.5:7b",
};

function getDistRoot(): string {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  // Works both when running compiled (dist/bench) and via Vitest/tsx (src/bench)
  return path.resolve(thisDir, "..", "..", "dist");
}

function getMockServerPath(): string {
  return path.join(getDistRoot(), "bench", "mock-mcp-server.js");
}

function getCliPath(): string {
  return path.join(getDistRoot(), "cli.js");
}

async function connectBenchmarkClient(name: string, args: string[]): Promise<Client> {
  const client = new Client({ name, version: "0.1.0" }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args,
    stderr: "pipe",
  });
  try {
    await client.connect(transport);
  } catch (error) {
    await client.close();
    throw error;
  }
  return client;
}

async function connectSmodeBenchClient(
  upstreams: Record<string, string[]>,
  opts?: { searchMode?: SearchMode; tocMode?: TocMode },
): Promise<{
  client: Client;
  cleanup: () => Promise<void>;
}> {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "smode-bench-"));
  const regPath = path.join(tmpDir, "registry.json");
  const registry = {
    version: 1,
    scope: "project",
    updatedAt: new Date().toISOString(),
    servers: Object.fromEntries(Object.entries(upstreams).map(([name, args]) => [
      name, {
        name,
        config: {
          transport: "stdio",
          command: process.execPath,
          args,
        },
        sourceClient: "claude",
        sourcePath: "bench",
        sourceKey: "mcpServers",
        addedAt: new Date().toISOString(),
      },
    ])),
    backups: [],
  };
  const removeRegistry = () => rm(tmpDir, { recursive: true, force: true });
  try {
    await writeFile(regPath, JSON.stringify(registry), "utf8");
    const serveArgs = [getCliPath(), "serve", "--registry", regPath];
    if (opts?.searchMode) serveArgs.push("--search-mode", opts.searchMode);
    if (opts?.tocMode) serveArgs.push("--toc-mode", opts.tocMode);
    const client = await connectBenchmarkClient("bench-smode", serveArgs);
    return {
      client,
      cleanup: async () => {
        try {
          await client.close();
        } finally {
          await removeRegistry();
        }
      },
    };
  } catch (error) {
    await removeRegistry();
    throw error;
  }
}

function buildToolSchemaMap(
  tools: Array<{ name: string; inputSchema: Record<string, unknown> }>,
): Map<string, { inputSchema: Record<string, unknown> }> {
  return new Map(tools.map((t) => [t.name, { inputSchema: t.inputSchema }]));
}

async function runOfflineNativeTask(
  client: Client,
  task: BenchTask,
  schemaJson: string,
  toolCount: number,
  upstreamSchemaMap: Map<string, { inputSchema: Record<string, unknown> }>,
): Promise<TaskModeRun> {
  const schemaTokens = estimateTokens(schemaJson);
  const schemaBytes = Buffer.byteLength(schemaJson, "utf8");
  const basePromptTokens = estimateTokens(task.prompt) + 120;

  let cumulativeInputTokens = 0;
  let outputTokens = 0;
  let llmTurns = 0;
  let llmToolCalls = 0;
  let upstreamRawBytes = 0;
  let historyTokens = 0;
  let upstreamMs = 0;
  let schemaErrors = 0;

  let validNames = 0;
  let validParams = 0;
  let distractorHits = 0;
  let paramIssues = 0;

  const taskRequiredTools = new Set(task.requiredTools);
  const calledTools: string[] = [];
  const toolResults: unknown[] = [];
  const start = performance.now();

  while (true) {
    llmTurns += 1;
    cumulativeInputTokens += schemaTokens + basePromptTokens + historyTokens;

    const step = task.nativePlan(toolResults);
    if (!step) {
      outputTokens += estimateTokens(JSON.stringify(task.expectedAnswer));
      break;
    }

    llmToolCalls += 1;
    calledTools.push(step.tool);
    const audit = validateToolCall(step.tool, step.args, upstreamSchemaMap, taskRequiredTools);
    if (audit.toolExists) validNames += 1;
    if (audit.validParams) validParams += 1;
    if (audit.isDistractor) distractorHits += 1;
    paramIssues += audit.issues.length;

    const callJson = JSON.stringify(step);
    outputTokens += estimateTokens(callJson);

    const callStart = performance.now();
    const res = await client.callTool({ name: step.tool, arguments: step.args });
    upstreamMs += performance.now() - callStart;

    const { parsed, isError, rawBytes } = unwrapMcpResult(res);
    if (isError) schemaErrors += 1;
    upstreamRawBytes += rawBytes;
    toolResults.push(parsed);
    historyTokens += estimateTokens(callJson) + estimateTokens(JSON.stringify(parsed));
  }

  const totalMs = performance.now() - start;
  const answer = task.expectedAnswer;
  const passed = task.verify(answer, { calledTools });
  const llmContextReturnBytes = upstreamRawBytes;
  const simLlmMs = estimateOfflineLlmDurationMs(llmTurns, cumulativeInputTokens, outputTokens);

  return {
    taskId: task.id,
    taskName: task.name,
    mode: "native",
    modelLabel: "offline-protocol",
    toolCount,
    passed,
    initialSchemaTokens: schemaTokens,
    initialSchemaBytes: schemaBytes,
    cumulativeInputTokens,
    outputTokens,
    llmTurns,
    llmToolCalls,
    upstreamMcpCalls: llmToolCalls,
    toolSelectionAccuracy:
      llmToolCalls > 0 ? Math.max(0, (validNames - distractorHits) / llmToolCalls) : 1,
    validToolNameRate: llmToolCalls > 0 ? validNames / llmToolCalls : 1,
    validInputSchemaRate: llmToolCalls > 0 ? validParams / llmToolCalls : 1,
    distractorHitRate: llmToolCalls > 0 ? distractorHits / llmToolCalls : 0,
    paramValidationIssues: paramIssues,
    searchCalls: 0,
    emptySearchCalls: 0,
    searchHitRate: 1,
    searchFullRecall: 1,
    schemaErrors,
    upstreamRawBytes,
    llmContextReturnBytes,
    payloadCompressionRatio: 1,
    latencyMs: {
      total: totalMs,
      llm: 0,
      search: 0,
      sandbox: 0,
      upstream: upstreamMs,
    },
    simulatedEndToEndMs: totalMs + simLlmMs,
    estimatedCostUsd: estimateCostUsd(cumulativeInputTokens, outputTokens, DEFAULT_PRICING.default),
  };
}

async function runOfflineSmodeTask(
  client: Client,
  task: BenchTask,
  schemaJson: string,
  toolCount: number,
  upstreamSchemaMap: Map<string, { inputSchema: Record<string, unknown> }>,
): Promise<TaskModeRun> {
  const schemaTokens = estimateTokens(schemaJson);
  const schemaBytes = Buffer.byteLength(schemaJson, "utf8");
  const basePromptTokens = estimateTokens(task.prompt) + 120;

  let cumulativeInputTokens = 0;
  let outputTokens = 0;
  let historyTokens = 0;
  let schemaErrors = 0;

  const taskRequiredTools = new Set(task.requiredTools);
  const start = performance.now();

  // Turn 1: search
  cumulativeInputTokens += schemaTokens + basePromptTokens;
  const searchArgs = { query: task.smodeSearchQuery, detail: "signatures" };
  outputTokens += estimateTokens(JSON.stringify(searchArgs));
  const searchStart = performance.now();
  const searchRes = await client.callTool({ name: "search", arguments: searchArgs });
  const searchMs = performance.now() - searchStart;
  const searchUnwrapped = unwrapMcpResult(searchRes);
  const searchText =
    typeof searchUnwrapped.parsed === "string"
      ? searchUnwrapped.parsed
      : JSON.stringify(searchUnwrapped.parsed);
  const offlineSearchEmpty = isEmptySearchResult(searchText);
  const offlineDiscoveredCount = task.requiredTools.filter((rt) => searchText.includes(rt)).length;
  const offlineSearchHit = offlineDiscoveredCount > 0;
  const offlineSearchFullRecall =
    task.requiredTools.length > 0 ? offlineDiscoveredCount / task.requiredTools.length : 1;
  historyTokens += estimateTokens(JSON.stringify(searchArgs)) + estimateTokens(searchText);

  // Turn 2: execute in QuickJS WASM sandbox
  cumulativeInputTokens += schemaTokens + basePromptTokens + historyTokens;
  const execArgs = { code: task.smodeCode };
  outputTokens += estimateTokens(task.smodeCode);
  const execStart = performance.now();
  const execRes = await client.callTool({ name: "execute", arguments: execArgs });
  const execWallMs = performance.now() - execStart;

  const execUnwrapped = unwrapMcpResult(execRes);
  const execPayload = (execUnwrapped.parsed ?? {}) as {
    ok?: boolean;
    result?: unknown;
    error?: string;
    _meta?: {
      durationMs?: number;
      upstreamLatencyMs?: number;
      toolCallsCount?: number;
      upstreamRawBytes?: number;
      outputBytes?: number;
      toolCallDetails?: Array<{
        server: string;
        tool: string;
        args: Record<string, unknown>;
        ok: boolean;
        durationMs: number;
      }>;
    };
  };

  const execFailed = !execPayload.ok || execUnwrapped.isError;
  if (execFailed) {
    schemaErrors += 1;
  }

  const upstreamDetails = execPayload._meta?.toolCallDetails ?? [];
  const calledTools: string[] = [];
  let validNames = 0;
  let validParams = 0;
  let distractorHits = 0;
  let paramIssues = 0;

  for (const call of upstreamDetails) {
    calledTools.push(call.tool);
    const audit = validateToolCall(call.tool, call.args, upstreamSchemaMap, taskRequiredTools);
    if (audit.toolExists) validNames += 1;
    if (audit.validParams) validParams += 1;
    if (audit.isDistractor) distractorHits += 1;
    paramIssues += audit.issues.length;
  }

  const returnText = JSON.stringify(execPayload.result ?? null);
  const llmContextReturnBytes = Buffer.byteLength(returnText, "utf8");
  historyTokens += estimateTokens(task.smodeCode) + estimateTokens(returnText);

  // Turn 3: final answer
  cumulativeInputTokens += schemaTokens + basePromptTokens + historyTokens;
  outputTokens += estimateTokens(returnText);

  const upstreamRawBytes = execPayload._meta?.upstreamRawBytes ?? llmContextReturnBytes;
  const upstreamMcpCalls = execPayload._meta?.toolCallsCount ?? upstreamDetails.length;
  const totalMs = performance.now() - start;
  const simLlmMs = estimateOfflineLlmDurationMs(3, cumulativeInputTokens, outputTokens);
  const auditedCount = Math.max(1, upstreamDetails.length);

  return {
    taskId: task.id,
    taskName: task.name,
    mode: "smode",
    modelLabel: "offline-protocol",
    toolCount,
    passed: Boolean(execPayload.ok) && task.verify(execPayload.result, { calledTools }),
    initialSchemaTokens: schemaTokens,
    initialSchemaBytes: schemaBytes,
    cumulativeInputTokens,
    outputTokens,
    llmTurns: 3,
    llmToolCalls: 2,
    upstreamMcpCalls,
    toolSelectionAccuracy:
      upstreamDetails.length > 0 ? Math.max(0, (validNames - distractorHits) / auditedCount) : 1,
    validToolNameRate: upstreamDetails.length > 0 ? validNames / auditedCount : 1,
    validInputSchemaRate: upstreamDetails.length > 0 ? validParams / auditedCount : 1,
    distractorHitRate: upstreamDetails.length > 0 ? distractorHits / auditedCount : 0,
    paramValidationIssues: paramIssues,
    searchCalls: 1,
    searchCallsByDetail: { toc: 0, signatures: 1, summary: 0, schema: 0 },
    emptySearchCalls: offlineSearchEmpty ? 1 : 0,
    searchHitRate: offlineSearchHit ? 1 : 0,
    searchFullRecall: offlineSearchFullRecall,
    searchQueries: [task.smodeSearchQuery],
    turnsToFirstExecute: 2,
    executeCalls: 1,
    executeErrors: execFailed ? 1 : 0,
    schemaErrors,
    upstreamRawBytes,
    llmContextReturnBytes,
    payloadCompressionRatio:
      upstreamRawBytes > 0 ? upstreamRawBytes / Math.max(1, llmContextReturnBytes) : 1,
    latencyMs: {
      total: totalMs,
      llm: 0,
      search: searchMs,
      sandbox: execWallMs,
      upstream: execPayload._meta?.upstreamLatencyMs ?? 0,
    },
    simulatedEndToEndMs: totalMs + simLlmMs,
    estimatedCostUsd: estimateCostUsd(cumulativeInputTokens, outputTokens, DEFAULT_PRICING.default),
    ...(execPayload.error ? { error: execPayload.error } : {}),
  };
}

interface LlmToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

interface LlmTurnResponse {
  text: string;
  toolCalls: LlmToolCall[];
  inputTokens: number;
  outputTokens: number;
  rawAssistantParts?: unknown;
}

interface McpToolDef {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

async function fetchWithRetry(url: string, init: RequestInit, maxRetries = 2): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(60_000),
      });
      if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
        const delayMs = 1500 * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      const isTransient =
        msg.includes("timeout") ||
        msg.includes("aborted") ||
        msg.includes("fetch failed") ||
        msg.includes("econnreset");
      if (isTransient && attempt < maxRetries) {
        const delayMs = 1500 * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function callLiveLlm(
  provider: LiveProvider,
  model: string,
  messages: Array<Record<string, unknown>>,
  tools: McpToolDef[],
  baseUrl?: string,
): Promise<LlmTurnResponse> {
  if (provider === "openai" || provider === "openai-compatible") {
    const endpoint =
      provider === "openai"
        ? "https://api.openai.com/v1/chat/completions"
        : `${(baseUrl ?? "http://localhost:11434/v1").replace(/\/+$/, "")}/chat/completions`;
    const apiKey = process.env.OPENAI_API_KEY ?? (provider === "openai-compatible" ? "ollama" : "");
    if (provider === "openai" && !apiKey) {
      throw new Error("OPENAI_API_KEY is required for live OpenAI benchmark.");
    }
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const res = await fetchWithRetry(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        temperature: 0,
        messages,
        tools: tools.map((t) => ({
          type: "function",
          function: {
            name: t.name,
            description: t.description ?? "",
            parameters: t.inputSchema,
          },
        })),
      }),
    });
    if (!res.ok) throw new Error(`${provider} API error ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as {
      choices: Array<{
        message: {
          content?: string | null;
          tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
        };
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const msg = data.choices[0]?.message ?? {};
    const toolCalls: LlmToolCall[] = (msg.tool_calls ?? []).map((tc, i) => {
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs =
          typeof tc.function.arguments === "string"
            ? JSON.parse(tc.function.arguments || "{}")
            : ((tc.function.arguments as unknown as Record<string, unknown>) ?? {});
      } catch {
        parsedArgs = {};
      }
      return { id: tc.id || `call_${i}`, name: tc.function.name, args: parsedArgs };
    });
    return {
      text: msg.content ?? "",
      toolCalls,
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
    };
  }

  if (provider === "anthropic") {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY is required for live Anthropic benchmark.");
    const systemMsg = messages.find((m) => m.role === "system")?.content;
    const chatMessages = messages.filter((m) => m.role !== "system");
    const res = await fetchWithRetry("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: 2048,
        temperature: 0,
        ...(systemMsg ? { system: String(systemMsg) } : {}),
        messages: chatMessages,
        tools: tools.map((t) => ({
          name: t.name,
          description: t.description ?? "",
          input_schema: t.inputSchema,
        })),
      }),
    });
    if (!res.ok) throw new Error(`Anthropic API error ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as {
      content: Array<
        | { type: "text"; text: string }
        | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
      >;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const text = data.content
      .filter((b): b is { type: "text"; text: string } => b.type === "text")
      .map((b) => b.text)
      .join("\n");
    const toolCalls: LlmToolCall[] = data.content
      .filter(
        (b): b is { type: "tool_use"; id: string; name: string; input: Record<string, unknown> } =>
          b.type === "tool_use",
      )
      .map((b) => ({ id: b.id, name: b.name, args: b.input ?? {} }));
    return {
      text,
      toolCalls,
      inputTokens: data.usage?.input_tokens ?? 0,
      outputTokens: data.usage?.output_tokens ?? 0,
    };
  }

  // Gemini REST API with structured systemInstruction, functionCall, and functionResponse
  const apiKey = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is required for live Gemini benchmark.");
  const systemText = messages.find((m) => m.role === "system")?.content;
  const contents = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: Array.isArray(m.parts)
        ? m.parts
        : [{ text: typeof m.content === "string" ? m.content : JSON.stringify(m.content) }],
    }));

  const res = await fetchWithRetry(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(systemText ? { systemInstruction: { parts: [{ text: String(systemText) }] } } : {}),
        contents,
        tools: [
          {
            functionDeclarations: tools.map((t) => ({
              name: t.name,
              description: t.description ?? "",
              parameters: t.inputSchema,
            })),
          },
        ],
        generationConfig: { temperature: 0 },
      }),
    },
  );
  if (!res.ok) throw new Error(`Gemini API error ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          text?: string;
          functionCall?: { name: string; args?: Record<string, unknown> };
        }>;
      };
    }>;
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  };
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const text = parts.map((p) => p.text ?? "").join("");
  const toolCalls: LlmToolCall[] = parts
    .filter((p) => p.functionCall)
    .map((p, idx) => ({
      id: `call_${idx}_${Date.now()}`,
      name: p.functionCall!.name,
      args: p.functionCall!.args ?? {},
    }));
  return {
    text,
    toolCalls,
    inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
    rawAssistantParts: parts,
  };
}

function extractFinalJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : text).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    const objMatch = candidate.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
    if (objMatch) {
      try {
        return JSON.parse(objMatch[1]);
      } catch {
        return candidate;
      }
    }
    return candidate;
  }
}

async function runLiveTask(
  mode: "native" | "smode",
  client: Client,
  exposedTools: McpToolDef[],
  upstreamSchemaMap: Map<string, { inputSchema: Record<string, unknown> }>,
  task: BenchTask,
  toolCount: number,
  provider: LiveProvider,
  model: string,
  baseUrl?: string,
): Promise<TaskModeRun> {
  const schemaJson = JSON.stringify(exposedTools);
  const schemaTokens = estimateTokens(schemaJson);
  const schemaBytes = Buffer.byteLength(schemaJson, "utf8");
  const exposedToolMap = buildToolSchemaMap(exposedTools);
  const taskRequiredTools = new Set(task.requiredTools);

  const messages: Array<Record<string, unknown>> = [
    {
      role: "system",
      content: buildLiveSystemPrompt(mode, client.getInstructions()),
    },
    { role: "user", content: task.prompt },
  ];

  let cumulativeInputTokens = 0;
  let outputTokens = 0;
  let llmTurns = 0;
  let llmToolCalls = 0;
  let upstreamMcpCalls = 0;
  let schemaErrors = 0;
  let upstreamRawBytes = 0;
  let llmContextReturnBytes = 0;
  let llmMs = 0;
  let searchMs = 0;
  let sandboxMs = 0;
  let upstreamMs = 0;
  let finalAnswer: unknown = null;

  let auditedCalls = 0;
  let validNameCalls = 0;
  let validParamCalls = 0;
  let distractorCalls = 0;
  let paramIssues = 0;
  let searchCalls = 0;
  let emptySearchCalls = 0;
  let hitSearchCalls = 0;
  const searchCallsByDetail: SearchDetailCounts = { toc: 0, signatures: 0, summary: 0, schema: 0 };
  const discoveredRequiredTools = new Set<string>();
  const searchQueries: string[] = [];
  const calledTools: string[] = [];
  let turnsToFirstExecute: number | null = null;
  let executeCalls = 0;
  let executeErrors = 0;

  const start = performance.now();

  for (let turn = 0; turn < 15; turn++) {
    llmTurns += 1;
    const llmStart = performance.now();
    const resp = await callLiveLlm(provider, model, messages, exposedTools, baseUrl);
    llmMs += performance.now() - llmStart;
    cumulativeInputTokens += resp.inputTokens;
    outputTokens += resp.outputTokens;

    if (resp.toolCalls.length === 0) {
      finalAnswer = extractFinalJson(resp.text);
      break;
    }

    if (provider === "openai" || provider === "openai-compatible") {
      messages.push({
        role: "assistant",
        content: resp.text || null,
        tool_calls: resp.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: JSON.stringify(tc.args) },
        })),
      });
    } else if (provider === "anthropic") {
      messages.push({
        role: "assistant",
        content: resp.toolCalls.map((tc) => ({
          type: "tool_use",
          id: tc.id,
          name: tc.name,
          input: tc.args,
        })),
      });
    } else {
      messages.push({
        role: "assistant",
        parts: resp.rawAssistantParts ?? resp.toolCalls.map((tc) => ({ functionCall: { name: tc.name, args: tc.args } })),
      });
    }

    const geminiResponseParts: Array<Record<string, unknown>> = [];

    for (const tc of resp.toolCalls) {
      llmToolCalls += 1;

      if (mode === "native") {
        auditedCalls += 1;
        calledTools.push(tc.name);
        const audit = validateToolCall(tc.name, tc.args, upstreamSchemaMap, taskRequiredTools);
        if (audit.toolExists) validNameCalls += 1;
        if (audit.validParams) validParamCalls += 1;
        if (audit.isDistractor) distractorCalls += 1;
        paramIssues += audit.issues.length;
        if (!audit.toolExists || !audit.validParams) schemaErrors += 1;
      } else {
        // Validate top-level smode `search` / `execute` schema
        const topAudit = validateToolCall(
          tc.name,
          tc.args,
          exposedToolMap,
          new Set(["search", "execute"]),
        );
        if (!topAudit.toolExists || !topAudit.validParams) {
          schemaErrors += 1;
          paramIssues += topAudit.issues.length;
        }
      }

      const callStart = performance.now();
      const toolRes = await client.callTool({ name: tc.name, arguments: tc.args });
      const callDur = performance.now() - callStart;

      const { parsed, isError, rawBytes } = unwrapMcpResult(toolRes);
      if (isError) schemaErrors += 1;

      if (mode === "smode") {
        if (tc.name === "search") {
          searchMs += callDur;
          llmContextReturnBytes += rawBytes;
          searchCalls += 1;
          searchCallsByDetail[extractSearchDetail(tc.args)] += 1;
          const q =
            typeof tc.args.query === "string"
              ? tc.args.query
              : Array.isArray(tc.args.queries)
                ? tc.args.queries.filter((item): item is string => typeof item === "string").join(" | ")
                : "";
          searchQueries.push(q);
          const sText = typeof parsed === "string" ? parsed : JSON.stringify(parsed);
          if (isEmptySearchResult(sText)) {
            emptySearchCalls += 1;
          }
          let matchedAny = false;
          for (const rt of task.requiredTools) {
            if (sText.includes(rt)) {
              discoveredRequiredTools.add(rt);
              matchedAny = true;
            }
          }
          if (matchedAny) {
            hitSearchCalls += 1;
          }
        } else if (tc.name === "execute") {
          if (turnsToFirstExecute === null) {
            turnsToFirstExecute = llmTurns;
          }
          executeCalls += 1;
          sandboxMs += callDur;
          const payload = (parsed ?? {}) as {
            ok?: boolean;
            _meta?: {
              upstreamLatencyMs?: number;
              toolCallsCount?: number;
              upstreamRawBytes?: number;
              outputBytes?: number;
              toolCallDetails?: Array<{
                tool: string;
                args: Record<string, unknown>;
              }>;
            };
          };
          if (isError || payload.ok === false) {
            executeErrors += 1;
          }
          const details = payload._meta?.toolCallDetails ?? [];
          for (const d of details) {
            auditedCalls += 1;
            calledTools.push(d.tool);
            const audit = validateToolCall(d.tool, d.args, upstreamSchemaMap, taskRequiredTools);
            if (audit.toolExists) validNameCalls += 1;
            if (audit.validParams) validParamCalls += 1;
            if (audit.isDistractor) distractorCalls += 1;
            paramIssues += audit.issues.length;
          }
          upstreamMcpCalls += payload._meta?.toolCallsCount ?? details.length;
          upstreamMs += payload._meta?.upstreamLatencyMs ?? 0;
          upstreamRawBytes += payload._meta?.upstreamRawBytes ?? rawBytes;
          llmContextReturnBytes += payload._meta?.outputBytes ?? rawBytes;
        }
      } else {
        upstreamMs += callDur;
        upstreamMcpCalls += 1;
        upstreamRawBytes += rawBytes;
        llmContextReturnBytes += rawBytes;
      }

      const resultText = typeof parsed === "string" ? parsed : JSON.stringify(parsed);
      if (provider === "openai" || provider === "openai-compatible") {
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: resultText,
        });
      } else if (provider === "anthropic") {
        messages.push({
          role: "user",
          content: [{ type: "tool_result", tool_use_id: tc.id, content: resultText }],
        });
      } else {
        geminiResponseParts.push({
          functionResponse: {
            name: tc.name,
            response: { result: parsed },
          },
        });
      }
    }

    if (provider === "gemini" && geminiResponseParts.length > 0) {
      messages.push({
        role: "user",
        parts: geminiResponseParts,
      });
    }
  }

  const totalMs = performance.now() - start;
  const pricing = resolvePricingForModel(provider, model);
  const denom = Math.max(1, auditedCalls);
  const searchFullRecall =
    mode === "smode"
      ? task.requiredTools.length > 0
        ? discoveredRequiredTools.size / task.requiredTools.length
        : 1
      : 1;

  return {
    taskId: task.id,
    taskName: task.name,
    mode,
    modelLabel: model,
    toolCount,
    passed: task.verify(finalAnswer, { calledTools }),
    initialSchemaTokens: schemaTokens,
    initialSchemaBytes: schemaBytes,
    cumulativeInputTokens,
    outputTokens,
    llmTurns,
    llmToolCalls,
    upstreamMcpCalls,
    toolSelectionAccuracy: auditedCalls > 0 ? Math.max(0, (validNameCalls - distractorCalls) / denom) : 1,
    validToolNameRate: auditedCalls > 0 ? validNameCalls / denom : 1,
    validInputSchemaRate: auditedCalls > 0 ? validParamCalls / denom : 1,
    distractorHitRate: auditedCalls > 0 ? distractorCalls / denom : 0,
    paramValidationIssues: paramIssues,
    searchCalls,
    ...(mode === "smode" ? { searchCallsByDetail } : {}),
    emptySearchCalls,
    searchHitRate: mode === "smode" && searchCalls > 0 ? hitSearchCalls / searchCalls : mode === "smode" ? 0 : 1,
    searchFullRecall,
    ...(mode === "smode" ? { searchQueries, turnsToFirstExecute, executeCalls, executeErrors } : {}),
    schemaErrors,
    upstreamRawBytes,
    llmContextReturnBytes,
    payloadCompressionRatio:
      upstreamRawBytes > 0 ? upstreamRawBytes / Math.max(1, llmContextReturnBytes) : 1,
    latencyMs: {
      total: totalMs,
      llm: llmMs,
      search: searchMs,
      sandbox: sandboxMs,
      upstream: upstreamMs,
    },
    simulatedEndToEndMs: totalMs,
    estimatedCostUsd: estimateCostUsd(cumulativeInputTokens, outputTokens, pricing),
  };
}

export async function runBenchmark(opts: RunBenchmarkOptions): Promise<{
  report: BenchmarkReport;
  jsonPath: string;
  mdPath: string;
}> {
  const defaultScales = opts.preset === "heavy" ? [60, 150, 250] : [15, 30, 60, 100];
  const scales = (opts.scales && opts.scales.length > 0 ? opts.scales : defaultScales).sort(
    (a, b) => a - b,
  );
  const maxScale = scales[scales.length - 1];
  const primaryToolCount = maxScale > 60 ? maxScale : scales.includes(60) ? 60 : maxScale;
  const outDir = opts.outDir ?? path.join(process.cwd(), "benchmarks", "results");
  await mkdir(outDir, { recursive: true });

  const provider: LiveProvider = opts.provider ?? "openai";
  const modelList =
    opts.models && opts.models.length > 0
      ? opts.models
      : [
          opts.model ??
            (opts.preset === "small"
              ? SMALL_MODEL_PRESETS[provider]
              : DEFAULT_MODEL_PRESETS[provider]),
        ];

  const runs: TaskModeRun[] = [];
  const scalability: ScalabilityPoint[] = [];

  for (const toolCount of scales) {
    const args = [getMockServerPath(), "--tool-count", String(toolCount)];
    const nativeClient = await connectBenchmarkClient("bench-native", args);
    let smodeConn: Awaited<ReturnType<typeof connectSmodeBenchClient>> | undefined;
    try {
      smodeConn = await connectSmodeBenchClient(
        { mock: args },
        { searchMode: opts.searchMode, tocMode: opts.tocMode },
      );
      const nativeList = await nativeClient.listTools();
      const smodeList = await smodeConn.client.listTools();
      const smodeClient = smodeConn.client;
      const nativeSchemaJson = JSON.stringify(nativeList.tools);
      const smodeSchemaJson = JSON.stringify(smodeList.tools);
      const upstreamSchemaMap = buildToolSchemaMap(nativeList.tools as McpToolDef[]);

      const scaleNativeRuns: TaskModeRun[] = [];
      const scaleSmodeRuns: TaskModeRun[] = [];

      const tasksForScale =
        toolCount === primaryToolCount
          ? BENCH_TASKS
          : opts.mode === "offline"
            ? BENCH_TASKS
            : [BENCH_TASKS[2]];

      if (opts.mode === "offline") {
        for (const task of tasksForScale) {
          const nRun = await runOfflineNativeTask(
            nativeClient,
            task,
            nativeSchemaJson,
            toolCount,
            upstreamSchemaMap,
          );
          const sRun = await runOfflineSmodeTask(
            smodeConn.client,
            task,
            smodeSchemaJson,
            toolCount,
            upstreamSchemaMap,
          );
          runs.push(nRun, sRun);
          scaleNativeRuns.push(nRun);
          scaleSmodeRuns.push(sRun);
        }
      } else {
        for (const modelName of modelList) {
          for (const task of tasksForScale) {
            const safeRunLive = async (mode: "native" | "smode"): Promise<TaskModeRun> => {
                  const client = mode === "native" ? nativeClient : smodeClient;
              const exposed = (mode === "native" ? nativeList.tools : smodeList.tools) as McpToolDef[];
              try {
                return await runLiveTask(
                  mode,
                  client,
                  exposed,
                  upstreamSchemaMap,
                  task,
                  toolCount,
                  provider,
                  modelName,
                  opts.baseUrl,
                );
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                return {
                  taskId: task.id,
                  taskName: task.name,
                  mode,
                  modelLabel: modelName,
                  toolCount,
                  passed: false,
                  initialSchemaTokens: estimateTokens(JSON.stringify(exposed)),
                  initialSchemaBytes: Buffer.byteLength(JSON.stringify(exposed), "utf8"),
                  cumulativeInputTokens: 0,
                  outputTokens: 0,
                  llmTurns: 0,
                  llmToolCalls: 0,
                  upstreamMcpCalls: 0,
                  toolSelectionAccuracy: 0,
                  validToolNameRate: 0,
                  validInputSchemaRate: 0,
                  distractorHitRate: 0,
                  paramValidationIssues: 0,
                  searchCalls: 0,
                  emptySearchCalls: 0,
                  searchHitRate: 0,
                  schemaErrors: 1,
                  upstreamRawBytes: 0,
                  llmContextReturnBytes: 0,
                  payloadCompressionRatio: 1,
                  latencyMs: { total: 0, llm: 0, search: 0, sandbox: 0, upstream: 0 },
                  simulatedEndToEndMs: 0,
                  estimatedCostUsd: 0,
                  infraError: true,
                  error: msg,
                };
              }
            };
            const nRun = await safeRunLive("native");
            process.stderr.write(
              `[live] ${modelName} native ${task.id} -> pass=${nRun.passed} (${(nRun.latencyMs.total / 1000).toFixed(1)}s)${nRun.error ? ` err=${nRun.error}` : ""}\n`,
            );
            const sRun = await safeRunLive("smode");
            process.stderr.write(
              `[live] ${modelName} smode ${task.id} -> pass=${sRun.passed} (${(sRun.latencyMs.total / 1000).toFixed(1)}s)${sRun.error ? ` err=${sRun.error}` : ""}\n`,
            );
            runs.push(nRun, sRun);
            scaleNativeRuns.push(nRun);
            scaleSmodeRuns.push(sRun);
          }
        }
      }

      const validScaleNative = scaleNativeRuns.filter((r) => !r.infraError);
      const validScaleSmode = scaleSmodeRuns.filter((r) => !r.infraError);
      const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
      const nSchemaTok = Math.round(avg(validScaleNative.map((r) => r.initialSchemaTokens)));
      const sSchemaTok = Math.round(avg(validScaleSmode.map((r) => r.initialSchemaTokens)));
      const nCumTok = Math.round(avg(validScaleNative.map((r) => r.cumulativeInputTokens)));
      const sCumTok = Math.round(avg(validScaleSmode.map((r) => r.cumulativeInputTokens)));

      scalability.push({
        toolCount,
        nativeSchemaTokens: nSchemaTok,
        smodeSchemaTokens: sSchemaTok,
        schemaReductionPct: nSchemaTok > 0 ? ((nSchemaTok - sSchemaTok) / nSchemaTok) * 100 : 0,
        nativeCumulativeTokens: nCumTok,
        smodeCumulativeTokens: sCumTok,
        cumulativeReductionPct: nCumTok > 0 ? ((nCumTok - sCumTok) / nCumTok) * 100 : 0,
        nativeLlmTurns: avg(validScaleNative.map((r) => r.llmTurns)),
        smodeLlmTurns: avg(validScaleSmode.map((r) => r.llmTurns)),
        nativeAvgTotalMs: avg(validScaleNative.map((r) => r.latencyMs.total)),
        smodeAvgTotalMs: avg(validScaleSmode.map((r) => r.latencyMs.total)),
        nativeCostUsd: avg(validScaleNative.map((r) => r.estimatedCostUsd)),
        smodeCostUsd: avg(validScaleSmode.map((r) => r.estimatedCostUsd)),
      });
    } finally {
      await Promise.all([nativeClient.close(), smodeConn?.cleanup()]);
    }
  }

  const report: BenchmarkReport = {
    generatedAt: new Date().toISOString(),
    mode: opts.mode,
    ...(opts.mode === "live" ? { provider, model: modelList[0], models: modelList } : {}),
    primaryToolCount,
    runs,
    scalability,
    modelComparison: computeModelComparison(runs, primaryToolCount),
    summary: computeSummary(runs, primaryToolCount),
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const jsonPath = path.join(outDir, `bench-${opts.mode}-${stamp}.json`);
  const mdPath = path.join(outDir, `bench-${opts.mode}-${stamp}.md`);
  await writeFile(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  await writeFile(mdPath, formatBenchmarkMarkdown(report), "utf8");

  return { report, jsonPath, mdPath };
}

export async function runRealWorldStackBenchmark(outDir = path.join(process.cwd(), "benchmarks", "results")) {
  const entries = Object.entries(REAL_WORLD_STACK);
  const upstreams = Object.fromEntries(entries.map(([name]) => [
    name, [getMockServerPath(), "--stack-server", name],
  ]));
  const measure = (result: Awaited<ReturnType<Client["listTools"]>>) => {
    const json = JSON.stringify(result);
    return { tools: result.tools.length, bytes: Buffer.byteLength(json), estimatedTokens: estimateTokens(json) };
  };

  const nativeServers = await Promise.all(entries.map(async ([name, expected]) => {
    const client = await connectBenchmarkClient(`bench-${name}`, upstreams[name]);
    try {
      const result = await client.listTools();
      if (result.tools.length !== expected.length) {
        throw new Error(`${name} returned ${result.tools.length} tools, expected ${expected.length}.`);
      }
      return { name, ...measure(result) };
    } finally {
      await client.close();
    }
  }));

  const smodeConnection = await connectSmodeBenchClient(upstreams);
  let smode: ReturnType<typeof measure>;
  try {
    const result = await smodeConnection.client.listTools();
    const summary = result.tools.find((tool) => tool.name === "search")?.description ?? "";
    if (result.tools.length !== 2 || !entries.every(([name, tools]) => summary.includes(`${name} (${tools.length} tools)`))) {
      throw new Error("smode did not return both tools and the complete five-server capability summary.");
    }
    smode = measure(result);
  } finally {
    await smodeConnection.cleanup();
  }

  const native = {
    tools: nativeServers.reduce((total, server) => total + server.tools, 0),
    bytes: nativeServers.reduce((total, server) => total + server.bytes, 0),
    estimatedTokens: nativeServers.reduce((total, server) => total + server.estimatedTokens, 0),
  };
  const byteReductionPct = 100 * (1 - smode.bytes / native.bytes);
  const report = { preset: "real-world", nativeServers, native, smode, byteReductionPct };
  const line = (name: string, totals: typeof native) =>
    `| ${name} | ${totals.tools} | ${totals.bytes} | ${totals.estimatedTokens} |`;
  const markdown = [
    "# Five-server MCP schema benchmark",
    "",
    "Each measurement uses the compact JSON body returned by a local MCP `tools/list` request. Token counts are estimates.",
    "",
    "| Server | Tools | JSON bytes | Estimated tokens |",
    "| --- | ---: | ---: | ---: |",
    ...nativeServers.map((server) => line(server.name, server)),
    line("Native total", native),
    line("smode", smode),
    "",
    `smode reduced the combined schema payload by **${byteReductionPct.toFixed(1)}%**.`,
    "",
  ].join("\n");

  await mkdir(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const jsonPath = path.join(outDir, `bench-real-world-${stamp}.json`);
  const mdPath = path.join(outDir, `bench-real-world-${stamp}.md`);
  await writeFile(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  await writeFile(mdPath, markdown, "utf8");
  return { report, markdown, jsonPath, mdPath };
}

export interface RunStackTasksBenchmarkOptions {
  mode: BenchMode;
  provider?: LiveProvider;
  model?: string;
  models?: string[];
  preset?: "small" | "default";
  searchMode?: SearchMode;
  tocMode?: TocMode;
  baseUrl?: string;
  outDir?: string;
  tasks?: StackBenchTask[];
}

function toJsToolName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, "_");
}

function searchOutputContainsTool(searchText: string, toolName: string): boolean {
  return searchText.includes(toolName) || searchText.includes(toJsToolName(toolName));
}

async function runOfflineStackNativeTask(
  nativeClients: Record<StackServer, Client>,
  task: StackBenchTask,
  schemaJson: string,
  toolCount: number,
  qualifiedSchemaMap: Map<string, { inputSchema: Record<string, unknown> }>,
): Promise<TaskModeRun> {
  const schemaTokens = estimateTokens(schemaJson);
  const schemaBytes = Buffer.byteLength(schemaJson, "utf8");
  const basePromptTokens = estimateTokens(task.prompt) + 120;

  let cumulativeInputTokens = 0;
  let outputTokens = 0;
  let llmTurns = 0;
  let llmToolCalls = 0;
  let upstreamRawBytes = 0;
  let historyTokens = 0;
  let upstreamMs = 0;
  let schemaErrors = 0;

  let validNames = 0;
  let validParams = 0;
  let distractorHits = 0;
  let paramIssues = 0;

  const taskRequiredQualified = new Set(task.requiredTools.map((rt) => `${rt.server}__${rt.tool}`));
  const calledTools: string[] = [];
  const toolResults: unknown[] = [];
  const start = performance.now();

  while (true) {
    llmTurns += 1;
    cumulativeInputTokens += schemaTokens + basePromptTokens + historyTokens;

    const step = task.nativePlan(toolResults);
    if (!step) {
      outputTokens += estimateTokens(JSON.stringify(task.expectedAnswer));
      break;
    }

    llmToolCalls += 1;
    calledTools.push(step.tool);
    const qualifiedName = `${step.server}__${step.tool}`;
    const audit = validateToolCall(qualifiedName, step.args, qualifiedSchemaMap, taskRequiredQualified);
    if (audit.toolExists) validNames += 1;
    if (audit.validParams) validParams += 1;
    if (audit.isDistractor) distractorHits += 1;
    paramIssues += audit.issues.length;

    const callJson = JSON.stringify({ tool: qualifiedName, args: step.args });
    outputTokens += estimateTokens(callJson);

    const callStart = performance.now();
    const res = await nativeClients[step.server].callTool({ name: step.tool, arguments: step.args });
    upstreamMs += performance.now() - callStart;

    const { parsed, isError, rawBytes } = unwrapMcpResult(res);
    if (isError) schemaErrors += 1;
    upstreamRawBytes += rawBytes;
    toolResults.push(parsed);
    historyTokens += estimateTokens(callJson) + estimateTokens(JSON.stringify(parsed));
  }

  const totalMs = performance.now() - start;
  const passed = task.verify(task.expectedAnswer, { calledTools });
  const simLlmMs = estimateOfflineLlmDurationMs(llmTurns, cumulativeInputTokens, outputTokens);

  return {
    taskId: task.id,
    taskName: task.name,
    mode: "native",
    modelLabel: "offline-stack",
    toolCount,
    passed,
    initialSchemaTokens: schemaTokens,
    initialSchemaBytes: schemaBytes,
    cumulativeInputTokens,
    outputTokens,
    llmTurns,
    llmToolCalls,
    upstreamMcpCalls: llmToolCalls,
    toolSelectionAccuracy:
      llmToolCalls > 0 ? Math.max(0, (validNames - distractorHits) / llmToolCalls) : 1,
    validToolNameRate: llmToolCalls > 0 ? validNames / llmToolCalls : 1,
    validInputSchemaRate: llmToolCalls > 0 ? validParams / llmToolCalls : 1,
    distractorHitRate: llmToolCalls > 0 ? distractorHits / llmToolCalls : 0,
    paramValidationIssues: paramIssues,
    searchCalls: 0,
    emptySearchCalls: 0,
    searchHitRate: 1,
    searchFullRecall: 1,
    schemaErrors,
    upstreamRawBytes,
    llmContextReturnBytes: upstreamRawBytes,
    payloadCompressionRatio: 1,
    latencyMs: {
      total: totalMs,
      llm: 0,
      search: 0,
      sandbox: 0,
      upstream: upstreamMs,
    },
    simulatedEndToEndMs: totalMs + simLlmMs,
    estimatedCostUsd: estimateCostUsd(cumulativeInputTokens, outputTokens, DEFAULT_PRICING.default),
  };
}

async function runOfflineStackSmodeTask(
  client: Client,
  task: StackBenchTask,
  schemaJson: string,
  toolCount: number,
  qualifiedSchemaMap: Map<string, { inputSchema: Record<string, unknown> }>,
): Promise<TaskModeRun> {
  const schemaTokens = estimateTokens(schemaJson);
  const schemaBytes = Buffer.byteLength(schemaJson, "utf8");
  const basePromptTokens = estimateTokens(task.prompt) + 120;

  let cumulativeInputTokens = 0;
  let outputTokens = 0;
  let historyTokens = 0;
  let schemaErrors = 0;
  let searchMs = 0;
  let llmTurns = 0;
  let llmToolCalls = 0;
  let emptySearchCalls = 0;
  let hitSearchCalls = 0;
  const searchCallsByDetail: SearchDetailCounts = { toc: 0, signatures: 0, summary: 0, schema: 0 };
  const discoveredRequiredTools = new Set<string>();
  const searchQueries: string[] = [];

  const taskRequiredQualified = new Set(task.requiredTools.map((rt) => `${rt.server}__${rt.tool}`));
  const start = performance.now();

  // Discovery turn(s): replay configured TOC / signature search calls
  for (const step of task.smodeSearchCalls) {
    llmTurns += 1;
    llmToolCalls += 1;
    cumulativeInputTokens += schemaTokens + basePromptTokens + historyTokens;

    const searchArgs: Record<string, unknown> = { detail: step.detail };
    if (step.server) searchArgs.server = step.server;
    if (step.query) searchArgs.query = step.query;
    if (step.queries) searchArgs.queries = step.queries;

    searchCallsByDetail[step.detail] += 1;
    searchQueries.push(step.query ?? step.queries?.join(" | ") ?? (step.server ? `server:${step.server}` : ""));
    outputTokens += estimateTokens(JSON.stringify(searchArgs));

    const sStart = performance.now();
    const searchRes = await client.callTool({ name: "search", arguments: searchArgs });
    searchMs += performance.now() - sStart;

    const searchUnwrapped = unwrapMcpResult(searchRes);
    const searchText =
      typeof searchUnwrapped.parsed === "string"
        ? searchUnwrapped.parsed
        : JSON.stringify(searchUnwrapped.parsed);
    if (isEmptySearchResult(searchText)) {
      emptySearchCalls += 1;
    }
    let matchedAny = false;
    for (const rt of task.requiredTools) {
      if (searchOutputContainsTool(searchText, rt.tool)) {
        discoveredRequiredTools.add(`${rt.server}__${rt.tool}`);
        matchedAny = true;
      }
    }
    if (matchedAny) hitSearchCalls += 1;
    historyTokens += estimateTokens(JSON.stringify(searchArgs)) + estimateTokens(searchText);
  }

  // Execute turn in QuickJS WASM sandbox
  llmTurns += 1;
  llmToolCalls += 1;
  const turnsToFirstExecute = llmTurns;
  cumulativeInputTokens += schemaTokens + basePromptTokens + historyTokens;
  const execArgs = { code: task.smodeCode };
  outputTokens += estimateTokens(task.smodeCode);

  const execStart = performance.now();
  const execRes = await client.callTool({ name: "execute", arguments: execArgs });
  const execWallMs = performance.now() - execStart;

  const execUnwrapped = unwrapMcpResult(execRes);
  const execPayload = (execUnwrapped.parsed ?? {}) as {
    ok?: boolean;
    result?: unknown;
    error?: string;
    _meta?: {
      durationMs?: number;
      upstreamLatencyMs?: number;
      toolCallsCount?: number;
      upstreamRawBytes?: number;
      outputBytes?: number;
      toolCallDetails?: Array<{
        server: string;
        tool: string;
        args: Record<string, unknown>;
        ok: boolean;
        durationMs: number;
      }>;
    };
  };

  const execFailed = !execPayload.ok || execUnwrapped.isError;
  if (execFailed) schemaErrors += 1;

  const upstreamDetails = execPayload._meta?.toolCallDetails ?? [];
  const calledTools: string[] = [];
  let validNames = 0;
  let validParams = 0;
  let distractorHits = 0;
  let paramIssues = 0;

  for (const call of upstreamDetails) {
    calledTools.push(call.tool);
    const qualified = `${call.server}__${call.tool}`;
    const audit = validateToolCall(qualified, call.args, qualifiedSchemaMap, taskRequiredQualified);
    if (audit.toolExists) validNames += 1;
    if (audit.validParams) validParams += 1;
    if (audit.isDistractor) distractorHits += 1;
    paramIssues += audit.issues.length;
  }

  const returnText = JSON.stringify(execPayload.result ?? null);
  const llmContextReturnBytes = Buffer.byteLength(returnText, "utf8");
  historyTokens += estimateTokens(task.smodeCode) + estimateTokens(returnText);

  // Final answer turn
  llmTurns += 1;
  cumulativeInputTokens += schemaTokens + basePromptTokens + historyTokens;
  outputTokens += estimateTokens(returnText);

  const upstreamRawBytes = execPayload._meta?.upstreamRawBytes ?? llmContextReturnBytes;
  const upstreamMcpCalls = execPayload._meta?.toolCallsCount ?? upstreamDetails.length;
  const totalMs = performance.now() - start;
  const simLlmMs = estimateOfflineLlmDurationMs(llmTurns, cumulativeInputTokens, outputTokens);
  const auditedCount = Math.max(1, upstreamDetails.length);
  const searchCalls = task.smodeSearchCalls.length;

  return {
    taskId: task.id,
    taskName: task.name,
    mode: "smode",
    modelLabel: "offline-stack",
    toolCount,
    passed: Boolean(execPayload.ok) && task.verify(execPayload.result, { calledTools }),
    initialSchemaTokens: schemaTokens,
    initialSchemaBytes: schemaBytes,
    cumulativeInputTokens,
    outputTokens,
    llmTurns,
    llmToolCalls,
    upstreamMcpCalls,
    toolSelectionAccuracy:
      upstreamDetails.length > 0 ? Math.max(0, (validNames - distractorHits) / auditedCount) : 1,
    validToolNameRate: upstreamDetails.length > 0 ? validNames / auditedCount : 1,
    validInputSchemaRate: upstreamDetails.length > 0 ? validParams / auditedCount : 1,
    distractorHitRate: upstreamDetails.length > 0 ? distractorHits / auditedCount : 0,
    paramValidationIssues: paramIssues,
    searchCalls,
    searchCallsByDetail,
    emptySearchCalls,
    searchHitRate: searchCalls > 0 ? hitSearchCalls / searchCalls : 0,
    searchFullRecall:
      task.requiredTools.length > 0 ? discoveredRequiredTools.size / task.requiredTools.length : 1,
    searchQueries,
    turnsToFirstExecute,
    executeCalls: 1,
    executeErrors: execFailed ? 1 : 0,
    schemaErrors,
    upstreamRawBytes,
    llmContextReturnBytes,
    payloadCompressionRatio:
      upstreamRawBytes > 0 ? upstreamRawBytes / Math.max(1, llmContextReturnBytes) : 1,
    latencyMs: {
      total: totalMs,
      llm: 0,
      search: searchMs,
      sandbox: execWallMs,
      upstream: execPayload._meta?.upstreamLatencyMs ?? 0,
    },
    simulatedEndToEndMs: totalMs + simLlmMs,
    estimatedCostUsd: estimateCostUsd(cumulativeInputTokens, outputTokens, DEFAULT_PRICING.default),
    ...(execPayload.error ? { error: execPayload.error } : {}),
  };
}

export async function runRealWorldStackTasksBenchmark(opts: RunStackTasksBenchmarkOptions): Promise<{
  report: BenchmarkReport;
  markdown: string;
  jsonPath: string;
  mdPath: string;
}> {
  const outDir = opts.outDir ?? path.join(process.cwd(), "benchmarks", "results");
  await mkdir(outDir, { recursive: true });

  const tasks = opts.tasks ?? STACK_BENCH_TASKS;
  const stackEntries = Object.entries(REAL_WORLD_STACK) as Array<
    [StackServer, (typeof REAL_WORLD_STACK)[StackServer]]
  >;
  const upstreams = Object.fromEntries(
    stackEntries.map(([name]) => [name, [getMockServerPath(), "--stack-server", name]]),
  );

  const provider: LiveProvider = opts.provider ?? "openai";
  const modelList =
    opts.models && opts.models.length > 0
      ? opts.models
      : [
          opts.model ??
            (opts.preset === "small"
              ? SMALL_MODEL_PRESETS[provider]
              : DEFAULT_MODEL_PRESETS[provider]),
        ];

  // Connect all 5 native servers + 1 smode gateway wrapping all 5
  const nativeClients = {} as Record<StackServer, Client>;
  const nativeToolsQualified: McpToolDef[] = [];
  const qualifiedSchemaMap = new Map<string, { inputSchema: Record<string, unknown> }>();

  let smodeConn: Awaited<ReturnType<typeof connectSmodeBenchClient>> | undefined;
  const runs: TaskModeRun[] = [];

  try {
    for (const [serverName] of stackEntries) {
      const client = await connectBenchmarkClient(`bench-${serverName}`, upstreams[serverName]);
      nativeClients[serverName] = client;
      const list = await client.listTools();
      for (const tool of list.tools) {
        const qualifiedName = `${serverName}__${tool.name}`;
        const def: McpToolDef = {
          name: qualifiedName,
          description: `[${serverName}] ${tool.description ?? ""}`.trim(),
          inputSchema: (tool.inputSchema ?? {}) as Record<string, unknown>,
        };
        nativeToolsQualified.push(def);
        qualifiedSchemaMap.set(qualifiedName, { inputSchema: def.inputSchema });
      }
    }

    smodeConn = await connectSmodeBenchClient(upstreams, {
      searchMode: opts.searchMode,
      tocMode: opts.tocMode,
    });
    const smodeList = await smodeConn.client.listTools();
    const totalToolCount = nativeToolsQualified.length;
    const nativeSchemaJson = JSON.stringify(nativeToolsQualified);
    const smodeSchemaJson = JSON.stringify(smodeList.tools);

    if (opts.mode === "offline") {
      for (const task of tasks) {
        const nRun = await runOfflineStackNativeTask(
          nativeClients,
          task,
          nativeSchemaJson,
          totalToolCount,
          qualifiedSchemaMap,
        );
        const sRun = await runOfflineStackSmodeTask(
          smodeConn.client,
          task,
          smodeSchemaJson,
          totalToolCount,
          qualifiedSchemaMap,
        );
        runs.push(nRun, sRun);
      }
    } else {
      // Multi-server native dispatcher implementing the Client surface used by runLiveTask
      const multiNativeClient = {
        getInstructions: () => undefined,
        callTool: async (params: { name: string; arguments?: Record<string, unknown> }) => {
          const sep = params.name.indexOf("__");
          if (sep === -1) {
            return { isError: true, content: [{ type: "text", text: `Unknown tool: ${params.name}` }] };
          }
          const serverName = params.name.slice(0, sep) as StackServer;
          const toolName = params.name.slice(sep + 2);
          const client = nativeClients[serverName];
          if (!client) {
            return { isError: true, content: [{ type: "text", text: `Unknown server: ${serverName}` }] };
          }
          return client.callTool({ name: toolName, arguments: params.arguments ?? {} });
        },
      } as unknown as Client;

      // Also index bare tool names for smode execute audit
      const bareSchemaMap = new Map<string, { inputSchema: Record<string, unknown> }>();
      for (const [key, val] of qualifiedSchemaMap) {
        bareSchemaMap.set(key.slice(key.indexOf("__") + 2), val);
      }

      for (const modelName of modelList) {
        for (const task of tasks) {
          const nativeBenchTask: BenchTask = {
            id: task.id,
            name: task.name,
            prompt: task.prompt,
            requiredTools: task.requiredTools.map((rt) => `${rt.server}__${rt.tool}`),
            expectedAnswer: task.expectedAnswer,
            nativePlan: () => null,
            smodeSearchQuery: "",
            smodeCode: "",
            verify: (ans, trace) =>
              task.verify(
                ans,
                trace
                  ? {
                      calledTools: trace.calledTools.map((t) =>
                        t.includes("__") ? t.slice(t.indexOf("__") + 2) : t,
                      ),
                    }
                  : undefined,
              ),
          };
          const smodeBenchTask: BenchTask = {
            ...nativeBenchTask,
            requiredTools: task.requiredTools.map((rt) => rt.tool),
            verify: task.verify,
          };

          const nRun = await runLiveTask(
            "native",
            multiNativeClient,
            nativeToolsQualified,
            qualifiedSchemaMap,
            nativeBenchTask,
            totalToolCount,
            provider,
            modelName,
            opts.baseUrl,
          );
          const sRun = await runLiveTask(
            "smode",
            smodeConn.client,
            smodeList.tools as McpToolDef[],
            bareSchemaMap,
            smodeBenchTask,
            totalToolCount,
            provider,
            modelName,
            opts.baseUrl,
          );
          runs.push(nRun, sRun);
        }
      }
    }

    const report: BenchmarkReport = {
      generatedAt: new Date().toISOString(),
      mode: opts.mode,
      ...(opts.mode === "live" ? { provider, model: modelList[0], models: modelList } : {}),
      primaryToolCount: totalToolCount,
      runs,
      scalability: [],
      modelComparison: computeModelComparison(runs, totalToolCount),
      summary: computeSummary(runs, totalToolCount),
    };

    const markdown = formatBenchmarkMarkdown(report);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const suffix = `${opts.mode}${opts.tocMode ? `-${opts.tocMode}` : ""}${opts.searchMode ? `-${opts.searchMode}` : ""}`;
    const jsonPath = path.join(outDir, `bench-stack-tasks-${suffix}-${stamp}.json`);
    const mdPath = path.join(outDir, `bench-stack-tasks-${suffix}-${stamp}.md`);
    await writeFile(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
    await writeFile(mdPath, markdown, "utf8");
    return { report, markdown, jsonPath, mdPath };
  } finally {
    await Promise.all([
      ...Object.values(nativeClients).map((c) => c.close().catch(() => {})),
      smodeConn?.cleanup(),
    ]);
  }
}
