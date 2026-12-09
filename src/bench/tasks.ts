import { MOCK_ALERTS, MOCK_INCIDENTS, MOCK_INVOICES, MOCK_PRS, MOCK_USERS } from "./mock-mcp-server.js";

export interface BenchStep {
  tool: string;
  args: Record<string, unknown>;
}

export interface BenchTaskTrace {
  calledTools: string[];
}

export interface BenchTask {
  id: string;
  name: string;
  prompt: string;
  /** Core upstream tool names needed to solve this task accurately. */
  requiredTools: string[];
  expectedAnswer: unknown;
  /** Expected tool calls for offline Native MCP protocol replay. */
  nativePlan: (toolResultsSoFar: unknown[]) => BenchStep | null;
  /** Search query used by smode to discover tools. */
  smodeSearchQuery: string;
  /** Code executed inside QuickJS for offline smode protocol benchmark. */
  smodeCode: string;
  verify: (answer: unknown, trace?: BenchTaskTrace) => boolean;
}

function normalizeJson(v: unknown): string {
  return JSON.stringify(v);
}

// Precompute deterministic ground truths from mock data
const elena = MOCK_USERS.find((u) => u.name === "Elena Rostova")!;

const overdueOver500 = MOCK_INVOICES.filter((i) => i.status === "overdue" && i.amount > 500);
const expectedInvoiceSummary = {
  count: overdueOver500.length,
  totalAmount: overdueOver500.reduce((sum, i) => sum + i.amount, 0),
};

const openIncidents = MOCK_INCIDENTS.filter((inc) => inc.status === "open");
const expectedTeamCounts: Record<string, number> = {};
for (const inc of openIncidents) {
  const owner = MOCK_USERS.find((u) => u.id === inc.ownerId)!;
  expectedTeamCounts[owner.team] = (expectedTeamCounts[owner.team] ?? 0) + 1;
}

const openPrHandles = new Set(MOCK_PRS.filter((p) => p.state === "open").map((p) => p.authorHandle));
const expectedEnterprisePrAuthors = MOCK_USERS.filter(
  (u) => openPrHandles.has(u.githubHandle) && u.tier === "enterprise",
)
  .map((u) => u.id)
  .sort();

const criticalAlerts = MOCK_ALERTS.filter((a) => a.severity === "critical");
const expectedAlertReport = {
  criticalCount: criticalAlerts.length,
  services: criticalAlerts.map((a) => a.service).sort(),
};

export const BENCH_TASKS: BenchTask[] = [
  {
    id: "lookup_user_tier",
    name: "Single Lookup with Distractors",
    prompt:
      'Elena Rostova is asking about her account plan. Return a JSON object { "userId": string, "plan": string, "seats": number } showing her current membership tier and seat allowance.',
    requiredTools: ["list_users", "get_billing_subscription"],
    expectedAnswer: { userId: elena.id, plan: elena.tier, seats: 50 },
    smodeSearchQuery: "user billing subscription",
    smodeCode: `
      const { users } = await mcp.mock.list_users({});
      const elena = users.find((u) => u.name === "Elena Rostova");
      const sub = await mcp.mock.get_billing_subscription({ userId: elena.id });
      return { userId: sub.userId, plan: sub.plan, seats: sub.seats };
    `,
    nativePlan: (history) => {
      if (history.length === 0) return { tool: "list_users", args: {} };
      if (history.length === 1) {
        const data = history[0] as { users: Array<{ id: string; name: string }> };
        const target = data.users.find((u) => u.name === "Elena Rostova");
        return { tool: "get_billing_subscription", args: { userId: target?.id ?? "" } };
      }
      return null;
    },
    verify: (ans) => {
      if (!ans || typeof ans !== "object") return false;
      const a = ans as Record<string, unknown>;
      return a.userId === elena.id && a.plan === elena.tier && a.seats === 50;
    },
  },
  {
    id: "filter_large_invoices",
    name: "Large Payload Filtering & Aggregation",
    prompt:
      'Finance needs a quick check on big unpaid bills. Find every past-due charge strictly above 500 dollars and return JSON { "count": number, "totalAmount": number }.',
    requiredTools: ["list_invoices"],
    expectedAnswer: expectedInvoiceSummary,
    smodeSearchQuery: "invoice",
    smodeCode: `
      const { invoices } = await mcp.mock.list_invoices({});
      const matched = invoices.filter((i) => i.status === "overdue" && i.amount > 500);
      return {
        count: matched.length,
        totalAmount: matched.reduce((sum, i) => sum + i.amount, 0),
      };
    `,
    nativePlan: (history) => {
      if (history.length === 0) return { tool: "list_invoices", args: {} };
      return null;
    },
    verify: (ans) => {
      if (!ans || typeof ans !== "object") return false;
      const a = ans as Record<string, unknown>;
      return a.count === expectedInvoiceSummary.count && a.totalAmount === expectedInvoiceSummary.totalAmount;
    },
  },
  {
    id: "n_plus_1_incidents",
    name: "N+1 Incident Owner Aggregation (Promise.all)",
    prompt:
      'Engineering leadership wants to see which squads are overloaded with active outages right now. Group all currently ongoing outages by the responsible person\'s squad and return a JSON object mapping squad name to outage count.',
    requiredTools: ["list_incidents", "get_user"],
    expectedAnswer: expectedTeamCounts,
    smodeSearchQuery: "incident user",
    smodeCode: `
      const { incidents } = await mcp.mock.list_incidents({ status: "open" });
      const uniqueIds = [...new Set(incidents.map((i) => i.ownerId))];
      const owners = await Promise.all(uniqueIds.map((userId) => mcp.mock.get_user({ userId })));
      const ownerTeam = Object.fromEntries(owners.map((u) => [u.id, u.team]));
      const counts = {};
      for (const inc of incidents) {
        const team = ownerTeam[inc.ownerId];
        counts[team] = (counts[team] || 0) + 1;
      }
      return counts;
    `,
    nativePlan: (history) => {
      if (history.length === 0) return { tool: "list_incidents", args: { status: "open" } };
      const first = history[0] as { incidents: Array<{ ownerId: string }> };
      const idx = history.length - 1;
      if (idx < first.incidents.length) {
        return { tool: "get_user", args: { userId: first.incidents[idx].ownerId } };
      }
      return null;
    },
    verify: (ans) => {
      if (!ans || typeof ans !== "object") return false;
      const a = ans as Record<string, unknown>;
      const keysA = Object.keys(a).sort();
      const keysB = Object.keys(expectedTeamCounts).sort();
      if (normalizeJson(keysA) !== normalizeJson(keysB)) return false;
      return keysB.every((k) => a[k] === expectedTeamCounts[k]);
    },
  },
  {
    id: "multi_domain_pr_join",
    name: "Multi-Domain Join (GitHub PRs x Users)",
    prompt:
      'Which top-tier (largest plan) customers currently have unresolved code changes waiting for review? Return a sorted JSON array of their account IDs.',
    requiredTools: ["list_pull_requests", "list_users"],
    expectedAnswer: expectedEnterprisePrAuthors,
    smodeSearchQuery: "pull_request user",
    smodeCode: `
      const [{ pullRequests }, { users }] = await Promise.all([
        mcp.mock.list_pull_requests({ state: "open" }),
        mcp.mock.list_users({}),
      ]);
      const handles = new Set(pullRequests.map((p) => p.authorHandle));
      return users
        .filter((u) => handles.has(u.githubHandle) && u.tier === "enterprise")
        .map((u) => u.id)
        .sort();
    `,
    nativePlan: (history) => {
      if (history.length === 0) return { tool: "list_pull_requests", args: { state: "open" } };
      if (history.length === 1) return { tool: "list_users", args: {} };
      return null;
    },
    verify: (ans) => {
      if (!Array.isArray(ans)) return false;
      const sorted = [...ans].map(String).sort();
      return normalizeJson(sorted) === normalizeJson(expectedEnterprisePrAuthors);
    },
  },
  {
    id: "conditional_alerts_runbook",
    name: "Conditional Branching & Runbook Lookup",
    prompt:
      'Check whether infrastructure has at least 2 severe alarms firing right now. If so, look up the remediation playbook for each affected component and return JSON { "criticalCount": number, "services": string[] } with services sorted alphabetically.',
    requiredTools: ["list_system_alerts", "get_service_runbook"],
    expectedAnswer: expectedAlertReport,
    smodeSearchQuery: "alert runbook",
    smodeCode: `
      const { alerts } = await mcp.mock.list_system_alerts({ severity: "critical" });
      if (alerts.length >= 2) {
        await Promise.all(alerts.map((a) => mcp.mock.get_service_runbook({ service: a.service })));
      }
      return {
        criticalCount: alerts.length,
        services: alerts.map((a) => a.service).sort(),
      };
    `,
    nativePlan: (history) => {
      if (history.length === 0) return { tool: "list_system_alerts", args: { severity: "critical" } };
      const first = history[0] as { alerts: Array<{ service: string }> };
      if (first.alerts.length < 2) return null;
      const idx = history.length - 1;
      if (idx < first.alerts.length) {
        return { tool: "get_service_runbook", args: { service: first.alerts[idx].service } };
      }
      return null;
    },
    verify: (ans, trace) => {
      if (!ans || typeof ans !== "object") return false;
      const a = ans as Record<string, unknown>;
      if (a.criticalCount !== expectedAlertReport.criticalCount) return false;
      if (!Array.isArray(a.services)) return false;
      if (normalizeJson([...a.services].map(String).sort()) !== normalizeJson(expectedAlertReport.services)) {
        return false;
      }
      if (trace && expectedAlertReport.criticalCount >= 2) {
        const runbookCalls = trace.calledTools.filter((t) => t === "get_service_runbook").length;
        if (runbookCalls < expectedAlertReport.services.length) return false;
      }
      return true;
    },
  },
];
