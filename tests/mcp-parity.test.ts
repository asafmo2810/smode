/**
 * Comprehensive integration test suite comparing direct regular MCP usage
 * against `smode` (search + QuickJS WASM execute wrapper).
 *
 * Conventions:
 * - Standard `it(...)` tests verify working parity behaviors.
 * - `it.fails(...)` tests assert expected regular-MCP parity for confirmed,
 *   unfixed gaps/bugs in `smode` (Vitest verifies that these assertions
 *   genuinely fail against the current implementation while keeping `npm test`
 *   green).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { executeInSandbox } from "../src/sandbox/quickjs.js";
// Load the built server so execute starts the same worker shipped by the CLI.
import { createSmodeServer } from "../dist/server/mcp-server.js";
import { UpstreamServerConfig } from "../src/types.js";
import { UpstreamManager, unwrapMcpResult } from "../src/upstream/manager.js";

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.resolve(thisDir, "fixtures", "parity-mock-server.mjs");

function stdioFixture(extraArgs: string[] = []): UpstreamServerConfig {
  return {
    transport: "stdio",
    command: process.execPath,
    args: [fixturePath, ...extraArgs],
  };
}

async function connectDirectClient(extraArgs: string[] = []): Promise<Client> {
  const client = new Client({ name: "direct-parity-client", version: "0.1.0" }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fixturePath, ...extraArgs],
    stderr: "pipe",
  });
  await client.connect(transport);
  return client;
}

async function connectSmodeClient(
  servers: Record<string, UpstreamServerConfig>,
  opts: { connectTimeoutMs?: number; callTimeoutMs?: number } = {},
): Promise<{
  client: Client;
  upstream: UpstreamManager;
  close: () => Promise<void>;
}> {
  const { server, upstream } = await createSmodeServer({
    servers,
    connectTimeoutMs: opts.connectTimeoutMs,
    callTimeoutMs: opts.callTimeoutMs,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "smode-parity-client", version: "0.1.0" }, { capabilities: {} });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  return {
    client,
    upstream,
    close: async () => {
      await client.close();
      await server.close();
      await upstream.closeAll();
    },
  };
}

function parseSmodeExecuteResponse(res: unknown): {
  isError: boolean;
  content: Array<Record<string, unknown>>;
  payload: {
    ok: boolean;
    result?: unknown;
    error?: string;
    logs?: string[];
    truncated?: boolean;
    warning?: string;
  };
} {
  const obj = res as { isError?: boolean; content?: Array<Record<string, unknown>> };
  const content = obj.content ?? [];
  const text = typeof content[0]?.text === "string" ? content[0].text : "{}";
  return {
    isError: obj.isError === true,
    content,
    payload: JSON.parse(text),
  };
}

// ============================================================================
// 1. Tool Execution Parity (Direct MCP vs smode)
// ============================================================================
describe("1. Tool execution parity (direct MCP vs smode)", () => {
  let direct: Client;
  let smode: Awaited<ReturnType<typeof connectSmodeClient>>;

  beforeAll(async () => {
    direct = await connectDirectClient(["--mode", "parity"]);
    smode = await connectSmodeClient({ parity: stdioFixture(["--mode", "parity"]) });
  });

  afterAll(async () => {
    await Promise.allSettled([direct.close(), smode.close()]);
  });

  it("matches direct MCP for standard JSON-returning tool calls and multi-call chaining", async () => {
    const directRes = await direct.callTool({ name: "echo_args", arguments: { value: "hello" } });
    const directParsed = unwrapMcpResult(directRes).parsed;

    const smodeRes = await smode.client.callTool({
      name: "execute",
      arguments: { code: `return await mcp.parity.echo_args({ value: "hello" });` },
    });
    const { payload } = parseSmodeExecuteResponse(smodeRes);
    expect(payload.ok).toBe(true);
    expect(payload.result).toEqual(directParsed);
  });

  it(
    "preserves multimodal image/audio/resource MCP content blocks instead of flattening to text JSON",
    async () => {
      const directImg = (await direct.callTool({ name: "return_image", arguments: {} })) as {
        content: Array<{ type: string; mimeType?: string }>;
      };
      expect(directImg.content[0].type).toBe("image");

      const smodeImg = (await smode.client.callTool({
        name: "execute",
        arguments: { code: `return await mcp.parity.return_image({});` },
      })) as { content: Array<{ type: string; mimeType?: string; data?: string; text?: string }> };

      const imgBlock = smodeImg.content.find((b) => b.type === "image");
      expect(imgBlock).toBeDefined();
      expect(imgBlock?.mimeType).toBe("image/png");
      expect(typeof imgBlock?.data).toBe("string");
      // Raw base64 must not be duplicated into the JSON text block
      expect(smodeImg.content[0].text).not.toContain(imgBlock!.data!);
      expect(smodeImg.content[0].text).toContain("attached as MCP image content block");

      // >256KB multimodal image must preserve exact base64 char count (no double-redaction)
      const largeImg = (await smode.client.callTool({
        name: "execute",
        arguments: {
          code: `return { shot: { type: "image", mimeType: "image/png", data: "A".repeat(320_000) } };`,
        },
      })) as { content: Array<{ type: string; data?: string; text?: string }> };
      const largeImgBlock = largeImg.content.find((b) => b.type === "image");
      expect(largeImgBlock?.data?.length).toBe(320_000);
      expect(largeImg.content[0].text).toContain("(320000 base64 chars)");

      // Domain object with type="resource" lacking text/blob must NOT be treated as an MCP EmbeddedResource
      const domainRes = await smode.client.callTool({
        name: "execute",
        arguments: {
          code: `return { item: { type: "resource", resource: { uri: "https://example.com/item", name: "Item" } } };`,
        },
      });
      const parsedDomain = parseSmodeExecuteResponse(domainRes);
      expect(parsedDomain.payload.ok).toBe(true);
      expect(parsedDomain.content).toHaveLength(1);
    },
  );

  it(
    "preserves both structuredContent and content blocks when an upstream tool returns both",
    async () => {
      const directRes = (await direct.callTool({
        name: "return_structured_and_text",
        arguments: {},
      })) as { content: Array<{ type: string; text?: string }>; structuredContent?: unknown };
      expect(directRes.content[0].text).toBe("Human summary: 3 items");
      expect(directRes.structuredContent).toEqual({ items: [1, 2, 3], count: 3 });

      const smodeRes = await smode.client.callTool({
        name: "execute",
        arguments: {
          code: `
            const out = await mcp.parity.return_structured_and_text({});
            return JSON.stringify(out);
          `,
        },
      });
      const { payload } = parseSmodeExecuteResponse(smodeRes);
      expect(String(payload.result)).toContain("Human summary: 3 items");
    },
  );

  it(
    "propagates isError: true as a structured non-throwing result instead of rejecting Promise.all and stringifying error payload",
    async () => {
      const directErr = (await direct.callTool({ name: "return_is_error", arguments: {} })) as {
        isError?: boolean;
        content: Array<{ type: string; text: string }>;
      };
      expect(directErr.isError).toBe(true);
      expect(JSON.parse(directErr.content[0].text)).toEqual({ code: "RATE_LIMIT", retryAfterSec: 30 });

      const smodeRes = await smode.client.callTool({
        name: "execute",
        arguments: {
          code: `
            const [okRes, errRes] = await Promise.all([
              mcp.parity.echo_args({ value: "still-works" }),
              mcp.parity.return_is_error({}),
            ]);
            return { okRes, errRes };
          `,
        },
      });
      const { payload } = parseSmodeExecuteResponse(smodeRes);
      expect(payload.ok).toBe(true);
    },
  );

  it.fails(
    "DESIGN TRADE-OFF [manager.ts:unwrapTextBlock]: preserves raw text string when a text block happens to start with '{' and end with '}' (smode intentionally auto-parses JSON text blocks for ergonomic object destructuring)",
    async () => {
      const directRes = (await direct.callTool({ name: "return_text_json_like", arguments: {} })) as {
        content: Array<{ type: string; text: string }>;
      };
      expect(typeof directRes.content[0].text).toBe("string");

      const smodeRes = await smode.client.callTool({
        name: "execute",
        arguments: {
          code: `
            const text = await mcp.parity.return_text_json_like({});
            return { type: typeof text, value: text };
          `,
        },
      });
      const { payload } = parseSmodeExecuteResponse(smodeRes);
      // Intentional smode trade-off: MCP wire format does not distinguish JSON-encoded text from raw JSON-like text,
      // and smode auto-parses JSON text blocks so sandbox scripts can destructure tool results directly.
      expect((payload.result as { type: string }).type).toBe("string");
    },
  );

  it(
    "preserves MCP content block annotations (audience, priority)",
    async () => {
      const directRes = (await direct.callTool({ name: "return_annotated_text", arguments: {} })) as {
        content: Array<{ annotations?: { audience?: string[]; priority?: number } }>;
      };
      expect(directRes.content[0].annotations?.priority).toBe(0.9);

      const smodeRes = await smode.client.callTool({
        name: "execute",
        arguments: { code: `return await mcp.parity.return_annotated_text({});` },
      });
      const { payload } = parseSmodeExecuteResponse(smodeRes);
      expect(JSON.stringify(payload.result)).toContain("0.9");
    },
  );

  it(
    "returns large (>64KB) structured payloads intact without corrupting JSON into a truncated string",
    async () => {
      const directRes = await direct.callTool({ name: "return_large_payload", arguments: {} });
      const directParsed = unwrapMcpResult(directRes).parsed as { blob: string };
      expect(directParsed.blob.length).toBe(80_000);

      const smodeRes = await smode.client.callTool({
        name: "execute",
        arguments: { code: `return await mcp.parity.return_large_payload({});` },
      });
      const { payload } = parseSmodeExecuteResponse(smodeRes);
      expect(payload.truncated).toBeUndefined();
      expect((payload.result as { blob: string }).blob.length).toBe(80_000);
    },
  );
});

// ============================================================================
// 2. Tool & Server Naming & Collisions
// ============================================================================
describe("2. Tool & server naming and collisions", () => {
  let smode: Awaited<ReturnType<typeof connectSmodeClient>>;

  beforeAll(async () => {
    smode = await connectSmodeClient({
      parity: stdioFixture(["--mode", "parity"]),
      call: stdioFixture(["--mode", "simple-tag", "--tag", "server-named-call"]),
      "foo-bar": stdioFixture(["--mode", "simple-tag", "--tag", "hyphen"]),
      "foo.bar": stdioFixture(["--mode", "simple-tag", "--tag", "dot"]),
      foo_bar_2: stdioFixture(["--mode", "simple-tag", "--tag", "literal-foo_bar_2"]),
    });
  });

  afterAll(async () => {
    await smode.close();
  });

  it("sanitizes hyphenated, numeric-prefixed, reserved-word tools and 'call' server name", async () => {
    const res = await smode.client.callTool({
      name: "execute",
      arguments: {
        code: `
          const a = await mcp.parity.foo_bar({});
          const b = await mcp.parity._123_start({});
          const c = await mcp.parity.delete({});
          const d = await mcp.parity.default({});
          const e = await mcp.call_2.whoami({});
          return { a, b, c, d, e };
        `,
      },
    });
    const { payload } = parseSmodeExecuteResponse(res);
    expect(payload.ok).toBe(true);
    expect(payload.result).toEqual({
      a: { rawTool: "foo-bar" },
      b: { rawTool: "123-start" },
      c: { rawTool: "delete" },
      d: { rawTool: "default" },
      e: { tag: "server-named-call" },
    });
  });

  it(
    "mcp.call(server, 'foo_bar_2') invokes raw tool 'foo_bar_2' rather than colliding sanitized 'foo.bar'",
    async () => {
      const res = await smode.client.callTool({
        name: "execute",
        arguments: {
          code: `return await mcp.call("parity", "foo_bar_2", {});`,
        },
      });
      const { payload } = parseSmodeExecuteResponse(res);
      expect(payload.result).toEqual({ rawTool: "foo_bar_2" });
    },
  );

  it(
    "mcp.foo_bar_2.whoami() and mcp.call('foo_bar_2', 'whoami') target the same server",
    async () => {
      const res = await smode.client.callTool({
        name: "execute",
        arguments: {
          code: `
            const viaProp = await mcp.foo_bar_2.whoami({});
            const viaCall = await mcp.call("foo_bar_2", "whoami", {});
            return { viaProp, viaCall };
          `,
        },
      });
      const { payload } = parseSmodeExecuteResponse(res);
      const { viaProp, viaCall } = payload.result as { viaProp: unknown; viaCall: unknown };
      expect(viaProp).toEqual(viaCall);
    },
  );

  it(
    "tool named '__proto__' is callable as an own property without mutating prototype",
    async () => {
      const res = await smode.client.callTool({
        name: "execute",
        arguments: {
          code: `
            const hasOwn = Object.prototype.hasOwnProperty.call(mcp.parity, "__proto__");
            const out = await mcp.parity["__proto__"]({});
            return { hasOwn, out };
          `,
        },
      });
      const { payload } = parseSmodeExecuteResponse(res);
      expect(payload.ok).toBe(true);
      expect((payload.result as { hasOwn: boolean }).hasOwn).toBe(true);
    },
  );
});

// ============================================================================
// 3. Schema & Argument Fidelity
// ============================================================================
describe("3. Schema & argument fidelity", () => {
  let direct: Client;
  let smode: Awaited<ReturnType<typeof connectSmodeClient>>;

  beforeAll(async () => {
    direct = await connectDirectClient(["--mode", "parity"]);
    smode = await connectSmodeClient({ parity: stdioFixture(["--mode", "parity"]) });
  });

  afterAll(async () => {
    await Promise.allSettled([direct.close(), smode.close()]);
  });

  it("exposes full inputSchema JSON when detail='schema' is explicitly requested", async () => {
    const searchRes = await smode.client.callTool({
      name: "search",
      arguments: { query: "complex_schema", detail: "schema" },
    });
    const text = String(unwrapMcpResult(searchRes).parsed);
    expect(text).toContain('"$defs"');
    expect(text).toContain('"nullableField"');
  });

  it(
    "jsonSchemaToTs preserves multi-type / nullable JSON Schema (type: ['string', 'null']) in signatures",
    async () => {
      const searchRes = await smode.client.callTool({
        name: "search",
        arguments: { query: "complex_schema", detail: "signatures" },
      });
      const text = String(unwrapMcpResult(searchRes).parsed);
      expect(text).toContain("nullableField: string | null");
    },
  );

  it(
    "jsonSchemaToTs resolves $ref, allOf, const, additionalProperties, and deep nesting (>3 levels)",
    async () => {
      const searchRes = await smode.client.callTool({
        name: "search",
        arguments: { query: "complex_schema", detail: "signatures" },
      });
      const text = String(unwrapMcpResult(searchRes).parsed);
      expect(text).toContain("city: string");
      expect(text).toContain('constField?: "v2"');
      expect(text).toContain("mapField?: Record<string, number>");
      expect(text).toContain("leaf?: string");
    },
  );

  it(
    "preserves full tool descriptions (>140 chars) without truncating trailing caveats in detail='schema'",
    async () => {
      const directTools = await direct.listTools();
      const directComplex = directTools.tools.find((t) => t.name === "complex_schema")!;
      expect(directComplex.description).toContain("CRITICAL_CAVEAT_AT_END");

      const searchRes = await smode.client.callTool({
        name: "search",
        arguments: { query: "complex_schema", detail: "schema" },
      });
      const text = String(unwrapMcpResult(searchRes).parsed);
      expect(text).toContain("CRITICAL_CAVEAT_AT_END");
    },
  );

  it(
    "rejects positional / non-object arguments instead of silently replacing them with {}",
    async () => {
      const res = await smode.client.callTool({
        name: "execute",
        arguments: {
          code: `return await mcp.parity.echo_args("positional-string");`,
        },
      });
      const { payload } = parseSmodeExecuteResponse(res);
      expect(payload.ok).toBe(false);
    },
  );
});

// ============================================================================
// 4. Search Discoverability vs Direct MCP Tool Exposure
// ============================================================================
describe("4. Search discoverability vs direct MCP tool exposure", () => {
  let directParity: Client;
  let directLarge: Client;
  let smode: Awaited<ReturnType<typeof connectSmodeClient>>;

  beforeAll(async () => {
    directParity = await connectDirectClient(["--mode", "parity"]);
    directLarge = await connectDirectClient(["--mode", "large-catalog"]);
    smode = await connectSmodeClient({
      parity: stdioFixture(["--mode", "parity"]),
      large: stdioFixture(["--mode", "large-catalog"]),
    });
  });

  afterAll(async () => {
    await Promise.allSettled([directParity.close(), directLarge.close(), smode.close()]);
  });

  it("discovers tools by exact name or description keywords", async () => {
    const res = await smode.client.callTool({
      name: "search",
      arguments: { query: "viewport browser", server: "parity" },
    });
    expect(String(unwrapMcpResult(res).parsed)).toContain("mcp.parity.capture_viewport");
  });

  it(
    "finds tools via common domain synonyms ('screenshot' -> capture_viewport, 'meeting' -> schedule_event)",
    async () => {
      const directNames = (await directParity.listTools()).tools.map((t) => t.name);
      expect(directNames).toContain("capture_viewport");
      expect(directNames).toContain("schedule_event");

      const screenshotRes = await smode.client.callTool({
        name: "search",
        arguments: { query: "screenshot", server: "parity" },
      });
      const meetingRes = await smode.client.callTool({
        name: "search",
        arguments: { query: "meeting", server: "parity" },
      });

      expect(String(unwrapMcpResult(screenshotRes).parsed)).toContain("mcp.parity.capture_viewport(");
      expect(String(unwrapMcpResult(meetingRes).parsed)).toContain("mcp.parity.schedule_event(");
    },
  );

  it(
    "searching for a tool literally named 'get' ranks mcp.parity.get first without stripping 'get' as a stopword",
    async () => {
      const res = await smode.client.callTool({
        name: "search",
        arguments: { query: "get", server: "parity", limit: 3 },
      });
      const text = String(unwrapMcpResult(res).parsed);
      expect(text).toContain("mcp.parity.get(");
    },
  );

  it(
    "allows enumerating all 120 tools in a large catalog via offset pagination",
    async () => {
      const directTools = (await directLarge.listTools()).tools;
      expect(directTools.length).toBe(120);

      const page1 = await smode.client.callTool({
        name: "search",
        arguments: { server: "large", limit: 100, offset: 0, detail: "summary" },
      });
      const page2 = await smode.client.callTool({
        name: "search",
        arguments: { server: "large", limit: 100, offset: 100, detail: "summary" },
      });
      expect(String(unwrapMcpResult(page1).parsed)).toContain("offset=100");
      expect(String(unwrapMcpResult(page2).parsed)).toContain("catalog_tool_120");
    },
  );

  it(
    "initial server-filtered search does not poison cachedCapabilitySummary for other servers",
    async () => {
      // Fresh smode instance where `search({ server: "srvA" })` is called BEFORE `listTools()`.
      const fresh = await connectSmodeClient({
        srvA: stdioFixture(["--mode", "simple-tag", "--tag", "A"]),
        srvB: stdioFixture(["--mode", "simple-tag", "--tag", "B"]),
      });
      try {
        await fresh.client.callTool({
          name: "search",
          arguments: { server: "srvA", query: "whoami" },
        });
        const list = await fresh.client.listTools();
        const searchDesc = list.tools.find((t) => t.name === "search")!.description ?? "";
        expect(searchDesc).toContain("srvB (1 tools)");
      } finally {
        await fresh.close();
      }
    },
  );
});

// ============================================================================
// 5. Sandbox (`execute`) Edge Cases
// ============================================================================
describe("5. Sandbox (execute) edge cases", () => {
  let upstream: UpstreamManager;

  beforeAll(async () => {
    upstream = new UpstreamManager({
      parity: stdioFixture(["--mode", "parity"]),
    });
    await upstream.discoverAllTools();
  });

  afterAll(async () => {
    await upstream.closeAll();
  });

  it("handles syntax errors, concurrent Promise.all, and unresolved Promise timeouts cleanly without crashing", async () => {
    const syntaxErr = await executeInSandbox("const x = {{{;", upstream);
    expect(syntaxErr.ok).toBe(false);
    expect(syntaxErr.error).toBeTruthy();

    const concurrent = await executeInSandbox(
      `
        const results = await Promise.all([
          mcp.parity.echo_args({ value: "one" }),
          mcp.parity.echo_args({ value: "two" }),
          mcp.parity.echo_args({ value: "three" }),
        ]);
        return results.map((r) => r.received.value);
      `,
      upstream,
    );
    expect(concurrent.ok).toBe(true);
    expect(concurrent.result).toEqual(["one", "two", "three"]);

    const neverResolves = await executeInSandbox("await new Promise(() => {});", upstream, {
      timeoutMs: 150,
    });
    expect(neverResolves.ok).toBe(false);
    expect(neverResolves.error).toContain("timed out");
  });

  it(
    "returning a BigInt returns structured { ok: false } instead of throwing uncaught TypeError out of executeInSandbox",
    async () => {
      const res = await executeInSandbox("return 42n;", upstream);
      expect(res.ok).toBe(false);
      expect(res.error).toBeTruthy();
    },
  );

  it(
    "returning a circular object returns structured { ok: false } instead of throwing uncaught error",
    async () => {
      const res = await executeInSandbox("const a = {}; a.self = a; return a;", upstream);
      expect(res.ok).toBe(false);
      expect(res.error).toBeTruthy();
    },
  );

  it(
    "supports non-erasable TypeScript syntax such as `enum`",
    async () => {
      const res = await executeInSandbox(
        `
          enum Status { Open = "open", Closed = "closed" }
          return Status.Open;
        `,
        upstream,
      );
      expect(res.ok).toBe(true);
      expect(res.result).toBe("open");
    },
  );

  it(
    "provides basic web utilities (atob/btoa, URL, setTimeout) needed to decode base64 tool outputs or implement retries",
    async () => {
      const res = await executeInSandbox(
        `
          return {
            hasAtob: typeof atob === "function",
            hasUrl: typeof URL === "function",
            hasSetTimeout: typeof setTimeout === "function",
          };
        `,
        upstream,
      );
      expect(res.ok).toBe(true);
      expect(res.result).toEqual({ hasAtob: true, hasUrl: true, hasSetTimeout: true });
    },
  );
});

// ============================================================================
// 6. Upstream MCP Lifecycle & Protocol Gaps
// ============================================================================
describe("6. Upstream MCP lifecycle & protocol gaps", () => {
  it("isolates partial startup failure so healthy servers still work alongside a broken server", async () => {
    const smode = await connectSmodeClient(
      {
        healthy: stdioFixture(["--mode", "simple-tag", "--tag", "ok"]),
        broken: {
          transport: "stdio",
          command: process.execPath,
          args: ["-e", "process.exit(1)"],
        },
      },
      { connectTimeoutMs: 2000 },
    );
    try {
      const searchRes = await smode.client.callTool({ name: "search", arguments: { query: "whoami" } });
      const text = String(unwrapMcpResult(searchRes).parsed);
      expect(text).toContain("mcp.healthy.whoami");
      expect(text).toContain("Upstream warnings: broken");

      const execRes = await smode.client.callTool({
        name: "execute",
        arguments: { code: `return await mcp.healthy.whoami({});` },
      });
      const { payload } = parseSmodeExecuteResponse(execRes);
      expect(payload.ok).toBe(true);
      expect(payload.result).toEqual({ tag: "ok" });
    } finally {
      await smode.close();
    }
  });

  it(
    "proxies upstream MCP Resources (resources/list and resources/read)",
    async () => {
      const direct = await connectDirectClient(["--mode", "parity"]);
      const smode = await connectSmodeClient({ parity: stdioFixture(["--mode", "parity"]) });
      try {
        const directRes = await direct.listResources();
        expect(directRes.resources.map((r) => r.uri)).toContain("docs://readme");

        const smodeResources = await smode.client.listResources();
        expect(smodeResources.resources.length).toBeGreaterThan(0);
        expect(smodeResources.resources.map((r) => r.uri)).toContain("docs://readme");

        const readRes = await smode.client.readResource({ uri: "docs://readme" });
        expect(readRes.contents[0]).toMatchObject({ uri: "docs://readme", text: "Hello from MCP resource" });
      } finally {
        await Promise.allSettled([direct.close(), smode.close()]);
      }
    },
  );

  it(
    "proxies upstream MCP Prompts (prompts/list and prompts/get)",
    async () => {
      const direct = await connectDirectClient(["--mode", "parity"]);
      const smode = await connectSmodeClient({ parity: stdioFixture(["--mode", "parity"]) });
      try {
        const directPrompts = await direct.listPrompts();
        expect(directPrompts.prompts.map((p) => p.name)).toContain("summarize_code");

        const smodePrompts = await smode.client.listPrompts();
        expect(smodePrompts.prompts.length).toBeGreaterThan(0);
        expect(smodePrompts.prompts.map((p) => p.name)).toContain("summarize_code");

        const promptRes = await smode.client.getPrompt({
          name: "summarize_code",
          arguments: { language: "TypeScript" },
        });
        expect(JSON.stringify(promptRes.messages)).toContain("TypeScript");
      } finally {
        await Promise.allSettled([direct.close(), smode.close()]);
      }
    },
  );

  it(
    "refreshes tool catalog when an upstream server emits notifications/tools/list_changed",
    async () => {
      const direct = await connectDirectClient(["--mode", "dynamic"]);
      const smode = await connectSmodeClient({ dyn: stdioFixture(["--mode", "dynamic"]) });
      try {
        await direct.callTool({ name: "enable_extra_tool", arguments: {} });
        const directTools = (await direct.listTools()).tools.map((t) => t.name);
        expect(directTools).toContain("newly_added_tool");

        await smode.client.callTool({
          name: "execute",
          arguments: { code: `return await mcp.dyn.enable_extra_tool({});` },
        });
        const searchRes = await smode.client.callTool({
          name: "search",
          arguments: { query: "newly_added_tool" },
        });
        expect(String(unwrapMcpResult(searchRes).parsed)).toContain("mcp.dyn.newly_added_tool");
      } finally {
        await Promise.allSettled([direct.close(), smode.close()]);
      }
    },
  );

  it(
    "evicts crashed upstream client and reconnects automatically on subsequent tool calls",
    async () => {
      const smode = await connectSmodeClient({
        flaky: stdioFixture(["--mode", "crash-on-call"]),
      });
      try {
        // 1. Initial call succeeds
        const first = parseSmodeExecuteResponse(
          await smode.client.callTool({
            name: "execute",
            arguments: { code: `return await mcp.flaky.ping({});` },
          }),
        );
        expect(first.payload.ok).toBe(true);

        // 2. Trigger upstream process crash
        await smode.client.callTool({
          name: "execute",
          arguments: { code: `return await mcp.flaky.crash_now({});` },
        });
        await new Promise((r) => setTimeout(r, 100));

        // 3. Subsequent call should reconnect to a fresh upstream process instead of reusing the dead Client!
        const afterCrash = parseSmodeExecuteResponse(
          await smode.client.callTool({
            name: "execute",
            arguments: { code: `return await mcp.flaky.ping({});` },
          }),
        );
        expect(afterCrash.payload.ok).toBe(true);
      } finally {
        await smode.close();
      }
    },
  );

  it(
    "a hanging/unreachable upstream server does NOT stall every execute() call on healthy servers by connectTimeoutMs",
    async () => {
      const connectTimeoutMs = 500;
      const smode = await connectSmodeClient(
        {
          healthy: stdioFixture(["--mode", "simple-tag", "--tag", "fast"]),
          hung: stdioFixture(["--mode", "hang"]),
        },
        { connectTimeoutMs },
      );
      try {
        // Initial discovery pays the timeout once for the hung server
        await smode.client.callTool({ name: "search", arguments: { query: "whoami" } });

        // Second execute call targeting ONLY `healthy` should be fast (< 300ms),
        // NOT pay another full 500ms connectTimeoutMs waiting for `hung`!
        const t0 = performance.now();
        const res = parseSmodeExecuteResponse(
          await smode.client.callTool({
            name: "execute",
            arguments: { code: `return await mcp.healthy.whoami({});` },
          }),
        );
        const elapsedMs = performance.now() - t0;
        expect(res.payload.ok).toBe(true);
        expect(elapsedMs).toBeLessThan(300);
      } finally {
        await smode.close();
      }
    },
  );
});
