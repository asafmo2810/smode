import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createStackServerMockHandlers } from "./mocks/index.js";
import { REAL_WORLD_STACK, type StackServer } from "./real-world-stack.js";

// Deterministic mock datasets for benchmarking & e2e tests
export const MOCK_USERS = Array.from({ length: 24 }, (_, i) => {
  const id = `usr_${String(i + 1).padStart(3, "0")}`;
  const teams = ["platform", "payments", "security", "infra", "growth"];
  const tiers = ["free", "pro", "enterprise"];
  return {
    id,
    name: i === 6 ? "Elena Rostova" : `User ${i + 1}`,
    email: i === 6 ? "elena.rostova@acme.io" : `user${i + 1}@acme.io`,
    team: teams[i % teams.length],
    tier: i % 4 === 0 || i === 6 ? "enterprise" : tiers[i % tiers.length],
    active: i % 7 !== 0,
    githubHandle: i === 6 ? "erostova" : `dev${i + 1}`,
    bio: "Long profile metadata ".repeat(8).trim(),
  };
});

export const MOCK_INVOICES = Array.from({ length: 60 }, (_, i) => {
  const statuses = ["paid", "pending", "overdue"];
  const status = i % 5 === 0 ? "overdue" : statuses[i % 2];
  const amount = 200 + ((i * 137) % 1400);
  return {
    invoiceId: `inv_${1000 + i}`,
    customerId: MOCK_USERS[i % MOCK_USERS.length].id,
    status,
    amount,
    currency: "USD",
    issuedAt: `2026-11-${String((i % 28) + 1).padStart(2, "0")}`,
    lineItems: Array.from({ length: 4 }, (__, j) => ({
      sku: `sku_${j + 1}`,
      description: `Cloud compute usage shard ${j + 1} for cluster us-east`,
      amount: Math.round(amount / 4),
    })),
  };
});

export const MOCK_INCIDENTS = Array.from({ length: 14 }, (_, i) => ({
  incidentId: `inc_${500 + i}`,
  title: `Service degradation shard #${i + 1}`,
  status: i < 10 ? "open" : "resolved",
  severity: i % 3 === 0 ? "critical" : "high",
  ownerId: MOCK_USERS[(i * 3) % MOCK_USERS.length].id,
  logs: "TRACE 2026-12-01T08:00:00Z connection pool saturated ".repeat(4).trim(),
}));

export const MOCK_PRS = [
  { prNumber: 101, title: "Fix auth token rotation", authorHandle: "erostova", repo: "core-api", state: "open" },
  { prNumber: 102, title: "Upgrade QuickJS bindings", authorHandle: "dev1", repo: "core-api", state: "open" },
  { prNumber: 103, title: "Patch billing webhook retry", authorHandle: "dev5", repo: "billing", state: "open" },
  { prNumber: 104, title: "Add rate limiter headers", authorHandle: "dev2", repo: "edge-gw", state: "closed" },
  { prNumber: 105, title: "Optimize SQL query plan", authorHandle: "dev9", repo: "core-api", state: "open" },
];

export const MOCK_ALERTS = [
  { id: "alt_1", service: "payments-api", severity: "critical", metric: "p99_latency_ms", value: 2450 },
  { id: "alt_2", service: "auth-gateway", severity: "critical", metric: "error_rate", value: 0.08 },
  { id: "alt_3", service: "billing-worker", severity: "critical", metric: "queue_depth", value: 9400 },
  { id: "alt_4", service: "cdn-edge", severity: "warning", metric: "cache_miss", value: 0.22 },
];

interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => unknown;
}

function buildCoreTools(): ToolSpec[] {
  return [
    {
      name: "list_users",
      description: "List all users in the organization directory with team, tier, and profile metadata.",
      inputSchema: {
        type: "object",
        properties: {
          team: { type: "string", description: "Optional team filter" },
          activeOnly: { type: "boolean", description: "Only return active users" },
        },
      },
      handler: (args) => {
        let out = MOCK_USERS;
        if (typeof args.team === "string" && args.team) {
          out = out.filter((u) => u.team === args.team);
        }
        if (args.activeOnly === true) {
          out = out.filter((u) => u.active);
        }
        return { users: out, total: out.length };
      },
    },
    {
      name: "get_user",
      description: "Fetch a single user record by user ID.",
      inputSchema: {
        type: "object",
        properties: {
          userId: { type: "string", description: "Unique user identifier (e.g. usr_001)" },
        },
        required: ["userId"],
      },
      handler: (args) => {
        const user = MOCK_USERS.find((u) => u.id === args.userId);
        if (!user) throw new Error(`User not found: ${String(args.userId)}`);
        return user;
      },
    },
    {
      name: "list_invoices",
      description: "List all billing invoices with customerId, status, amount, currency, and line items.",
      inputSchema: {
        type: "object",
        properties: {
          customerId: { type: "string", description: "Optional customer userId filter" },
          limit: { type: "number", description: "Maximum invoices to return" },
        },
      },
      handler: (args) => {
        let out = MOCK_INVOICES;
        if (typeof args.customerId === "string" && args.customerId) {
          out = out.filter((inv) => inv.customerId === args.customerId);
        }
        if (typeof args.limit === "number") {
          out = out.slice(0, args.limit);
        }
        return { invoices: out, count: out.length };
      },
    },
    {
      name: "get_billing_subscription",
      description: "Get billing subscription plan, seats, and renewal date for a userId.",
      inputSchema: {
        type: "object",
        properties: {
          userId: { type: "string", description: "User ID to inspect subscription for" },
        },
        required: ["userId"],
      },
      handler: (args) => {
        const user = MOCK_USERS.find((u) => u.id === args.userId);
        if (!user) throw new Error(`User not found: ${String(args.userId)}`);
        return {
          userId: user.id,
          plan: user.tier,
          seats: user.tier === "enterprise" ? 50 : user.tier === "pro" ? 10 : 1,
          autoRenew: true,
        };
      },
    },
    {
      name: "list_incidents",
      description: "List operational incidents with status, severity, ownerId, and trace logs.",
      inputSchema: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["open", "resolved"], description: "Filter by status" },
        },
      },
      handler: (args) => {
        const status = typeof args.status === "string" ? args.status : undefined;
        const incidents = status ? MOCK_INCIDENTS.filter((inc) => inc.status === status) : MOCK_INCIDENTS;
        return { incidents, count: incidents.length };
      },
    },
    {
      name: "list_pull_requests",
      description: "List GitHub pull requests across repositories with authorHandle and state.",
      inputSchema: {
        type: "object",
        properties: {
          state: { type: "string", enum: ["open", "closed"], description: "PR state filter" },
          repo: { type: "string", description: "Repository name filter" },
        },
      },
      handler: (args) => {
        let prs = MOCK_PRS;
        if (typeof args.state === "string") prs = prs.filter((p) => p.state === args.state);
        if (typeof args.repo === "string") prs = prs.filter((p) => p.repo === args.repo);
        return { pullRequests: prs };
      },
    },
    {
      name: "list_system_alerts",
      description: "List active infrastructure alerts with severity and affected service.",
      inputSchema: {
        type: "object",
        properties: {
          severity: { type: "string", enum: ["critical", "warning", "info"], description: "Optional severity filter" },
        },
      },
      handler: (args) => {
        const sev = typeof args.severity === "string" ? args.severity : undefined;
        const alerts = sev ? MOCK_ALERTS.filter((a) => a.severity === sev) : MOCK_ALERTS;
        return { alerts, count: alerts.length };
      },
    },
    {
      name: "get_service_runbook",
      description: "Retrieve remediation runbook steps and SLA tier for a given service name.",
      inputSchema: {
        type: "object",
        properties: {
          service: { type: "string", description: "Service identifier (e.g. payments-api)" },
        },
        required: ["service"],
      },
      handler: (args) => ({
        service: String(args.service),
        ownerTeam: args.service === "payments-api" ? "payments" : "platform",
        escalateTo: "oncall-primary",
        steps: ["Check connection pool", "Failover replica", "Drain canary"],
      }),
    },
  ];
}

function buildNearMissDistractors(): ToolSpec[] {
  const defs: Array<{
    name: string;
    description: string;
    properties: Record<string, unknown>;
    required?: string[];
  }> = [
    {
      name: "get_user_permissions",
      description: "Fetch RBAC roles and permissions granted to a user account.",
      properties: { userId: { type: "string", description: "User ID" } },
      required: ["userId"],
    },
    {
      name: "get_user_login_history",
      description: "Retrieve recent SSO and session login timestamps for a user.",
      properties: { userId: { type: "string", description: "User ID" }, limit: { type: "number" } },
      required: ["userId"],
    },
    {
      name: "search_user_audit_logs",
      description: "Search user activity audit events by action or actor.",
      properties: { query: { type: "string" }, team: { type: "string" } },
    },
    {
      name: "list_team_memberships",
      description: "List engineering squad membership counts and roster links.",
      properties: { team: { type: "string" } },
    },
    {
      name: "list_archived_invoices",
      description: "List historical closed and archived invoices from prior fiscal years.",
      properties: { year: { type: "number" }, customerId: { type: "string" } },
    },
    {
      name: "get_invoice_pdf",
      description: "Generate a signed PDF download URL for a specific invoiceId.",
      properties: { invoiceId: { type: "string" } },
      required: ["invoiceId"],
    },
    {
      name: "list_billing_credits",
      description: "List promotional billing credits and discount adjustments applied to accounts.",
      properties: { customerId: { type: "string" } },
    },
    {
      name: "get_billing_payment_methods",
      description: "Inspect saved credit cards and ACH payment methods on file for a userId.",
      properties: { userId: { type: "string" } },
      required: ["userId"],
    },
    {
      name: "list_incident_postmortems",
      description: "List completed postmortem documents for closed historical outages.",
      properties: { team: { type: "string" } },
    },
    {
      name: "get_incident_timeline",
      description: "Fetch detailed chronological timeline events for a given incidentId.",
      properties: { incidentId: { type: "string" } },
      required: ["incidentId"],
    },
    {
      name: "list_oncall_rotations",
      description: "List current primary and secondary on-call rotation schedules by squad.",
      properties: { team: { type: "string" } },
    },
    {
      name: "list_repo_commits",
      description: "List recent git commits pushed to a repository branch.",
      properties: { repo: { type: "string" }, branch: { type: "string" } },
    },
    {
      name: "list_code_review_comments",
      description: "List inline review comments on pull requests.",
      properties: { prNumber: { type: "number" }, repo: { type: "string" } },
    },
    {
      name: "get_repo_branches",
      description: "List active git branches and protection status for a repository.",
      properties: { repo: { type: "string" } },
      required: ["repo"],
    },
    {
      name: "list_alert_silences",
      description: "List muted or snoozed monitoring alert maintenance windows.",
      properties: { service: { type: "string" } },
    },
    {
      name: "get_service_slo_report",
      description: "Compute monthly availability SLO burn rate for a service.",
      properties: { service: { type: "string" } },
      required: ["service"],
    },
  ];

  return defs.map((d) => ({
    name: d.name,
    description: d.description,
    inputSchema: {
      type: "object",
      properties: d.properties,
      ...(d.required ? { required: d.required } : {}),
    },
    handler: (args) => ({ ok: true, tool: d.name, echo: args, items: [] }),
  }));
}

function buildDistractorTools(countNeeded: number): ToolSpec[] {
  const nearMiss = buildNearMissDistractors();
  const out: ToolSpec[] = nearMiss.slice(0, countNeeded);
  const remaining = Math.max(0, countNeeded - out.length);

  const domains = ["dns", "storage", "analytics", "audit", "kubernetes", "ci", "secrets", "flags"];
  const verbs = ["list", "get", "create", "update", "delete", "sync", "export", "validate"];
  const resources = ["records", "buckets", "dashboards", "events", "pods", "pipelines", "tokens", "rules"];

  for (let i = 0; i < remaining; i++) {
    const domain = domains[i % domains.length];
    const verb = verbs[Math.floor(i / domains.length) % verbs.length];
    const resource = resources[(i * 3) % resources.length];
    const name = `${domain}_${verb}_${resource}_${i + 1}`;
    out.push({
      name,
      description: `${verb.toUpperCase()} ${domain} ${resource} configuration, quota limits, region routing policies, and compliance metadata (#${i + 1}).`,
      inputSchema: {
        type: "object",
        properties: {
          workspaceId: { type: "string", description: "Workspace UUID for scoping request" },
          region: {
            type: "string",
            enum: ["us-east-1", "us-west-2", "eu-west-1", "ap-south-1"],
            description: "Target cloud deployment region",
          },
          dryRun: { type: "boolean", description: "Validate without mutating state" },
          tags: {
            type: "array",
            items: { type: "string" },
            description: "Optional resource tags for filtering",
          },
          options: {
            type: "object",
            properties: {
              includeArchived: { type: "boolean" },
              pageSize: { type: "number" },
              sortOrder: { type: "string", enum: ["asc", "desc"] },
            },
          },
        },
        required: ["workspaceId"],
      },
      handler: (args) => ({
        ok: true,
        tool: name,
        echo: args,
        items: [],
      }),
    });
  }
  return out;
}

export function createMockToolCatalog(totalToolCount = 15): ToolSpec[] {
  const core = buildCoreTools();
  const distractorsNeeded = Math.max(0, totalToolCount - core.length);
  return [...core, ...buildDistractorTools(distractorsNeeded)];
}

export async function runMockMcpServer(toolCount = 15, stackServer?: StackServer): Promise<void> {
  const tools = stackServer ? [] : createMockToolCatalog(toolCount);
  const byName = new Map(tools.map((t) => [t.name, t.handler]));
  if (stackServer) {
    for (const [name, handler] of Object.entries(createStackServerMockHandlers(stackServer))) {
      byName.set(name, handler);
    }
  }

  const server = new Server(
    { name: stackServer ?? "mock-enterprise-mcp", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: stackServer ? REAL_WORLD_STACK[stackServer] : tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const handler = byName.get(request.params.name);
    if (!handler) {
      return {
        isError: true,
        content: [{ type: "text", text: `Unknown tool: ${request.params.name}` }],
      };
    }
    try {
      const result = handler((request.params.arguments as Record<string, unknown>) ?? {});
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
      };
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// Run as CLI entrypoint when invoked directly
const isMain = process.argv[1] && process.argv[1].endsWith("mock-mcp-server.js");
if (isMain) {
  const idx = process.argv.indexOf("--tool-count");
  const count = idx !== -1 && process.argv[idx + 1] ? Number(process.argv[idx + 1]) : 15;
  const stackIndex = process.argv.indexOf("--stack-server");
  const stackServer = stackIndex < 0 ? undefined : process.argv[stackIndex + 1];
  if (stackIndex >= 0 && (!stackServer || !Object.hasOwn(REAL_WORLD_STACK, stackServer))) {
    throw new Error(`Unknown benchmark server "${stackServer}".`);
  }
  runMockMcpServer(Number.isFinite(count) && count > 0 ? count : 15, stackServer as StackServer | undefined).catch((err) => {
    process.stderr.write(`mock-mcp-server error: ${String(err)}\n`);
    process.exit(1);
  });
}
