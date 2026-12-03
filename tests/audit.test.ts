import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  AuditReport,
  formatAuditCard,
  formatAuditShareMarkdown,
  getSmodeBaselineMetrics,
  runAudit,
} from "../src/commands/audit.js";
import { enableSmode } from "../src/commands/manage.js";

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const mockServerPath = path.resolve(thisDir, "..", "dist", "bench", "mock-mcp-server.js");

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("smode audit", () => {
  it("audits local mock MCP servers end-to-end and deduplicates identical servers across clients", async () => {
    const projectDir = await makeTempDir("smode-audit-proj-");
    const homeDir = await makeTempDir("smode-audit-home-");

    // Claude project config with two mock servers
    await writeFile(
      path.join(projectDir, ".mcp.json"),
      JSON.stringify(
        {
          mcpServers: {
            "mock-large": {
              command: process.execPath,
              args: [mockServerPath, "--tool-count", "40"],
            },
            "mock-small": {
              command: process.execPath,
              args: [mockServerPath, "--tool-count", "12"],
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    // Cursor project config referencing the exact same mock-large server
    await mkdir(path.join(projectDir, ".cursor"), { recursive: true });
    await writeFile(
      path.join(projectDir, ".cursor", "mcp.json"),
      JSON.stringify(
        {
          mcpServers: {
            "mock-large": {
              command: process.execPath,
              args: [mockServerPath, "--tool-count", "40"],
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const report = await runAudit({
      cwd: projectDir,
      homeDir,
      scopes: ["project"],
      connectTimeoutMs: 5000,
    });

    const baseline = getSmodeBaselineMetrics();
    expect(report.smodeEnabled).toBe(false);
    expect(report.summary.totalClientsWithServers).toBe(2);
    expect(report.summary.totalServers).toBe(2);
    expect(report.summary.connectedServers).toBe(2);
    expect(report.summary.failedServers).toBe(0);
    expect(report.summary.totalTools).toBe(52);
    expect(report.summary.smodeToolCount).toBe(2);
    expect(report.summary.smodeSchemaTokens).toBe(baseline.estimatedTokens);
    expect(report.summary.totalSchemaBytes).toBeGreaterThan(baseline.schemaBytes);
    expect(report.summary.totalSchemaTokens).toBeGreaterThan(baseline.estimatedTokens);
    expect(report.summary.tokensSavedPerPrompt).toBe(
      report.summary.totalSchemaTokens - baseline.estimatedTokens,
    );
    expect(report.summary.reductionPct).toBeGreaterThan(70);
    expect(report.summary.exceeds100ToolCap).toBe(false);
    expect(report.summary.estCostPer100PromptsAt3PerM).toBeCloseTo(
      ((report.summary.totalSchemaTokens * 100) / 1_000_000) * 3,
      6,
    );
    expect(report.summary.estCostPer100PromptsAt15PerM).toBeCloseTo(
      ((report.summary.totalSchemaTokens * 100) / 1_000_000) * 15,
      6,
    );

    // Sorted descending by estimatedTokens
    expect(report.servers.map((s) => s.name)).toEqual(["mock-large", "mock-small"]);
    expect(report.servers[0].toolCount).toBe(40);
    expect(report.servers[0].clients.slice().sort()).toEqual(["claude", "cursor"]);
    expect(report.servers[0].wrapped).toBe(false);
    expect(report.servers[1].toolCount).toBe(12);
    expect(report.servers[1].clients).toEqual(["claude"]);
  });

  it("handles unreachable or invalid servers gracefully without crashing", async () => {
    const projectDir = await makeTempDir("smode-audit-err-");
    const homeDir = await makeTempDir("smode-audit-err-home-");

    await writeFile(
      path.join(projectDir, ".mcp.json"),
      JSON.stringify(
        {
          mcpServers: {
            healthy: {
              command: process.execPath,
              args: [mockServerPath, "--tool-count", "10"],
            },
            broken: {
              command: "/nonexistent-smode-binary-for-audit-test",
              args: ["--fail"],
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const report = await runAudit({
      cwd: projectDir,
      homeDir,
      scopes: ["project"],
      connectTimeoutMs: 2500,
    });

    expect(report.summary.totalServers).toBe(2);
    expect(report.summary.connectedServers).toBe(1);
    expect(report.summary.failedServers).toBe(1);
    expect(report.summary.totalTools).toBe(10);

    const healthy = report.servers.find((s) => s.name === "healthy")!;
    const broken = report.servers.find((s) => s.name === "broken")!;
    expect(healthy.status).toBe("ok");
    expect(healthy.toolCount).toBe(10);
    expect(broken.status).toBe("error");
    expect(broken.toolCount).toBe(0);
    expect(broken.estimatedTokens).toBe(0);
    expect(broken.error).toBeTruthy();

    const card = formatAuditCard(report, { color: false });
    expect(card).toContain("Unreachable (1):");
    expect(card).toContain("broken");
  });

  it("audits already-wrapped servers from .smode/registry.json and marks smodeEnabled", async () => {
    const projectDir = await makeTempDir("smode-audit-wrapped-");
    const homeDir = await makeTempDir("smode-audit-wrapped-home-");

    await writeFile(
      path.join(projectDir, ".mcp.json"),
      JSON.stringify(
        {
          mcpServers: {
            wrappedMock: {
              command: process.execPath,
              args: [mockServerPath, "--tool-count", "25"],
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    // Enable smode so wrappedMock moves into .smode/registry.json
    const actions = await enableSmode({
      cwd: projectDir,
      homeDir,
      scopes: ["project"],
      clients: ["claude"],
    });
    expect(actions).toHaveLength(1);
    expect(actions[0].wrappedServers).toEqual(["wrappedMock"]);

    const report = await runAudit({
      cwd: projectDir,
      homeDir,
      scopes: ["project"],
      clients: ["claude"],
      connectTimeoutMs: 5000,
    });

    expect(report.smodeEnabled).toBe(true);
    expect(report.summary.totalServers).toBe(1);
    expect(report.summary.connectedServers).toBe(1);
    expect(report.summary.totalTools).toBe(25);
    expect(report.servers[0].name).toBe("wrappedMock");
    expect(report.servers[0].wrapped).toBe(true);

    const card = formatAuditCard(report, { color: false });
    expect(card).toContain("[smode enabled]");
    expect(card).toContain("smode status");
  });

  it("formats card (color & no-color), share markdown, and 100-tool cap warning with aligned borders", () => {
    const baseline = getSmodeBaselineMetrics();
    const servers = Array.from({ length: 10 }, (_, idx) => ({
      name: `server-${idx + 1}`,
      transport: "stdio" as const,
      clients: ["claude" as const],
      scopes: ["project" as const],
      wrapped: false,
      status: "ok" as const,
      toolCount: 15,
      schemaBytes: (10 - idx) * 4000,
      estimatedTokens: (10 - idx) * 1080,
    }));
    servers.push({
      name: "dead-remote",
      transport: "stdio" as const,
      clients: ["cursor" as const],
      scopes: ["global" as const],
      wrapped: false,
      status: "error" as const,
      toolCount: 0,
      schemaBytes: 0,
      estimatedTokens: 0,
      error: "Connection timed out after 5000ms",
    } as unknown as (typeof servers)[number]);

    const totalTools = 150;
    const totalSchemaTokens = servers.reduce((s, srv) => s + srv.estimatedTokens, 0);
    const totalSchemaBytes = servers.reduce((s, srv) => s + srv.schemaBytes, 0);
    const tokensSavedPerPrompt = Math.max(0, totalSchemaTokens - baseline.estimatedTokens);
    const reductionPct = ((totalSchemaTokens - baseline.estimatedTokens) / totalSchemaTokens) * 100;

    const report: AuditReport = {
      generatedAt: "2026-01-01T00:00:00.000Z",
      smodeEnabled: false,
      configs: [],
      servers,
      summary: {
        totalClientsWithServers: 2,
        totalServers: servers.length,
        connectedServers: 10,
        failedServers: 1,
        totalTools,
        totalSchemaBytes,
        totalSchemaTokens,
        smodeToolCount: baseline.toolCount,
        smodeSchemaBytes: baseline.schemaBytes,
        smodeSchemaTokens: baseline.estimatedTokens,
        tokensSavedPerPrompt,
        reductionPct,
        exceeds100ToolCap: totalTools > 100,
        estCostPer100PromptsAt3PerM: ((totalSchemaTokens * 100) / 1_000_000) * 3,
        estCostPer100PromptsAt15PerM: ((totalSchemaTokens * 100) / 1_000_000) * 15,
      },
    };

    const plainCard = formatAuditCard(report, { color: false });
    expect(plainCard).not.toMatch(/\x1b\[/);
    expect(plainCard).toContain("╭");
    expect(plainCard).toContain("╰");
    expect(plainCard).toContain("EXCEEDS 100-TOOL CAP");
    expect(plainCard).toContain("█");
    expect(plainCard).toContain("░");
    expect(plainCard).toContain("+2 more servers");
    expect(plainCard).toContain("Unreachable (1): dead-remote");
    expect(plainCard).toContain("smode enable --dry-run");

    // Verify all lines in plainCard have identical visible width
    const plainLines = plainCard.split("\n");
    const expectedWidth = plainLines[0].length;
    for (const line of plainLines) {
      expect(line.length).toBe(expectedWidth);
    }

    const colorCard = formatAuditCard(report, { color: true });
    expect(colorCard).toMatch(/\x1b\[/);
    const strippedLines = colorCard.replace(/\x1b\[[0-9;]*m/g, "").split("\n");
    for (const line of strippedLines) {
      expect(line.length).toBe(expectedWidth);
    }

    const share = formatAuditShareMarkdown(report);
    const shareLines = share.split("\n");
    expect(shareLines.length).toBeGreaterThanOrEqual(3);
    expect(shareLines.length).toBeLessThanOrEqual(5);
    expect(share).toContain("150 tools");
    expect(share).toContain("exceeds 100-tool cap");
    expect(share).toContain(`-${reductionPct.toFixed(1)}%`);
    expect(share).toContain("npx @asafmo2810/smode audit");
  });

  it("formats empty audit report cleanly", async () => {
    const projectDir = await makeTempDir("smode-audit-empty-");
    const homeDir = await makeTempDir("smode-audit-empty-home-");

    const report = await runAudit({
      cwd: projectDir,
      homeDir,
      scopes: ["project"],
    });

    expect(report.summary.totalServers).toBe(0);
    expect(report.summary.totalTools).toBe(0);
    expect(report.summary.reductionPct).toBe(0);
    expect(report.summary.exceeds100ToolCap).toBe(false);

    const card = formatAuditCard(report, { color: false });
    expect(card).toContain("No MCP servers found");
    const share = formatAuditShareMarkdown(report);
    expect(share).toContain("0 MCP servers found");
  });
});
