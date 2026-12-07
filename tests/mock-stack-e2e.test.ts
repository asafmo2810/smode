import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";
import { createStackServerMockHandlers } from "../src/bench/mocks/index.js";
import { REAL_WORLD_STACK, type StackServer } from "../src/bench/real-world-stack.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MOCK_SERVER_JS = path.join(REPO_ROOT, "dist", "bench", "mock-mcp-server.js");

async function withStackClient<T>(
  stackServer: StackServer,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ name: `test-${stackServer}`, version: "0.1.0" }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MOCK_SERVER_JS, "--stack-server", stackServer],
    stderr: "pipe",
  });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

function parseTextResult(res: Awaited<ReturnType<Client["callTool"]>>): unknown {
  const content = res.content as Array<{ type: string; text?: string }>;
  const text = content.find((c) => c.type === "text")?.text ?? "";
  return JSON.parse(text);
}

describe("REAL_WORLD_STACK unified mock MCP servers", () => {
  it("provides 100% tool handler coverage across all 5 servers (103 tools)", () => {
    let total = 0;
    for (const [server, tools] of Object.entries(REAL_WORLD_STACK) as Array<
      [StackServer, (typeof REAL_WORLD_STACK)[StackServer]]
    >) {
      const handlers = createStackServerMockHandlers(server);
      const handlerKeys = Object.keys(handlers).sort();
      const toolNames = tools.map((t) => t.name).sort();
      expect(handlerKeys).toEqual(toolNames);
      total += toolNames.length;
    }
    expect(total).toBe(103);
  });

  it("executes cross-server T13 reduction live over stdio MCP (chrome_devtools -> github)", async () => {
    const sha = await withStackClient("chrome_devtools", async (client) => {
      const res = await client.callTool({
        name: "evaluate_script",
        arguments: { pageId: 3, function: "() => window.__APP_BUILD_SHA__" },
      });
      expect(res.isError).not.toBe(true);
      const parsed = parseTextResult(res);
      return typeof parsed === "string"
        ? parsed
        : (parsed as Record<string, unknown>).result ?? (parsed as Record<string, unknown>).value;
    });

    expect(sha).toBe("a1b2c3d4e5f67890abcdef1234567890abcdef12");

    await withStackClient("github", async (client) => {
      const res = await client.callTool({
        name: "get_commit",
        arguments: {
          owner: "acme-corp",
          repo: "dashboard-web",
          sha,
          include_diff: true,
        },
      });
      expect(res.isError).not.toBe(true);
      const commit = parseTextResult(res) as { files?: Array<{ filename: string; patch?: string }> };
      expect(commit.files?.some((f) => f.filename.includes("DashboardChart.tsx"))).toBe(true);
    });
  });

  it("executes cross-server T11 reduction live over stdio MCP (chrome_devtools -> supabase)", async () => {
    const apiBody = await withStackClient("chrome_devtools", async (client) => {
      const listRes = await client.callTool({
        name: "list_network_requests",
        arguments: { pageId: 1, resourceTypes: ["fetch"] },
      });
      expect(listRes.isError).not.toBe(true);
      const getRes = await client.callTool({
        name: "get_network_request",
        arguments: { pageId: 1, reqid: 101 },
      });
      expect(getRes.isError).not.toBe(true);
      return JSON.stringify(parseTextResult(getRes));
    });

    expect(apiBody).toContain("ord_901");

    await withStackClient("supabase", async (client) => {
      const sqlRes = await client.callTool({
        name: "execute_sql",
        arguments: { project_id: "w2e4r6t8y0", query: "SELECT id, total_cents FROM public.orders" },
      });
      expect(sqlRes.isError).not.toBe(true);
      const text = JSON.stringify(parseTextResult(sqlRes));
      expect(text).toContain("ord_901");
      expect(text).toContain("12900");
    });
  });
});
