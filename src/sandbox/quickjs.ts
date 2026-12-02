import { createRequire } from "node:module";
import * as nodeModule from "node:module";
import releaseSync from "@jitl/quickjs-wasmfile-release-sync";
import {
  newQuickJSWASMModuleFromVariant,
  shouldInterruptAfterDeadline,
  type QuickJSDeferredPromise,
  type QuickJSHandle,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core";
import type { UpstreamManager, ToolCallOutput } from "../upstream/manager.js";

let cachedQuickJS: Promise<QuickJSWASMModule> | undefined;
const require = createRequire(import.meta.url);

export const MAX_CODE_BYTES = 256 * 1024;
export const MAX_TOOL_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_TOOL_ARGUMENT_BYTES = 64 * 1024;
const DEFAULT_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_LOG_BYTES = 16 * 1024;

export interface SandboxExecuteOptions {
  timeoutMs?: number;
  memoryLimitBytes?: number;
  maxStackSizeBytes?: number;
  maxToolCalls?: number;
  maxOutputBytes?: number;
  maxLogBytes?: number;
  signal?: AbortSignal;
}

export interface ToolCallDetail {
  server: string;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  durationMs: number;
}

export interface SandboxExecutionMetrics {
  durationMs: number;
  toolCallsCount: number;
  upstreamLatencyMs: number;
  upstreamRawBytes: number;
  outputBytes: number;
  toolsCalled: string[];
  toolCallDetails: ToolCallDetail[];
}

export interface SandboxExecuteResult {
  ok: boolean;
  result?: unknown;
  logs: string[];
  error?: string;
  truncated?: boolean;
  metrics: SandboxExecutionMetrics;
}

export type SandboxUpstream = Pick<UpstreamManager, "getConnectedBindings"> & {
  callTool(
    server: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal,
  ): Promise<Pick<ToolCallOutput, "parsed" | "rawBytes" | "responseShape">>;
};

export function executionTimeoutMs(timeoutMs?: number): number {
  return typeof timeoutMs === "number" && Number.isFinite(timeoutMs)
    ? Math.max(100, Math.min(Math.trunc(timeoutMs), 120_000))
    : 30_000;
}

export function sandboxError(error: string, durationMs: number): SandboxExecuteResult {
  return {
    ok: false,
    error,
    logs: [],
    metrics: {
      durationMs, toolCallsCount: 0, upstreamLatencyMs: 0, upstreamRawBytes: 0,
      outputBytes: 0, toolsCalled: [], toolCallDetails: [],
    },
  };
}

function stripTsIfNeeded(code: string): string {
  try {
    if (typeof nodeModule.stripTypeScriptTypes === "function") {
      return nodeModule.stripTypeScriptTypes(code, { mode: "strip" });
    }
    // The Node 22.0 API predates the built-in stripper.
    const amaro = require("amaro") as {
      transformSync(source: string, options: { mode: "strip-only" }): { code: string };
    };
    return amaro.transformSync(code, { mode: "strip-only" }).code;
  } catch {
    return code;
  }
}

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value ?? null));

function truncateJsonString(text: string, maxBytes: number, suffix: string): string {
  if (jsonBytes(text) <= maxBytes) return text;
  if (jsonBytes(suffix) > maxBytes) suffix = "";
  let low = 0;
  let high = Math.min(text.length, maxBytes);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (jsonBytes(text.slice(0, mid) + suffix) <= maxBytes) low = mid;
    else high = mid - 1;
  }
  const prefix = text.slice(0, low).replace(/[\uD800-\uDBFF]$/, "");
  return prefix + suffix;
}

export async function executeInSandbox(
  code: string,
  upstream: SandboxUpstream,
  options: SandboxExecuteOptions = {},
): Promise<SandboxExecuteResult> {
  const start = performance.now();
  if (Buffer.byteLength(code) > MAX_CODE_BYTES) {
    return sandboxError(`Code exceeds the ${MAX_CODE_BYTES}-byte limit.`, performance.now() - start);
  }

  const timeoutMs = executionTimeoutMs(options.timeoutMs);
  const deadline = Date.now() + timeoutMs;
  const deadlineSignal = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([deadlineSignal, options.signal]) : deadlineSignal;
  const maxOutputBytes = Math.max(4, options.maxOutputBytes ?? DEFAULT_OUTPUT_BYTES);
  const maxLogBytes = Math.max(2, options.maxLogBytes ?? DEFAULT_LOG_BYTES);
  const maxToolCalls = options.maxToolCalls ?? 50;
  const interruptAtDeadline = shouldInterruptAfterDeadline(deadline);
  const timeoutError = () => options.signal?.aborted
    ? "Execution cancelled."
    : `Execution timed out after ${timeoutMs}ms`;

  const metrics = sandboxError("", 0).metrics;
  const logs: string[] = [];
  const done = (result: Omit<SandboxExecuteResult, "logs" | "metrics">): SandboxExecuteResult => {
    metrics.durationMs = performance.now() - start;
    return { ...result, logs, metrics };
  };
  const fail = (error: string) => {
    const bounded = truncateJsonString(error, maxOutputBytes, "… [error truncated]");
    return done({ ok: false, error: bounded, ...(bounded !== error ? { truncated: true } : {}) });
  };

  const [bindings, qjs] = await Promise.all([
    upstream.getConnectedBindings(),
    // The variant ships CJS declarations for its ESM default export.
    cachedQuickJS ??= newQuickJSWASMModuleFromVariant(
      releaseSync as unknown as Parameters<typeof newQuickJSWASMModuleFromVariant>[0],
    ),
  ]);
  if (signal.aborted || Date.now() >= deadline) return fail(timeoutError());

  const runtime = qjs.newRuntime();
  runtime.setMemoryLimit(options.memoryLimitBytes ?? 32 * 1024 * 1024);
  runtime.setMaxStackSize(options.maxStackSizeBytes ?? 1024 * 1024);
  runtime.setInterruptHandler((rt) => signal.aborted || interruptAtDeadline(rt));

  try {
    const vm = runtime.newContext();
    const pendingPromises = new Set<QuickJSDeferredPromise>();
    const calls = new Set<Promise<void>>();
    const abort = new AbortController();
    const callSignal = AbortSignal.any([signal, abort.signal]);
    let wakeOnAbort: () => void;
    const interrupted = new Promise<void>((resolve) => { wakeOnAbort = resolve; });
    signal.addEventListener("abort", wakeOnAbort!, { once: true });

    let logBytes = 2; // The brackets around the serialized logs array.
    let toolArgumentBytes = 0;
    let lastCallHint = "";

    try {
      // Capture the original JSON functions before user code can change the globals.
      using json = vm.getProp(vm.global, "JSON");
      using stringify = vm.getProp(json, "stringify");
      using parse = vm.getProp(json, "parse");
      const serialize = (handle: QuickJSHandle): string | undefined => {
        using value = vm.unwrapResult(vm.callFunction(stringify, json, handle));
        return vm.typeof(value) === "undefined" ? undefined : vm.getString(value);
      };

      const appendLog = (prefix: string, handles: QuickJSHandle[]) => {
        if (logBytes >= maxLogBytes) return;
        let line = prefix;
        for (const handle of handles) {
          let text: string;
          try {
            text = vm.typeof(handle) === "string" ? vm.getString(handle) : serialize(handle) ?? "undefined";
          } catch {
            text = "[unserializable value]";
          }
          line += (line ? " " : "") + text;
          if (jsonBytes(line) + logBytes > maxLogBytes) break;
        }
        const remaining = maxLogBytes - logBytes - Number(logs.length > 0);
        if (remaining < 2) return;
        const bounded = truncateJsonString(line, remaining, "… [log truncated]");
        logs.push(bounded);
        logBytes += jsonBytes(bounded) + Number(logs.length > 1);
        if (bounded !== line) logBytes = maxLogBytes;
      };

      const invokeUpstream = (server: string, tool: string, argsHandle?: QuickJSHandle): QuickJSHandle => {
        if (metrics.toolCallsCount >= maxToolCalls) {
          throw new Error(`Tool call budget exceeded (max ${maxToolCalls} upstream calls per execution).`);
        }
        const argsJson = argsHandle ? serialize(argsHandle) ?? "{}" : "{}";
        const argumentBytes = Buffer.byteLength(argsJson) + jsonBytes(server) + jsonBytes(tool);
        if (toolArgumentBytes + argumentBytes > MAX_TOOL_ARGUMENT_BYTES) {
          throw new Error(`Tool call inputs exceed the ${MAX_TOOL_ARGUMENT_BYTES}-byte execution budget.`);
        }
        const parsed: unknown = JSON.parse(argsJson);
        const args = parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? parsed as Record<string, unknown>
          : {};
        toolArgumentBytes += argumentBytes;
        metrics.toolCallsCount++;
        metrics.toolsCalled.push(`${server}.${tool}`);

        const deferred = vm.newPromise();
        pendingPromises.add(deferred);
        const callStart = performance.now();
        const call = Promise.resolve().then(async () => {
          let ok = false;
          try {
            if (callSignal.aborted) return;
            const response = await upstream.callTool(server, tool, args, callSignal);
            if (callSignal.aborted) return;
            metrics.upstreamRawBytes += response.rawBytes;
            lastCallHint = ` [Hint: last call ${server}.${tool} returned shape: ${response.responseShape}]`;
            const payload = JSON.stringify(response.parsed);
            if (payload === undefined) {
              deferred.resolve(vm.undefined);
            } else {
              if (Buffer.byteLength(payload) > MAX_TOOL_RESPONSE_BYTES) {
                throw new Error(`Upstream response exceeds ${MAX_TOOL_RESPONSE_BYTES} bytes.`);
              }
              using text = vm.newString(payload);
              using value = vm.unwrapResult(vm.callFunction(parse, json, text));
              deferred.resolve(value);
            }
            ok = true;
          } catch (error) {
            if (callSignal.aborted) return;
            const message = error instanceof Error ? error.message : String(error);
            using value = vm.newError(truncateJsonString(message, maxOutputBytes, "…"));
            deferred.reject(value);
          } finally {
            if (!callSignal.aborted) {
              const durationMs = performance.now() - callStart;
              metrics.upstreamLatencyMs += durationMs;
              metrics.toolCallDetails.push({ server, tool, args, ok, durationMs: Math.round(durationMs * 100) / 100 });
              pendingPromises.delete(deferred);
              deferred.dispose();
            }
          }
        });
        calls.add(call);
        void call.then(() => calls.delete(call), () => calls.delete(call));
        return deferred.handle;
      };

      using consoleObject = vm.newObject(vm.null);
      using log = vm.newFunction("log", (...args) => appendLog("", args));
      using warn = vm.newFunction("warn", (...args) => appendLog("WARN:", args));
      using error = vm.newFunction("error", (...args) => appendLog("ERROR:", args));
      vm.setProp(consoleObject, "log", log);
      vm.setProp(consoleObject, "info", log);
      vm.setProp(consoleObject, "warn", warn);
      vm.setProp(consoleObject, "error", error);
      vm.setProp(vm.global, "console", consoleObject);

      using mcp = vm.newObject(vm.null);
      using genericCall = vm.newFunction("call", (server, tool, args) => {
        if (!server || !tool || vm.typeof(server) !== "string" || vm.typeof(tool) !== "string") {
          throw new Error("mcp.call requires string server and tool names.");
        }
        return invokeUpstream(vm.getString(server), vm.getString(tool), args);
      });
      vm.setProp(mcp, "call", genericCall);
      for (const { jsServer, rawServer, jsTools } of bindings) {
        using server = vm.newObject(vm.null);
        for (const jsTool of jsTools) {
          using tool = vm.newFunction(jsTool, (args) => invokeUpstream(rawServer, jsTool, args));
          vm.setProp(server, jsTool, tool);
        }
        vm.setProp(mcp, jsServer, server);
      }
      vm.setProp(vm.global, "mcp", mcp);

      const wrappedCode = stripTsIfNeeded(`(async () => {\n${code}\n})()`);
      using resultPromise = vm.unwrapResult(vm.evalCode(wrappedCode, "sandbox.js"));
      while (!signal.aborted && Date.now() < deadline) {
        const jobs = runtime.executePendingJobs();
        if (jobs.error) jobs.error.context.unwrapResult(jobs);
        const state = vm.getPromiseState(resultPromise);
        if (state.type === "fulfilled") {
          using value = state.notAPromise ? state.value.dup() : state.value;
          const serialized = serialize(value);
          if (signal.aborted || Date.now() >= deadline) return fail(timeoutError());
          if (serialized === undefined) {
            metrics.outputBytes = 4;
            return done({ ok: true });
          }
          const bytes = Buffer.byteLength(serialized);
          if (bytes <= maxOutputBytes) {
            metrics.outputBytes = bytes;
            return done({ ok: true, result: JSON.parse(serialized) });
          }
          const result = truncateJsonString(serialized, maxOutputBytes, "\n… [output truncated]");
          metrics.outputBytes = jsonBytes(result);
          return done({ ok: true, result, truncated: true });
        }
        if (state.type === "rejected") vm.unwrapResult(state);
        await Promise.race([interrupted, ...calls]);
      }
      return fail(timeoutError());
    } catch (error) {
      if (signal.aborted || Date.now() >= deadline) return fail(timeoutError());
      const message = error instanceof Error ? error.message : String(error);
      return fail(message + lastCallHint);
    } finally {
      abort.abort();
      signal.removeEventListener("abort", wakeOnAbort!);
      for (const pending of pendingPromises) pending.dispose();
      vm.dispose();
    }
  } finally {
    runtime.dispose();
  }
}
