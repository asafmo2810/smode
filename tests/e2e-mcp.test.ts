import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import { unwrapMcpResult } from "../src/upstream/manager.js";

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.resolve(thisDir, "..", "dist", "cli.js");
const mockServerPath = path.resolve(thisDir, "..", "dist", "bench", "mock-mcp-server.js");

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("smode stdio MCP server end-to-end", () => {
  it("exposes ONLY search & execute and chains upstream MCP calls inside QuickJS", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "smode-e2e-"));
    tempDirs.push(tmp);
    const registryPath = path.join(tmp, "registry.json");

    await writeFile(
      registryPath,
      JSON.stringify({
        version: 1,
        scope: "project",
        updatedAt: new Date().toISOString(),
        servers: {
          mock: {
            name: "mock",
            config: {
              transport: "stdio",
              command: process.execPath,
              args: [mockServerPath, "--tool-count", "30"],
            },
            sourceClient: "claude",
            sourcePath: ".mcp.json",
            sourceKey: "mcpServers",
            addedAt: new Date().toISOString(),
          },
          other: {
            name: "other",
            config: { transport: "stdio", command: process.execPath, args: [mockServerPath] },
            sourceClient: "cursor",
            sourcePath: ".cursor/mcp.json",
            sourceKey: "mcpServers",
            addedAt: new Date().toISOString(),
          },
        },
        backups: [],
      }),
    );

    const client = new Client({ name: "e2e-test-client", version: "0.1.0" }, { capabilities: {} });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliPath, "serve", "--registry", registryPath, "--source-config", ".mcp.json"],
      stderr: "pipe",
    });

    await client.connect(transport);
    try {
      const list = await client.listTools();
      expect(list.tools.map((t) => t.name).sort()).toEqual(["execute", "search"]);
      const searchTool = list.tools.find((t) => t.name === "search")!;
      const executeTool = list.tools.find((t) => t.name === "execute")!;
      expect(searchTool._meta).toEqual({ "anthropic/alwaysLoad": true });
      expect(executeTool._meta).toEqual({ "anthropic/alwaysLoad": true });
      expect(searchTool.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
      expect(executeTool.annotations).toEqual({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
      expect(searchTool.description).toContain("Wrapped MCP servers & capabilities:");
      expect(searchTool.description).toContain("mock (30 tools):");
      expect(searchTool.description).not.toContain("other (");

      // 1. Search returns compact TypeScript signatures
      const searchRes = await client.callTool({
        name: "search",
        arguments: { query: "incident", detail: "signatures" },
      });
      const searchText = String(unwrapMcpResult(searchRes).parsed);
      expect(searchText).toContain("mcp.mock.list_incidents");

      // 1b. Search with detail="toc" returns full grouped TOC without 12-tool truncation
      const tocRes = await client.callTool({
        name: "search",
        arguments: { server: "mock", detail: "toc" },
      });
      const tocText = String(unwrapMcpResult(tocRes).parsed);
      expect(tocText).toContain("## mock (30 tools)");
      expect((tocText.match(/^- mcp\.mock\./gm) ?? []).length).toBe(30);

      // 2. Execute multi-step Promise.all script in QuickJS
      const execRes = await client.callTool({
        name: "execute",
        arguments: {
          code: `
            const { incidents } = await mcp.mock.list_incidents({ status: "open" });
            const uniqueIds = [...new Set(incidents.map((i) => i.ownerId))];
            const owners = await Promise.all(uniqueIds.map((userId) => mcp.mock.get_user({ userId })));
            const teamById = Object.fromEntries(owners.map((u) => [u.id, u.team]));
            const byTeam = {};
            for (const inc of incidents) {
              const team = teamById[inc.ownerId];
              byTeam[team] = (byTeam[team] || 0) + 1;
            }
            return byTeam;
          `,
        },
      });

      const payload = unwrapMcpResult(execRes).parsed as {
        ok: boolean;
        result: Record<string, number>;
        _meta: { toolCallsCount: number; upstreamRawBytes: number; outputBytes: number };
      };
      expect(payload.ok).toBe(true);
      expect(Object.values(payload.result).reduce((a, b) => a + b, 0)).toBe(10);
      expect(payload._meta.toolCallsCount).toBeGreaterThan(1);
      expect(payload._meta.upstreamRawBytes).toBeGreaterThan(payload._meta.outputBytes);
    } finally {
      await client.close();
    }
  });

  it.skipIf(process.platform === "win32").each(["SIGINT", "SIGTERM"] as const)(
    "stays responsive during execute and closes upstreams on %s",
    async (signal) => {
      const tmp = await mkdtemp(path.join(os.tmpdir(), "smode-shutdown-"));
      tempDirs.push(tmp);
      const registryPath = path.join(tmp, "registry.json");
      const pidPath = path.join(tmp, "upstream.pid");
      const upstreamCode = `
        import { writeFileSync } from "node:fs";
        import { runMockMcpServer } from ${JSON.stringify(pathToFileURL(mockServerPath).href)};
        process.on("SIGTERM", () => {});
        setInterval(() => {}, 1000);
        writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
        await runMockMcpServer();
      `;
      await writeFile(registryPath, JSON.stringify({
        servers: {
          mock: { config: {
            transport: "stdio", command: process.execPath,
            args: ["--input-type=module", "-e", upstreamCode],
          } },
        },
      }));
      const client = new Client({ name: "e2e-shutdown-test", version: "0.1.0" }, { capabilities: {} });
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [cliPath, "serve", "--registry", registryPath],
        stderr: "pipe",
      });
      await client.connect(transport);
      let upstreamPid: number | undefined;
      try {
        await client.listTools();
        upstreamPid = Number(await readFile(pidPath, "utf8"));
        expect(upstreamPid).toBeGreaterThan(0);
        const pending = client.callTool({
          name: "execute",
          arguments: { code: "while (true) {}", timeoutMs: 30_000 },
        }).catch(() => null);
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
        await client.ping({ timeout: 1000 });
        const closed = new Promise<void>((resolve) => { client.onclose = resolve; });
        const start = performance.now();
        process.kill(transport.pid!, signal);
        await closed;
        expect(performance.now() - start).toBeLessThan(500);
        expect(await pending).toBeNull();
        expect(() => process.kill(upstreamPid!, 0)).toThrow();
      } finally {
        await client.close();
        if (upstreamPid && upstreamPid > 0) {
          try { process.kill(upstreamPid, "SIGKILL"); } catch { /* Child already exited. */ }
        }
      }
    },
  );
});
