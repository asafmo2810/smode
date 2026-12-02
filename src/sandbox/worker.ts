import { parentPort, workerData } from "node:worker_threads";
import { executeInSandbox, type SandboxUpstream } from "./quickjs.js";
import type { WorkerInput, WorkerReply, WorkerToolResult } from "./worker-executor.js";

const port = parentPort!;
const { code, bindings, timeoutMs } = workerData as WorkerInput;
const awaiting = new Map<number, (reply: WorkerToolResult) => void>();
let callId = 0;

port.on("message", (reply: WorkerToolResult) => {
  awaiting.get(reply.id)?.(reply);
  awaiting.delete(reply.id);
});

const result = await executeInSandbox(code, {
  getConnectedBindings: async () => bindings,
  callTool: async (server, tool, args): ReturnType<SandboxUpstream["callTool"]> => {
    const id = ++callId;
    const reply = await new Promise<WorkerToolResult>((resolve) => {
      awaiting.set(id, resolve);
      port.postMessage({ type: "call", id, server, tool, args } satisfies WorkerReply);
    });
    if ("error" in reply) throw new Error(reply.error);
    return reply.result;
  },
}, { timeoutMs });

port.postMessage({ type: "result", result } satisfies WorkerReply);
port.close();
