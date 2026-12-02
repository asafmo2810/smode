import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildToolFieldTexts,
  computeToolEmbeddingHash,
  createEmbedderFromEnv,
  l2Normalize,
  OpenAICompatibleEmbedder,
  rankToolsHybrid,
  searchToolCatalogHybrid,
  SemanticEmbedder,
  shouldRunSemanticPass,
  TransformersJsEmbedder,
} from "../src/upstream/hybrid-search.js";
import { ServerConnectionStatus, UpstreamToolInfo } from "../src/upstream/manager.js";

const SAMPLE_TOOLS: UpstreamToolInfo[] = [
  {
    server: "ops",
    jsServer: "ops",
    name: "list_oncall_rotations",
    jsName: "list_oncall_rotations",
    description: "List current on-call escalation schedules and primary responder rotations",
    inputSchema: {
      type: "object",
      properties: {
        team: { type: "string", description: "Engineering team slug" },
        activeOnly: { type: "boolean", description: "Return only active shifts" },
      },
    },
    observedOutputShape: "{ rotations: { scheduleId: string; responder: string }[] }",
  },
  {
    server: "billing",
    jsServer: "billing",
    name: "list_invoices",
    jsName: "list_invoices",
    description: "List customer invoices and payment status",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["paid", "overdue", "draft"] },
      },
    },
  },
  {
    server: "deploy",
    jsServer: "deploy",
    name: "trigger_release_pipeline",
    jsName: "trigger_release_pipeline",
    description: "Start a production release deployment pipeline for a service",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string", description: "Target microservice name" },
        environment: { type: "string", enum: ["staging", "production"] },
      },
    },
  },
  {
    server: "auth",
    jsServer: "auth",
    name: "revoke_api_token",
    jsName: "revoke_api_token",
    description: "Immediately revoke a compromised API access token",
    inputSchema: {
      type: "object",
      properties: {
        tokenId: { type: "string", description: "Token identifier" },
      },
    },
  },
  {
    server: "analytics",
    jsServer: "analytics",
    name: "query_funnel_metrics",
    jsName: "query_funnel_metrics",
    description: "Run conversion funnel metrics aggregation over a date range",
    inputSchema: {
      type: "object",
      properties: {
        startDate: { type: "string" },
        endDate: { type: "string" },
      },
    },
  },
];

const SAMPLE_STATUSES: ServerConnectionStatus[] = [
  { name: "ops", jsName: "ops", transport: "stdio", status: "connected", toolCount: 1 },
  { name: "billing", jsName: "billing", transport: "stdio", status: "connected", toolCount: 1 },
  { name: "deploy", jsName: "deploy", transport: "stdio", status: "connected", toolCount: 1 },
  { name: "auth", jsName: "auth", transport: "stdio", status: "connected", toolCount: 1 },
  { name: "analytics", jsName: "analytics", transport: "stdio", status: "connected", toolCount: 1 },
];

/**
 * Deterministic semantic mock embedder that projects domain concepts (including
 * colloquial / idiomatic phrasing) into a 6-dimensional vector space.
 */
class MockSemanticEmbedder implements SemanticEmbedder {
  readonly id: string;
  embedCalls = 0;
  embeddedBatches: string[][] = [];

  constructor(id = "mock:semantic-v1") {
    this.id = id;
  }

  async embed(texts: string[]): Promise<number[][]> {
    this.embedCalls += 1;
    this.embeddedBatches.push([...texts]);

    return texts.map((text) => {
      const lower = text.toLowerCase();
      const vec = [0.01, 0.01, 0.01, 0.01, 0.01, 0.01];

      // Dim 0: On-call / incident responder / 3am pager duty
      if (
        /\b(oncall|on-call|rotation|responder|escalation|shift|3am|wakes up|pager|night shift)\b/.test(
          lower,
        )
      ) {
        vec[0] += 1.0;
      }
      // Dim 1: Billing / invoices / money
      if (/\b(invoice|billing|payment|overdue|paid|charge|money)\b/.test(lower)) {
        vec[1] += 1.0;
      }
      // Dim 2: Deploy / release / ship
      if (/\b(deploy|release|pipeline|production|staging|ship|rollout)\b/.test(lower)) {
        vec[2] += 1.0;
      }
      // Dim 3: Auth / token / security
      if (/\b(token|revoke|auth|compromised|secret|key|credential)\b/.test(lower)) {
        vec[3] += 1.0;
      }
      // Dim 4: Analytics / metrics / funnel
      if (/\b(funnel|metrics|conversion|analytics|aggregation|chart)\b/.test(lower)) {
        vec[4] += 1.0;
      }
      // Dim 5: Fallback generic dimension
      if (vec.slice(0, 5).every((v) => v <= 0.02)) {
        vec[5] += 1.0;
      }

      return l2Normalize(vec);
    });
  }
}

const tempDirs: string[] = [];

async function makeTempCachePath(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "smode-hybrid-test-"));
  tempDirs.push(dir);
  return path.join(dir, "embeddings.json");
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("Tier 3: Confidence-gated hybrid semantic search", () => {
  it("skips embed() on strong exact lexical matches via confidence gate", async () => {
    const embedder = new MockSemanticEmbedder();
    const cachePath = await makeTempCachePath();

    const { results, meta } = await rankToolsHybrid(SAMPLE_TOOLS, "revoke_api_token", {
      embedder,
      cachePath,
    });

    expect(results[0]?.tool.name).toBe("revoke_api_token");
    expect(meta.usedSemantic).toBe(false);
    expect(meta.bm25TopScore).toBeGreaterThanOrEqual(2.5);
    expect(meta.cacheHits).toBe(0);
    expect(meta.cacheMisses).toBe(0);
    expect(embedder.embedCalls).toBe(0);
  });

  it("triggers semantic pass on colloquial queries where BM25F misses and lifts target tool to #1 via RRF", async () => {
    const embedder = new MockSemanticEmbedder();
    const cachePath = await makeTempCachePath();

    const { results, meta } = await rankToolsHybrid(SAMPLE_TOOLS, "who wakes up at 3am", {
      embedder,
      cachePath,
    });

    expect(meta.usedSemantic).toBe(true);
    expect(meta.bm25TopScore).toBe(0);
    expect(embedder.embedCalls).toBeGreaterThan(0);
    expect(results[0]?.tool.name).toBe("list_oncall_rotations");
  });

  it("allows forceSemantic to bypass the confidence gate even on exact lexical matches", async () => {
    const embedder = new MockSemanticEmbedder();
    const cachePath = await makeTempCachePath();

    const { results, meta } = await rankToolsHybrid(SAMPLE_TOOLS, "list_invoices", {
      embedder,
      cachePath,
      forceSemantic: true,
    });

    expect(meta.usedSemantic).toBe(true);
    expect(embedder.embedCalls).toBeGreaterThan(0);
    expect(results[0]?.tool.name).toBe("list_invoices");
  });

  it("caches tool embeddings on disk by SHA-256 and invalidates only modified tools", async () => {
    const embedder = new MockSemanticEmbedder();
    const cachePath = await makeTempCachePath();

    // 1st call: cold cache -> embeds all 5 tools + query
    const first = await rankToolsHybrid(SAMPLE_TOOLS, "who wakes up at 3am", {
      embedder,
      cachePath,
    });
    expect(first.meta.usedSemantic).toBe(true);
    expect(first.meta.cacheHits).toBe(0);
    expect(first.meta.cacheMisses).toBe(SAMPLE_TOOLS.length);

    // Verify cache file exists on disk with all 5 hashes
    const rawCache = JSON.parse(await readFile(cachePath, "utf8")) as {
      version: number;
      entries: Record<string, { vector: number[]; updatedAt: number }>;
    };
    expect(rawCache.version).toBe(1);
    expect(Object.keys(rawCache.entries)).toHaveLength(SAMPLE_TOOLS.length);

    // 2nd call: warm cache -> 0 tool re-embeddings, only 1 query embed call
    embedder.embedCalls = 0;
    embedder.embeddedBatches = [];
    const second = await rankToolsHybrid(SAMPLE_TOOLS, "who wakes up at 3am", {
      embedder,
      cachePath,
    });
    expect(second.meta.usedSemantic).toBe(true);
    expect(second.meta.cacheHits).toBe(SAMPLE_TOOLS.length);
    expect(second.meta.cacheMisses).toBe(0);
    expect(embedder.embedCalls).toBe(1);
    expect(embedder.embeddedBatches).toEqual([["who wakes up at 3am"]]);
    expect(second.results[0]?.tool.name).toBe("list_oncall_rotations");

    // 3rd call: modify ONLY one tool's description -> only that 1 tool is re-embedded
    const modifiedTools = SAMPLE_TOOLS.map((t) =>
      t.name === "list_invoices"
        ? { ...t, description: "List customer billing invoices, credit memos, and payment status" }
        : t,
    );
    embedder.embedCalls = 0;
    embedder.embeddedBatches = [];
    const third = await rankToolsHybrid(modifiedTools, "who wakes up at 3am", {
      embedder,
      cachePath,
    });
    expect(third.meta.usedSemantic).toBe(true);
    expect(third.meta.cacheHits).toBe(SAMPLE_TOOLS.length - 1);
    expect(third.meta.cacheMisses).toBe(1);
    // 1 batch for the single invalidated tool's TDWA fields + 1 batch for the query
    expect(embedder.embedCalls).toBe(2);
    expect(embedder.embeddedBatches[0].some((s) => s.includes("credit memos"))).toBe(true);
    expect(embedder.embeddedBatches[1]).toEqual(["who wakes up at 3am"]);
  });

  it("gracefully falls back to BM25F when the embedder throws an error", async () => {
    const failingEmbedder: SemanticEmbedder = {
      id: "mock:failing",
      async embed() {
        throw new Error("Simulated network timeout");
      },
    };
    const cachePath = await makeTempCachePath();

    // Use forceSemantic so the embedder is guaranteed to be invoked even when BM25F matches
    const { results, meta } = await rankToolsHybrid(SAMPLE_TOOLS, "invoices", {
      embedder: failingEmbedder,
      cachePath,
      forceSemantic: true,
    });

    expect(meta.usedSemantic).toBe(false);
    expect(meta.fallbackError).toContain("Simulated network timeout");
    expect(results[0]?.tool.name).toBe("list_invoices");
  });

  it("supports searchToolCatalogHybrid formatting, filtering, and multi-query fusion", async () => {
    const embedder = new MockSemanticEmbedder();
    const cachePath = await makeTempCachePath();

    const res = await searchToolCatalogHybrid(
      SAMPLE_TOOLS,
      SAMPLE_STATUSES,
      { query: "who wakes up at 3am", limit: 3 },
      { embedder, cachePath },
    );

    expect(res.meta.usedSemantic).toBe(true);
    expect(res.results[0]?.tool.name).toBe("list_oncall_rotations");
    expect(res.text).toContain("mcp.ops.list_oncall_rotations");
  });

  it("extracts TDWA fields and produces key-order-stable SHA-256 hashes", () => {
    const toolA: UpstreamToolInfo = {
      server: "ops",
      jsServer: "ops",
      name: "getHTTPStatus",
      jsName: "getHTTPStatus",
      description: "Check service health",
      inputSchema: { type: "object", properties: { a: { type: "string" }, b: { type: "number" } } },
    };
    const toolB: UpstreamToolInfo = {
      ...toolA,
      inputSchema: { properties: { b: { type: "number" }, a: { type: "string" } }, type: "object" },
    };

    const fields = buildToolFieldTexts(toolA);
    expect(fields.nameText).toContain("get HTTP Status");
    expect(fields.descText).toBe("Check service health");
    expect(fields.paramText).toContain("a string");

    expect(computeToolEmbeddingHash("mock:v1", toolA)).toBe(
      computeToolEmbeddingHash("mock:v1", toolB),
    );
    expect(computeToolEmbeddingHash("mock:v1", toolA, true)).not.toBe(
      computeToolEmbeddingHash("mock:v1", toolA, false),
    );
  });

  it("evaluates confidence gate thresholds accurately", () => {
    expect(shouldRunSemanticPass([])).toBe(true);
    expect(
      shouldRunSemanticPass([{ tool: SAMPLE_TOOLS[0], score: 3.0 }], { minTopScore: 2.5 }),
    ).toBe(false);
    expect(
      shouldRunSemanticPass(
        [
          { tool: SAMPLE_TOOLS[0], score: 4.0 },
          { tool: SAMPLE_TOOLS[1], score: 3.8 },
        ],
        { minTopScore: 2.5, minMarginRatio: 1.35 },
      ),
    ).toBe(true);
    expect(
      shouldRunSemanticPass(
        [
          { tool: SAMPLE_TOOLS[0], score: 5.0 },
          { tool: SAMPLE_TOOLS[1], score: 2.0 },
        ],
        { minTopScore: 2.5, minMarginRatio: 1.35 },
      ),
    ).toBe(false);
  });

  it("configures embedders via createEmbedderFromEnv and reports actionable error for missing transformers.js", async () => {
    expect(createEmbedderFromEnv({ env: {} })).toBeUndefined();
    expect(
      createEmbedderFromEnv({ env: { SMODE_EMBEDDING_PROVIDER: "none", OPENAI_API_KEY: "sk-x" } }),
    ).toBeUndefined();

    const openai = createEmbedderFromEnv({
      env: { OPENAI_API_KEY: "sk-test", SMODE_EMBEDDING_MODEL: "text-embedding-3-large" },
    });
    expect(openai).toBeInstanceOf(OpenAICompatibleEmbedder);
    expect(openai?.id).toBe("openai:text-embedding-3-large");

    const local = createEmbedderFromEnv({
      env: { SMODE_EMBEDDING_PROVIDER: "transformers" },
    });
    expect(local).toBeInstanceOf(TransformersJsEmbedder);
    expect(local?.id).toBe("transformersjs:Snowflake/snowflake-arctic-embed-xs:q8");

    await expect(local!.embed(["hello"])).rejects.toThrow(/@huggingface\/transformers/);
  });

  it("strips credentials and query parameters from OpenAICompatibleEmbedder.id", () => {
    const embedder = new OpenAICompatibleEmbedder({
      baseUrl: "https://user:secret@proxy.example.com/v1?api-key=sk-secret-123#frag",
      model: "text-embedding-3-small",
    });
    expect(embedder.id).toBe("openai:text-embedding-3-small@https://proxy.example.com/v1");
    expect(embedder.id).not.toContain("secret");
    expect(embedder.id).not.toContain("api-key");
  });
});
