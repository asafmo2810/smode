import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  buildServerCapabilitySummary,
  rankToolsBm25,
  rankToolsMultiQuery,
  searchToolCatalog,
} from "../upstream/catalog.js";
import { ServerConnectionStatus, UpstreamToolInfo } from "../upstream/manager.js";
import { estimateTokens } from "./metrics.js";
import { REAL_WORLD_STACK, type StackServer } from "./real-world-stack.js";

export type RetrievalCaseCategory = "direct" | "reduction" | "cross_server";

export interface ExpectedToolRef {
  server: StackServer;
  tool: string;
  /** Optional substring expected in Tier 1 TOC when verb-folded (defaults to tool name / jsName). */
  tier1Token?: string;
}

export interface RetrievalEvalCase {
  id: string;
  category: RetrievalCaseCategory;
  intent: string;
  /** Natural-language or keyword query (or multi-query batch) tested against BM25F search. */
  query?: string;
  queries?: string[];
  /** Target server(s) relevant to the intent (used to evaluate Tier 2 `detail="toc"`). */
  targetServers: StackServer[];
  /** Tools required to solve the intent. */
  expectedTools: ExpectedToolRef[];
}

export interface RetrievalCaseResult {
  id: string;
  category: RetrievalCaseCategory;
  intent: string;
  expectedTools: string[];
  /** Fraction of expected tools whose name/group is surfaced in Tier 1 `search.description` TOC. */
  tier1Visibility: number;
  /** Fraction of expected tools surfaced by Tier 2 `search({ server, detail: "toc" })`. */
  tier2TocRecall: number;
  /** Fraction of expected tools ranked in top 5 by BM25F keyword search. */
  bm25RecallAt5: number;
  /** Fraction of expected tools ranked in top 10 by BM25F keyword search. */
  bm25RecallAt10: number;
  /** Mean Reciprocal Rank across expected tools in BM25F keyword search (0 if unranked). */
  bm25Mrr: number;
  /** 1-indexed ranks of each expected tool in BM25F search (null if not returned). */
  bm25Ranks: Record<string, number | null>;
}

export interface RetrievalEvalReport {
  generatedAt: string;
  catalog: {
    servers: number;
    tools: number;
    fullSchemaChars: number;
    fullSchemaEstimatedTokens: number;
    tier1TocChars: number;
    tier1TocEstimatedTokens: number;
    tier1CharReductionPct: number;
  };
  summary: {
    totalCases: number;
    directCases: number;
    reductionCases: number;
    crossServerCases: number;
    directBm25RecallAt5Pct: number;
    directBm25RecallAt10Pct: number;
    directBm25Mrr: number;
    crossServerBm25RecallAt5Pct: number;
    crossServerBm25RecallAt10Pct: number;
    reductionBm25RecallAt5Pct: number;
    reductionTier1VisibilityPct: number;
    reductionTier2TocRecallPct: number;
    overallTier2TocRecallPct: number;
  };
  cases: RetrievalCaseResult[];
}

export const RETRIEVAL_EVAL_CASES: RetrievalEvalCase[] = [
  // --- Direct keyword / intent discovery ---
  {
    id: "direct_github_pr_diff",
    category: "direct",
    intent: "Read the diff and reviews for an open GitHub pull request",
    query: "pull request diff reviews",
    targetServers: ["github"],
    expectedTools: [
      { server: "github", tool: "pull_request_read", tier1Token: "pull_request" },
    ],
  },
  {
    id: "direct_supabase_migrations",
    category: "direct",
    intent: "List database migrations and apply a new SQL schema migration",
    query: "database migration sql",
    targetServers: ["supabase"],
    expectedTools: [
      { server: "supabase", tool: "list_migrations", tier1Token: "migration" },
      { server: "supabase", tool: "apply_migration", tier1Token: "migration" },
    ],
  },
  {
    id: "direct_chrome_screenshot",
    category: "direct",
    intent: "Capture a full-page PNG screenshot of the active browser tab",
    query: "capture full page screenshot",
    targetServers: ["chrome_devtools"],
    expectedTools: [
      { server: "chrome_devtools", tool: "take_screenshot" },
    ],
  },
  {
    id: "direct_context7_docs",
    category: "direct",
    intent: "Look up official library documentation examples for a package",
    query: "library documentation resolve query",
    targetServers: ["context7"],
    expectedTools: [
      { server: "context7", tool: "resolve-library-id", tier1Token: "library_id" },
      { server: "context7", tool: "query-docs", tier1Token: "docs" },
    ],
  },
  {
    id: "direct_github_ci_failures",
    category: "direct",
    intent: "Inspect recent GitHub Actions workflow runs and their jobs",
    query: "workflow runs jobs github actions",
    targetServers: ["github"],
    expectedTools: [
      { server: "github", tool: "list_workflow_runs", tier1Token: "workflow" },
      { server: "github", tool: "list_workflow_jobs", tier1Token: "workflow" },
    ],
  },
  {
    id: "direct_repomix_pack_grep",
    category: "direct",
    intent: "Package a local repository directory and search it with regex",
    query: "pack codebase grep regex",
    targetServers: ["repomix"],
    expectedTools: [
      { server: "repomix", tool: "pack_codebase", tier1Token: "codebase" },
      { server: "repomix", tool: "grep_repomix_output" },
    ],
  },

  // --- Problem-reduction intents (where TOC escape-hatch primitives matter) ---
  {
    id: "reduction_css_hidden_button",
    category: "reduction",
    intent: "Which CSS rule is hiding the submit button on the checkout page?",
    query: "CSS rule hiding submit button",
    targetServers: ["chrome_devtools"],
    expectedTools: [
      { server: "chrome_devtools", tool: "evaluate_script" },
    ],
  },
  {
    id: "reduction_expired_sessions_count",
    category: "reduction",
    intent: "Count how many users have expired auth sessions in Postgres",
    query: "count users expired auth sessions",
    targetServers: ["supabase"],
    expectedTools: [
      { server: "supabase", tool: "execute_sql" },
    ],
  },
  {
    id: "reduction_find_symbol_definition",
    category: "reduction",
    intent: "Find where validateToken is defined across our GitHub repositories",
    query: "where validateToken is defined",
    targetServers: ["github"],
    expectedTools: [
      { server: "github", tool: "search_code" },
    ],
  },
  {
    id: "reduction_slow_3g_network",
    category: "reduction",
    intent: "Throttle the page to Slow 3G and inspect failed XHR calls",
    query: "throttle Slow 3G failed XHR",
    targetServers: ["chrome_devtools"],
    expectedTools: [
      { server: "chrome_devtools", tool: "emulate" },
      { server: "chrome_devtools", tool: "list_network_requests", tier1Token: "network_request" },
    ],
  },
  {
    id: "reduction_supabase_security_audit",
    category: "reduction",
    intent: "Audit our Supabase project for missing RLS policies and slow queries",
    query: "audit missing RLS policies slow queries",
    targetServers: ["supabase"],
    expectedTools: [
      { server: "supabase", tool: "get_advisors" },
    ],
  },
  {
    id: "reduction_count_file_tokens",
    category: "reduction",
    intent: "Measure how many tokens are in src/index.ts",
    query: "how many tokens in local file",
    targetServers: ["repomix"],
    expectedTools: [
      { server: "repomix", tool: "file_system_read_file", tier1Token: "file_system" },
    ],
  },
  {
    id: "reduction_console_errors_after_click",
    category: "reduction",
    intent: "Check whether JavaScript exceptions are logged after clicking checkout",
    query: "JavaScript exceptions logged after clicking",
    targetServers: ["chrome_devtools"],
    expectedTools: [
      { server: "chrome_devtools", tool: "list_console_messages", tier1Token: "console_message" },
      { server: "chrome_devtools", tool: "click", tier1Token: "click" },
    ],
  },

  // --- Cross-server multi-domain intents ---
  {
    id: "cross_server_pr_and_migrations",
    category: "cross_server",
    intent: "List open GitHub pull requests and compare them against applied Supabase migrations",
    queries: ["open pull requests", "supabase database migrations"],
    targetServers: ["github", "supabase"],
    expectedTools: [
      { server: "github", tool: "list_pull_requests", tier1Token: "pull_request" },
      { server: "supabase", tool: "list_migrations", tier1Token: "migration" },
    ],
  },
  {
    id: "cross_server_frontend_errors_and_logs",
    category: "cross_server",
    intent: "Correlate browser network requests with Supabase API service logs",
    queries: ["browser network requests", "supabase service logs"],
    targetServers: ["chrome_devtools", "supabase"],
    expectedTools: [
      { server: "chrome_devtools", tool: "list_network_requests", tier1Token: "network_request" },
      { server: "supabase", tool: "get_logs", tier1Token: "logs" },
    ],
  },
];

export function buildRealWorldUpstreamCatalog(): {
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

function toJsName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, "_");
}

function avg(nums: number[]): number {
  if (nums.length === 0) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

export function runRetrievalEval(
  cases: RetrievalEvalCase[] = RETRIEVAL_EVAL_CASES,
): RetrievalEvalReport {
  const { tools, statuses } = buildRealWorldUpstreamCatalog();
  const fullSchemaJson = JSON.stringify(
    tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
  );
  const tier1Summary = buildServerCapabilitySummary(tools, statuses);

  // Cache Tier 2 TOC output per server
  const tier2TocByServer = new Map<string, string>();
  for (const s of statuses) {
    tier2TocByServer.set(s.name, searchToolCatalog(tools, statuses, { server: s.name, detail: "toc" }));
  }

  const results: RetrievalCaseResult[] = cases.map((c) => {
    // 1. Tier 1 TOC visibility
    const tier1Hits = c.expectedTools.filter((ref) => {
      const candidates = [ref.tool, toJsName(ref.tool), ...(ref.tier1Token ? [ref.tier1Token] : [])];
      return candidates.some((tok) => tier1Summary.includes(tok));
    }).length;
    const tier1Visibility = c.expectedTools.length > 0 ? tier1Hits / c.expectedTools.length : 1;

    // 2. Tier 2 TOC recall (browsing the target server(s) via detail="toc")
    const combinedTier2 = c.targetServers.map((srv) => tier2TocByServer.get(srv) ?? "").join("\n");
    const tier2Hits = c.expectedTools.filter(
      (ref) => combinedTier2.includes(ref.tool) || combinedTier2.includes(toJsName(ref.tool)),
    ).length;
    const tier2TocRecall = c.expectedTools.length > 0 ? tier2Hits / c.expectedTools.length : 1;

    // 3. BM25F keyword search ranking
    const ranked =
      c.queries && c.queries.length > 1
        ? rankToolsMultiQuery(tools, c.queries)
        : rankToolsBm25(tools, c.query ?? c.queries?.[0] ?? c.intent);

    const bm25Ranks: Record<string, number | null> = {};
    let hitsAt5 = 0;
    let hitsAt10 = 0;
    let rrSum = 0;

    for (const ref of c.expectedTools) {
      const idx = ranked.findIndex((r) => r.tool.server === ref.server && r.tool.name === ref.tool);
      const rank = idx >= 0 ? idx + 1 : null;
      bm25Ranks[`${ref.server}.${ref.tool}`] = rank;
      if (rank !== null) {
        if (rank <= 5) hitsAt5 += 1;
        if (rank <= 10) hitsAt10 += 1;
        rrSum += 1 / rank;
      }
    }

    const totalExpected = Math.max(1, c.expectedTools.length);
    return {
      id: c.id,
      category: c.category,
      intent: c.intent,
      expectedTools: c.expectedTools.map((e) => `${e.server}.${e.tool}`),
      tier1Visibility,
      tier2TocRecall,
      bm25RecallAt5: hitsAt5 / totalExpected,
      bm25RecallAt10: hitsAt10 / totalExpected,
      bm25Mrr: rrSum / totalExpected,
      bm25Ranks,
    };
  });

  const direct = results.filter((r) => r.category === "direct");
  const reduction = results.filter((r) => r.category === "reduction");
  const crossServer = results.filter((r) => r.category === "cross_server");

  const fullSchemaChars = fullSchemaJson.length;
  const tier1TocChars = tier1Summary.length;

  return {
    generatedAt: new Date().toISOString(),
    catalog: {
      servers: statuses.length,
      tools: tools.length,
      fullSchemaChars,
      fullSchemaEstimatedTokens: estimateTokens(fullSchemaJson),
      tier1TocChars,
      tier1TocEstimatedTokens: estimateTokens(tier1Summary),
      tier1CharReductionPct: fullSchemaChars > 0 ? ((fullSchemaChars - tier1TocChars) / fullSchemaChars) * 100 : 0,
    },
    summary: {
      totalCases: results.length,
      directCases: direct.length,
      reductionCases: reduction.length,
      crossServerCases: crossServer.length,
      directBm25RecallAt5Pct: avg(direct.map((r) => r.bm25RecallAt5 * 100)),
      directBm25RecallAt10Pct: avg(direct.map((r) => r.bm25RecallAt10 * 100)),
      directBm25Mrr: avg(direct.map((r) => r.bm25Mrr)),
      crossServerBm25RecallAt5Pct: avg(crossServer.map((r) => r.bm25RecallAt5 * 100)),
      crossServerBm25RecallAt10Pct: avg(crossServer.map((r) => r.bm25RecallAt10 * 100)),
      reductionBm25RecallAt5Pct: avg(reduction.map((r) => r.bm25RecallAt5 * 100)),
      reductionTier1VisibilityPct: avg(reduction.map((r) => r.tier1Visibility * 100)),
      reductionTier2TocRecallPct: avg(reduction.map((r) => r.tier2TocRecall * 100)),
      overallTier2TocRecallPct: avg(results.map((r) => r.tier2TocRecall * 100)),
    },
    cases: results,
  };
}

export function formatRetrievalEvalMarkdown(report: RetrievalEvalReport): string {
  const { catalog: c, summary: s } = report;
  const lines: string[] = [
    "# TOC & Retrieval Discovery Eval (`REAL_WORLD_STACK`)",
    "",
    `- **Generated:** ${report.generatedAt}`,
    `- **Catalog:** ${c.tools} tools across ${c.servers} servers`,
    `- **Tier 1 TOC Size:** ${c.tier1TocChars.toLocaleString()} chars (~${c.tier1TocEstimatedTokens.toLocaleString()} tokens) vs ${c.fullSchemaChars.toLocaleString()} chars (~${c.fullSchemaEstimatedTokens.toLocaleString()} tokens) full schemas (**-${c.tier1CharReductionPct.toFixed(1)}%**)`,
    "",
    "## Summary",
    "",
    "| Category / Metric | Score |",
    "| :--- | ---: |",
    `| Direct Queries — BM25F Recall@5 / Recall@10 | ${s.directBm25RecallAt5Pct.toFixed(1)}% / ${s.directBm25RecallAt10Pct.toFixed(1)}% |`,
    `| Direct Queries — BM25F MRR | ${s.directBm25Mrr.toFixed(3)} |`,
    `| Cross-Server Queries — BM25F Recall@5 / Recall@10 | ${s.crossServerBm25RecallAt5Pct.toFixed(1)}% / ${s.crossServerBm25RecallAt10Pct.toFixed(1)}% |`,
    `| Problem-Reduction — Raw BM25F Recall@5 (baseline gap) | ${s.reductionBm25RecallAt5Pct.toFixed(1)}% |`,
    `| Problem-Reduction — Tier 1 TOC Primitive Visibility | **${s.reductionTier1VisibilityPct.toFixed(1)}%** |`,
    `| Problem-Reduction — Tier 2 \`detail="toc"\` Recall | **${s.reductionTier2TocRecallPct.toFixed(1)}%** |`,
    `| Overall Tier 2 \`detail="toc"\` Recall (${s.totalCases} cases) | **${s.overallTier2TocRecallPct.toFixed(1)}%** |`,
    "",
    "## Per-Case Breakdown",
    "",
    "| Case | Category | Expected Tools | Tier 1 TOC | Tier 2 TOC | BM25F R@5 | BM25F Ranks |",
    "| :--- | :--- | :--- | :---: | :---: | :---: | :--- |",
  ];

  for (const r of report.cases) {
    const rankStr = Object.entries(r.bm25Ranks)
      .map(([tool, rank]) => `${tool.split(".")[1]}=${rank ?? "—"}`)
      .join(", ");
    lines.push(
      `| \`${r.id}\` | ${r.category} | ${r.expectedTools.map((t) => `\`${t}\``).join(", ")} | ${(r.tier1Visibility * 100).toFixed(0)}% | ${(r.tier2TocRecall * 100).toFixed(0)}% | ${(r.bm25RecallAt5 * 100).toFixed(0)}% | ${rankStr} |`,
    );
  }

  return lines.join("\n") + "\n";
}

export async function runRetrievalEvalBenchmark(
  outDir = path.join(process.cwd(), "benchmarks", "results"),
): Promise<{
  report: RetrievalEvalReport;
  markdown: string;
  jsonPath: string;
  mdPath: string;
}> {
  const report = runRetrievalEval();
  const markdown = formatRetrievalEvalMarkdown(report);
  await mkdir(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const jsonPath = path.join(outDir, `bench-retrieval-${stamp}.json`);
  const mdPath = path.join(outDir, `bench-retrieval-${stamp}.md`);
  await writeFile(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  await writeFile(mdPath, markdown, "utf8");
  return { report, markdown, jsonPath, mdPath };
}
