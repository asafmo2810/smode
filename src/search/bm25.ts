import { rankToolsBm25 } from "../upstream/catalog.js";
import { UpstreamToolInfo } from "../upstream/manager.js";
import { RankedTool, SearchBackend, SearchBackendMetrics } from "./types.js";

export class Bm25SearchBackend implements SearchBackend {
  readonly mode = "bm25" as const;

  async init(): Promise<SearchBackendMetrics> {
    return { loadTimeMs: 0, rssDeltaMb: 0 };
  }

  async rank(tools: UpstreamToolInfo[], query: string, limit: number): Promise<RankedTool[]> {
    return rankToolsBm25(tools, query).slice(0, limit);
  }
}
