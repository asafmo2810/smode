export type ClientName = "claude" | "codex" | "antigravity" | "copilot" | "cursor" | "windsurf";

export type ConfigScope = "project" | "global";

export type UpstreamTransportType = "stdio" | "http" | "sse";

export interface StdioUpstreamConfig {
  transport: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface RemoteUpstreamConfig {
  transport: "http" | "sse";
  url: string;
  headers?: Record<string, string>;
}

export type UpstreamServerConfig = (StdioUpstreamConfig | RemoteUpstreamConfig) & {
  /** Preserved raw client config object for lossless restore. */
  raw?: Record<string, unknown>;
};

export interface ToolPolicy {
  /** Require an explicit read-only annotation and block destructive tools. */
  readOnly?: boolean;
  /** Glob patterns (e.g. "github.delete_*", "*.drop_*") of tools to block. */
  deny?: string[];
  /** Optional allowlist of glob patterns; when non-empty, only matching tools are permitted. */
  allow?: string[];
  /** Additional allowlists from combined policies. A tool must match each list. */
  additionalAllowlists?: string[][];
}

export interface ManagedServerEntry {
  name: string;
  config: UpstreamServerConfig;
  sourceClient: ClientName | "manual";
  sourcePath: string;
  sourceKey: string;
  addedAt: string;
}

export interface BackupRecord {
  client: ClientName;
  sourcePath: string;
  backupPath: string;
  createdAt: string;
}

export interface SmodeRegistry {
  version: 1;
  scope: ConfigScope;
  updatedAt: string;
  servers: Record<string, ManagedServerEntry>;
  backups: BackupRecord[];
  policy?: ToolPolicy;
}

export interface SmodeServerSpec {
  command: string;
  args: string[];
}
