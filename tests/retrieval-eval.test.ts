import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatRetrievalEvalMarkdown,
  RETRIEVAL_EVAL_CASES,
  runRetrievalEval,
  runRetrievalEvalBenchmark,
} from "../src/bench/retrieval-eval.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("offline TOC & retrieval discovery eval on REAL_WORLD_STACK", () => {
  it("achieves 100% reduction-primitive visibility in Tier 1 TOC and 100% Tier 2 TOC recall with >95% schema reduction", () => {
    const report = runRetrievalEval();

    expect(report.catalog.servers).toBe(5);
    expect(report.catalog.tools).toBe(103);
    expect(report.catalog.tier1CharReductionPct).toBeGreaterThan(95);

    expect(report.summary.totalCases).toBe(RETRIEVAL_EVAL_CASES.length);
    expect(report.summary.reductionTier1VisibilityPct).toBe(100);
    expect(report.summary.reductionTier2TocRecallPct).toBe(100);
    expect(report.summary.overallTier2TocRecallPct).toBe(100);

    // Direct and cross-server keyword queries should rank well under BM25F
    expect(report.summary.directBm25RecallAt5Pct).toBeGreaterThanOrEqual(80);
    expect(report.summary.directBm25RecallAt10Pct).toBe(100);
    expect(report.summary.crossServerBm25RecallAt10Pct).toBe(100);

    // Reduction cases demonstrate the gap that TOC closes (raw BM25F misses several)
    expect(report.summary.reductionTier1VisibilityPct).toBeGreaterThan(
      report.summary.reductionBm25RecallAt5Pct,
    );
  });

  it("formats markdown and persists JSON/Markdown reports via runRetrievalEvalBenchmark", async () => {
    const outDir = await mkdtemp(path.join(os.tmpdir(), "smode-retrieval-eval-"));
    tempDirs.push(outDir);

    const { report, markdown, jsonPath, mdPath } = await runRetrievalEvalBenchmark(outDir);

    expect(markdown).toContain("# TOC & Retrieval Discovery Eval");
    expect(markdown).toContain("Problem-Reduction — Tier 1 TOC Primitive Visibility");
    expect(markdown).toContain("reduction_css_hidden_button");

    const savedJson = JSON.parse(await readFile(jsonPath, "utf8")) as typeof report;
    const savedMd = await readFile(mdPath, "utf8");
    expect(savedJson.summary.overallTier2TocRecallPct).toBe(100);
    expect(savedMd).toBe(formatRetrievalEvalMarkdown(report));
  });
});
