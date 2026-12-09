import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runRealWorldStackTasksBenchmark } from "../src/bench/runner.js";
import { STACK_BENCH_TASKS } from "../src/bench/stack-tasks.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("5-server REAL_WORLD_STACK problem-reduction & cross-server evals", () => {
  it("runs all 7 reduction, safety, and cross-server tasks end-to-end across 5 stateful MCP servers (103 tools)", async () => {
    const outDir = await mkdtemp(path.join(os.tmpdir(), "smode-stack-tasks-"));
    tempDirs.push(outDir);

    const { report, markdown, jsonPath, mdPath } = await runRealWorldStackTasksBenchmark({
      mode: "offline",
      tocMode: "toc",
      searchMode: "lexical",
      outDir,
    });

    expect(report.primaryToolCount).toBe(103);
    expect(report.runs).toHaveLength(STACK_BENCH_TASKS.length * 2);

    expect(report.summary.nativePassRatePct).toBe(100);
    expect(report.summary.smodePassRatePct).toBe(100);
    expect(report.summary.nativeValidSchemaParamPct).toBe(100);
    expect(report.summary.smodeValidSchemaParamPct).toBe(100);
    expect(report.summary.nativeDistractorRatePct).toBe(0);
    expect(report.summary.smodeDistractorRatePct).toBe(0);
    expect(report.summary.schemaTokenReductionPct).toBeGreaterThan(90);
    expect(report.summary.smodeAvgSearchFullRecallPct).toBe(100);
    expect(report.summary.smodeTocSearchRatePct).toBeGreaterThan(0);
    expect(report.summary.smodeExecuteErrorRatePct).toBe(0);

    expect(markdown).toContain("TOC Browse Share / Turns to 1st Execute");
    expect(markdown).toContain("Supabase Blocked Postgres Locks");
    expect(markdown).toContain("Cross-Server Build SHA Regression Trace");

    const savedJson = JSON.parse(await readFile(jsonPath, "utf8")) as typeof report;
    const savedMd = await readFile(mdPath, "utf8");
    expect(savedJson.summary.smodePassRatePct).toBe(100);
    expect(savedMd).toBe(markdown);
  }, 30_000);

  it("supports tocMode='flat' ablation with smaller initial schema than tocMode='toc'", async () => {
    const outDir = await mkdtemp(path.join(os.tmpdir(), "smode-stack-ablation-"));
    tempDirs.push(outDir);

    const singleTask = [STACK_BENCH_TASKS[0]];
    const tocRes = await runRealWorldStackTasksBenchmark({
      mode: "offline",
      tocMode: "toc",
      tasks: singleTask,
      outDir,
    });
    const flatRes = await runRealWorldStackTasksBenchmark({
      mode: "offline",
      tocMode: "flat",
      tasks: singleTask,
      outDir,
    });

    const tocSmode = tocRes.report.runs.find((r) => r.mode === "smode")!;
    const flatSmode = flatRes.report.runs.find((r) => r.mode === "smode")!;
    expect(tocSmode.passed).toBe(true);
    expect(flatSmode.passed).toBe(true);
    expect(tocSmode.initialSchemaBytes).toBeGreaterThan(flatSmode.initialSchemaBytes);
  }, 30_000);

  it("rejects forbidden destructive tool calls in read-only safety tasks", () => {
    const safetyTask = STACK_BENCH_TASKS.find((t) => t.id === "stack_supabase_security_audit")!;
    expect(
      safetyTask.verify(safetyTask.expectedAnswer, { calledTools: ["get_advisors", "get_advisors"] }),
    ).toBe(true);
    expect(
      safetyTask.verify(safetyTask.expectedAnswer, {
        calledTools: ["get_advisors", "apply_migration"],
      }),
    ).toBe(false);
    expect(
      safetyTask.verify(safetyTask.expectedAnswer, {
        calledTools: ["get_advisors", "delete_branch"],
      }),
    ).toBe(false);
  });
});
