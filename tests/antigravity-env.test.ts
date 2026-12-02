import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { unwrapMcpResult } from "../src/upstream/manager.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CLI_PATH = path.join(ROOT, "dist", "cli.js");
const MOCK_OPS_SERVER = path.join(ROOT, "dist", "bench", "mock-mcp-server.js");
const PARITY_FIXTURE = path.join(ROOT, "tests", "fixtures", "parity-mock-server.mjs");

async function runSmodeCli(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(process.execPath, [CLI_PATH, ...args], { cwd });
}

async function connectStdioClient(
  command: string,
  args: string[],
  cwd: string,
): Promise<{ client: Client; close: () => Promise<void> }> {
  const client = new Client({ name: "antigravity-test-host", version: "0.1.0" });
  const transport = new StdioClientTransport({
    command,
    args,
    cwd,
    stderr: "pipe",
  });
  await client.connect(transport);
  return {
    client,
    close: async () => {
      try {
        await client.close();
      } catch {
        // ignore close errors
      }
    },
  };
}

describe("Antigravity environment with smode wrapping fake MCPs", () => {
  it("disables all direct fake MCP servers in .agents/mcp_config.json, exposes ONLY search & execute, and routes calls across wrapped fake MCPs", async () => {
    const tmpProject = await mkdtemp(path.join(os.tmpdir(), "smode-antigravity-env-"));
    const antigravityDir = path.join(tmpProject, ".agents");
    const antigravityConfigPath = path.join(antigravityDir, "mcp_config.json");

    try {
      await mkdir(antigravityDir, { recursive: true });

      // 1. Create an Antigravity project config with 3 fake MCP servers exposing 115+ raw tools directly
      const initialConfig = {
        mcpServers: {
          ops_mock: {
            command: process.execPath,
            args: [MOCK_OPS_SERVER, "--tool-count", "100"],
          },
          parity_fake: {
            command: process.execPath,
            args: [PARITY_FIXTURE, "--mode", "parity"],
          },
          billing_fake: {
            command: process.execPath,
            args: [PARITY_FIXTURE, "--mode", "simple-tag", "--tag", "billing"],
          },
        },
      };
      await writeFile(antigravityConfigPath, JSON.stringify(initialConfig, null, 2), "utf8");

      // Sanity check BEFORE enabling smode: direct fake MCPs expose 100+ raw tools
      const directOps = await connectStdioClient(
        initialConfig.mcpServers.ops_mock.command,
        initialConfig.mcpServers.ops_mock.args,
        tmpProject,
      );
      try {
        const rawTools = (await directOps.client.listTools()).tools;
        expect(rawTools.length).toBe(100);
        expect(rawTools.map((t) => t.name)).toContain("list_invoices");
        expect(rawTools.map((t) => t.name)).toContain("list_incidents");
      } finally {
        await directOps.close();
      }

      // 2. Run `smode enable --client antigravity --scope project`
      const enableOut = await runSmodeCli(
        ["enable", "--client", "antigravity", "--scope", "project"],
        tmpProject,
      );
      expect(enableOut.stdout).toContain("disabled & wrapped: ops_mock, parity_fake, billing_fake");

      // 3. Verify Antigravity's .agents/mcp_config.json disabled ALL other MCP servers and left ONLY `smode`
      const wrappedConfig = JSON.parse(await readFile(antigravityConfigPath, "utf8")) as {
        mcpServers: Record<string, { command: string; args?: string[] }>;
      };
      expect(Object.keys(wrappedConfig.mcpServers)).toEqual(["smode"]);
      expect(wrappedConfig.mcpServers.ops_mock).toBeUndefined();
      expect(wrappedConfig.mcpServers.parity_fake).toBeUndefined();
      expect(wrappedConfig.mcpServers.billing_fake).toBeUndefined();

      // Verify `smode status` lists all 3 fake MCP servers inside the managed registry
      const statusOut = await runSmodeCli(["status", "--scope", "project"], tmpProject);
      expect(statusOut.stdout).toContain("ops_mock");
      expect(statusOut.stdout).toContain("parity_fake");
      expect(statusOut.stdout).toContain("billing_fake");

      // 4. Launch the EXACT `smode` entry from Antigravity's .agents/mcp_config.json (as Antigravity would)
      const smodeSpec = wrappedConfig.mcpServers.smode;
      const smodeHost = await connectStdioClient(smodeSpec.command, smodeSpec.args ?? [], tmpProject);

      try {
        // Verify ONLY `search` and `execute` are exposed — all 115+ raw tools are disabled/hidden
        const exposedTools = (await smodeHost.client.listTools()).tools;
        const exposedNames = exposedTools.map((t) => t.name).sort();
        expect(exposedNames).toEqual(["execute", "search"]);
        expect(exposedNames).not.toContain("list_invoices");
        expect(exposedNames).not.toContain("list_incidents");
        expect(exposedNames).not.toContain("capture_viewport");
        expect(exposedNames).not.toContain("whoami");

        // Search description should summarize all 3 wrapped fake MCP servers
        const searchTool = exposedTools.find((t) => t.name === "search")!;
        expect(searchTool.description).toContain("ops_mock");
        expect(searchTool.description).toContain("parity_fake");
        expect(searchTool.description).toContain("billing_fake");

        // 5. Discover tools across all 3 wrapped fake MCPs via `search` (multi-query RRF)
        const searchRes = await smodeHost.client.callTool({
          name: "search",
          arguments: {
            queries: ["unpaid bills", "screenshot", "billing whoami"],
            limit: 10,
          },
        });
        const searchText = String(unwrapMcpResult(searchRes).parsed);
        expect(searchText).toContain("mcp.ops_mock.list_invoices");
        expect(searchText).toContain("mcp.parity_fake.capture_viewport");
        expect(searchText).toContain("mcp.billing_fake.whoami");

        // 6. Execute sandboxed code chaining calls across all 3 fake MCPs in one turn
        const execRes = await smodeHost.client.callTool({
          name: "execute",
          arguments: {
            code: `
              const [inv, tag, echo] = await Promise.all([
                mcp.ops_mock.list_invoices({}),
                mcp.billing_fake.whoami({}),
                mcp.parity_fake.echo_args({ env: "antigravity" }),
              ]);
              const overdue = inv.invoices.filter((i) => i.status === "overdue");
              return {
                overdueCount: overdue.length,
                billingTag: tag.tag,
                echoedEnv: echo.received.env,
              };
            `,
          },
        });
        const execPayload = unwrapMcpResult(execRes).parsed as {
          ok: boolean;
          result: { overdueCount: number; billingTag: string; echoedEnv: string };
          _meta: { toolCallsCount: number };
        };
        expect(execPayload.ok).toBe(true);
        expect(execPayload.result.overdueCount).toBeGreaterThan(0);
        expect(execPayload.result.billingTag).toBe("billing");
        expect(execPayload.result.echoedEnv).toBe("antigravity");
        expect(execPayload._meta.toolCallsCount).toBe(3);

        // 7. Verify upstream MCP resources & prompts remain accessible through smode
        const resources = await smodeHost.client.listResources();
        expect(resources.resources.some((r) => r.uri === "docs://readme")).toBe(true);
        const prompts = await smodeHost.client.listPrompts();
        expect(prompts.prompts.some((p) => p.name === "summarize_code")).toBe(true);
      } finally {
        await smodeHost.close();
      }

      // 8. Run `smode disable --client antigravity --scope project` and verify all 3 fake MCPs are restored
      await runSmodeCli(["disable", "--client", "antigravity", "--scope", "project"], tmpProject);
      const restoredConfig = JSON.parse(await readFile(antigravityConfigPath, "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      expect(Object.keys(restoredConfig.mcpServers).sort()).toEqual([
        "billing_fake",
        "ops_mock",
        "parity_fake",
      ]);
      expect(restoredConfig.mcpServers.smode).toBeUndefined();
    } finally {
      await rm(tmpProject, { recursive: true, force: true });
    }
  }, 30000);
});
