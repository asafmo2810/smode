import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  createEmptyStats,
  estimateTokensSaved,
  formatStatsCard,
  formatStatsShareMarkdown,
  getDefaultStatsPath,
  loadStats,
  mergeStats,
  recordExecutionStats,
  recordSearchStats,
  resetStats,
  resolveStatsPathFromRegistry,
  safeRecordExecutionStats,
  safeRecordSearchStats,
  saveStats,
} from "../src/stats.js";
import type { SmodeStats } from "../src/stats.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "smode-stats-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("stats path helpers", () => {
  it("resolves project and global default stats paths", () => {
    expect(getDefaultStatsPath("project", "/tmp/my-proj", "/tmp/my-home")).toBe(
      path.join("/tmp/my-proj", ".smode", "stats.json"),
    );
    expect(getDefaultStatsPath("global", "/tmp/my-proj", "/tmp/my-home")).toBe(
      path.join("/tmp/my-home", ".smode", "stats.json"),
    );
  });

  it("derives stats path from registry path or falls back to default", () => {
    expect(resolveStatsPathFromRegistry("/custom/dir/.smode/registry.json")).toBe(
      path.join("/custom/dir/.smode", "stats.json"),
    );
    expect(
      resolveStatsPathFromRegistry(undefined, "global", "/tmp/proj", "/tmp/home"),
    ).toBe(path.join("/tmp/home", ".smode", "stats.json"));
  });
});

describe("stats persistence and recovery", () => {
  it("returns empty stats when file does not exist", async () => {
    const dir = await makeTempDir();
    const statsPath = path.join(dir, ".smode", "stats.json");

    const loaded = await loadStats(statsPath);
    expect(loaded.version).toBe(1);
    expect(loaded.totalExecutions).toBe(0);
    expect(loaded.totalSearchCalls).toBe(0);
    expect(loaded.totalUpstreamCalls).toBe(0);
    expect(loaded.batchedExecutions).toBe(0);
    expect(loaded.totalUpstreamRawBytes).toBe(0);
    expect(loaded.totalReturnedBytes).toBe(0);
    expect(loaded.estimatedTokensSaved).toBe(0);
    expect(loaded.byServer).toEqual({});
  });

  it("recovers gracefully from corrupt or malformed JSON files", async () => {
    const dir = await makeTempDir();
    const statsPath = path.join(dir, "stats.json");

    for (const badContent of ["{not valid json", "null", "[]", '"string"', "42"]) {
      await writeFile(statsPath, badContent, "utf8");
      const loaded = await loadStats(statsPath);
      expect(loaded.version).toBe(1);
      expect(loaded.totalExecutions).toBe(0);
      expect(loaded.byServer).toEqual({});
    }

    // Partial/invalid fields should be sanitized
    await writeFile(
      statsPath,
      JSON.stringify({
        version: 99,
        firstSeenAt: "2026-01-01T00:00:00.000Z",
        totalExecutions: -5,
        totalSearchCalls: "bad",
        totalUpstreamCalls: 3,
        byServer: {
          github: { calls: 2, rawBytes: 4000, returnedBytes: "oops", errors: -1 },
          __proto__: { calls: 999, rawBytes: 999, returnedBytes: 0, errors: 0 },
          constructor: { calls: 999, rawBytes: 999, returnedBytes: 0, errors: 0 },
        },
      }),
      "utf8",
    );
    const sanitized = await loadStats(statsPath);
    expect(sanitized.version).toBe(1);
    expect(sanitized.firstSeenAt).toBe("2026-01-01T00:00:00.000Z");
    expect(sanitized.totalExecutions).toBe(0);
    expect(sanitized.totalSearchCalls).toBe(0);
    expect(sanitized.totalUpstreamCalls).toBe(3);
    expect(Object.keys(sanitized.byServer)).toEqual(["github"]);
    expect(sanitized.byServer.github).toEqual({
      calls: 2,
      rawBytes: 4000,
      returnedBytes: 0,
      errors: 0,
    });
  });

  it("saves atomically, creates parent dirs, and leaves no temp files behind", async () => {
    const dir = await makeTempDir();
    const statsDir = path.join(dir, "nested", ".smode");
    const statsPath = path.join(statsDir, "stats.json");

    const initial = createEmptyStats("2026-02-01T10:00:00.000Z");
    initial.totalExecutions = 4;
    await saveStats(statsPath, initial);

    const files = await readdir(statsDir);
    expect(files).toEqual(["stats.json"]);

    const raw = JSON.parse(await readFile(statsPath, "utf8")) as SmodeStats;
    expect(raw.totalExecutions).toBe(4);
    expect(raw.firstSeenAt).toBe("2026-02-01T10:00:00.000Z");
  });

  it("resets stats cleanly and is idempotent when missing", async () => {
    const dir = await makeTempDir();
    const statsPath = path.join(dir, "stats.json");

    await recordSearchStats(statsPath);
    expect((await loadStats(statsPath)).totalSearchCalls).toBe(1);

    await resetStats(statsPath);
    expect((await loadStats(statsPath)).totalSearchCalls).toBe(0);

    // Calling reset again on missing file should not throw
    await expect(resetStats(statsPath)).resolves.toBeUndefined();
  });
});

describe("recording executions and searches", () => {
  it("records executions, detects batches, computes token savings, and tracks per-server stats", async () => {
    const dir = await makeTempDir();
    const statsPath = path.join(dir, ".smode", "stats.json");

    // Single upstream call -> NOT batched
    const after1 = await recordExecutionStats(statsPath, {
      upstreamCalls: 1,
      upstreamRawBytes: 10_000,
      returnedBytes: 1_000,
      perServer: {
        github: { calls: 1, rawBytes: 10_000, returnedBytes: 1_000, errors: 0 },
      },
    });
    expect(after1.totalExecutions).toBe(1);
    expect(after1.totalUpstreamCalls).toBe(1);
    expect(after1.batchedExecutions).toBe(0);
    expect(after1.totalUpstreamRawBytes).toBe(10_000);
    expect(after1.totalReturnedBytes).toBe(1_000);
    expect(after1.estimatedTokensSaved).toBe(Math.ceil((10_000 - 1_000) / 4));
    expect(after1.byServer.github).toEqual({
      calls: 1,
      rawBytes: 10_000,
      returnedBytes: 1_000,
      errors: 0,
    });

    // Multi upstream call -> batched
    const after2 = await recordExecutionStats(statsPath, {
      upstreamCalls: 4,
      upstreamRawBytes: 50_003,
      returnedBytes: 500,
      perServer: {
        github: { calls: 2, rawBytes: 30_000, returnedBytes: 300, errors: 1 },
        linear: { calls: 2, rawBytes: 20_003, returnedBytes: 200 },
      },
    });
    expect(after2.totalExecutions).toBe(2);
    expect(after2.totalUpstreamCalls).toBe(5);
    expect(after2.batchedExecutions).toBe(1);
    expect(after2.totalUpstreamRawBytes).toBe(60_003);
    expect(after2.totalReturnedBytes).toBe(1_500);
    expect(after2.estimatedTokensSaved).toBe(
      estimateTokensSaved(10_000, 1_000) + estimateTokensSaved(50_003, 500),
    );
    expect(after2.byServer.github).toEqual({
      calls: 3,
      rawBytes: 40_000,
      returnedBytes: 1_300,
      errors: 1,
    });
    expect(after2.byServer.linear).toEqual({
      calls: 2,
      rawBytes: 20_003,
      returnedBytes: 200,
      errors: 0,
    });

    // Returned larger than raw -> 0 tokens saved (never negative)
    const after3 = await recordExecutionStats(statsPath, {
      upstreamCalls: 0,
      upstreamRawBytes: 100,
      returnedBytes: 500,
    });
    expect(after3.totalExecutions).toBe(3);
    expect(after3.batchedExecutions).toBe(1);
    expect(after3.estimatedTokensSaved).toBe(after2.estimatedTokensSaved);
  });

  it("records search calls and preserves firstSeenAt across updates", async () => {
    const dir = await makeTempDir();
    const statsPath = path.join(dir, "stats.json");

    const first = await recordSearchStats(statsPath);
    expect(first.totalSearchCalls).toBe(1);

    const second = await recordSearchStats(statsPath);
    expect(second.totalSearchCalls).toBe(2);
    expect(second.firstSeenAt).toBe(first.firstSeenAt);
  });

  it("handles concurrent in-process updates without losing increments", async () => {
    const dir = await makeTempDir();
    const statsPath = path.join(dir, "stats.json");

    await Promise.all([
      recordSearchStats(statsPath),
      recordSearchStats(statsPath),
      recordExecutionStats(statsPath, {
        upstreamCalls: 2,
        upstreamRawBytes: 4_000,
        returnedBytes: 400,
        perServer: { github: { calls: 2, rawBytes: 4_000, returnedBytes: 400 } },
      }),
      recordExecutionStats(statsPath, {
        upstreamCalls: 3,
        upstreamRawBytes: 8_000,
        returnedBytes: 800,
        perServer: { github: { calls: 3, rawBytes: 8_000, returnedBytes: 800 } },
      }),
    ]);

    const final = await loadStats(statsPath);
    expect(final.totalSearchCalls).toBe(2);
    expect(final.totalExecutions).toBe(2);
    expect(final.totalUpstreamCalls).toBe(5);
    expect(final.batchedExecutions).toBe(2);
    expect(final.byServer.github.calls).toBe(5);
  });

  it("keeps every stats increment written by separate processes", async () => {
    const dir = await makeTempDir();
    const statsPath = path.join(dir, "stats.json");
    const statsModuleUrl = new URL("../dist/stats.js", import.meta.url).href;
    const worker = `
      import { recordSearchStats } from ${JSON.stringify(statsModuleUrl)};
      for (let index = 0; index < 25; index++) await recordSearchStats(process.argv[1]);
    `;
    const runNode = promisify(execFile);
    await Promise.all(Array.from({ length: 4 }, () =>
      runNode(process.execPath, ["--input-type=module", "-e", worker, statsPath]),
    ));

    expect((await loadStats(statsPath)).totalSearchCalls).toBe(100);
    expect(await readdir(dir)).toEqual(["stats.json"]);
  });

  it("can reset after the process holding the stats lock has exited", async () => {
    const dir = await makeTempDir();
    const statsPath = path.join(dir, "stats.json");
    await recordSearchStats(statsPath);
    const { stdout } = await promisify(execFile)(process.execPath, ["-p", "process.pid"]);
    const lockPath = `${statsPath}.lock`;
    await mkdir(lockPath);
    await writeFile(path.join(lockPath, `pid-${stdout.trim()}-dead`), "");

    await resetStats(statsPath);

    expect(await readdir(dir)).toEqual([]);
  });

  it("swallows filesystem errors in safeRecord helpers", async () => {
    const dir = await makeTempDir();
    // Create a regular file where a directory is expected so mkdir/write fails
    const blockerFile = path.join(dir, "not-a-dir");
    await writeFile(blockerFile, "x", "utf8");
    const impossiblePath = path.join(blockerFile, "stats.json");

    const execRes = await safeRecordExecutionStats(impossiblePath, {
      upstreamCalls: 1,
      upstreamRawBytes: 1000,
      returnedBytes: 100,
    });
    expect(execRes).toBeUndefined();

    const searchRes = await safeRecordSearchStats(impossiblePath);
    expect(searchRes).toBeUndefined();
  });
});

describe("mergeStats", () => {
  it("returns empty stats for an empty list", () => {
    const merged = mergeStats([]);
    expect(merged.version).toBe(1);
    expect(merged.totalExecutions).toBe(0);
    expect(merged.byServer).toEqual({});
  });

  it("combines project and global stats without mutating inputs", () => {
    const project: SmodeStats = {
      version: 1,
      firstSeenAt: "2026-03-01T00:00:00.000Z",
      lastUpdatedAt: "2026-03-10T12:00:00.000Z",
      totalExecutions: 10,
      totalSearchCalls: 4,
      totalUpstreamCalls: 25,
      batchedExecutions: 7,
      totalUpstreamRawBytes: 500_000,
      totalReturnedBytes: 5_000,
      estimatedTokensSaved: 123_750,
      byServer: {
        github: { calls: 15, rawBytes: 300_000, returnedBytes: 3_000, errors: 1 },
        postgres: { calls: 10, rawBytes: 200_000, returnedBytes: 2_000, errors: 0 },
      },
    };
    const global: SmodeStats = {
      version: 1,
      firstSeenAt: "2026-02-15T00:00:00.000Z",
      lastUpdatedAt: "2026-03-12T18:00:00.000Z",
      totalExecutions: 20,
      totalSearchCalls: 9,
      totalUpstreamCalls: 60,
      batchedExecutions: 15,
      totalUpstreamRawBytes: 1_500_000,
      totalReturnedBytes: 10_000,
      estimatedTokensSaved: 372_500,
      byServer: {
        github: { calls: 40, rawBytes: 1_000_000, returnedBytes: 6_000, errors: 2 },
        linear: { calls: 20, rawBytes: 500_000, returnedBytes: 4_000, errors: 0 },
      },
    };
    const empty = createEmptyStats("2026-01-01T00:00:00.000Z");

    const merged = mergeStats([empty, project, global]);
    // Inactive empty entry should not override active firstSeenAt
    expect(merged.firstSeenAt).toBe("2026-02-15T00:00:00.000Z");
    expect(merged.lastUpdatedAt).toBe("2026-03-12T18:00:00.000Z");
    expect(merged.totalExecutions).toBe(30);
    expect(merged.totalSearchCalls).toBe(13);
    expect(merged.totalUpstreamCalls).toBe(85);
    expect(merged.batchedExecutions).toBe(22);
    expect(merged.totalUpstreamRawBytes).toBe(2_000_000);
    expect(merged.totalReturnedBytes).toBe(15_000);
    expect(merged.estimatedTokensSaved).toBe(496_250);
    expect(merged.byServer).toEqual({
      github: { calls: 55, rawBytes: 1_300_000, returnedBytes: 9_000, errors: 3 },
      postgres: { calls: 10, rawBytes: 200_000, returnedBytes: 2_000, errors: 0 },
      linear: { calls: 20, rawBytes: 500_000, returnedBytes: 4_000, errors: 0 },
    });

    // Inputs were not mutated
    expect(project.byServer.github.calls).toBe(15);
    expect(global.byServer.github.calls).toBe(40);
  });
});

describe("stats formatters", () => {
  const sampleStats: SmodeStats = {
    version: 1,
    firstSeenAt: "2026-03-01T00:00:00.000Z",
    lastUpdatedAt: "2026-03-15T00:00:00.000Z",
    totalExecutions: 42,
    totalSearchCalls: 19,
    totalUpstreamCalls: 128,
    batchedExecutions: 31,
    totalUpstreamRawBytes: 14_889_779, // ~14.2 MB
    totalReturnedBytes: 46_182, // ~45.1 KB
    estimatedTokensSaved: 3_710_900,
    byServer: {
      github: { calls: 70, rawBytes: 9_000_000, returnedBytes: 25_000, errors: 2 },
      linear: { calls: 30, rawBytes: 3_000_000, returnedBytes: 10_000, errors: 0 },
      postgres: { calls: 15, rawBytes: 2_000_000, returnedBytes: 6_000, errors: 0 },
      slack: { calls: 8, rawBytes: 600_000, returnedBytes: 3_000, errors: 0 },
      notion: { calls: 3, rawBytes: 200_000, returnedBytes: 1_500, errors: 0 },
      sentry: { calls: 2, rawBytes: 89_779, returnedBytes: 682, errors: 0 },
    },
  };

  it("formats an empty stats card with a friendly hint", () => {
    const empty = createEmptyStats("2026-03-01T00:00:00.000Z");
    const card = formatStatsCard(empty, { scopeLabel: "project" });
    expect(card).toContain("╭");
    expect(card).toContain("╰");
    expect(card).toContain("smode stats (project)");
    expect(card).toContain("No smode executions recorded yet");
    expect(card).toContain("smode enable");
  });

  it("formats a populated stats card with aligned borders, metrics, USD savings, and top 5 servers", () => {
    const card = formatStatsCard(sampleStats, { color: false, scopeLabel: "all" });
    const lines = card.split("\n");
    const widths = new Set(lines.map((line) => line.length));
    expect(widths.size).toBe(1);

    expect(card).toContain("smode stats (all)");
    expect(card).toContain("42 (31 batched, 74%)");
    expect(card).toContain("19");
    expect(card).toContain("128");
    expect(card).toContain("322.4x");
    expect(card).toContain("14.2 MB → 45.1 KB");
    expect(card).toContain("~3,710,900");
    expect(card).toContain("$11.13 @ $3/M");
    expect(card).toContain("$55.66 @ $15/M");
    expect(card).toContain("Top servers");
    expect(card).toContain("github");
    expect(card).toContain("2 err");
    expect(card).toContain("notion");
    // 6th server is truncated to top 5
    expect(card).not.toContain("sentry");
    expect(card).toContain("since 2026-03-01");
  });

  it("maintains aligned visible box widths when color is enabled", () => {
    const colored = formatStatsCard(sampleStats, { color: true });
    expect(colored).toContain("\x1b[");
    // eslint-disable-next-line no-control-regex
    const strippedLines = colored.replace(/\x1b\[[0-9;]*m/g, "").split("\n");
    const widths = new Set(strippedLines.map((line) => line.length));
    expect(widths.size).toBe(1);
  });

  it("formats shareable markdown for both empty and populated stats", () => {
    const emptyMd = formatStatsShareMarkdown(createEmptyStats());
    const emptyLines = emptyMd.split("\n");
    expect(emptyLines.length).toBeGreaterThanOrEqual(2);
    expect(emptyLines.length).toBeLessThanOrEqual(4);
    expect(emptyMd).toContain("smode enable");

    const md = formatStatsShareMarkdown(sampleStats);
    const lines = md.split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.length).toBeLessThanOrEqual(4);
    expect(md).toContain("~3,710,900 tokens");
    expect(md).toContain("$11.13 @ $3/M");
    expect(md).toContain("$55.66 @ $15/M");
    expect(md).toContain("322.4x");
    expect(md).toContain("14.2 MB");
    expect(md).toContain("45.1 KB");
    expect(md).toContain("6** MCP servers");
  });
});
