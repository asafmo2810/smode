import { UpstreamToolInfo } from "../upstream/manager.js";

export type SearchMode = "bm25" | "bm25-fallback" | "embedding" | "hybrid" | "nli" | "laya";

export interface RankedTool {
  tool: UpstreamToolInfo;
  score: number;
}

export interface SearchBackendMetrics {
  loadTimeMs: number;
  rssDeltaMb: number;
}

export interface SearchBackend {
  readonly mode: SearchMode;
  init(): Promise<SearchBackendMetrics>;
  rank(tools: UpstreamToolInfo[], query: string, limit: number): Promise<RankedTool[]>;
}
