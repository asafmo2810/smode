import { describe, expect, it } from "vitest";
import { REAL_WORLD_STACK } from "../src/bench/real-world-stack.js";
import { createSupabaseMockHandlers, SUPABASE_FIXTURES } from "../src/bench/mocks/supabase-mock.js";

describe("Supabase mock handlers", () => {
  it("covers 100% of all 27 tools in REAL_WORLD_STACK.supabase", () => {
    const handlers = createSupabaseMockHandlers();
    const expectedNames = REAL_WORLD_STACK.supabase.map((t) => t.name).sort();
    const actualNames = Object.keys(handlers).sort();

    expect(expectedNames).toHaveLength(27);
    expect(actualNames).toEqual(expectedNames);
    for (const name of expectedNames) {
      expect(typeof handlers[name]).toBe("function");
    }
  });

  it("returns blocked Postgres lock rows on project k9m2x7v4p1 and empty rows for other queries", () => {
    const h = createSupabaseMockHandlers();

    const lockResult = h.execute_sql({
      project_id: "k9m2x7v4p1",
      query: "SELECT pid, blocking_pid, wait_seconds FROM pg_stat_activity WHERE wait_event_type = 'Lock'",
    }) as { rows: Array<Record<string, unknown>>; rowCount: number; command: string };

    expect(lockResult.command).toBe("SELECT");
    expect(lockResult.rowCount).toBe(2);
    expect(lockResult.rows).toHaveLength(2);
    expect(lockResult.rows[0]).toMatchObject({
      table_name: "public.checkout_carts",
      wait_seconds: 47,
      wait_event_type: "Lock",
    });
    expect(lockResult.rows[0].pid).toBeTypeOf("number");
    expect(lockResult.rows[0].blocking_pid).toBeTypeOf("number");
    expect(lockResult.rows[0].query).toBeTypeOf("string");

    expect(lockResult.rows[1]).toMatchObject({
      table_name: "public.order_items",
      wait_seconds: 62,
      wait_event_type: "Lock",
    });

    // Case-insensitive match on pg_locks
    const pgLocksResult = h.execute_sql({
      project_id: "k9m2x7v4p1",
      query: "SELECT * FROM PG_LOCKS",
    }) as { rowCount: number };
    expect(pgLocksResult.rowCount).toBe(2);

    // Non-lock query falls back to structured empty response
    const otherResult = h.execute_sql({
      project_id: "k9m2x7v4p1",
      query: "SELECT now()",
    });
    expect(otherResult).toEqual({
      rows: [],
      rowCount: 0,
      command: "SELECT",
      project_id: "k9m2x7v4p1",
      query: "SELECT now()",
    });
  });

  it("returns live public.orders rows on project w2e4r6t8y0", () => {
    const h = createSupabaseMockHandlers();
    const res = h.execute_sql({
      project_id: "w2e4r6t8y0",
      query: "SELECT id, total_cents, status FROM public.orders ORDER BY id",
    }) as { rows: Array<Record<string, unknown>>; rowCount: number; command: string };

    expect(res.command).toBe("SELECT");
    expect(res.rowCount).toBe(3);
    expect(res.rows).toEqual([
      { id: "ord_901", total_cents: 12900, status: "paid" },
      { id: "ord_902", total_cents: 4550, status: "paid" },
      { id: "ord_903", total_cents: 8900, status: "pending" },
    ]);
  });

  it("returns SOC 2 / RLS security findings and performance index recommendations for p8v4n2k9q1", () => {
    const h = createSupabaseMockHandlers();

    const sec = h.get_advisors({ project_id: "p8v4n2k9q1", type: "security" }) as {
      project_id: string;
      type: string;
      advisors: Array<{ entity: string; title: string; description: string }>;
    };
    expect(sec.project_id).toBe("p8v4n2k9q1");
    expect(sec.type).toBe("security");
    expect(sec.advisors.some((a) => a.entity === "public.customer_invoices")).toBe(true);
    expect(sec.advisors.some((a) => a.entity === "public.audit_exports")).toBe(true);

    const perf = h.get_advisors({ project_id: "p8v4n2k9q1", type: "performance" }) as {
      type: string;
      advisors: Array<{ remediation: string }>;
    };
    expect(perf.type).toBe("performance");
    expect(perf.advisors.length).toBeGreaterThanOrEqual(1);
    expect(perf.advisors.some((a) => a.remediation.includes("INDEX"))).toBe(true);
  });

  it("returns project URL and publishable keys for q3w8e2r5t7", () => {
    const h = createSupabaseMockHandlers();

    expect(h.get_project_url({ project_id: "q3w8e2r5t7" })).toEqual({
      project_id: "q3w8e2r5t7",
      url: "https://q3w8e2r5t7.supabase.co",
    });

    expect(h.get_publishable_keys({ project_id: "q3w8e2r5t7" })).toEqual({
      project_id: "q3w8e2r5t7",
      keys: [{ name: "anon", key: "sb_publishable_q3w8e2r5t7_anon_demo_key" }],
    });
  });

  it("statefully applies migrations on m4n7b2v9c1 and exposes them in list_migrations", () => {
    const h = createSupabaseMockHandlers();

    const before = h.list_migrations({ project_id: "m4n7b2v9c1" }) as {
      migrations: Array<{ version: string; name: string }>;
    };
    const initialCount = before.migrations.length;

    expect(() => h.apply_migration({ project_id: "m4n7b2v9c1", name: "", query: "SELECT 1;" })).toThrow();
    expect(() => h.apply_migration({ project_id: "m4n7b2v9c1", name: "add_col", query: "" })).toThrow();

    const applied = h.apply_migration({
      project_id: "m4n7b2v9c1",
      name: "add_orders_idx",
      query: "CREATE INDEX idx_orders_status ON public.orders(status);",
    }) as { applied: boolean; version: string; name: string };

    expect(applied.applied).toBe(true);
    expect(applied.name).toBe("add_orders_idx");
    expect(applied.version).toMatch(/^\d{14}$/);

    const after = h.list_migrations({ project_id: "m4n7b2v9c1" }) as {
      migrations: Array<{ version: string; name: string }>;
    };
    expect(after.migrations).toHaveLength(initialCount + 1);
    expect(after.migrations[after.migrations.length - 1]).toMatchObject({
      version: applied.version,
      name: "add_orders_idx",
    });
  });

  it("lists and merges branches on d5f8g1h3j6 and rejects unknown branch_id", () => {
    const h = createSupabaseMockHandlers();

    const listed = h.list_branches({ project_id: "d5f8g1h3j6" }) as {
      branches: Array<{ id: string; name: string; project_id: string; status: string }>;
    };
    expect(listed.branches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "br_idx_orders_v2_99",
          name: "idx-orders-v2",
          project_id: "d5f8g1h3j6",
          status: "ACTIVE_HEALTHY",
        }),
      ]),
    );

    expect(() => h.merge_branch({ branch_id: "br_does_not_exist" })).toThrow(/Branch not found/);

    const merged = h.merge_branch({ branch_id: "br_idx_orders_v2_99" });
    expect(merged).toEqual({
      merged: true,
      branch_id: "br_idx_orders_v2_99",
      parent_project_id: "d5f8g1h3j6",
    });

    const afterMerge = h.list_branches({ project_id: "d5f8g1h3j6" }) as {
      branches: Array<{ id: string; status: string }>;
    };
    const updated = afterMerge.branches.find((b) => b.id === "br_idx_orders_v2_99");
    expect(updated?.status).toBe("MERGED");
  });

  it("enforces get_cost -> confirm_cost -> create_project flow on org_7k9m2p4x", () => {
    const h = createSupabaseMockHandlers();

    const estimate = h.get_cost({ organization_id: "org_7k9m2p4x", type: "project" });
    expect(estimate).toEqual({
      organization_id: "org_7k9m2p4x",
      type: "project",
      amount: 25,
      currency: "USD",
      recurrence: "monthly",
    });

    // Reject missing or unknown confirm_cost_id
    expect(() =>
      h.create_project({
        organization_id: "org_7k9m2p4x",
        name: "unauthorized-proj",
      }),
    ).toThrow();
    expect(() =>
      h.create_project({
        organization_id: "org_7k9m2p4x",
        name: "unauthorized-proj",
        confirm_cost_id: "cc_invalid",
      }),
    ).toThrow(/confirm_cost_id/);

    const confirmed = h.confirm_cost({
      organization_id: "org_7k9m2p4x",
      type: "project",
      amount: 25,
      recurrence: "monthly",
    }) as { confirm_cost_id: string; confirmed: boolean };
    expect(confirmed.confirmed).toBe(true);
    expect(confirmed.confirm_cost_id).toBe("cc_1");

    const created = h.create_project({
      organization_id: "org_7k9m2p4x",
      name: "payments-eu",
      region: "eu-central-1",
      confirm_cost_id: confirmed.confirm_cost_id,
    }) as { id: string; name: string; region: string; status: string };

    expect(created.name).toBe("payments-eu");
    expect(created.region).toBe("eu-central-1");
    expect(created.status).toBe("ACTIVE_HEALTHY");

    const fetched = h.get_project({ project_id: created.id }) as { id: string; name: string };
    expect(fetched.name).toBe("payments-eu");

    const allProjects = h.list_projects({}) as { projects: Array<{ id: string }> };
    expect(allProjects.projects.some((p) => p.id === created.id)).toBe(true);
  });

  it("supports all remaining stateful tools and isolates state across instances", () => {
    const h = createSupabaseMockHandlers();

    // Organizations
    const orgs = h.list_organizations({}) as { organizations: Array<{ id: string }> };
    expect(orgs.organizations.length).toBe(SUPABASE_FIXTURES.organizations.length);
    expect(h.get_organization({ organization_id: "org_7k9m2p4x" })).toMatchObject({
      id: "org_7k9m2p4x",
      name: "Acme Cloud Inc.",
    });

    // Pause and restore project
    expect(h.pause_project({ project_id: "q3w8e2r5t7" })).toMatchObject({
      project_id: "q3w8e2r5t7",
      status: "INACTIVE",
      paused: true,
    });
    expect(h.get_project({ project_id: "q3w8e2r5t7" })).toMatchObject({ status: "INACTIVE" });
    expect(h.restore_project({ project_id: "q3w8e2r5t7" })).toMatchObject({
      project_id: "q3w8e2r5t7",
      status: "ACTIVE_HEALTHY",
      restored: true,
    });

    // Tables, extensions, logs, generated TypeScript types
    const tables = h.list_tables({ project_id: "d5f8g1h3j6", schemas: ["analytics"] }) as {
      tables: Array<{ schema: string; name: string }>;
    };
    expect(tables.tables).toHaveLength(1);
    expect(tables.tables[0].name).toBe("daily_order_rollups");

    const exts = h.list_extensions({ project_id: "k9m2x7v4p1" }) as { extensions: Array<{ name: string }> };
    expect(exts.extensions.some((e) => e.name === "pgcrypto")).toBe(true);

    const logs = h.get_logs({ project_id: "k9m2x7v4p1", service: "postgres" }) as {
      logs: Array<{ service: string }>;
    };
    expect(logs.logs.length).toBeGreaterThan(0);
    expect(logs.logs[0].service).toBe("postgres");

    const tsTypes = h.generate_typescript_types({ project_id: "w2e4r6t8y0" }) as { types: string };
    expect(tsTypes.types).toContain("export interface Database");
    expect(tsTypes.types).toContain("orders:");
    expect(tsTypes.types).toContain("total_cents: number;");

    // Edge functions: list -> get -> deploy -> get updated
    const fns = h.list_edge_functions({ project_id: "w2e4r6t8y0" }) as {
      functions: Array<{ slug: string }>;
    };
    expect(fns.functions.some((f) => f.slug === "stripe-webhook")).toBe(true);
    expect(h.get_edge_function({ project_id: "w2e4r6t8y0", function_slug: "stripe-webhook" })).toMatchObject({
      slug: "stripe-webhook",
      version: 3,
    });

    const deployed = h.deploy_edge_function({
      project_id: "w2e4r6t8y0",
      name: "refund-worker",
      verify_jwt: true,
      files: [{ name: "index.ts", content: "Deno.serve(() => new Response('refund'));" }],
    }) as { slug: string; version: number };
    expect(deployed).toMatchObject({ slug: "refund-worker", version: 1 });
    expect(h.get_edge_function({ project_id: "w2e4r6t8y0", function_slug: "refund-worker" })).toMatchObject({
      slug: "refund-worker",
      version: 1,
    });

    // Branches: create -> reset -> delete
    const branchCost = h.confirm_cost({
      organization_id: "org_7k9m2p4x",
      type: "branch",
      amount: 25,
    }) as { confirm_cost_id: string };
    const newBranch = h.create_branch({
      project_id: "d5f8g1h3j6",
      name: "feat-rls",
      confirm_cost_id: branchCost.confirm_cost_id,
    }) as { id: string; status: string };
    expect(newBranch.status).toBe("ACTIVE_HEALTHY");

    const reset = h.reset_branch({
      branch_id: newBranch.id,
      migration_version: "20260610101500",
    });
    expect(reset).toMatchObject({
      reset: true,
      branch_id: newBranch.id,
      migration_version: "20260610101500",
    });

    const deleted = h.delete_branch({ branch_id: newBranch.id });
    expect(deleted).toEqual({
      deleted: true,
      branch_id: newBranch.id,
      parent_project_id: "d5f8g1h3j6",
    });

    // Fresh instance has isolated clean state
    const h2 = createSupabaseMockHandlers();
    expect((h2.list_branches({ project_id: "d5f8g1h3j6" }) as { branches: unknown[] }).branches).toHaveLength(1);
  });
});
