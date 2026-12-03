import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { formatDoctorReport, runDoctor } from "../dist/commands/doctor.js";
import { enableSmode } from "../src/commands/manage.js";
import { addServerToRegistry, removeServerFromRegistry } from "../src/commands/registry-manage.js";
import { runSandboxScript } from "../dist/commands/run.js";
import { evaluateToolPolicy, mergeToolPolicies } from "../src/policy.js";
import { getDefaultRegistryPath, loadRegistry } from "../src/registry.js";
import { createSmodeServer } from "../dist/server/mcp-server.js";
import { UpstreamManager } from "../src/upstream/manager.js";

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

describe("ToolPolicy evaluation", () => {
  it("blocks destructiveHint=true and readOnlyHint=false under readOnly policy", () => {
    const policy = { readOnly: true };
    expect(
      evaluateToolPolicy(policy, {
        server: "github",
        name: "delete_repo",
        annotations: { destructiveHint: true },
      }).allowed,
    ).toBe(false);

    expect(
      evaluateToolPolicy(policy, {
        server: "github",
        name: "create_issue",
        annotations: { readOnlyHint: false },
      }).allowed,
    ).toBe(false);

    expect(
      evaluateToolPolicy(policy, {
        server: "github",
        name: "list_issues",
        annotations: { readOnlyHint: true },
      }).allowed,
    ).toBe(true);

    expect(
      evaluateToolPolicy(policy, {
        server: "github",
        name: "unannotated_tool",
      }).allowed,
    ).toBe(true);
  });

  it("supports glob deny and allow rules (qualified and unqualified, case-insensitive)", () => {
    const policy = {
      allow: ["github.*", "docs.search*"],
      deny: ["github.delete_*", "DROP_*"],
    };

    expect(evaluateToolPolicy(policy, { server: "github", name: "list_issues" }).allowed).toBe(true);
    expect(evaluateToolPolicy(policy, { server: "github", name: "delete_branch" }).allowed).toBe(false);
    expect(evaluateToolPolicy(policy, { server: "github", name: "drop_table" }).allowed).toBe(false);
    expect(evaluateToolPolicy(policy, { server: "docs", name: "search_api" }).allowed).toBe(true);
    expect(evaluateToolPolicy(policy, { server: "slack", name: "post_message" }).allowed).toBe(false);
  });

  it("merges base and override policies cleanly", () => {
    const merged = mergeToolPolicies(
      { deny: ["github.delete_*"] },
      { readOnly: true, deny: ["supabase.drop_*"] },
    );
    expect(merged).toEqual({
      readOnly: true,
      deny: ["github.delete_*", "supabase.drop_*"],
    });
  });
});

describe("Policy enforcement in UpstreamManager", () => {
  it("filters denied tools from discovery and rejects direct callTool attempts", async () => {
    const upstream = new UpstreamManager(
      {
        mock: {
          transport: "stdio",
          command: process.execPath,
          args: [mockServerPath, "--tool-count", "15"],
        },
      },
      {
        policy: { deny: ["mock.list_users"] },
      },
    );

    try {
      const { tools } = await upstream.discoverAllTools();
      expect(tools.length).toBeGreaterThan(0);
      expect(tools.some((t) => t.name === "list_users")).toBe(false);

      await expect(upstream.callTool("mock", "list_users", {})).rejects.toThrow(
        /blocked by smode policy/i,
      );
    } finally {
      await upstream.closeAll();
    }
  });
});

describe("smode add, remove, enable policy, and hot-reload", () => {
  it("adds and removes servers directly in registry and hot-reloads in createSmodeServer", async () => {
    const projectDir = await makeTempDir("smode-add-proj-");
    const homeDir = await makeTempDir("smode-add-home-");
    const regPath = getDefaultRegistryPath("project", projectDir, homeDir);

    const added = await addServerToRegistry({
      name: "demo",
      scope: "project",
      cwd: projectDir,
      homeDir,
      config: {
        transport: "stdio",
        command: process.execPath,
        args: [mockServerPath, "--tool-count", "8"],
      },
    });
    expect(added.replaced).toBe(false);
    expect(added.registryPath).toBe(regPath);

    const { server, upstream, reloadRegistry } = await createSmodeServer({
      registryPath: regPath,
      disableStats: true,
      watchRegistry: false,
    });

    try {
      expect(upstream.getServerMappings().map((m) => m.raw)).toEqual(["demo"]);

      // Add a second server and hot-reload
      await addServerToRegistry({
        name: "demo2",
        scope: "project",
        cwd: projectDir,
        homeDir,
        config: {
          transport: "stdio",
          command: process.execPath,
          args: [mockServerPath, "--tool-count", "5"],
        },
      });

      const reloaded = await reloadRegistry();
      expect(reloaded).toBe(true);
      expect(upstream.getServerMappings().map((m) => m.raw).sort()).toEqual(["demo", "demo2"]);

      // Remove demo2 and hot-reload
      const removed = await removeServerFromRegistry({
        name: "demo2",
        scope: "project",
        cwd: projectDir,
        homeDir,
      });
      expect(removed.removed).toBe(true);

      const reloadedAgain = await reloadRegistry();
      expect(reloadedAgain).toBe(true);
      expect(upstream.getServerMappings().map((m) => m.raw)).toEqual(["demo"]);
    } finally {
      await server.close();
      await upstream.closeAll();
    }
  });

  it("persists ToolPolicy when enabling smode", async () => {
    const projectDir = await makeTempDir("smode-pol-proj-");
    const homeDir = await makeTempDir("smode-pol-home-");

    await writeFile(
      path.join(projectDir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          demo: {
            command: process.execPath,
            args: [mockServerPath, "--tool-count", "6"],
          },
        },
      }),
      "utf8",
    );

    await enableSmode({
      clients: ["claude"],
      scopes: ["project"],
      cwd: projectDir,
      homeDir,
      policy: { readOnly: true, deny: ["demo.delete_*"] },
    });

    const reg = await loadRegistry(getDefaultRegistryPath("project", projectDir, homeDir), "project");
    expect(reg.policy).toEqual({ readOnly: true, deny: ["demo.delete_*"] });
  });
});

describe("smode run and smode doctor", () => {
  it("runs a QuickJS script against a wrapped server and respects policy", async () => {
    const projectDir = await makeTempDir("smode-run-proj-");
    const homeDir = await makeTempDir("smode-run-home-");

    await addServerToRegistry({
      name: "mock",
      scope: "project",
      cwd: projectDir,
      homeDir,
      config: {
        transport: "stdio",
        command: process.execPath,
        args: [mockServerPath, "--tool-count", "10"],
      },
    });

    const okRes = await runSandboxScript({
      code: "const r = await mcp.mock.list_users({}); return Array.isArray(r.users) ? r.users.length : 0;",
      scopes: ["project"],
      cwd: projectDir,
      homeDir,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.result).toBeGreaterThan(0);

    const blockedRes = await runSandboxScript({
      code: "return await mcp.call('mock', 'list_users', {});",
      scopes: ["project"],
      cwd: projectDir,
      homeDir,
      policy: { deny: ["mock.list_users"] },
    });
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.error).toMatch(/blocked by smode policy/i);
  });

  it("smode doctor checks Node, QuickJS WASM, and wrapped servers", async () => {
    const projectDir = await makeTempDir("smode-doc-proj-");
    const homeDir = await makeTempDir("smode-doc-home-");

    await addServerToRegistry({
      name: "healthy",
      scope: "project",
      cwd: projectDir,
      homeDir,
      config: {
        transport: "stdio",
        command: process.execPath,
        args: [mockServerPath, "--tool-count", "10"],
      },
    });

    const report = await runDoctor({ scopes: ["project"], cwd: projectDir, homeDir });
    expect(report.ok).toBe(true);
    expect(report.checks.some((c) => c.name === "QuickJS WASM sandbox" && c.status === "ok")).toBe(true);
    expect(report.servers).toHaveLength(1);
    expect(report.servers[0].name).toBe("healthy");
    expect(report.servers[0].status).toBe("ok");
    expect(report.servers[0].toolCount).toBe(10);

    const formatted = formatDoctorReport(report);
    expect(formatted).toContain("Overall: HEALTHY");
  });

  it("emits truncation warning in execute response when output exceeds cap", async () => {
    const { server, upstream } = await createSmodeServer({
      servers: {},
      disableStats: true,
    });
    const client = new Client({ name: "test-client", version: "0.1.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const res = await client.callTool({
        name: "execute",
        arguments: {
          code: "return 'x'.repeat(400000);",
        },
      });
      const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? "";
      const parsed = JSON.parse(text) as { truncated?: boolean; warning?: string };
      expect(parsed.truncated).toBe(true);
      expect(parsed.warning).toMatch(/Output exceeded the size limit/i);
    } finally {
      await Promise.allSettled([client.close(), server.close(), upstream.closeAll()]);
    }
  });
});
