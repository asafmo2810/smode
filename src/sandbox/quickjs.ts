import { stripTypeScriptTypes } from "node:module";
import {
  getQuickJS,
  QuickJSContext,
  QuickJSDeferredPromise,
  QuickJSHandle,
  QuickJSWASMModule,
} from "quickjs-emscripten";
import { UpstreamManager } from "../upstream/manager.js";

let cachedQuickJS: Promise<QuickJSWASMModule> | null = null;

function loadQuickJS(): Promise<QuickJSWASMModule> {
  if (!cachedQuickJS) {
    cachedQuickJS = getQuickJS();
  }
  return cachedQuickJS;
}

export interface SandboxExecuteOptions {
  timeoutMs?: number;
  memoryLimitBytes?: number;
  maxStackSizeBytes?: number;
  maxToolCalls?: number;
  maxOutputBytes?: number;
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

function stripTsIfNeeded(code: string): string {
  try {
    return stripTypeScriptTypes(code, { mode: "strip" });
  } catch {
    return code;
  }
}

function marshalJsonIntoVm(vm: QuickJSContext, value: unknown): QuickJSHandle {
  if (value === undefined) {
    return vm.undefined;
  }
  const jsonStr = JSON.stringify(value);
  if (jsonStr === undefined) {
    return vm.undefined;
  }
  const jsonGlobal = vm.getProp(vm.global, "JSON");
  const parseFn = vm.getProp(jsonGlobal, "parse");
  const strHandle = vm.newString(jsonStr);
  const callRes = vm.callFunction(parseFn, jsonGlobal, strHandle);
  strHandle.dispose();
  parseFn.dispose();
  jsonGlobal.dispose();
  return vm.unwrapResult(callRes);
}

function formatLogArg(val: unknown): string {
  if (typeof val === "string") return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export async function executeInSandbox(
  code: string,
  upstream: UpstreamManager,
  options: SandboxExecuteOptions = {},
): Promise<SandboxExecuteResult> {
  const startTime = performance.now();
  const timeoutMs = Math.max(100, Math.min(options.timeoutMs ?? 30_000, 120_000));
  const memoryLimitBytes = options.memoryLimitBytes ?? 32 * 1024 * 1024;
  const maxStackSizeBytes = options.maxStackSizeBytes ?? 1024 * 1024;
  const maxToolCalls = options.maxToolCalls ?? 50;
  const maxOutputBytes = options.maxOutputBytes ?? 64 * 1024;

  const logs: string[] = [];
  let totalLogBytes = 0;
  let toolCallsCount = 0;
  let upstreamLatencyMs = 0;
  let upstreamRawBytes = 0;
  const toolsCalled: string[] = [];
  const toolCallDetails: ToolCallDetail[] = [];
  const lastToolResponseShape = { tool: "", shape: "" };

  const buildMetrics = (outputBytes: number): SandboxExecutionMetrics => ({
    durationMs: performance.now() - startTime,
    toolCallsCount,
    upstreamLatencyMs,
    upstreamRawBytes,
    outputBytes,
    toolsCalled,
    toolCallDetails,
  });

  // Ensure server/tool bindings are discovered before building the `mcp` global object.
  const bindings = await upstream.getConnectedBindings();

  const qjs = await loadQuickJS();
  const runtime = qjs.newRuntime();
  runtime.setMemoryLimit(memoryLimitBytes);
  runtime.setMaxStackSize(maxStackSizeBytes);

  const deadline = Date.now() + timeoutMs;
  let timedOut = false;
  let disposed = false;
  let finished = false;

  runtime.setInterruptHandler(() => {
    if (finished || disposed) return false;
    if (Date.now() > deadline) {
      timedOut = true;
      return true;
    }
    return false;
  });

  const vm = runtime.newContext();
  const pendingPromises = new Set<QuickJSDeferredPromise>();

  const appendLog = (prefix: string, argHandles: QuickJSHandle[]) => {
    if (totalLogBytes >= maxOutputBytes) return;
    const parts = argHandles.map((h) => formatLogArg(vm.dump(h)));
    const line = prefix ? `${prefix}: ${parts.join(" ")}` : parts.join(" ");
    const lineBytes = Buffer.byteLength(line, "utf8");
    if (totalLogBytes + lineBytes > maxOutputBytes) {
      const remaining = Math.max(0, maxOutputBytes - totalLogBytes);
      logs.push(line.slice(0, remaining) + "... [log truncated]");
      totalLogBytes = maxOutputBytes;
      return;
    }
    logs.push(line);
    totalLogBytes += lineBytes;
  };

  const invokeUpstream = (
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
  ): QuickJSHandle => {
    const promise = vm.newPromise();
    pendingPromises.add(promise);
    promise.settled.then(() => {
      pendingPromises.delete(promise);
    });

    if (toolCallsCount >= maxToolCalls) {
      const errH = vm.newError(
        `Tool call budget exceeded (max ${maxToolCalls} upstream calls per execution).`,
      );
      promise.reject(errH);
      errH.dispose();
      promise.settled.then(() => {
        if (!disposed) runtime.executePendingJobs();
      });
      return promise.handle;
    }

    toolCallsCount += 1;
    toolsCalled.push(`${serverName}.${toolName}`);
    const callStart = performance.now();

    upstream
      .callTool(serverName, toolName, args)
      .then((res) => {
        const dur = performance.now() - callStart;
        upstreamLatencyMs += dur;
        upstreamRawBytes += res.rawBytes;
        lastToolResponseShape.tool = `${serverName}.${toolName}`;
        lastToolResponseShape.shape = res.responseShape;
        toolCallDetails.push({
          server: serverName,
          tool: toolName,
          args,
          ok: true,
          durationMs: Math.round(dur * 100) / 100,
        });
        if (disposed || timedOut) return;
        try {
          const valH = marshalJsonIntoVm(vm, res.parsed);
          promise.resolve(valH);
          valH.dispose();
        } catch (marshalErr) {
          const msg = marshalErr instanceof Error ? marshalErr.message : String(marshalErr);
          const errH = vm.newError(`Failed to marshal tool result: ${msg}`);
          promise.reject(errH);
          errH.dispose();
        }
        promise.settled.then(() => {
          if (!disposed && !timedOut) {
            runtime.executePendingJobs();
          }
        });
      })
      .catch((err) => {
        const dur = performance.now() - callStart;
        upstreamLatencyMs += dur;
        toolCallDetails.push({
          server: serverName,
          tool: toolName,
          args,
          ok: false,
          durationMs: Math.round(dur * 100) / 100,
        });
        if (disposed || timedOut) return;
        const msg = err instanceof Error ? err.message : String(err);
        const errH = vm.newError(msg);
        promise.reject(errH);
        errH.dispose();
        promise.settled.then(() => {
          if (!disposed && !timedOut) {
            runtime.executePendingJobs();
          }
        });
      });

    return promise.handle;
  };

  try {
    // 1. Setup captured `console`
    const consoleObj = vm.newObject();
    const logFn = vm.newFunction("log", (...args) => appendLog("", args));
    const warnFn = vm.newFunction("warn", (...args) => appendLog("WARN", args));
    const errorFn = vm.newFunction("error", (...args) => appendLog("ERROR", args));
    vm.setProp(consoleObj, "log", logFn);
    vm.setProp(consoleObj, "info", logFn);
    vm.setProp(consoleObj, "warn", warnFn);
    vm.setProp(consoleObj, "error", errorFn);
    vm.setProp(vm.global, "console", consoleObj);
    logFn.dispose();
    warnFn.dispose();
    errorFn.dispose();
    consoleObj.dispose();

    // 2. Setup `mcp` global namespace: `mcp.<server>.<tool>(args)` and `mcp.call(server, tool, args)`
    const mcpObj = vm.newObject();

    const genericCallFn = vm.newFunction("call", (srvH, toolH, argsH) => {
      const serverName = String(vm.dump(srvH));
      const toolName = String(vm.dump(toolH));
      const rawArgs = argsH ? vm.dump(argsH) : {};
      const argsObj =
        rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {};
      return invokeUpstream(serverName, toolName, argsObj);
    });
    vm.setProp(mcpObj, "call", genericCallFn);
    genericCallFn.dispose();

    for (const binding of bindings) {
      const srvObj = vm.newObject();
      for (const jsTool of binding.jsTools) {
        const toolFn = vm.newFunction(jsTool, (argsH) => {
          const rawArgs = argsH ? vm.dump(argsH) : {};
          const argsObj =
            rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
              ? (rawArgs as Record<string, unknown>)
              : {};
          return invokeUpstream(binding.rawServer, jsTool, argsObj);
        });
        vm.setProp(srvObj, jsTool, toolFn);
        toolFn.dispose();
      }
      vm.setProp(mcpObj, binding.jsServer, srvObj);
      srvObj.dispose();
    }

    vm.setProp(vm.global, "mcp", mcpObj);
    mcpObj.dispose();

    // 3. Wrap in async IIFE first (so top-level `return` is valid TS) then strip TypeScript annotations
    const wrappedRaw = `(async () => {\n${code}\n})()`;
    const wrappedCode = stripTsIfNeeded(wrappedRaw);

    const evalRes = vm.evalCode(wrappedCode, "sandbox.js");
    if (evalRes.error) {
      const errVal = vm.dump(evalRes.error);
      evalRes.error.dispose();
      const errMsg =
        errVal && typeof errVal === "object" && "message" in errVal
          ? String((errVal as { message: unknown }).message)
          : String(errVal);
      return {
        ok: false,
        logs,
        error: timedOut ? `Execution timed out after ${timeoutMs}ms` : errMsg,
        metrics: buildMetrics(0),
      };
    }

    const promiseHandle = evalRes.value;
    const resolvedPromise = vm.resolvePromise(promiseHandle);
    runtime.executePendingJobs();

    let timeoutTimer: NodeJS.Timeout | undefined;
    const timeoutRace = new Promise<"__SMODE_TIMEOUT__">((resolve) => {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        resolve("__SMODE_TIMEOUT__");
      }, timeoutMs + 50);
    });

    const settledOrTimeout = await Promise.race([
      resolvedPromise,
      timeoutRace,
    ]);
    finished = true;
    if (timeoutTimer) clearTimeout(timeoutTimer);
    promiseHandle.dispose();

    if (settledOrTimeout === "__SMODE_TIMEOUT__") {
      return {
        ok: false,
        logs,
        error: `Execution timed out after ${timeoutMs}ms`,
        metrics: buildMetrics(0),
      };
    }

    if (settledOrTimeout.error) {
      const errVal = vm.dump(settledOrTimeout.error);
      settledOrTimeout.error.dispose();
      const baseMsg =
        errVal && typeof errVal === "object" && "message" in errVal
          ? String((errVal as { message: unknown }).message)
          : String(errVal);
      const shapeHint =
        !timedOut && lastToolResponseShape.tool
          ? ` [Hint: last call ${lastToolResponseShape.tool} returned shape: ${lastToolResponseShape.shape}]`
          : "";
      return {
        ok: false,
        logs,
        error: timedOut ? `Execution timed out after ${timeoutMs}ms` : `${baseMsg}${shapeHint}`,
        metrics: buildMetrics(0),
      };
    }

    const rawResult = vm.dump(settledOrTimeout.value);
    settledOrTimeout.value.dispose();

    if (timedOut) {
      return {
        ok: false,
        logs,
        error: `Execution timed out after ${timeoutMs}ms`,
        metrics: buildMetrics(0),
      };
    }

    let result = rawResult;
    let truncated = false;
    const serialized = JSON.stringify(rawResult ?? null) ?? "null";
    let outputBytes = Buffer.byteLength(serialized, "utf8");

    if (outputBytes > maxOutputBytes) {
      truncated = true;
      result =
        serialized.slice(0, maxOutputBytes) +
        `\n... [output truncated from ${outputBytes} bytes to ${maxOutputBytes} bytes]`;
      outputBytes = maxOutputBytes;
    }

    return {
      ok: true,
      result,
      logs,
      ...(truncated ? { truncated: true } : {}),
      metrics: buildMetrics(outputBytes),
    };
  } finally {
    disposed = true;
    for (const p of pendingPromises) {
      if (p.alive) p.dispose();
    }
    pendingPromises.clear();
    vm.dispose();
    runtime.dispose();
  }
}
