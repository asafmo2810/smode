import { rankToolsBm25 } from "../upstream/catalog.js";
import { UpstreamToolInfo } from "../upstream/manager.js";
import { extractPositiveClauses } from "./clauses.js";
import { EmbeddingSearchBackend } from "./embedding.js";
import { RankedTool, SearchBackend, SearchBackendMetrics } from "./types.js";

export interface Bm25FallbackOptions {
  minTopScore?: number;
  ambiguousScoreCeiling?: number;
  minTopMarginRatio?: number;
}

/**
 * Runs zero-overhead BM25 first (after stripping negative/exclusion clauses)
 * and lazily loads MiniLM semantic embedding only when BM25 has no match,
 * low top confidence, or an ambiguous tight tie below the score ceiling.
 */
export class Bm25FallbackSearchBackend implements SearchBackend {
  readonly mode = "bm25-fallback" as const;
  private readonly embedder = new EmbeddingSearchBackend();
  private readonly minTopScore: number;
  private readonly ambiguousScoreCeiling: number;
  private readonly minTopMarginRatio: number;
  private totalQueries = 0;
  private fallbackQueries = 0;

  constructor(opts: Bm25FallbackOptions = {}) {
    this.minTopScore = opts.minTopScore ?? 8.0;
    this.ambiguousScoreCeiling = opts.ambiguousScoreCeiling ?? 14.0;
    this.minTopMarginRatio = opts.minTopMarginRatio ?? 1.15;
  }

  getFallbackStats(): { totalQueries: number; fallbackQueries: number } {
    return {
      totalQueries: this.totalQueries,
      fallbackQueries: this.fallbackQueries,
    };
  }

  async init(): Promise<SearchBackendMetrics> {
    return { loadTimeMs: 0, rssDeltaMb: 0 };
  }

  async rank(tools: UpstreamToolInfo[], query: string, limit: number): Promise<RankedTool[]> {
    if (!query.trim() || tools.length === 0) {
      return tools.slice(0, limit).map((tool) => ({ tool, score: 1 }));
    }

    this.totalQueries += 1;

    const rawClauses = extractPositiveClauses(query);
    const clauses = rawClauses.length > 0 ? rawClauses : [query];
    const positiveQuery = clauses.join("; ");

    const bm25Ranked = rankToolsBm25(tools, positiveQuery);
    const topScore = bm25Ranked[0]?.score ?? 0;
    const secondScore = bm25Ranked[1]?.score ?? 0;

    const shouldFallback =
      bm25Ranked.length === 0 ||
      topScore < this.minTopScore ||
      (bm25Ranked.length >= 2 &&
        topScore < this.ambiguousScoreCeiling &&
        secondScore > 0 &&
        topScore / secondScore < this.minTopMarginRatio);

    if (!shouldFallback) {
      return bm25Ranked.slice(0, limit);
    }

    this.fallbackQueries += 1;
    return this.embedder.rank(tools, positiveQuery, limit);
  }
}
