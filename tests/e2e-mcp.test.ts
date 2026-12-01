import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
        },
        backups: [],
      }),
    );

    const client = new Client({ name: "e2e-test-client", version: "0.1.0" }, { capabilities: {} });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliPath, "serve", "--registry", registryPath],
      stderr: "pipe",
    });

    await client.connect(transport);
    try {
      const list = await client.listTools();
      expect(list.tools.map((t) => t.name).sort()).toEqual(["execute", "search"]);
      const searchTool = list.tools.find((t) => t.name === "search")!;
      expect(searchTool.description).toContain("Wrapped MCP servers & capabilities:");
      expect(searchTool.description).toContain("mock (30 tools):");

      // 1. Search returns compact TypeScript signatures
      const searchRes = await client.callTool({
        name: "search",
        arguments: { query: "incident", detail: "signatures" },
      });
      const searchText = String(unwrapMcpResult(searchRes).parsed);
      expect(searchText).toContain("mcp.mock.list_incidents");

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
});
