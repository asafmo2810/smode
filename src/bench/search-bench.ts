import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createSearchBackend, SearchMode } from "../search/index.js";
import { UpstreamToolInfo } from "../upstream/manager.js";
import { HARD_SEARCH_EVAL_CASES } from "./hard-search-cases.js";
import { createMockToolCatalog } from "./mock-mcp-server.js";

export type SearchSuiteName = "standard" | "hard";

export interface SearchEvalCase {
  id: string;
  set: string;
  query: string;
  expectedTools: string[];
  antiTools?: string[];
}

export const SEARCH_EVAL_CASES: SearchEvalCase[] = [
  // Set A: Indirect task prompts from our de-biased benchmark
  {
    id: "task_user_plan",
    set: "A_task",
    query: "membership tier and seat allowance for an account",
    expectedTools: ["list_users", "get_billing_subscription"],
  },
  {
    id: "task_unpaid_bills",
    set: "A_task",
    query: "big unpaid bills past due strictly above 500 dollars",
    expectedTools: ["list_invoices"],
  },
  {
    id: "task_active_outages",
    set: "A_task",
    query: "currently ongoing outages grouped by responsible person squad",
    expectedTools: ["list_incidents", "get_user"],
  },
  {
    id: "task_pr_review",
    set: "A_task",
    query: "top tier customers with unresolved code changes waiting for review",
    expectedTools: ["list_pull_requests", "list_users"],
  },
  {
    id: "task_severe_alarms",
    set: "A_task",
    query: "severe alarms firing and remediation playbook for affected component",
    expectedTools: ["list_system_alerts", "get_service_runbook"],
  },
  // Set B: Unseen zero-synonym-overlap natural-language queries
  {
    id: "unseen_admin_rights",
    set: "B_unseen",
    query: "who has admin rights and access roles on this account",
    expectedTools: ["get_user_permissions"],
  },
  {
    id: "unseen_printable_receipt",
    set: "B_unseen",
    query: "download a printable receipt document",
    expectedTools: ["get_invoice_pdf"],
  },
  {
    id: "unseen_pager_tonight",
    set: "B_unseen",
    query: "who is carrying the pager tonight on primary duty",
    expectedTools: ["list_oncall_rotations"],
  },
  {
    id: "unseen_reliability_budget",
    set: "B_unseen",
    query: "is our uptime reliability error budget burning too fast",
    expectedTools: ["get_service_slo_report"],
  },
  {
    id: "unseen_notifications_snoozed",
    set: "B_unseen",
    query: "check if monitoring notifications are muted during maintenance",
    expectedTools: ["list_alert_silences"],
  },
  {
    id: "unseen_git_history",
    set: "B_unseen",
    query: "inspect recent git history pushed to main",
    expectedTools: ["list_repo_commits"],
  },
  {
    id: "unseen_credit_card",
    set: "B_unseen",
    query: "which credit card or bank method is saved on file",
    expectedTools: ["get_billing_payment_methods"],
  },
];

export interface SearchCaseResult {
  id: string;
  set: string;
  query: string;
  expectedTools: string[];
  antiTools: string[];
  top5Tools: string[];
  hitAt1: boolean;
  hitAt3: boolean;
  hitAt5: boolean;
  allExpectedAt5: boolean;
  antiToolAt1: boolean;
  reciprocalRank: number;
  latencyMs: number;
}

export interface SearchCategoryBreakdown {
  category: string;
  count: number;
  recallAt1Pct: number;
  recallAt3Pct: number;
  recallAt5Pct: number;
  allExpectedAt5Pct: number;
  mrr: number;
  confusionAt1Pct: number;
}

export interface SearchBackendBenchResult {
  mode: SearchMode;
  supported: boolean;
  error?: string;
  loadTimeMs: number;
  rssDeltaMb: number;
  avgQueryMs: number;
  p95QueryMs: number;
  mrr: number;
  recallAt1Pct: number;
  recallAt3Pct: number;
  recallAt5Pct: number;
  allExpectedAt5Pct: number;
  confusionAt1Pct: number;
  categoryBreakdown: SearchCategoryBreakdown[];
  caseResults: SearchCaseResult[];
}

export interface SearchComparisonReport {
  generatedAt: string;
  suite: SearchSuiteName;
  toolCount: number;
  queryCount: number;
  cases: SearchEvalCase[];
  results: SearchBackendBenchResult[];
}

function p95(nums: number[]): number {
  if (nums.length === 0) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

function computeReciprocalRank(top5: string[], expectedTools: string[]): number {
  for (let i = 0; i < top5.length; i++) {
    if (expectedTools.includes(top5[i])) {
      return 1 / (i + 1);
    }
  }
  return 0;
}

export async function runSearchBenchmark(opts: {
  suite?: SearchSuiteName;
  modes?: SearchMode[];
  toolCount?: number;
  outDir?: string;
  layaUrl?: string;
} = {}): Promise<{
  report: SearchComparisonReport;
  jsonPath: string;
  mdPath: string;
}> {
  const suite: SearchSuiteName = opts.suite ?? "standard";
  const cases: SearchEvalCase[] =
    suite === "hard"
      ? HARD_SEARCH_EVAL_CASES.map((c) => ({
          id: c.id,
          set: c.category,
          query: c.query,
          expectedTools: c.expectedTools,
          antiTools: c.antiTools,
        }))
      : SEARCH_EVAL_CASES;

  const modes: SearchMode[] =
    opts.modes && opts.modes.length > 0
      ? opts.modes
      : ["bm25", "bm25-fallback", "embedding", "hybrid", "nli", "laya"];
  const toolCount = opts.toolCount ?? 100;
  const outDir = opts.outDir ?? path.join(process.cwd(), "benchmarks", "results");
  await mkdir(outDir, { recursive: true });

  const tools: UpstreamToolInfo[] = createMockToolCatalog(toolCount).map((t) => ({
    server: "mock",
    jsServer: "mock",
    name: t.name,
    jsName: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));

  const results: SearchBackendBenchResult[] = [];

  for (const mode of modes) {
    const backend = createSearchBackend(mode, { layaUrl: opts.layaUrl });
    try {
      const initMetrics = await backend.init();
      await backend.rank(tools, "warmup check", 5);

      const getStats = (
        backend as { getFallbackStats?: () => { totalQueries: number; fallbackQueries: number } }
      ).getFallbackStats?.bind(backend);
      const statsBefore = getStats?.();

      const caseResults: SearchCaseResult[] = [];
      for (const tc of cases) {
        const t0 = performance.now();
        const ranked = await backend.rank(tools, tc.query, 5);
        const dt = performance.now() - t0;
        const top5 = ranked.map((r) => r.tool.name);
        const anti = tc.antiTools ?? [];
        const hitAt1 = tc.expectedTools.some((e) => top5.slice(0, 1).includes(e));
        const hitAt3 = tc.expectedTools.some((e) => top5.slice(0, 3).includes(e));
        const hitAt5 = tc.expectedTools.some((e) => top5.slice(0, 5).includes(e));
        const allExpectedAt5 = tc.expectedTools.every((e) => top5.includes(e));
        const antiToolAt1 = top5.length > 0 && anti.includes(top5[0]);
        const reciprocalRank = computeReciprocalRank(top5, tc.expectedTools);

        caseResults.push({
          id: tc.id,
          set: tc.set,
          query: tc.query,
          expectedTools: tc.expectedTools,
          antiTools: anti,
          top5Tools: top5,
          hitAt1,
          hitAt3,
          hitAt5,
          allExpectedAt5,
          antiToolAt1,
          reciprocalRank,
          latencyMs: dt,
        });
      }

      const statsAfter = getStats?.();
      if (statsBefore && statsAfter) {
        const total = statsAfter.totalQueries - statsBefore.totalQueries;
        const fallbacks = statsAfter.fallbackQueries - statsBefore.fallbackQueries;
        const pct = total > 0 ? ((fallbacks / total) * 100).toFixed(1) : "0.0";
        console.log(
          `[${mode}] Embedding fallback triggered on ${fallbacks}/${total} benchmark queries (${pct}%)`,
        );
      }

      const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
      const categories = Array.from(new Set(cases.map((c) => c.set)));
      const categoryBreakdown: SearchCategoryBreakdown[] = categories.map((cat) => {
        const sub = caseResults.filter((r) => r.set === cat);
        const antiSub = sub.filter((r) => r.antiTools.length > 0);
        return {
          category: cat,
          count: sub.length,
          recallAt1Pct: avg(sub.map((r) => (r.hitAt1 ? 100 : 0))),
          recallAt3Pct: avg(sub.map((r) => (r.hitAt3 ? 100 : 0))),
          recallAt5Pct: avg(sub.map((r) => (r.hitAt5 ? 100 : 0))),
          allExpectedAt5Pct: avg(sub.map((r) => (r.allExpectedAt5 ? 100 : 0))),
          mrr: avg(sub.map((r) => r.reciprocalRank)),
          confusionAt1Pct:
            antiSub.length > 0 ? avg(antiSub.map((r) => (r.antiToolAt1 ? 100 : 0))) : 0,
        };
      });

      const antiCases = caseResults.filter((c) => c.antiTools.length > 0);

      results.push({
        mode,
        supported: true,
        loadTimeMs: initMetrics.loadTimeMs,
        rssDeltaMb: initMetrics.rssDeltaMb,
        avgQueryMs: avg(caseResults.map((c) => c.latencyMs)),
        p95QueryMs: p95(caseResults.map((c) => c.latencyMs)),
        mrr: avg(caseResults.map((c) => c.reciprocalRank)),
        recallAt1Pct: avg(caseResults.map((c) => (c.hitAt1 ? 100 : 0))),
        recallAt3Pct: avg(caseResults.map((c) => (c.hitAt3 ? 100 : 0))),
        recallAt5Pct: avg(caseResults.map((c) => (c.hitAt5 ? 100 : 0))),
        allExpectedAt5Pct: avg(caseResults.map((c) => (c.allExpectedAt5 ? 100 : 0))),
        confusionAt1Pct:
          antiCases.length > 0 ? avg(antiCases.map((c) => (c.antiToolAt1 ? 100 : 0))) : 0,
        categoryBreakdown,
        caseResults,
      });
    } catch (err) {
      results.push({
        mode,
        supported: false,
        error: err instanceof Error ? err.message : String(err),
        loadTimeMs: 0,
        rssDeltaMb: 0,
        avgQueryMs: 0,
        p95QueryMs: 0,
        mrr: 0,
        recallAt1Pct: 0,
        recallAt3Pct: 0,
        recallAt5Pct: 0,
        allExpectedAt5Pct: 0,
        confusionAt1Pct: 0,
        categoryBreakdown: [],
        caseResults: [],
      });
    }
  }

  const report: SearchComparisonReport = {
    generatedAt: new Date().toISOString(),
    suite,
    toolCount,
    queryCount: cases.length,
    cases,
    results,
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const jsonPath = path.join(outDir, `bench-search-${suite}-${stamp}.json`);
  const mdPath = path.join(outDir, `bench-search-${suite}-${stamp}.md`);
  await writeFile(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  await writeFile(mdPath, formatSearchComparisonMarkdown(report), "utf8");

  return { report, jsonPath, mdPath };
}

export function formatSearchComparisonMarkdown(report: SearchComparisonReport): string {
  const lines: string[] = [];
  lines.push(`# \`smode\` Local Search Backend Comparison (suite=${report.suite})`);
  lines.push("");
  lines.push(`- **Generated:** ${report.generatedAt}`);
  lines.push(`- **Catalog Size:** ${report.toolCount} tools (8 core + 16 near-miss distractors + ${Math.max(0, report.toolCount - 24)} orthogonal)`);
  lines.push(`- **Eval Queries:** ${report.queryCount}`);
  lines.push("");
  lines.push(`## Summary Comparison`);
  lines.push("");
  lines.push(
    `| Backend | Status | Load Time | RSS Delta | Avg / P95 Query | MRR | Recall@1 | Recall@3 | Recall@5 | All-Expected@5 | Near-Miss Confusion@1 |`,
  );
  lines.push(`| :--- | :---: | ---: | ---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`);

  for (const r of report.results) {
    if (!r.supported) {
      lines.push(
        `| \`${r.mode}\` | ⚠️ unsupported | — | — | — | — | — | — | — | — | — |`,
      );
      continue;
    }
    lines.push(
      `| \`${r.mode}\` | ✅ | ${r.loadTimeMs.toFixed(0)} ms | ${r.rssDeltaMb.toFixed(1)} MB | ${r.avgQueryMs.toFixed(1)} / ${r.p95QueryMs.toFixed(1)} ms | ${r.mrr.toFixed(3)} | ${r.recallAt1Pct.toFixed(1)}% | ${r.recallAt3Pct.toFixed(1)}% | ${r.recallAt5Pct.toFixed(1)}% | ${r.allExpectedAt5Pct.toFixed(1)}% | ${r.confusionAt1Pct.toFixed(1)}% |`,
    );
  }

  for (const r of report.results.filter((x) => !x.supported && x.error)) {
    lines.push("");
    lines.push(`> **\`${r.mode}\` note:** ${r.error}`);
  }

  const supported = report.results.filter((r) => r.supported);
  if (supported.length > 0 && supported[0].categoryBreakdown.length > 0) {
    lines.push("");
    lines.push(`## Category Breakdown`);
    lines.push("");
    lines.push(
      `| Category | Count | ${supported.map((r) => `\`${r.mode}\` R@1 / All@5 / MRR`).join(" | ")} |`,
    );
    lines.push(`| :--- | :---: | ${supported.map(() => ":---:").join(" | ")} |`);

    for (const cat of supported[0].categoryBreakdown) {
      const cells = supported.map((r) => {
        const b = r.categoryBreakdown.find((x) => x.category === cat.category)!;
        return `${b.recallAt1Pct.toFixed(0)}% / ${b.allExpectedAt5Pct.toFixed(0)}% / ${b.mrr.toFixed(2)}`;
      });
      lines.push(`| \`${cat.category}\` | ${cat.count} | ${cells.join(" | ")} |`);
    }
  }

  lines.push("");
  lines.push(`## Per-Query Breakdown`);
  lines.push("");
  if (supported.length > 0) {
    const headerCols = supported.map((r) => `\`${r.mode}\` Top-1 (All@5)`).join(" | ");
    lines.push(`| Category | Query | Expected | ${headerCols} |`);
    lines.push(`| :--- | :--- | :--- | ${supported.map(() => ":---").join(" | ")} |`);

    for (let i = 0; i < report.cases.length; i++) {
      const tc = report.cases[i];
      const cells = supported.map((r) => {
        const c = r.caseResults[i];
        const mark = c.antiToolAt1 ? "🚫" : c.hitAt1 ? "✅" : c.hitAt3 ? "🟡@3" : c.hitAt5 ? "🟠@5" : "❌";
        const allMark = tc.expectedTools.length > 1 ? (c.allExpectedAt5 ? " [ALL✅]" : " [PARTIAL]") : "";
        return `${mark} \`${c.top5Tools[0] ?? "-"}\`${allMark}`;
      });
      lines.push(`| \`${tc.set}\` | ${tc.query} | \`${tc.expectedTools.join(", ")}\` | ${cells.join(" | ")} |`);
    }
  }

  return lines.join("\n") + "\n";
}
