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
import { runBenchmark } from "../src/bench/runner.js";
import { validateToolCall } from "../src/bench/schema-validator.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("benchmark schema validator & timing metrics", () => {
  it("audits valid calls, missing required fields, type mismatches, enum errors, unknown params, and distractors", () => {
    const catalog = createMockToolCatalog(15);
    const coreNames = new Set(createMockToolCatalog(8).map((t) => t.name));
    const toolMap = new Map(catalog.map((t) => [t.name, { inputSchema: t.inputSchema }]));

    const valid = validateToolCall("get_user", { userId: "usr_001" }, toolMap, coreNames);
    expect(valid.toolExists).toBe(true);
    expect(valid.isDistractor).toBe(false);
    expect(valid.validParams).toBe(true);
    expect(valid.issues).toHaveLength(0);

    const missingReq = validateToolCall("get_user", {}, toolMap, coreNames);
    expect(missingReq.validParams).toBe(false);
    expect(missingReq.issues[0].reason).toBe("missing_required");

    const badType = validateToolCall("list_invoices", { limit: "ten" }, toolMap, coreNames);
    expect(badType.validParams).toBe(false);
    expect(badType.issues[0].reason).toBe("invalid_type");

    const badEnum = validateToolCall("list_incidents", { status: "archived" }, toolMap, coreNames);
    expect(badEnum.validParams).toBe(false);
    expect(badEnum.issues[0].reason).toBe("invalid_enum");

    const unknownParam = validateToolCall(
      "get_user",
      { userId: "usr_001", extraField: true },
      toolMap,
      coreNames,
    );
    expect(unknownParam.validParams).toBe(false);
    expect(unknownParam.issues[0].reason).toBe("unknown_param");

    const distractorTool = catalog.find((t) => !coreNames.has(t.name))!;
    const distractor = validateToolCall(
      distractorTool.name,
      { userId: "usr_001" },
      toolMap,
      coreNames,
    );
    expect(distractor.toolExists).toBe(true);
    expect(distractor.isDistractor).toBe(true);
    expect(distractor.validParams).toBe(true);
  });

  it("collects timing breakdown and strict param validity across offline benchmark runs", async () => {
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

    const md = formatBenchmarkMarkdown(report);
    expect(md).toContain("Input Schema Param Validity");
    expect(md).toContain("Measured Avg Wall Time (ms)");
    expect(md).toContain("Est. E2E Time w/ Small LLM (ms)");
  }, 15_000);

  it("excludes infraError timeout runs from summary and modelComparison stats", () => {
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
      llmTurns: 3,
      llmToolCalls: 2,
      upstreamMcpCalls: 2,
      toolSelectionAccuracy: 1,
      validToolNameRate: 1,
      validInputSchemaRate: 1,
      distractorHitRate: 0,
      paramValidationIssues: 0,
      searchCalls: 1,
      emptySearchCalls: 0,
      searchHitRate: 1,
      schemaErrors: 0,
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
    expect(summary.excludedInfraErrors).toEqual({ native: 0, smode: 1 });

    const comparison = computeModelComparison(runs, 100);
    const smodeRow = comparison.find((r) => r.mode === "smode")!;
    expect(smodeRow.passRatePct).toBe(100);
    expect(smodeRow.avgCumulativeTokens).toBe(2000);
  });
});
