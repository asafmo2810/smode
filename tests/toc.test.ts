import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REAL_WORLD_STACK } from "../src/bench/real-world-stack.js";
import { buildServerCapabilitySummary, searchToolCatalog } from "../src/upstream/catalog.js";
import { ServerConnectionStatus, UpstreamToolInfo } from "../src/upstream/manager.js";
import {
  buildEnrichedServerTocSummary,
  buildServerTocSummary,
  clusterServerTools,
  computeServerTocHash,
  createTocEnricherFromEnv,
  formatServerToc,
  isEscapeHatchPrimitive,
  TocEnricher,
} from "../src/upstream/toc.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function buildRealWorldCatalog(): {
  tools: UpstreamToolInfo[];
  statuses: ServerConnectionStatus[];
} {
  const tools: UpstreamToolInfo[] = [];
  const statuses: ServerConnectionStatus[] = [];

  for (const [server, serverTools] of Object.entries(REAL_WORLD_STACK)) {
    statuses.push({
      name: server,
      jsName: server,
      transport: "stdio",
      status: "connected",
      toolCount: serverTools.length,
    });
    for (const t of serverTools) {
      tools.push({
        server,
        jsServer: server,
        name: t.name,
        jsName: t.name.replace(/[^a-zA-Z0-9_]/g, "_"),
        description: t.description ?? "",
        inputSchema: (t.inputSchema ?? {}) as Record<string, unknown>,
      });
    }
  }
  return { tools, statuses };
}

describe("2-tier MCP Table of Contents (TOC) discovery", () => {
  it("clusters REAL_WORLD_STACK cleanly without entity splits or generic-param collisions", () => {
    const { tools } = buildRealWorldCatalog();

    // 1. GitHub: pull_request is unified (not split into `pull` and `pull_request`)
    const ghGroups = clusterServerTools(tools.filter((t) => t.server === "github"));
    const ghLabels = ghGroups.map((g) => g.label);
    expect(ghLabels).toContain("pull_request");
    expect(ghLabels).not.toContain("pull");

    // 2. Supabase: get_advisors is NOT pulled into `cost` via generic `type` param
    const sbGroups = clusterServerTools(tools.filter((t) => t.server === "supabase"));
    const costGroup = sbGroups.find((g) => g.label === "cost");
    expect(costGroup).toBeDefined();
    expect(costGroup!.tools.map((t) => t.name)).not.toContain("get_advisors");

    // 3. Chrome DevTools: performance tools are unified under `performance`
    const cdGroups = clusterServerTools(tools.filter((t) => t.server === "chrome_devtools"));
    const perfGroups = cdGroups.filter((g) => g.label.startsWith("performance"));
    expect(perfGroups).toHaveLength(1);
    expect(perfGroups[0].tools).toHaveLength(3);

    // 4. Escape-hatch primitives are detected and promoted
    const evalScript = tools.find((t) => t.name === "evaluate_script")!;
    const execSql = tools.find((t) => t.name === "execute_sql")!;
    expect(isEscapeHatchPrimitive(evalScript)).toBe(true);
    expect(isEscapeHatchPrimitive(execSql)).toBe(true);
  });

  it("surfaces all reduction primitives in Tier 1 while keeping >95% token savings vs full schemas", () => {
    const { tools, statuses } = buildRealWorldCatalog();
    const tier1 = buildServerCapabilitySummary(tools, statuses);

    // Every reduction primitive is visible in Tier 1
    expect(tier1).toContain("evaluate_script");
    expect(tier1).toContain("execute_sql");
    expect(tier1).toContain("search_code");
    expect(tier1).toContain("network_request");
    expect(tier1).toContain("file_system");
    expect(tier1).toContain("emulate");
    expect(tier1).toContain("get_advisors");

    // Still >95% smaller than dumping all 103 full JSON schemas
    const fullChars = JSON.stringify(tools).length;
    expect(tier1.length).toBeLessThan(fullChars * 0.05);
  });

  it("respects tight maxCharsPerServer budgets while prioritizing escape-hatch primitives", () => {
    const { tools, statuses } = buildRealWorldCatalog();
    const sbTools = tools.filter((t) => t.server === "supabase");
    const sbStatus = statuses.filter((s) => s.name === "supabase");

    const tight = buildServerTocSummary(sbTools, sbStatus, 110);
    expect(tight).toContain("- supabase (27 tools):");
    expect(tight).toContain("execute_sql");
    // Prefix "- supabase (27 tools): " (23 chars) + <= 110 body
    expect(tight.length).toBeLessThanOrEqual(140);
  });

  it("supports Tier 2 detail='toc' without 12-tool truncation and with query/server filters", () => {
    const { tools, statuses } = buildRealWorldCatalog();

    // Unfiltered single-server TOC returns all 26 chrome_devtools tools
    const chromeToc = searchToolCatalog(tools, statuses, {
      server: "chrome_devtools",
      detail: "toc",
    });
    expect(chromeToc).toContain("## chrome_devtools (26 tools)");
    const chromeToolCount = (chromeToc.match(/^- mcp\.chrome_devtools\./gm) ?? []).length;
    expect(chromeToolCount).toBe(26);
    expect(chromeToc).toContain("mcp.chrome_devtools.evaluate_script");
    expect(chromeToc).toContain("mcp.chrome_devtools.take_snapshot");

    // Filtered TOC scopes to matched tools
    const prToc = searchToolCatalog(tools, statuses, {
      server: "github",
      query: "pull request",
      detail: "toc",
    });
    expect(prToc).toContain("## github");
    expect(prToc).toContain("mcp.github.list_pull_requests");
    expect(prToc).not.toContain("mcp.github.list_tags");

    // Unknown server returns clear message + Tier 1 overview
    const unknownToc = formatServerToc(tools, statuses, { server: "nonexistent" });
    expect(unknownToc).toContain('Unknown server "nonexistent"');
    expect(unknownToc).toContain("- supabase (27 tools):");
  });

  it("caches optional LLM TOC enrichment by SHA-256 hash and falls back gracefully on errors", async () => {
    // Pure opt-in check
    expect(createTocEnricherFromEnv({ env: {} })).toBeUndefined();
    expect(createTocEnricherFromEnv({ env: { SMODE_TOC_PROVIDER: "none" } })).toBeUndefined();
    const configured = createTocEnricherFromEnv({
      env: { SMODE_TOC_PROVIDER: "openai", OPENAI_API_KEY: "test-key", SMODE_TOC_MODEL: "gpt-4o-mini" },
    });
    expect(configured?.id).toBe("openai:gpt-4o-mini");

    const tmp = await mkdtemp(path.join(os.tmpdir(), "smode-toc-cache-"));
    tempDirs.push(tmp);
    const cachePath = path.join(tmp, "toc.json");

    const { tools, statuses } = buildRealWorldCatalog();
    const subsetStatuses = statuses.filter((s) => s.name === "repomix" || s.name === "context7");
    const subsetTools = tools.filter((t) => t.server === "repomix" || t.server === "context7");

    const summarizeSpy = vi.fn(async (server: string) =>
      server === "repomix"
        ? "pack & search (pack_codebase, grep_repomix_output [regex]) | fs (file_system_read_file [token count])"
        : "docs (resolve_library_id -> query_docs)",
    );
    const enricher: TocEnricher = {
      id: "mock-llm:v1",
      summarizeServer: summarizeSpy,
    };

    // 1. Cold cache: invokes enricher for both servers
    const first = await buildEnrichedServerTocSummary(subsetTools, subsetStatuses, {
      enricher,
      cachePath,
    });
    expect(first.cacheMisses).toBe(2);
    expect(first.cacheHits).toBe(0);
    expect(first.fallbackServers).toEqual([]);
    expect(first.summary).toContain("[token count]");
    expect(summarizeSpy).toHaveBeenCalledTimes(2);

    // 2. Warm cache: zero enricher calls
    const second = await buildEnrichedServerTocSummary(subsetTools, subsetStatuses, {
      enricher,
      cachePath,
    });
    expect(second.cacheHits).toBe(2);
    expect(second.cacheMisses).toBe(0);
    expect(summarizeSpy).toHaveBeenCalledTimes(2);

    // 3. Mutating one tool invalidates only that server's SHA-256 key
    const mutatedTools = subsetTools.map((t) =>
      t.name === "query-docs" ? { ...t, description: "Updated documentation lookup description." } : t,
    );
    expect(computeServerTocHash(enricher.id, "context7", subsetTools.filter((t) => t.server === "context7"))).not.toBe(
      computeServerTocHash(enricher.id, "context7", mutatedTools.filter((t) => t.server === "context7")),
    );
    const third = await buildEnrichedServerTocSummary(mutatedTools, subsetStatuses, {
      enricher,
      cachePath,
    });
    expect(third.cacheHits).toBe(1);
    expect(third.cacheMisses).toBe(1);
    expect(summarizeSpy).toHaveBeenCalledTimes(3);

    // 4. Failing enricher falls back cleanly to deterministic TOC
    const failingEnricher: TocEnricher = {
      id: "broken-llm:v1",
      summarizeServer: async () => {
        throw new Error("Upstream 503");
      },
    };
    const fallback = await buildEnrichedServerTocSummary(subsetTools, subsetStatuses, {
      enricher: failingEnricher,
      cachePath: null,
    });
    expect(fallback.fallbackServers).toEqual(["repomix", "context7"]);
    expect(fallback.summary).toContain("- repomix (6 tools):");
    expect(fallback.summary).toContain("grep");
    expect(fallback.summary).toContain("- context7 (2 tools):");
  });
});
