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

  it("handles typos via trigram/edit-distance fallback and splits camelCase acronyms", () => {
    const customTools: UpstreamToolInfo[] = [
      {
        server: "net",
        jsServer: "net",
        name: "getHTTPResponse",
        jsName: "getHTTPResponse",
        description: "Fetch an HTTP response payload",
        inputSchema: { type: "object" },
      },
      {
        server: "billing",
        jsServer: "billing",
        name: "list_invoices",
        jsName: "list_invoices",
        description: "List customer invoices",
        inputSchema: { type: "object" },
        annotations: { readOnlyHint: true },
      },
      {
        server: "billing",
        jsServer: "billing",
        name: "delete_invoice",
        jsName: "delete_invoice",
        description: "Permanently delete an invoice",
        inputSchema: { type: "object" },
        annotations: { destructiveHint: true },
      },
    ];
    const statuses: ServerConnectionStatus[] = [
      { name: "net", jsName: "net", transport: "stdio", status: "connected", toolCount: 1 },
      { name: "billing", jsName: "billing", transport: "stdio", status: "connected", toolCount: 2 },
    ];

    // Acronym boundary split
    const httpRes = searchToolCatalog(customTools, statuses, { query: "http response" });
    expect(httpRes).toContain("mcp.net.getHTTPResponse");

    // Typo tolerance ("invoces" -> "invoices")
    const typoRes = searchToolCatalog(customTools, statuses, { query: "invoces" });
    expect(typoRes).toContain("mcp.billing.list_invoices");
    expect(typoRes).toContain("[read-only]");
    expect(typoRes).toContain("[destructive]");

    // Action-verb disambiguation ("delete invoice" ranks delete_invoice #1)
    const delRanked = rankToolsBm25(customTools, "delete invoice");
    expect(delRanked[0].tool.name).toBe("delete_invoice");
  });

  it("supports multi-query RRF batch search, regex filtering, and TF-IDF server capability summary", () => {
    const tools = toUpstreamTools();

    // Multi-query RRF batch search resolves two unrelated domains in one call
    const multi = searchToolCatalog(tools, STATUSES, {
      queries: ["unpaid invoices", "pull requests review"],
      limit: 6,
    });
    expect(multi).toContain("mcp.mock.list_invoices");
    expect(multi).toContain("mcp.mock.list_pull_requests");

    // Regex filter
    const regexRes = searchToolCatalog(tools, STATUSES, {
      regex: "^list_.*alert",
      limit: 5,
    });
    expect(regexRes).toContain("mcp.mock.list_system_alerts");

    // Invalid regex returns clear message
    const badRegex = searchToolCatalog(tools, STATUSES, { regex: "[unclosed" });
    expect(badRegex).toContain("Invalid regex pattern");
  });

  it("invalidates index cache on same-length description edits and formats top-level composite schemas", () => {
    const toolV1: UpstreamToolInfo = {
      server: "dyn",
      jsServer: "dyn",
      name: "deploy_service",
      jsName: "deploy_service",
      description: "Mode: staging",
      inputSchema: {
        oneOf: [
          { type: "object", properties: { tag: { type: "string" } }, required: ["tag"] },
          { type: "object", properties: { sha: { type: "string" } }, required: ["sha"] },
        ],
      },
    };
    const toolV2: UpstreamToolInfo = {
      ...toolV1,
      description: "Mode: primary", // exact same length as "Mode: staging"
    };

    const statuses: ServerConnectionStatus[] = [
      { name: "dyn", jsName: "dyn", transport: "stdio", status: "connected", toolCount: 1 },
    ];

    const sig = searchToolCatalog([toolV1], statuses, { query: "staging" });
    expect(sig).toContain("mcp.dyn.deploy_service(args: { tag: string } | { sha: string })");

    // Updated same-length description must invalidate cached index
    const updated = rankToolsBm25([toolV2], "primary");
    expect(updated.length).toBe(1);
    expect(updated[0].tool.name).toBe("deploy_service");
    expect(rankToolsBm25([toolV2], "staging").length).toBe(0);

    // Annotation-only update must also invalidate cached index
    const toolReadOnly: UpstreamToolInfo = { ...toolV2, annotations: { readOnlyHint: true } };
    const toolDestructive: UpstreamToolInfo = { ...toolV2, annotations: { destructiveHint: true } };
    expect(searchToolCatalog([toolReadOnly], statuses, { query: "primary" })).toContain("[read-only]");
    expect(searchToolCatalog([toolDestructive], statuses, { query: "primary" })).toContain("[destructive]");

    // Unknown or scoped server zero-hit overview must not emit malformed `: , +N more`
    const multiStatuses: ServerConnectionStatus[] = [
      { name: "dyn", jsName: "dyn", transport: "stdio", status: "connected", toolCount: 1 },
      { name: "other", jsName: "other", transport: "stdio", status: "connected", toolCount: 25 },
    ];
    const unknownSrv = searchToolCatalog([], multiStatuses, { server: "typo_srv", query: "invoices" });
    expect(unknownSrv).toContain('Unknown server "typo_srv"');
    expect(unknownSrv).toContain("- other (connected, 25 tools)");
    expect(unknownSrv).not.toContain(": , +");
  });
});
