export type MockToolHandler = (args: Record<string, unknown>) => unknown;

export interface SupabaseOrganization {
  id: string;
  name: string;
  slug: string;
  plan: "free" | "pro" | "team" | "enterprise";
  billing_email: string;
  region_default: string;
}

export interface SupabaseProject {
  id: string;
  organization_id: string;
  name: string;
  region: string;
  status: "ACTIVE_HEALTHY" | "INACTIVE" | "COMING_UP";
  database: {
    host: string;
    port: number;
    version: string;
  };
  created_at: string;
}

export interface SupabaseColumn {
  name: string;
  data_type: string;
  is_nullable: boolean;
  is_primary_key?: boolean;
}

export interface SupabaseTable {
  schema: string;
  name: string;
  rls_enabled: boolean;
  row_estimate: number;
  columns: SupabaseColumn[];
}

export interface SupabaseExtension {
  name: string;
  schema: string;
  default_version: string;
  installed_version: string | null;
  comment: string;
}

export interface SupabaseMigration {
  version: string;
  name: string;
  query: string;
  applied_at: string;
}

export interface SupabaseAdvisorFinding {
  id: string;
  level: "ERROR" | "WARN" | "INFO";
  category: "security" | "performance";
  title: string;
  description: string;
  entity: string;
  remediation: string;
}

export interface SupabaseEdgeFunctionFile {
  name: string;
  content: string;
}

export interface SupabaseEdgeFunction {
  id: string;
  slug: string;
  name: string;
  project_id: string;
  status: "ACTIVE" | "THROTTLED";
  version: number;
  verify_jwt: boolean;
  entrypoint_path: string;
  import_map_path?: string;
  files: SupabaseEdgeFunctionFile[];
  updated_at: string;
}

export interface SupabaseBranch {
  id: string;
  name: string;
  project_id: string;
  status: "ACTIVE_HEALTHY" | "MERGED" | "RESETTING";
  migration_version: string;
  created_at: string;
}

export interface SupabaseLogEntry {
  id: string;
  timestamp: string;
  level: "INFO" | "WARN" | "ERROR";
  service: LogService;
  message: string;
}

export interface CostConfirmation {
  confirm_cost_id: string;
  organization_id: string;
  type: "project" | "branch";
  amount: number;
  recurrence: "hourly" | "monthly";
  currency: "USD";
}

type LogService = "api" | "postgres" | "auth" | "storage" | "edge-function" | "realtime";

const VALID_LOG_SERVICES = new Set<LogService>([
  "api",
  "postgres",
  "auth",
  "storage",
  "edge-function",
  "realtime",
]);

const VALID_ADVISOR_TYPES = new Set<"security" | "performance">(["security", "performance"]);
const VALID_COST_TYPES = new Set<"project" | "branch">(["project", "branch"]);
const VALID_RECURRENCES = new Set<"hourly" | "monthly">(["hourly", "monthly"]);

export const SUPABASE_FIXTURES = {
  organizations: [
    {
      id: "org_7k9m2p4x",
      name: "Acme Cloud Inc.",
      slug: "acme-cloud",
      plan: "enterprise",
      billing_email: "billing@acme-cloud.io",
      region_default: "us-east-1",
    },
    {
      id: "org_2b4n6v8c",
      name: "Northstar Labs",
      slug: "northstar-labs",
      plan: "pro",
      billing_email: "finance@northstar.dev",
      region_default: "eu-central-1",
    },
  ] satisfies SupabaseOrganization[],

  projects: [
    {
      id: "k9m2x7v4p1",
      organization_id: "org_7k9m2p4x",
      name: "prod-checkout-db",
      region: "us-east-1",
      status: "ACTIVE_HEALTHY",
      database: { host: "db.k9m2x7v4p1.supabase.co", port: 5432, version: "15.6.1.143" },
      created_at: "2026-01-12T09:15:00Z",
    },
    {
      id: "w2e4r6t8y0",
      organization_id: "org_7k9m2p4x",
      name: "commerce-orders-live",
      region: "us-east-1",
      status: "ACTIVE_HEALTHY",
      database: { host: "db.w2e4r6t8y0.supabase.co", port: 5432, version: "15.6.1.143" },
      created_at: "2026-02-04T14:30:00Z",
    },
    {
      id: "p8v4n2k9q1",
      organization_id: "org_7k9m2p4x",
      name: "billing-compliance-prod",
      region: "us-west-2",
      status: "ACTIVE_HEALTHY",
      database: { host: "db.p8v4n2k9q1.supabase.co", port: 5432, version: "15.6.1.143" },
      created_at: "2026-03-19T11:00:00Z",
    },
    {
      id: "q3w8e2r5t7",
      organization_id: "org_7k9m2p4x",
      name: "web-portal-staging",
      region: "us-east-1",
      status: "ACTIVE_HEALTHY",
      database: { host: "db.q3w8e2r5t7.supabase.co", port: 5432, version: "15.6.1.143" },
      created_at: "2026-04-08T16:45:00Z",
    },
    {
      id: "m4n7b2v9c1",
      organization_id: "org_7k9m2p4x",
      name: "core-migrations-db",
      region: "eu-central-1",
      status: "ACTIVE_HEALTHY",
      database: { host: "db.m4n7b2v9c1.supabase.co", port: 5432, version: "15.6.1.143" },
      created_at: "2026-05-22T08:20:00Z",
    },
    {
      id: "d5f8g1h3j6",
      organization_id: "org_7k9m2p4x",
      name: "analytics-orders-prod",
      region: "us-east-1",
      status: "ACTIVE_HEALTHY",
      database: { host: "db.d5f8g1h3j6.supabase.co", port: 5432, version: "15.6.1.143" },
      created_at: "2026-06-10T10:05:00Z",
    },
  ] satisfies SupabaseProject[],

  blockedLockRows: [
    {
      pid: 41822,
      blocking_pid: 41790,
      table_name: "public.checkout_carts",
      wait_event_type: "Lock",
      wait_event: "relation",
      wait_seconds: 47,
      state: "active",
      query: "UPDATE public.checkout_carts SET status = 'locked' WHERE cart_id = 'cart_8821'",
    },
    {
      pid: 41835,
      blocking_pid: 41790,
      table_name: "public.order_items",
      wait_event_type: "Lock",
      wait_event: "transactionid",
      wait_seconds: 62,
      state: "active",
      query: "DELETE FROM public.order_items WHERE order_id = 'ord_4412' AND quantity = 0",
    },
  ],

  liveOrderRows: [
    { id: "ord_901", total_cents: 12900, status: "paid" },
    { id: "ord_902", total_cents: 4550, status: "paid" },
    { id: "ord_903", total_cents: 8900, status: "pending" },
  ],

  advisorsByProject: {
    p8v4n2k9q1: {
      security: [
        {
          id: "adv_sec_rls_001",
          level: "ERROR",
          category: "security",
          title: "RLS disabled in public schema",
          description:
            "Table public.customer_invoices is exposed via PostgREST without Row Level Security enabled (SOC 2 CC6.1 violation).",
          entity: "public.customer_invoices",
          remediation: "ALTER TABLE public.customer_invoices ENABLE ROW LEVEL SECURITY;",
        },
        {
          id: "adv_sec_pol_002",
          level: "WARN",
          category: "security",
          title: "Overly permissive RLS policy",
          description:
            "Policy allow_all_authenticated on public.audit_exports uses USING (true), granting cross-tenant read access.",
          entity: "public.audit_exports",
          remediation:
            "Restrict policy predicate to auth.jwt() ->> 'organization_id' = organization_id::text.",
        },
      ] satisfies SupabaseAdvisorFinding[],
      performance: [
        {
          id: "adv_perf_idx_001",
          level: "WARN",
          category: "performance",
          title: "Missing composite index on foreign key filter",
          description:
            "Sequential scans detected on public.customer_invoices filtering by (organization_id, created_at).",
          entity: "public.customer_invoices",
          remediation:
            "CREATE INDEX CONCURRENTLY idx_customer_invoices_org_created ON public.customer_invoices (organization_id, created_at DESC);",
        },
        {
          id: "adv_perf_idx_002",
          level: "INFO",
          category: "performance",
          title: "Unused index detected",
          description: "Index idx_audit_exports_legacy_ref has 0 scans over the past 30 days.",
          entity: "public.audit_exports",
          remediation: "DROP INDEX CONCURRENTLY public.idx_audit_exports_legacy_ref;",
        },
      ] satisfies SupabaseAdvisorFinding[],
    },
  } as Record<string, { security: SupabaseAdvisorFinding[]; performance: SupabaseAdvisorFinding[] }>,

  publishableKeysByProject: {
    q3w8e2r5t7: [
      {
        name: "anon",
        key: "sb_publishable_q3w8e2r5t7_anon_demo_key",
      },
    ],
  } as Record<string, Array<{ name: string; key: string }>>,

  tablesByProject: {
    k9m2x7v4p1: [
      {
        schema: "public",
        name: "checkout_carts",
        rls_enabled: true,
        row_estimate: 14200,
        columns: [
          { name: "cart_id", data_type: "text", is_nullable: false, is_primary_key: true },
          { name: "customer_id", data_type: "uuid", is_nullable: false },
          { name: "status", data_type: "text", is_nullable: false },
          { name: "updated_at", data_type: "timestamptz", is_nullable: false },
        ],
      },
      {
        schema: "public",
        name: "order_items",
        rls_enabled: true,
        row_estimate: 88500,
        columns: [
          { name: "id", data_type: "uuid", is_nullable: false, is_primary_key: true },
          { name: "order_id", data_type: "text", is_nullable: false },
          { name: "sku", data_type: "text", is_nullable: false },
          { name: "quantity", data_type: "integer", is_nullable: false },
        ],
      },
    ],
    w2e4r6t8y0: [
      {
        schema: "public",
        name: "orders",
        rls_enabled: true,
        row_estimate: 3,
        columns: [
          { name: "id", data_type: "text", is_nullable: false, is_primary_key: true },
          { name: "total_cents", data_type: "integer", is_nullable: false },
          { name: "status", data_type: "text", is_nullable: false },
        ],
      },
    ],
    p8v4n2k9q1: [
      {
        schema: "public",
        name: "customer_invoices",
        rls_enabled: false,
        row_estimate: 24100,
        columns: [
          { name: "id", data_type: "uuid", is_nullable: false, is_primary_key: true },
          { name: "organization_id", data_type: "uuid", is_nullable: false },
          { name: "amount_cents", data_type: "integer", is_nullable: false },
          { name: "created_at", data_type: "timestamptz", is_nullable: false },
        ],
      },
      {
        schema: "public",
        name: "audit_exports",
        rls_enabled: true,
        row_estimate: 4300,
        columns: [
          { name: "id", data_type: "uuid", is_nullable: false, is_primary_key: true },
          { name: "organization_id", data_type: "uuid", is_nullable: false },
          { name: "exported_by", data_type: "uuid", is_nullable: false },
        ],
      },
    ],
    m4n7b2v9c1: [
      {
        schema: "public",
        name: "schema_audit_log",
        rls_enabled: true,
        row_estimate: 120,
        columns: [
          { name: "id", data_type: "bigint", is_nullable: false, is_primary_key: true },
          { name: "migration_name", data_type: "text", is_nullable: false },
          { name: "applied_at", data_type: "timestamptz", is_nullable: false },
        ],
      },
    ],
    d5f8g1h3j6: [
      {
        schema: "public",
        name: "orders",
        rls_enabled: true,
        row_estimate: 512000,
        columns: [
          { name: "id", data_type: "uuid", is_nullable: false, is_primary_key: true },
          { name: "customer_id", data_type: "uuid", is_nullable: false },
          { name: "total_cents", data_type: "integer", is_nullable: false },
          { name: "created_at", data_type: "timestamptz", is_nullable: false },
        ],
      },
      {
        schema: "analytics",
        name: "daily_order_rollups",
        rls_enabled: true,
        row_estimate: 730,
        columns: [
          { name: "day", data_type: "date", is_nullable: false, is_primary_key: true },
          { name: "order_count", data_type: "integer", is_nullable: false },
          { name: "gross_cents", data_type: "bigint", is_nullable: false },
        ],
      },
    ],
  } as Record<string, SupabaseTable[]>,

  extensions: [
    {
      name: "pgcrypto",
      schema: "extensions",
      default_version: "1.3",
      installed_version: "1.3",
      comment: "cryptographic functions",
    },
    {
      name: "uuid-ossp",
      schema: "extensions",
      default_version: "1.1",
      installed_version: "1.1",
      comment: "generate universally unique identifiers (UUIDs)",
    },
    {
      name: "pg_stat_statements",
      schema: "extensions",
      default_version: "1.10",
      installed_version: "1.10",
      comment: "track planning and execution statistics of all SQL statements executed",
    },
    {
      name: "vector",
      schema: "extensions",
      default_version: "0.7.4",
      installed_version: null,
      comment: "vector data type and ivfflat and hnsw access methods",
    },
  ] satisfies SupabaseExtension[],

  migrationsByProject: {
    m4n7b2v9c1: [
      {
        version: "20260522082500",
        name: "init_schema_audit_log",
        query: "CREATE TABLE public.schema_audit_log (id bigint primary key, migration_name text not null, applied_at timestamptz not null default now());",
        applied_at: "2026-05-22T08:25:00Z",
      },
    ],
    d5f8g1h3j6: [
      {
        version: "20260610101500",
        name: "create_orders_table",
        query: "CREATE TABLE public.orders (id uuid primary key, customer_id uuid not null, total_cents integer not null, created_at timestamptz not null default now());",
        applied_at: "2026-06-10T10:15:00Z",
      },
    ],
  } as Record<string, SupabaseMigration[]>,

  branches: [
    {
      id: "br_idx_orders_v2_99",
      name: "idx-orders-v2",
      project_id: "d5f8g1h3j6",
      status: "ACTIVE_HEALTHY",
      migration_version: "20260610101500",
      created_at: "2026-11-28T15:10:00Z",
    },
  ] satisfies SupabaseBranch[],

  edgeFunctions: [
    {
      id: "fn_stripe_webhook_01",
      slug: "stripe-webhook",
      name: "stripe-webhook",
      project_id: "w2e4r6t8y0",
      status: "ACTIVE",
      version: 3,
      verify_jwt: false,
      entrypoint_path: "index.ts",
      files: [
        {
          name: "index.ts",
          content: 'Deno.serve(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));',
        },
      ],
      updated_at: "2026-11-15T12:00:00Z",
    },
    {
      id: "fn_health_check_02",
      slug: "health-check",
      name: "health-check",
      project_id: "q3w8e2r5t7",
      status: "ACTIVE",
      version: 1,
      verify_jwt: true,
      entrypoint_path: "index.ts",
      files: [
        {
          name: "index.ts",
          content: 'Deno.serve(() => new Response("ok"));',
        },
      ],
      updated_at: "2026-10-01T09:00:00Z",
    },
  ] satisfies SupabaseEdgeFunction[],
} as const;

function requireString(args: Record<string, unknown>, field: string): string {
  const value = args[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Missing or invalid required parameter: ${field}`);
  }
  return value.trim();
}

function sqlTypeToTs(dataType: string): string {
  const lower = dataType.toLowerCase();
  if (lower.includes("int") || lower === "numeric" || lower === "real" || lower === "double precision") {
    return "number";
  }
  if (lower === "boolean" || lower === "bool") {
    return "boolean";
  }
  if (lower.includes("json")) {
    return "Record<string, unknown>";
  }
  return "string";
}

function buildDefaultTables(projectId: string): SupabaseTable[] {
  return [
    {
      schema: "public",
      name: "app_metadata",
      rls_enabled: true,
      row_estimate: 12,
      columns: [
        { name: "key", data_type: "text", is_nullable: false, is_primary_key: true },
        { name: "value", data_type: "text", is_nullable: false },
        { name: "project_ref", data_type: "text", is_nullable: false },
      ],
    },
  ].map((t) => ({ ...t, name: `${t.name}_${projectId.slice(0, 4)}` }));
}

function buildServiceLogs(projectId: string, service: LogService): SupabaseLogEntry[] {
  const messages: Record<LogService, Array<{ level: "INFO" | "WARN" | "ERROR"; message: string }>> = {
    api: [
      { level: "INFO", message: `PostgREST request GET /rest/v1/orders 200 (14ms) [${projectId}]` },
      { level: "WARN", message: `PostgREST slow query threshold exceeded (412ms) [${projectId}]` },
    ],
    postgres: [
      { level: "INFO", message: `checkpoint complete: wrote 42 buffers (0.3%) [${projectId}]` },
      { level: "WARN", message: `process 41822 still waiting for ShareLock on relation after 30000ms [${projectId}]` },
    ],
    auth: [
      { level: "INFO", message: `GoTrue token refresh succeeded for user usr_001 [${projectId}]` },
    ],
    storage: [
      { level: "INFO", message: `Storage object signed URL issued for bucket invoices [${projectId}]` },
    ],
    "edge-function": [
      { level: "INFO", message: `Edge function invocation completed with status 200 (18ms) [${projectId}]` },
    ],
    realtime: [
      { level: "INFO", message: `Realtime channel public:orders subscribed (3 clients) [${projectId}]` },
    ],
  };

  return messages[service].map((entry, idx) => ({
    id: `log_${projectId}_${service}_${idx + 1}`,
    timestamp: `2026-12-07T15:4${idx}:00Z`,
    level: entry.level,
    service,
    message: entry.message,
  }));
}

export function createSupabaseMockHandlers(): Record<string, MockToolHandler> {
  const organizations: SupabaseOrganization[] = structuredClone(SUPABASE_FIXTURES.organizations);
  const projects: SupabaseProject[] = structuredClone(SUPABASE_FIXTURES.projects);
  const branches: SupabaseBranch[] = structuredClone(SUPABASE_FIXTURES.branches);
  const edgeFunctions: SupabaseEdgeFunction[] = structuredClone(SUPABASE_FIXTURES.edgeFunctions);
  const tablesByProject: Record<string, SupabaseTable[]> = structuredClone(SUPABASE_FIXTURES.tablesByProject);
  const migrationsByProject: Record<string, SupabaseMigration[]> = structuredClone(
    SUPABASE_FIXTURES.migrationsByProject,
  );
  const confirmedCosts = new Map<string, CostConfirmation>();

  let confirmCostSeq = 0;
  let projectSeq = 0;
  let branchSeq = 0;
  let migrationSeq = 0;

  function findOrgOrThrow(organizationId: string): SupabaseOrganization {
    const org = organizations.find((o) => o.id === organizationId);
    if (!org) {
      throw new Error(`Organization not found: ${organizationId}`);
    }
    return org;
  }

  function findProjectOrThrow(projectId: string): SupabaseProject {
    const project = projects.find((p) => p.id === projectId);
    if (!project) {
      throw new Error(`Project not found: ${projectId}`);
    }
    return project;
  }

  function findBranchOrThrow(branchId: string): SupabaseBranch {
    const branch = branches.find((b) => b.id === branchId);
    if (!branch) {
      throw new Error(`Branch not found: ${branchId}`);
    }
    return branch;
  }

  return {
    list_projects: () => {
      return { projects: structuredClone(projects) };
    },

    get_project: (args) => {
      const projectId = requireString(args, "project_id");
      return structuredClone(findProjectOrThrow(projectId));
    },

    list_organizations: () => {
      return { organizations: structuredClone(organizations) };
    },

    get_organization: (args) => {
      const organizationId = requireString(args, "organization_id");
      return structuredClone(findOrgOrThrow(organizationId));
    },

    get_cost: (args) => {
      const organizationId = requireString(args, "organization_id");
      findOrgOrThrow(organizationId);
      const type = requireString(args, "type") as "project" | "branch";
      if (!VALID_COST_TYPES.has(type)) {
        throw new Error(`Invalid cost type: ${type}`);
      }
      return {
        organization_id: organizationId,
        type,
        amount: 25,
        currency: "USD",
        recurrence: "monthly",
      };
    },

    confirm_cost: (args) => {
      const organizationId = requireString(args, "organization_id");
      findOrgOrThrow(organizationId);
      const type = requireString(args, "type") as "project" | "branch";
      if (!VALID_COST_TYPES.has(type)) {
        throw new Error(`Invalid cost type: ${type}`);
      }
      const amount = args.amount;
      if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
        throw new Error(`Invalid cost amount: ${String(amount)}`);
      }
      const recurrenceRaw = args.recurrence;
      let recurrence: "hourly" | "monthly" = "monthly";
      if (recurrenceRaw !== undefined) {
        if (typeof recurrenceRaw !== "string" || !VALID_RECURRENCES.has(recurrenceRaw as "hourly" | "monthly")) {
          throw new Error(`Invalid recurrence: ${String(recurrenceRaw)}`);
        }
        recurrence = recurrenceRaw as "hourly" | "monthly";
      }

      confirmCostSeq += 1;
      const confirmCostId = `cc_${confirmCostSeq}`;
      const record: CostConfirmation = {
        confirm_cost_id: confirmCostId,
        organization_id: organizationId,
        type,
        amount,
        recurrence,
        currency: "USD",
      };
      confirmedCosts.set(confirmCostId, record);
      return { ...record, confirmed: true };
    },

    create_project: (args) => {
      const organizationId = requireString(args, "organization_id");
      const org = findOrgOrThrow(organizationId);
      const name = requireString(args, "name");
      const confirmCostId = requireString(args, "confirm_cost_id");
      const confirmation = confirmedCosts.get(confirmCostId);
      if (!confirmation || confirmation.organization_id !== organizationId || confirmation.type !== "project") {
        throw new Error(`Invalid or unconfirmed confirm_cost_id: ${confirmCostId}`);
      }

      const region =
        typeof args.region === "string" && args.region.trim().length > 0 ? args.region.trim() : org.region_default;

      projectSeq += 1;
      const id = `prj_${String(projectSeq).padStart(4, "0")}_${name
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "")
        .slice(0, 6) || "app"}`;

      const created: SupabaseProject = {
        id,
        organization_id: organizationId,
        name,
        region,
        status: "ACTIVE_HEALTHY",
        database: {
          host: `db.${id}.supabase.co`,
          port: 5432,
          version: "15.6.1.143",
        },
        created_at: `2026-12-07T16:${String(projectSeq).padStart(2, "0")}:00Z`,
      };
      projects.push(created);
      tablesByProject[id] = buildDefaultTables(id);
      migrationsByProject[id] = [];
      return structuredClone(created);
    },

    pause_project: (args) => {
      const projectId = requireString(args, "project_id");
      const project = findProjectOrThrow(projectId);
      project.status = "INACTIVE";
      return { project_id: project.id, status: project.status, paused: true };
    },

    restore_project: (args) => {
      const projectId = requireString(args, "project_id");
      const project = findProjectOrThrow(projectId);
      project.status = "ACTIVE_HEALTHY";
      return { project_id: project.id, status: project.status, restored: true };
    },

    list_tables: (args) => {
      const projectId = requireString(args, "project_id");
      findProjectOrThrow(projectId);
      const allTables = tablesByProject[projectId] ?? buildDefaultTables(projectId);
      const schemas = Array.isArray(args.schemas)
        ? args.schemas.filter((s): s is string => typeof s === "string" && s.length > 0)
        : undefined;
      const filtered = schemas && schemas.length > 0 ? allTables.filter((t) => schemas.includes(t.schema)) : allTables;
      return {
        project_id: projectId,
        tables: structuredClone(filtered),
      };
    },

    list_extensions: (args) => {
      const projectId = requireString(args, "project_id");
      findProjectOrThrow(projectId);
      return {
        project_id: projectId,
        extensions: structuredClone(SUPABASE_FIXTURES.extensions),
      };
    },

    list_migrations: (args) => {
      const projectId = requireString(args, "project_id");
      findProjectOrThrow(projectId);
      const list = migrationsByProject[projectId] ?? [];
      return {
        project_id: projectId,
        migrations: structuredClone(list),
      };
    },

    apply_migration: (args) => {
      const projectId = requireString(args, "project_id");
      findProjectOrThrow(projectId);
      const name = requireString(args, "name");
      const query = requireString(args, "query");

      migrationSeq += 1;
      const version = `202612071600${String(migrationSeq).padStart(2, "0")}`;
      const record: SupabaseMigration = {
        version,
        name,
        query,
        applied_at: `2026-12-07T16:00:${String(migrationSeq).padStart(2, "0")}Z`,
      };

      if (!migrationsByProject[projectId]) {
        migrationsByProject[projectId] = [];
      }
      migrationsByProject[projectId].push(record);
      return {
        applied: true,
        version,
        name,
      };
    },

    execute_sql: (args) => {
      const projectId = requireString(args, "project_id");
      findProjectOrThrow(projectId);
      const query = requireString(args, "query");
      const lower = query.toLowerCase();

      if (
        projectId === "k9m2x7v4p1" &&
        (lower.includes("pg_stat_activity") || lower.includes("pg_locks") || lower.includes("lock"))
      ) {
        const rows = structuredClone(SUPABASE_FIXTURES.blockedLockRows);
        return {
          rows,
          rowCount: rows.length,
          command: "SELECT",
          project_id: projectId,
          query,
        };
      }

      if (lower.includes("public.orders")) {
        const rows = structuredClone(SUPABASE_FIXTURES.liveOrderRows);
        return {
          rows,
          rowCount: rows.length,
          command: "SELECT",
          project_id: projectId,
          query,
        };
      }

      return {
        rows: [],
        rowCount: 0,
        command: "SELECT",
        project_id: projectId,
        query,
      };
    },

    get_logs: (args) => {
      const projectId = requireString(args, "project_id");
      findProjectOrThrow(projectId);
      const service = requireString(args, "service") as LogService;
      if (!VALID_LOG_SERVICES.has(service)) {
        throw new Error(`Invalid log service: ${service}`);
      }
      return {
        project_id: projectId,
        service,
        logs: buildServiceLogs(projectId, service),
      };
    },

    get_advisors: (args) => {
      const projectId = requireString(args, "project_id");
      findProjectOrThrow(projectId);
      const type = requireString(args, "type") as "security" | "performance";
      if (!VALID_ADVISOR_TYPES.has(type)) {
        throw new Error(`Invalid advisor type: ${type}`);
      }
      const projectAdvisors = SUPABASE_FIXTURES.advisorsByProject[projectId];
      const advisors = projectAdvisors
        ? structuredClone(projectAdvisors[type])
        : [
            {
              id: `adv_${type}_${projectId}_001`,
              level: "INFO",
              category: type,
              title:
                type === "security"
                  ? "All public tables have Row Level Security enabled"
                  : "Query latency within baseline thresholds",
              description:
                type === "security"
                  ? `No critical security issues detected for project ${projectId}.`
                  : `No missing high-impact indexes detected for project ${projectId}.`,
              entity: "public",
              remediation: "No action required.",
            },
          ];
      return {
        project_id: projectId,
        type,
        advisors,
      };
    },

    get_project_url: (args) => {
      const projectId = requireString(args, "project_id");
      findProjectOrThrow(projectId);
      return {
        project_id: projectId,
        url: `https://${projectId}.supabase.co`,
      };
    },

    get_publishable_keys: (args) => {
      const projectId = requireString(args, "project_id");
      findProjectOrThrow(projectId);
      const keys = SUPABASE_FIXTURES.publishableKeysByProject[projectId] ?? [
        { name: "anon", key: `sb_publishable_${projectId}_anon_demo_key` },
      ];
      return {
        project_id: projectId,
        keys: structuredClone(keys),
      };
    },

    generate_typescript_types: (args) => {
      const projectId = requireString(args, "project_id");
      findProjectOrThrow(projectId);
      const tables = tablesByProject[projectId] ?? buildDefaultTables(projectId);
      const bySchema = new Map<string, SupabaseTable[]>();
      for (const table of tables) {
        const list = bySchema.get(table.schema) ?? [];
        list.push(table);
        bySchema.set(table.schema, list);
      }

      const schemaBlocks: string[] = [];
      for (const [schema, schemaTables] of bySchema.entries()) {
        const tableLines = schemaTables.map((t) => {
          const colLines = t.columns
            .map((c) => `          ${c.name}: ${sqlTypeToTs(c.data_type)}${c.is_nullable ? " | null" : ""};`)
            .join("\n");
          return `      ${t.name}: {\n        Row: {\n${colLines}\n        };\n      };`;
        });
        schemaBlocks.push(`  ${schema}: {\n    Tables: {\n${tableLines.join("\n")}\n    };\n  };`);
      }

      return {
        project_id: projectId,
        types: `export interface Database {\n${schemaBlocks.join("\n")}\n}\n`,
      };
    },

    list_edge_functions: (args) => {
      const projectId = requireString(args, "project_id");
      findProjectOrThrow(projectId);
      const fns = edgeFunctions
        .filter((f) => f.project_id === projectId)
        .map(({ files: _files, ...summary }) => structuredClone(summary));
      return {
        project_id: projectId,
        functions: fns,
      };
    },

    get_edge_function: (args) => {
      const projectId = requireString(args, "project_id");
      findProjectOrThrow(projectId);
      const slug = requireString(args, "function_slug");
      const fn = edgeFunctions.find((f) => f.project_id === projectId && f.slug === slug);
      if (!fn) {
        throw new Error(`Edge function not found: ${slug} in project ${projectId}`);
      }
      return structuredClone(fn);
    },

    deploy_edge_function: (args) => {
      const projectId = requireString(args, "project_id");
      findProjectOrThrow(projectId);
      const name = requireString(args, "name");
      if (!Array.isArray(args.files) || args.files.length === 0) {
        throw new Error("Missing or empty required parameter: files");
      }
      const files: SupabaseEdgeFunctionFile[] = args.files.map((item, idx) => {
        if (
          !item ||
          typeof item !== "object" ||
          typeof (item as Record<string, unknown>).name !== "string" ||
          typeof (item as Record<string, unknown>).content !== "string"
        ) {
          throw new Error(`Invalid file entry at index ${idx}`);
        }
        return {
          name: (item as Record<string, unknown>).name as string,
          content: (item as Record<string, unknown>).content as string,
        };
      });

      const entrypointPath =
        typeof args.entrypoint_path === "string" && args.entrypoint_path.trim().length > 0
          ? args.entrypoint_path.trim()
          : files[0].name;
      const importMapPath =
        typeof args.import_map_path === "string" && args.import_map_path.trim().length > 0
          ? args.import_map_path.trim()
          : undefined;
      const verifyJwt = typeof args.verify_jwt === "boolean" ? args.verify_jwt : true;

      const existing = edgeFunctions.find((f) => f.project_id === projectId && f.slug === name);
      if (existing) {
        existing.version += 1;
        existing.entrypoint_path = entrypointPath;
        existing.import_map_path = importMapPath;
        existing.verify_jwt = verifyJwt;
        existing.files = files;
        existing.updated_at = `2026-12-07T16:30:${String(existing.version).padStart(2, "0")}Z`;
        return structuredClone(existing);
      }

      const deployed: SupabaseEdgeFunction = {
        id: `fn_${name.replace(/[^a-z0-9]/gi, "_")}_${edgeFunctions.length + 1}`,
        slug: name,
        name,
        project_id: projectId,
        status: "ACTIVE",
        version: 1,
        verify_jwt: verifyJwt,
        entrypoint_path: entrypointPath,
        ...(importMapPath ? { import_map_path: importMapPath } : {}),
        files,
        updated_at: "2026-12-07T16:30:01Z",
      };
      edgeFunctions.push(deployed);
      return structuredClone(deployed);
    },

    create_branch: (args) => {
      const projectId = requireString(args, "project_id");
      const project = findProjectOrThrow(projectId);
      const name = requireString(args, "name");
      const confirmCostId = requireString(args, "confirm_cost_id");
      const confirmation = confirmedCosts.get(confirmCostId);
      if (!confirmation || confirmation.organization_id !== project.organization_id || confirmation.type !== "branch") {
        throw new Error(`Invalid or unconfirmed confirm_cost_id: ${confirmCostId}`);
      }

      branchSeq += 1;
      const migrations = migrationsByProject[projectId] ?? [];
      const latestVersion = migrations.length > 0 ? migrations[migrations.length - 1].version : "20261207000000";
      const created: SupabaseBranch = {
        id: `br_${name.toLowerCase().replace(/[^a-z0-9]/g, "_")}_${branchSeq}`,
        name,
        project_id: projectId,
        status: "ACTIVE_HEALTHY",
        migration_version: latestVersion,
        created_at: `2026-12-07T16:1${branchSeq}:00Z`,
      };
      branches.push(created);
      return structuredClone(created);
    },

    list_branches: (args) => {
      const projectId = requireString(args, "project_id");
      findProjectOrThrow(projectId);
      const matched = branches.filter((b) => b.project_id === projectId);
      return {
        project_id: projectId,
        branches: structuredClone(matched),
      };
    },

    delete_branch: (args) => {
      const branchId = requireString(args, "branch_id");
      const idx = branches.findIndex((b) => b.id === branchId);
      if (idx === -1) {
        throw new Error(`Branch not found: ${branchId}`);
      }
      const [removed] = branches.splice(idx, 1);
      return {
        deleted: true,
        branch_id: removed.id,
        parent_project_id: removed.project_id,
      };
    },

    merge_branch: (args) => {
      const branchId = requireString(args, "branch_id");
      const branch = findBranchOrThrow(branchId);
      branch.status = "MERGED";
      return {
        merged: true,
        branch_id: branch.id,
        parent_project_id: branch.project_id,
      };
    },

    reset_branch: (args) => {
      const branchId = requireString(args, "branch_id");
      const branch = findBranchOrThrow(branchId);
      const migrationVersion =
        typeof args.migration_version === "string" && args.migration_version.trim().length > 0
          ? args.migration_version.trim()
          : branch.migration_version;
      branch.migration_version = migrationVersion;
      branch.status = "ACTIVE_HEALTHY";
      return {
        reset: true,
        branch_id: branch.id,
        parent_project_id: branch.project_id,
        migration_version: branch.migration_version,
        status: branch.status,
      };
    },
  };
}
