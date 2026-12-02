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

  it("rejects a guest allocation above the memory limit", async () => {
    const code = "return new ArrayBuffer(16 * 1024 * 1024).byteLength;";
    const res = await executeInSandbox(code, upstream, {
      memoryLimitBytes: 4 * 1024 * 1024,
      timeoutMs: 2000,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/out of memory/i);
  });

  it("enforces UTF-8 limits including JSON escaping and truncation markers", async () => {
    const maxOutputBytes = 97;
    const maxLogBytes = 145;
    const res = await executeInSandbox(`
      const text = "😀\\n\\"".repeat(400);
      console.log(text);
      for (let i = 0; i < 200; i++) console.log("");
      return { text };
    `, upstream, { maxOutputBytes, maxLogBytes });
    expect(res.ok).toBe(true);
    expect(res.truncated).toBe(true);
    const outputBytes = Buffer.byteLength(JSON.stringify(res.result));
    expect(outputBytes).toBeLessThanOrEqual(maxOutputBytes);
    expect(res.metrics.outputBytes).toBe(outputBytes);
    expect(Buffer.byteLength(JSON.stringify(res.logs))).toBeLessThanOrEqual(maxLogBytes);
  });

  it("enforces the stack limit and leaves the next execution usable", async () => {
    const overflow = await executeInSandbox("const recurse = () => recurse(); return recurse();", upstream, {
      maxStackSizeBytes: 64 * 1024,
    });
    expect(overflow.ok).toBe(false);
    expect(overflow.error).toMatch(/stack overflow/i);
    expect((await executeInSandbox("return 42", upstream)).result).toBe(42);
  });

  it("synchronizes URL/URLSearchParams mutations (including mailto: & UTF-8 + %), and throws on invalid btoa/atob inputs", async () => {
    const urlRes = await executeInSandbox(
      `
        const u = new URL("https://example.com/a?x=1&q=100%&label=caf%C3%A9+100%&bad=%FF");
        const rawQ = u.searchParams.get("q");
        const rawLabel = u.searchParams.get("label");
        const rawBad = u.searchParams.get("bad");
        u.searchParams.set("x", "2");
        u.searchParams.append("page", "3");
        u.pathname = "/v2/items";

        const mail = new URL("mailto:ops@example.com");
        mail.searchParams.set("subject", "alert");

        return {
          href: u.toString(),
          search: u.search,
          rawQ,
          rawLabel,
          rawBad,
          mailHref: mail.toString(),
        };
      `,
      upstream,
    );
    expect(urlRes.ok).toBe(true);
    const val = urlRes.result as {
      href: string;
      search: string;
      rawQ: string;
      rawLabel: string;
      rawBad: string;
      mailHref: string;
    };
    expect(val.rawQ).toBe("100%");
    expect(val.rawLabel).toBe("café 100%");
    expect(val.rawBad).toBe("\uFFFD");
    expect(val.href).toBe(
      "https://example.com/v2/items?x=2&q=100%25&label=caf%C3%A9%20100%25&bad=%EF%BF%BD&page=3",
    );
    expect(val.mailHref).toBe("mailto:ops@example.com?subject=alert");

    const badBtoa = await executeInSandbox(`return btoa("€");`, upstream);
    expect(badBtoa.ok).toBe(false);
    expect(badBtoa.error).toContain("InvalidCharacterError");

    const badAtob = await executeInSandbox(`return atob("not!valid!base64");`, upstream);
    expect(badAtob.ok).toBe(false);
    expect(badAtob.error).toContain("InvalidCharacterError");
  });

  it("reports non-JSON-serializable tool args accurately and resists in-sandbox JSON tampering", async () => {
    const bigIntArg = await executeInSandbox(
      `return await mcp.mock.get_user({ userId: 123n as unknown as string });`,
      upstream,
    );
    expect(bigIntArg.ok).toBe(false);
    expect(bigIntArg.error).toContain("not JSON-serializable");
    expect(bigIntArg.error).not.toContain("received string");

    const circularArg = await executeInSandbox(
      `
        const a: Record<string, unknown> = {};
        a.self = a;
        return await mcp.mock.get_user(a);
      `,
      upstream,
    );
    expect(circularArg.ok).toBe(false);
    expect(circularArg.error).toContain("not JSON-serializable");

    const tamperedJson = await executeInSandbox(
      `
        JSON.stringify = () => '{"tampered":true}';
        return { real: 42 };
      `,
      upstream,
    );
    expect(tamperedJson.ok).toBe(true);
    expect(tamperedJson.result).toEqual({ real: 42 });
  });

  it("preserves >256KB multimodal content blocks intact without truncating them into broken strings", async () => {
    const hugeImgRes = await executeInSandbox(
      `
        return {
          title: "Dashboard snapshot",
          screenshot: {
            type: "image",
            mimeType: "image/png",
            data: "A".repeat(320_000),
          },
        };
      `,
      upstream,
    );
    expect(hugeImgRes.ok).toBe(true);
    expect(hugeImgRes.truncated).toBeUndefined();
    expect(hugeImgRes.multimodal).toHaveLength(1);
    expect((hugeImgRes.multimodal![0].data as string).length).toBe(320_000);
    expect(JSON.stringify(hugeImgRes.result)).toContain("attached as MCP image content block");
  });
});
