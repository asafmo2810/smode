import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createSearchBackend, SearchMode } from "../search/index.js";
import { UpstreamToolInfo } from "../upstream/manager.js";
import { createMockToolCatalog } from "./mock-mcp-server.js";

export interface SearchEvalCase {
  id: string;
  set: "A_task" | "B_unseen";
  query: string;
  expectedTools: string[];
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

export interface SearchBackendBenchResult {
  mode: SearchMode;
  supported: boolean;
  error?: string;
  loadTimeMs: number;
  rssDeltaMb: number;
  avgQueryMs: number;
  p95QueryMs: number;
  recallAt1Pct: number;
  recallAt3Pct: number;
  recallAt5Pct: number;
  setARecallAt3Pct: number;
  setBRecallAt3Pct: number;
  caseResults: Array<{
    id: string;
    set: "A_task" | "B_unseen";
    query: string;
    expectedTools: string[];
    top5Tools: string[];
    hitAt1: boolean;
    hitAt3: boolean;
    hitAt5: boolean;
    latencyMs: number;
  }>;
}

export interface SearchComparisonReport {
  generatedAt: string;
  toolCount: number;
  queryCount: number;
  results: SearchBackendBenchResult[];
}

function p95(nums: number[]): number {
  if (nums.length === 0) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

export async function runSearchBenchmark(opts: {
  modes?: SearchMode[];
  toolCount?: number;
  outDir?: string;
  layaUrl?: string;
} = {}): Promise<{
  report: SearchComparisonReport;
  jsonPath: string;
  mdPath: string;
}> {
  const modes: SearchMode[] =
    opts.modes && opts.modes.length > 0 ? opts.modes : ["bm25", "embedding", "reranker", "laya"];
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
      // Warm-up call (populates cached tool embeddings once so query latencies reflect steady state)
      await backend.rank(tools, "warmup check", 5);

      const caseResults: SearchBackendBenchResult["caseResults"] = [];
      for (const tc of SEARCH_EVAL_CASES) {
        const t0 = performance.now();
        const ranked = await backend.rank(tools, tc.query, 5);
        const dt = performance.now() - t0;
        const top5 = ranked.map((r) => r.tool.name);
        const hitAt1 = tc.expectedTools.some((e) => top5.slice(0, 1).includes(e));
        const hitAt3 = tc.expectedTools.some((e) => top5.slice(0, 3).includes(e));
        const hitAt5 = tc.expectedTools.some((e) => top5.slice(0, 5).includes(e));
        caseResults.push({
          id: tc.id,
          set: tc.set,
          query: tc.query,
          expectedTools: tc.expectedTools,
          top5Tools: top5,
          hitAt1,
          hitAt3,
          hitAt5,
          latencyMs: dt,
        });
      }

      const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
      const setA = caseResults.filter((c) => c.set === "A_task");
      const setB = caseResults.filter((c) => c.set === "B_unseen");

      results.push({
        mode,
        supported: true,
        loadTimeMs: initMetrics.loadTimeMs,
        rssDeltaMb: initMetrics.rssDeltaMb,
        avgQueryMs: avg(caseResults.map((c) => c.latencyMs)),
        p95QueryMs: p95(caseResults.map((c) => c.latencyMs)),
        recallAt1Pct: avg(caseResults.map((c) => (c.hitAt1 ? 100 : 0))),
        recallAt3Pct: avg(caseResults.map((c) => (c.hitAt3 ? 100 : 0))),
        recallAt5Pct: avg(caseResults.map((c) => (c.hitAt5 ? 100 : 0))),
        setARecallAt3Pct: avg(setA.map((c) => (c.hitAt3 ? 100 : 0))),
        setBRecallAt3Pct: avg(setB.map((c) => (c.hitAt3 ? 100 : 0))),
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
        recallAt1Pct: 0,
        recallAt3Pct: 0,
        recallAt5Pct: 0,
        setARecallAt3Pct: 0,
        setBRecallAt3Pct: 0,
        caseResults: [],
      });
    }
  }

  const report: SearchComparisonReport = {
    generatedAt: new Date().toISOString(),
    toolCount,
    queryCount: SEARCH_EVAL_CASES.length,
    results,
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const jsonPath = path.join(outDir, `bench-search-${stamp}.json`);
  const mdPath = path.join(outDir, `bench-search-${stamp}.md`);
  await writeFile(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  await writeFile(mdPath, formatSearchComparisonMarkdown(report), "utf8");

  return { report, jsonPath, mdPath };
}

export function formatSearchComparisonMarkdown(report: SearchComparisonReport): string {
  const lines: string[] = [];
  lines.push(`# \`smode\` Local Search Backend Comparison`);
  lines.push("");
  lines.push(`- **Generated:** ${report.generatedAt}`);
  lines.push(`- **Catalog Size:** ${report.toolCount} tools (8 core + 16 near-miss distractors + ${Math.max(0, report.toolCount - 24)} orthogonal)`);
  lines.push(`- **Eval Queries:** ${report.queryCount} (5 indirect task prompts + 7 unseen zero-synonym queries)`);
  lines.push("");
  lines.push(`## Summary Comparison`);
  lines.push("");
  lines.push(
    `| Backend | Status | Load Time | RSS Delta | Avg / P95 Query | Recall@1 | Recall@3 | Recall@5 | Set A@3 | Unseen Set B@3 |`,
  );
  lines.push(`| :--- | :---: | ---: | ---: | :---: | :---: | :---: | :---: | :---: | :---: |`);

  for (const r of report.results) {
    if (!r.supported) {
      lines.push(
        `| \`${r.mode}\` | ⚠️ unsupported | — | — | — | — | — | — | — | — |`,
      );
      continue;
    }
    lines.push(
      `| \`${r.mode}\` | ✅ | ${r.loadTimeMs.toFixed(0)} ms | ${r.rssDeltaMb.toFixed(1)} MB | ${r.avgQueryMs.toFixed(1)} / ${r.p95QueryMs.toFixed(1)} ms | ${r.recallAt1Pct.toFixed(1)}% | ${r.recallAt3Pct.toFixed(1)}% | ${r.recallAt5Pct.toFixed(1)}% | ${r.setARecallAt3Pct.toFixed(1)}% | ${r.setBRecallAt3Pct.toFixed(1)}% |`,
    );
  }

  for (const r of report.results.filter((x) => !x.supported && x.error)) {
    lines.push("");
    lines.push(`> **\`${r.mode}\` note:** ${r.error}`);
  }

  lines.push("");
  lines.push(`## Per-Query Breakdown (Unseen Set B & Set A)`);
  lines.push("");
  const supported = report.results.filter((r) => r.supported);
  if (supported.length > 0) {
    const headerCols = supported.map((r) => `\`${r.mode}\` Top-1 (ms)`).join(" | ");
    lines.push(`| Query | Expected | ${headerCols} |`);
    lines.push(`| :--- | :--- | ${supported.map(() => ":---").join(" | ")} |`);

    for (let i = 0; i < SEARCH_EVAL_CASES.length; i++) {
      const tc = SEARCH_EVAL_CASES[i];
      const cells = supported.map((r) => {
        const c = r.caseResults[i];
        const mark = c.hitAt1 ? "✅" : c.hitAt3 ? "🟡@3" : "❌";
        return `${mark} \`${c.top5Tools[0] ?? "-"}\` (${c.latencyMs.toFixed(1)}ms)`;
      });
      lines.push(`| ${tc.query} | \`${tc.expectedTools.join(" / ")}\` | ${cells.join(" | ")} |`);
    }
  }

  return lines.join("\n") + "\n";
}
