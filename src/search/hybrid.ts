import { rankToolsBm25 } from "../upstream/catalog.js";
import { UpstreamToolInfo } from "../upstream/manager.js";
import { EmbeddingSearchBackend } from "./embedding.js";
import { extractPositiveClauses } from "./nli.js";
import { RankedTool, SearchBackend, SearchBackendMetrics } from "./types.js";

const RRF_K = 20;

function toolKey(tool: UpstreamToolInfo): string {
  return `${tool.server}::${tool.name}`;
}

/**
 * Combines pure semantic cosine ranking (MiniLM-L6-v2 Q8) and lexical BM25
 * via Reciprocal Rank Fusion (RRF), after stripping negative/exclusion clauses.
 */
export class HybridSearchBackend implements SearchBackend {
  readonly mode = "hybrid" as const;
  private readonly embedder = new EmbeddingSearchBackend();

  async init(): Promise<SearchBackendMetrics> {
    return this.embedder.init();
  }

  private async scoreSingleQueryRrf(
    tools: UpstreamToolInfo[],
    q: string,
  ): Promise<Map<string, number>> {
    const semRanked = await this.embedder.rankSemanticOnly(tools, q);
    const bm25Ranked = rankToolsBm25(tools, q);

    const semRank = new Map<string, number>();
    const semScore = new Map<string, number>();
    semRanked.forEach((r, idx) => {
      const key = toolKey(r.tool);
      semRank.set(key, idx + 1);
      semScore.set(key, r.score);
    });

    const bm25Rank = new Map<string, number>();
    const bm25Score = new Map<string, number>();
    const maxBm25 = bm25Ranked[0]?.score ?? 0;
    let positiveBm25Idx = 0;
    for (const r of bm25Ranked) {
      if (r.score <= 0) continue;
      positiveBm25Idx += 1;
      const key = toolKey(r.tool);
      bm25Rank.set(key, positiveBm25Idx);
      bm25Score.set(key, maxBm25 > 0 ? r.score / maxBm25 : 0);
    }

    const fallbackRank = tools.length + 1;
    const scores = new Map<string, number>();
    for (const tool of tools) {
      const key = toolKey(tool);
      const rSem = semRank.get(key) ?? fallbackRank;
      const rBm25 = bm25Rank.get(key) ?? fallbackRank;
      const cosine = semScore.get(key) ?? 0;
      const bm25Norm = bm25Score.get(key) ?? 0;
      const score =
        0.55 / (RRF_K + rSem) +
        0.45 / (RRF_K + rBm25) +
        0.02 * cosine +
        0.015 * bm25Norm;
      scores.set(key, score);
    }
    return scores;
  }

  async rank(tools: UpstreamToolInfo[], query: string, limit: number): Promise<RankedTool[]> {
    await this.init();
    if (!query.trim() || tools.length === 0) {
      return tools.slice(0, limit).map((tool) => ({ tool, score: 1 }));
    }

    const rawClauses = extractPositiveClauses(query);
    const clauses = rawClauses.length > 0 ? rawClauses : [query];
    const positiveQuery = clauses.join("; ");

    const fullScores = await this.scoreSingleQueryRrf(tools, positiveQuery);

    let finalScores = fullScores;
    if (clauses.length > 1) {
      const clauseScoreMaps = await Promise.all(
        clauses.map((clause) => this.scoreSingleQueryRrf(tools, clause)),
      );
      finalScores = new Map<string, number>();
      for (const tool of tools) {
        const key = toolKey(tool);
        const fullScore = fullScores.get(key) ?? 0;
        let maxClauseScore = 0;
        for (const m of clauseScoreMaps) {
          const s = m.get(key) ?? 0;
          if (s > maxClauseScore) maxClauseScore = s;
        }
        finalScores.set(key, 0.55 * fullScore + 0.45 * maxClauseScore);
      }
    }

    return tools
      .map((tool) => ({ tool, score: finalScores.get(toolKey(tool)) ?? 0 }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}
