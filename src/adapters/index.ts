import os from "node:os";
import { ClientName, ConfigScope } from "../types.js";
import { codexAdapter } from "./codex-adapter.js";
import { antigravityAdapter, claudeAdapter, copilotAdapter, cursorAdapter, windsurfAdapter } from "./json-adapter.js";
import { ClientAdapter, DiscoveredConfig } from "./types.js";

export * from "./types.js";
export { antigravityAdapter, claudeAdapter, copilotAdapter, codexAdapter, cursorAdapter, windsurfAdapter };

export const ALL_CLIENTS: ClientName[] = ["claude", "codex", "antigravity", "copilot", "cursor", "windsurf"];

export const ADAPTERS: Record<ClientName, ClientAdapter> = {
  claude: claudeAdapter,
  codex: codexAdapter,
  antigravity: antigravityAdapter,
  copilot: copilotAdapter,
  cursor: cursorAdapter,
  windsurf: windsurfAdapter,
};

export interface DiscoveryQuery {
  clients?: ClientName[];
  scopes?: ConfigScope[];
  cwd?: string;
  homeDir?: string;
}

export async function discoverAllConfigs(query: DiscoveryQuery = {}): Promise<DiscoveredConfig[]> {
  const clients = query.clients && query.clients.length > 0 ? query.clients : ALL_CLIENTS;
  const scopes: ConfigScope[] =
    query.scopes && query.scopes.length > 0 ? query.scopes : ["project", "global"];
  const cwd = query.cwd ?? process.cwd();
  const homeDir = query.homeDir ?? os.homedir();

  const results: DiscoveredConfig[] = [];
  for (const client of clients) {
    const adapter = ADAPTERS[client];
    for (const scope of scopes) {
      const discovered = await adapter.discoverPaths(scope, cwd, homeDir);
      results.push(...discovered);
    }
  }
  return results;
}
