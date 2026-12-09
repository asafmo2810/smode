import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeModelComparison,
  computeSummary,
  formatBenchmarkMarkdown,
  TaskModeRun,
} from "../src/bench/metrics.js";
import { createMockToolCatalog } from "../src/bench/mock-mcp-server.js";
import {
  buildLiveSystemPrompt,
  extractSearchDetail,
  isEmptySearchResult,
  runBenchmark,
} from "../src/bench/runner.js";
import { validateToolCall } from "../src/bench/schema-validator.js";
import { BENCH_TASKS } from "../src/bench/tasks.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("benchmark schema validator & timing metrics", () => {
  it("audits valid calls, missing required fields, type mismatches, enum errors, unknown params, and per-task distractors", () => {
    const catalog = createMockToolCatalog(15);
    const taskRequired = new Set(["get_user", "list_incidents"]);
    const toolMap = new Map(catalog.map((t) => [t.name, { inputSchema: t.inputSchema }]));

    const valid = validateToolCall("get_user", { userId: "usr_001" }, toolMap, taskRequired);
    expect(valid.toolExists).toBe(true);
    expect(valid.isDistractor).toBe(false);
    expect(valid.validParams).toBe(true);
    expect(valid.issues).toHaveLength(0);

    // Calling a core tool from a different task is a distractor for this task
    const crossTaskCore = validateToolCall("list_invoices", {}, toolMap, taskRequired);
    expect(crossTaskCore.toolExists).toBe(true);
    expect(crossTaskCore.isDistractor).toBe(true);
    expect(crossTaskCore.validParams).toBe(true);

    const missingReq = validateToolCall("get_user", {}, toolMap, taskRequired);
    expect(missingReq.validParams).toBe(false);
    expect(missingReq.issues[0].reason).toBe("missing_required");

    const badType = validateToolCall("list_invoices", { limit: "ten" }, toolMap, taskRequired);
    expect(badType.validParams).toBe(false);
    expect(badType.issues[0].reason).toBe("invalid_type");

    const badEnum = validateToolCall("list_incidents", { status: "archived" }, toolMap, taskRequired);
    expect(badEnum.validParams).toBe(false);
    expect(badEnum.issues[0].reason).toBe("invalid_enum");

    const unknownParam = validateToolCall(
      "get_user",
      { userId: "usr_001", extraField: true },
      toolMap,
      taskRequired,
    );
    expect(unknownParam.validParams).toBe(false);
    expect(unknownParam.issues[0].reason).toBe("unknown_param");

    const distractorTool = catalog.find((t) => !taskRequired.has(t.name) && t.name === "get_user_permissions")!;
    const distractor = validateToolCall(
      distractorTool.name,
      { userId: "usr_001" },
      toolMap,
      taskRequired,
    );
    expect(distractor.toolExists).toBe(true);
    expect(distractor.isDistractor).toBe(true);
    expect(distractor.validParams).toBe(true);
  });

  it("enforces runbook tool execution in conditional_alerts_runbook when trace is supplied", () => {
    const task = BENCH_TASKS.find((t) => t.id === "conditional_alerts_runbook")!;
    expect(task.verify(task.expectedAnswer)).toBe(true);
    expect(task.verify(task.expectedAnswer, { calledTools: ["list_system_alerts"] })).toBe(false);
    expect(
      task.verify(task.expectedAnswer, {
        calledTools: [
          "list_system_alerts",
          "get_service_runbook",
          "get_service_runbook",
          "get_service_runbook",
        ],
      }),
    ).toBe(true);
  });

  it("injects MCP server instructions into live system prompts and detects empty search / detail tiers", () => {
    const withInstr = buildLiveSystemPrompt(
      "smode",
      'smode wraps servers. Use detail="toc" to browse.',
    );
    expect(withInstr).toContain('detail="toc"');
    expect(withInstr).toContain("reply with ONLY the final JSON value.");

    const fallback = buildLiveSystemPrompt("smode");
    expect(fallback).toContain('detail="toc"');

    expect(isEmptySearchResult('No exact matches for "foo". Closest tools:')).toBe(true);
    expect(isEmptySearchResult('No direct matches for "foo" across 103 tools.')).toBe(true);
    expect(isEmptySearchResult('Unknown server "nope". Available servers (5):')).toBe(true);
    expect(isEmptySearchResult("Matched 2 of 2 tools (total catalog: 103):")).toBe(false);

    expect(extractSearchDetail({ detail: "toc" })).toBe("toc");
    expect(extractSearchDetail({ detail: "schema" })).toBe("schema");
    expect(extractSearchDetail({})).toBe("signatures");
  });

  it("collects timing breakdown, strict param validity, and TOC/discovery metrics across offline runs", async () => {
    const outDir = await mkdtemp(path.join(os.tmpdir(), "smode-bench-test-"));
    tempDirs.push(outDir);

    const { report } = await runBenchmark({
      mode: "offline",
      scales: [15, 30],
      outDir,
    });

    expect(report.summary.nativeAvgTotalMs).toBeGreaterThan(0);
    expect(report.summary.smodeAvgTotalMs).toBeGreaterThan(0);
    expect(report.summary.smodeAvgSearchMs).toBeGreaterThan(0);
    expect(report.summary.smodeAvgSandboxMs).toBeGreaterThan(0);
    expect(report.summary.simWallTimeReductionPct).toBeGreaterThan(0);
    expect(report.summary.nativeValidSchemaParamPct).toBe(100);
    expect(report.summary.smodeValidSchemaParamPct).toBe(100);
    expect(report.summary.nativeDistractorRatePct).toBe(0);
    expect(report.summary.smodeDistractorRatePct).toBe(0);
    expect(report.summary.smodeAvgSearchFullRecallPct).toBeGreaterThan(0);
    expect(report.summary.smodeAvgTurnsToFirstExecute).toBe(2);
    expect(report.summary.smodeExecuteErrorRatePct).toBe(0);

    const smodeRun = report.runs.find((r) => r.mode === "smode" && r.toolCount === 30)!;
    expect(smodeRun.searchCallsByDetail).toEqual({ toc: 0, signatures: 1, summary: 0, schema: 0 });
    expect(smodeRun.executeCalls).toBe(1);
    expect(smodeRun.executeErrors).toBe(0);

    const md = formatBenchmarkMarkdown(report);
    expect(md).toContain("Input Schema Param Validity");
    expect(md).toContain("Measured Avg Wall Time (ms)");
    expect(md).toContain("Est. E2E Time w/ Small LLM (ms)");
    expect(md).toContain("TOC Browse Share / Turns to 1st Execute");
  }, 15_000);

  it("excludes infraError timeout runs and aggregates TOC/full-recall/execute metrics", () => {
    const baseRun: TaskModeRun = {
      taskId: "t1",
      taskName: "Task 1",
      mode: "smode",
      modelLabel: "test-model",
      toolCount: 100,
      passed: true,
      initialSchemaTokens: 400,
      initialSchemaBytes: 1200,
      cumulativeInputTokens: 2000,
      outputTokens: 200,
      llmTurns: 4,
      llmToolCalls: 3,
      upstreamMcpCalls: 2,
      toolSelectionAccuracy: 1,
      validToolNameRate: 1,
      validInputSchemaRate: 1,
      distractorHitRate: 0,
      paramValidationIssues: 0,
      searchCalls: 2,
      searchCallsByDetail: { toc: 1, signatures: 1, summary: 0, schema: 0 },
      emptySearchCalls: 0,
      searchHitRate: 0.5,
      searchFullRecall: 1,
      turnsToFirstExecute: 3,
      executeCalls: 2,
      executeErrors: 1,
      schemaErrors: 1,
      upstreamRawBytes: 5000,
      llmContextReturnBytes: 100,
      payloadCompressionRatio: 50,
      latencyMs: { total: 1000, llm: 900, search: 20, sandbox: 30, upstream: 50 },
      simulatedEndToEndMs: 1000,
      estimatedCostUsd: 0.01,
    };

    const runs: TaskModeRun[] = [
      { ...baseRun, mode: "native", cumulativeInputTokens: 10000, passed: true },
      baseRun,
      {
        ...baseRun,
        taskId: "t2",
        taskName: "Task 2",
        passed: false,
        cumulativeInputTokens: 0,
        toolSelectionAccuracy: 0,
        validInputSchemaRate: 0,
        infraError: true,
        error: "The operation was aborted due to timeout",
      },
    ];

    const summary = computeSummary(runs, 100);
    expect(summary.smodePassRatePct).toBe(100);
    expect(summary.smodeToolAccuracyPct).toBe(100);
    expect(summary.smodeAvgSearchFullRecallPct).toBe(100);
    expect(summary.smodeTocSearchRatePct).toBe(50);
    expect(summary.smodeAvgTurnsToFirstExecute).toBe(3);
    expect(summary.smodeExecuteErrorRatePct).toBe(50);
    expect(summary.excludedInfraErrors).toEqual({ native: 0, smode: 1 });

    const comparison = computeModelComparison(runs, 100);
    const smodeRow = comparison.find((r) => r.mode === "smode")!;
    expect(smodeRow.passRatePct).toBe(100);
    expect(smodeRow.avgCumulativeTokens).toBe(2000);
    expect(smodeRow.searchFullRecallPct).toBe(100);
    expect(smodeRow.tocSearchRatePct).toBe(50);
  });
});
