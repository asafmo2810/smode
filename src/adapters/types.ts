import { ClientName, ConfigScope, SmodeServerSpec, UpstreamServerConfig } from "../types.js";

export interface DiscoveredConfig {
  client: ClientName;
  scope: ConfigScope;
  path: string;
  exists: boolean;
  rootKey: string;
  format: "json" | "toml";
  label: string;
}

export interface ApplySmodeOptions {
  exclude?: string[];
  includeDisabled?: boolean;
  restore?: Record<string, UpstreamServerConfig>;
}

export interface ApplySmodeResult {
  wrapped: Record<string, UpstreamServerConfig>;
  skipped: string[];
  nextContent: string;
  changed: boolean;
}

export interface RestoreResult {
  restored: string[];
  nextContent: string;
  changed: boolean;
}

export interface ClientAdapter {
  readonly client: ClientName;
  discoverPaths(scope: ConfigScope, cwd: string, homeDir?: string): Promise<DiscoveredConfig[]>;
  readServers(filePath: string, rootKey: string): Promise<Record<string, UpstreamServerConfig>>;
  applySmode(
    filePath: string,
    rootKey: string,
    smodeSpec: SmodeServerSpec,
    opts?: ApplySmodeOptions,
  ): Promise<ApplySmodeResult>;
  restoreServers(
    filePath: string,
    rootKey: string,
    servers: Record<string, UpstreamServerConfig>,
  ): Promise<RestoreResult>;
}
