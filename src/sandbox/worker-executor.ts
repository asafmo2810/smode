import { Worker } from "node:worker_threads";
import {
  executionTimeoutMs,
  MAX_CODE_BYTES,
  MAX_TOOL_RESPONSE_BYTES,
  sandboxError,
  type SandboxExecuteResult,
  type SandboxUpstream,
} from "./quickjs.js";

export interface WorkerInput {
  code: string;
  timeoutMs: number;
  bindings: Awaited<ReturnType<SandboxUpstream["getConnectedBindings"]>>;
}

export type WorkerReply =
  | { type: "call"; id: number; server: string; tool: string; args: Record<string, unknown> }
  | { type: "result"; result: SandboxExecuteResult };

export type WorkerToolResult = { id: number } & (
  | { result: Awaited<ReturnType<SandboxUpstream["callTool"]>> }
  | { error: string }
);

export async function executeInWorker(
  code: string,
  upstream: SandboxUpstream,
  requestedTimeoutMs: number | undefined,
  requestSignal: AbortSignal,
): Promise<SandboxExecuteResult> {
  const start = performance.now();
  const fail = (message: string) => sandboxError(message, performance.now() - start);
  if (Buffer.byteLength(code) > MAX_CODE_BYTES) return fail(`Code exceeds the ${MAX_CODE_BYTES}-byte limit.`);

  const timeoutMs = executionTimeoutMs(requestedTimeoutMs);
  const execution = new AbortController();
  const signal = AbortSignal.any([requestSignal, execution.signal]);
  const timeout = setTimeout(() => execution.abort(), timeoutMs);
  let worker: Worker | undefined;
  let onAbort: (() => void) | undefined;
  const stopped = new Promise<SandboxExecuteResult>((resolve) => {
    onAbort = () => resolve(fail(requestSignal.aborted
      ? "Execution cancelled."
      : `Execution timed out after ${timeoutMs}ms`));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });

  try {
    return await Promise.race([stopped, (async () => {
      const bindings = await upstream.getConnectedBindings();
      if (signal.aborted) return stopped;

      const instance = new Worker(new URL("./worker.js", import.meta.url), {
        env: {},
        workerData: { code, timeoutMs, bindings } satisfies WorkerInput,
        resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
      });
      worker = instance;

      return new Promise<SandboxExecuteResult>((resolve) => {
        instance.once("error", (error) => resolve(fail(`Sandbox worker failed: ${error.message}`)));
        instance.once("exit", (code) => resolve(fail(`Sandbox worker exited before returning a result (code ${code}).`)));
        instance.on("message", async (message: WorkerReply) => {
          if (signal.aborted) return;
          if (message.type === "result") {
            message.result.metrics.durationMs = performance.now() - start;
            resolve(message.result);
            return;
          }

          const { id, server, tool, args } = message;
          let reply: WorkerToolResult;
          try {
            const { parsed, rawBytes, responseShape, isError } = await upstream.callTool(server, tool, args, signal);
            if (rawBytes > MAX_TOOL_RESPONSE_BYTES) {
              throw new Error(`Upstream response exceeds ${MAX_TOOL_RESPONSE_BYTES} bytes.`);
            }
            reply = { id, result: { parsed, rawBytes, responseShape, isError } };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            reply = { id, error: message.slice(0, 4096) };
          }
          if (!signal.aborted) instance.postMessage(reply);
        });
      });
    })()]);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timeout);
    if (onAbort) signal.removeEventListener("abort", onAbort);
    execution.abort();
    if (worker) await worker.terminate();
  }
}
