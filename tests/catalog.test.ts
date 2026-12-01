import { describe, expect, it } from "vitest";
import { createMockToolCatalog } from "../src/bench/mock-mcp-server.js";
import { buildServerCapabilitySummary, rankToolsBm25, searchToolCatalog } from "../src/upstream/catalog.js";
import { inferCompactTsShape, ServerConnectionStatus, UpstreamToolInfo } from "../src/upstream/manager.js";

function toUpstreamTools(): UpstreamToolInfo[] {
  return createMockToolCatalog(100).map((t) => ({
    server: "mock",
    jsServer: "mock",
    name: t.name,
    jsName: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}

const STATUSES: ServerConnectionStatus[] = [
  { name: "mock", jsName: "mock", transport: "stdio", status: "connected", toolCount: 100 },
];

describe("BM25 + synonym catalog search & output shape inference", () => {
  it("resolves indirect natural-language queries via stemming and synonyms", () => {
    const tools = toUpstreamTools();

    const invoices = searchToolCatalog(tools, STATUSES, { query: "big unpaid bills past due", limit: 5 });
    expect(invoices).toContain("mcp.mock.list_invoices");

    const outages = searchToolCatalog(tools, STATUSES, { query: "active outages squad", limit: 5 });
    expect(outages).toContain("mcp.mock.list_incidents");

    const prs = searchToolCatalog(tools, STATUSES, {
      query: "unresolved code changes waiting review",
      limit: 8,
    });
    expect(prs).toContain("mcp.mock.list_pull_requests");

    const alerts = searchToolCatalog(tools, STATUSES, {
      query: "severe alarms remediation playbook",
      limit: 5,
    });
    expect(alerts).toContain("mcp.mock.list_system_alerts");
    expect(alerts).toContain("mcp.mock.get_service_runbook");
  });

  it("falls back to server overview instead of a dead-end when no query terms match", () => {
    const tools = toUpstreamTools();
    const res = searchToolCatalog(tools, STATUSES, { query: "xyznonexistentterm123" });
    expect(res).toContain("Showing server overview");
    expect(res).toContain("mock (100 tools)");
  });

  it("infers compact TypeScript response shapes", () => {
    const shape = inferCompactTsShape({
      invoices: [{ invoiceId: "inv_1", amount: 500, status: "overdue" }],
      count: 1,
    });
    expect(shape).toContain("invoices:");
    expect(shape).toContain("invoiceId: string");
    expect(shape).toContain("count: number");
  });

  it("builds a concise server capability summary and ranks via rankToolsBm25", () => {
    const tools = toUpstreamTools();
    const summary = buildServerCapabilitySummary(tools, STATUSES, 120);
    expect(summary).toContain("- mock (100 tools):");
    expect(summary.length).toBeLessThan(200);

    const ranked = rankToolsBm25(tools, "unpaid bills");
    expect(ranked.slice(0, 3).map((r) => r.tool.name)).toContain("list_invoices");
  });
});
