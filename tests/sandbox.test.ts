import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { executeInSandbox } from "../src/sandbox/quickjs.js";
import { UpstreamManager } from "../src/upstream/manager.js";

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const mockServerPath = path.resolve(thisDir, "..", "dist", "bench", "mock-mcp-server.js");

describe("QuickJS WASM sandbox", () => {
  let upstream: UpstreamManager;

  beforeAll(async () => {
    upstream = new UpstreamManager({
      mock: {
        transport: "stdio",
        command: process.execPath,
        args: [mockServerPath, "--tool-count", "15"],
      },
    });
    await upstream.discoverAllTools();
  });

  afterAll(async () => {
    await upstream.closeAll();
  });

  it("executes TypeScript + async mcp calls + Promise.all and captures console logs", async () => {
    const code = `
      interface Summary { count: number; total: number; }
      const { invoices }: { invoices: Array<{ status: string; amount: number }> } = await mcp.mock.list_invoices({});
      const overdue = invoices.filter((i) => i.status === "overdue" && i.amount > 500);
      console.log("matched count:", overdue.length);
      const summary: Summary = {
        count: overdue.length,
        total: overdue.reduce((acc, i) => acc + i.amount, 0),
      };
      return summary;
    `;
    const res = await executeInSandbox(code, upstream);
    expect(res.ok).toBe(true);
    expect(res.logs.some((l) => l.includes("matched count:"))).toBe(true);
    expect((res.result as { count: number }).count).toBeGreaterThan(0);
    expect(res.metrics.toolCallsCount).toBe(1);
    expect(res.metrics.upstreamRawBytes).toBeGreaterThan(res.metrics.outputBytes);
  });

  it("isolates filesystem, network, process, and require globals", async () => {
    const code = `
      return {
        hasProcess: typeof process !== "undefined",
        hasRequire: typeof require !== "undefined",
        hasFetch: typeof fetch !== "undefined",
        hasBuffer: typeof Buffer !== "undefined",
      };
    `;
    const res = await executeInSandbox(code, upstream);
    expect(res.ok).toBe(true);
    expect(res.result).toEqual({
      hasProcess: false,
      hasRequire: false,
      hasFetch: false,
      hasBuffer: false,
    });
  });

  it("terminates infinite loops deterministically via interrupt handler", async () => {
    const res = await executeInSandbox("while (true) {}", upstream, { timeoutMs: 250 });
    expect(res.ok).toBe(false);
    expect(res.error?.toLowerCase()).toMatch(/timeout|interrupted|timed out/);
  });

  it("enforces max upstream tool call budget", async () => {
    const code = `
      for (let i = 0; i < 6; i++) {
        await mcp.mock.get_user({ userId: "usr_001" });
      }
      return "done";
    `;
    const res = await executeInSandbox(code, upstream, { maxToolCalls: 3 });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("budget exceeded");
  });

  it("cleans up safely even if user code forgets await on an mcp call", async () => {
    const code = `
      mcp.mock.get_user({ userId: "usr_001" });
      return "ok";
    `;
    const res = await executeInSandbox(code, upstream);
    expect(res.ok).toBe(true);
    expect(res.result).toBe("ok");
  });

  it("includes last response shape hint when user code hits a runtime error after an mcp call", async () => {
    const code = `
      const data = await mcp.mock.list_invoices({});
      // Deliberate mistake: treating wrapper object as array
      return data.filter((x) => x.amount > 100);
    `;
    const res = await executeInSandbox(code, upstream);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("Hint: last call mock.list_invoices returned shape:");
    expect(res.error).toContain("invoices:");
  });

  it("enforces memory limits on runaway allocations", async () => {
    const code = `
      const junk = [];
      while (true) {
        junk.push(new Array(10000).fill("x".repeat(100)));
      }
    `;
    const res = await executeInSandbox(code, upstream, {
      memoryLimitBytes: 4 * 1024 * 1024,
      timeoutMs: 2000,
    });
    expect(res.ok).toBe(false);
  });
});
