import { describe, expect, it } from "vitest";
import { createMockToolCatalog } from "../src/bench/mock-mcp-server.js";
import { extractPositiveClauses, extractQueryClauses } from "../src/search/clauses.js";
import { HybridSearchBackend } from "../src/search/hybrid.js";
import { rankToolsBm25 } from "../src/upstream/catalog.js";
import { UpstreamToolInfo } from "../src/upstream/manager.js";

function toUpstreamTools(): UpstreamToolInfo[] {
  return createMockToolCatalog(24).map((t) => ({
    server: "mock",
    jsServer: "mock",
    name: t.name,
    jsName: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}

describe("extractQueryClauses", () => {
  it("handles empty and whitespace queries", () => {
    expect(extractQueryClauses("")).toEqual({
      positiveQuery: "",
      positiveClauses: [],
      negativeClauses: [],
    });
    expect(extractQueryClauses("   ")).toEqual({
      positiveQuery: "",
      positiveClauses: [],
      negativeClauses: [],
    });
  });

  it("splits compound multi-clause queries while merging short fragments", () => {
    const parsed = extractQueryClauses(
      "look up open service outages, identify owner profiles, and pull chronological logs",
    );
    expect(parsed.negativeClauses).toEqual([]);
    expect(parsed.positiveClauses).toHaveLength(3);
    expect(parsed.positiveClauses[0]).toContain("open service outages");
    expect(parsed.positiveClauses[1]).toContain("owner profiles");
    expect(parsed.positiveClauses[2]).toContain("chronological logs");
  });

  it("isolates multi-item negation scopes before comma/conjunction splitting", () => {
    const parsed1 = extractQueryClauses(
      "which production alerts are actively firing right now, excluding snoozed maintenance windows and historical outage postmortems",
    );
    expect(parsed1.positiveQuery).toBe("which production alerts are actively firing right now");
    expect(parsed1.positiveClauses).toEqual(["which production alerts are actively firing right now"]);
    expect(parsed1.negativeClauses).toEqual([
      "snoozed maintenance windows and historical outage postmortems",
    ]);

    const parsed2 = extractQueryClauses(
      "show current unpaid charges for usr_002 — not closed 2024 historical archives or promotional discounts",
    );
    expect(parsed2.positiveQuery).toBe("show current unpaid charges for usr_002");
    expect(parsed2.negativeClauses).toEqual([
      "closed 2024 historical archives or promotional discounts",
    ]);

    const parsed3 = extractQueryClauses(
      "give me engineering squad headcount for infra, rather than user profiles, audit logs, or RBAC permissions",
    );
    expect(parsed3.positiveQuery).toBe("give me engineering squad headcount for infra");
    expect(parsed3.negativeClauses).toEqual([
      "user profiles, audit logs, or RBAC permissions",
    ]);
    expect(extractPositiveClauses(
      "which alerts are firing, excluding silences and postmortems",
    )).toEqual(["which alerts are firing"]);
  });

  it("handles semicolon-separated positive and negative segments", () => {
    const parsed = extractQueryClauses("get billing invoices; excluding archived invoices");
    expect(parsed.positiveQuery).toBe("get billing invoices");
    expect(parsed.negativeClauses).toEqual(["archived invoices"]);
  });
});

describe("rankToolsBm25 cache correctness", () => {
  it("invalidates cached index when tool descriptions change or tools are replaced", () => {
    const catalog: UpstreamToolInfo[] = [
      {
        server: "mock",
        jsServer: "mock",
        name: "alpha_tool",
        jsName: "alpha_tool",
        description: "Inspect cluster telemetry metrics",
        inputSchema: { type: "object", properties: {} },
      },
      {
        server: "mock",
        jsServer: "mock",
        name: "beta_tool",
        jsName: "beta_tool",
        description: "Manage billing subscriptions",
        inputSchema: { type: "object", properties: {} },
      },
    ];

    const first = rankToolsBm25(catalog, "telemetry metrics");
    expect(first[0]?.tool.name).toBe("alpha_tool");

    // Mutate description in-place (same array & object references)
    catalog[0].description = "Manage user profiles";
    catalog[1].description = "Inspect cluster telemetry metrics";

    const afterMutate = rankToolsBm25(catalog, "telemetry metrics");
    expect(afterMutate[0]?.tool.name).toBe("beta_tool");

    // Replace tool object inside a cloned array of identical length
    const cloned = [...catalog];
    cloned[0] = {
      ...catalog[0],
      name: "gamma_tool",
      jsName: "gamma_tool",
      description: "Primary telemetry metrics exporter",
    };
    const afterReplace = rankToolsBm25(cloned, "gamma");
    expect(afterReplace[0]?.tool.name).toBe("gamma_tool");
  });
});

describe("HybridSearchBackend", () => {
  it("demotes excluded tools, uses entity-ID cues, and retrieves multi-clause tools", async () => {
    const tools = toUpstreamTools();
    const backend = new HybridSearchBackend();
    await backend.init();

    // Negation demotion
    const negRes = await backend.rank(
      tools,
      "which production alerts are actively firing right now, excluding snoozed maintenance windows and historical outage postmortems",
      5,
    );
    expect(negRes[0]?.tool.name).toBe("list_system_alerts");
    expect(negRes[0]?.tool.name).not.toBe("list_alert_silences");
    expect(negRes[0]?.tool.name).not.toBe("list_incident_postmortems");

    // Entity-ID cueing + semantic intent
    const idRes = await backend.rank(
      tools,
      "when did usr_007 last sign in via Okta SSO and start a new browser session",
      5,
    );
    expect(idRes[0]?.tool.name).toBe("get_user_login_history");

    // Multi-clause coverage
    const mtRes = await backend.rank(
      tools,
      "for any critical infrastructure alarm currently firing, pull the recovery steps and check who is holding the pager for that squad",
      5,
    );
    const mtNames = mtRes.map((r) => r.tool.name);
    expect(mtNames).toContain("list_system_alerts");
    expect(mtNames).toContain("get_service_runbook");
    expect(mtNames).toContain("list_oncall_rotations");
  }, 30000);
});
