import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parse as parseToml } from "smol-toml";
import { afterEach, describe, expect, it } from "vitest";
import { disableSmode, enableSmode, scanConfigs } from "../src/commands/manage.js";
import { getDefaultRegistryPath, loadRegistry } from "../src/registry.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "smode-adapters-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("client config adapters & enable/disable lifecycle", () => {
  it("discovers, wraps, disables raw MCPs, preserves non-MCP keys, and restores across all 4 clients", async () => {
    const root = await makeTempDir();
    const projectDir = path.join(root, "project");
    const homeDir = path.join(root, "home");

    await mkdir(projectDir, { recursive: true });
    await mkdir(path.join(projectDir, ".codex"), { recursive: true });
    await mkdir(path.join(projectDir, ".agents"), { recursive: true });
    await mkdir(path.join(projectDir, ".vscode"), { recursive: true });
    await mkdir(homeDir, { recursive: true });
    await mkdir(path.join(homeDir, ".codex"), { recursive: true });
    await mkdir(path.join(homeDir, ".gemini", "antigravity"), { recursive: true });

    // 1. Claude project + global (with extra keys that MUST be preserved)
    await writeFile(
      path.join(projectDir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] },
          keepme: { command: "echo", args: ["ok"] },
        },
      }),
    );
    await writeFile(
      path.join(homeDir, ".claude.json"),
      JSON.stringify({
        numStartups: 42,
        theme: "dark",
        mcpServers: {
          postgres: { command: "npx", args: ["-y", "@modelcontextprotocol/server-postgres"] },
        },
      }),
    );

    // 2. Codex project TOML (with extra Codex settings)
    await writeFile(
      path.join(projectDir, ".codex", "config.toml"),
      `model = "o4-mini"
approval_policy = "on-request"

[mcp_servers.filesystem]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-filesystem", "."]
`,
    );

    // 3. Antigravity global
    await writeFile(
      path.join(homeDir, ".gemini", "antigravity", "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          sheets: { url: "https://example.com/mcp", type: "http" },
        },
      }),
    );

    // 4. Copilot project (.vscode/mcp.json uses `servers`)
    await writeFile(
      path.join(projectDir, ".vscode", "mcp.json"),
      JSON.stringify({
        servers: {
          linear: { type: "stdio", command: "node", args: ["linear.js"] },
        },
      }),
    );

    // Scan first
    const scanBefore = await scanConfigs({ cwd: projectDir, homeDir });
    const existing = scanBefore.filter((s) => s.config.exists);
    expect(existing.length).toBeGreaterThanOrEqual(5);

    // Enable smode (excluding `keepme`)
    const enabled = await enableSmode({
      cwd: projectDir,
      homeDir,
      exclude: ["keepme"],
    });
    expect(enabled.length).toBe(5);

    // Verify Claude project config: github removed, keepme kept, smode injected
    const claudeProj = JSON.parse(await readFile(path.join(projectDir, ".mcp.json"), "utf8"));
    expect(Object.keys(claudeProj.mcpServers).sort()).toEqual(["keepme", "smode"]);

    // Verify Claude global config preserves numStartups & theme, removes postgres
    const claudeGlobal = JSON.parse(await readFile(path.join(homeDir, ".claude.json"), "utf8"));
    expect(claudeGlobal.numStartups).toBe(42);
    expect(claudeGlobal.theme).toBe("dark");
    expect(Object.keys(claudeGlobal.mcpServers)).toEqual(["smode"]);

    // Verify Codex TOML preserves model/approval_policy and removes filesystem
    const codexToml = parseToml(
      await readFile(path.join(projectDir, ".codex", "config.toml"), "utf8"),
    ) as Record<string, unknown>;
    expect(codexToml.model).toBe("o4-mini");
    expect(codexToml.approval_policy).toBe("on-request");
    expect(Object.keys(codexToml.mcp_servers as Record<string, unknown>)).toEqual(["smode"]);

    // Verify Copilot uses `servers` key with `type: "stdio"`
    const copilotJson = JSON.parse(
      await readFile(path.join(projectDir, ".vscode", "mcp.json"), "utf8"),
    );
    expect(Object.keys(copilotJson.servers)).toEqual(["smode"]);
    expect(copilotJson.servers.smode.type).toBe("stdio");

    // Verify registries stored wrapped servers
    const projReg = await loadRegistry(getDefaultRegistryPath("project", projectDir, homeDir));
    expect(Object.values(projReg.servers).map((s) => s.name).sort()).toEqual([
      "filesystem",
      "github",
      "linear",
    ]);

    const globalReg = await loadRegistry(getDefaultRegistryPath("global", projectDir, homeDir));
    expect(Object.values(globalReg.servers).map((s) => s.name).sort()).toEqual([
      "postgres",
      "sheets",
    ]);

    // Idempotent re-run should make zero changes
    const secondRun = await enableSmode({ cwd: projectDir, homeDir, exclude: ["keepme"] });
    expect(secondRun.length).toBe(0);

    // Disable smode and verify full restoration
    const disabled = await disableSmode({ cwd: projectDir, homeDir });
    expect(disabled.length).toBe(5);

    const restoredClaudeProj = JSON.parse(
      await readFile(path.join(projectDir, ".mcp.json"), "utf8"),
    );
    expect(Object.keys(restoredClaudeProj.mcpServers).sort()).toEqual(["github", "keepme"]);

    const restoredCodex = parseToml(
      await readFile(path.join(projectDir, ".codex", "config.toml"), "utf8"),
    ) as Record<string, unknown>;
    expect(Object.keys(restoredCodex.mcp_servers as Record<string, unknown>)).toEqual([
      "filesystem",
    ]);
    expect(restoredCodex.model).toBe("o4-mini");

    const restoredCopilot = JSON.parse(
      await readFile(path.join(projectDir, ".vscode", "mcp.json"), "utf8"),
    );
    expect(Object.keys(restoredCopilot.servers)).toEqual(["linear"]);
  });
});
