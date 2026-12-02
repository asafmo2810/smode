import { rankToolsBm25, tokenizeText } from "../upstream/catalog.js";
import { UpstreamToolInfo } from "../upstream/manager.js";
import { extractQueryClauses } from "./clauses.js";
import {
  cosineDot,
  EmbeddingModelId,
  EmbeddingSearchBackend,
} from "./embedding.js";
import { RankedTool, SearchBackend, SearchBackendMetrics } from "./types.js";

const RRF_K = 15;

const GENERIC_ACTION_VERBS = new Set([
  "list",
  "get",
  "create",
  "update",
  "delete",
  "sync",
  "export",
  "validate",
  "search",
  "fetch",
  "find",
  "set",
  "add",
  "remove",
  "check",
  "show",
  "give",
  "pull",
  "read",
  "write",
  "run",
]);

function toolKey(tool: UpstreamToolInfo): string {
  return `${tool.server}::${tool.name}`;
}

export interface HybridSearchOptions {
  model?: EmbeddingModelId;
  useBatchEmbedding?: boolean;
}

interface QueryScoreBreakdown {
  fused: Map<string, number>;
  semScores: Map<string, number>;
  bm25Norms: Map<string, number>;
}

/**
 * Combines semantic bi-encoder retrieval and cached BM25 via adaptive RRF,
 * contrastive negative demotion, and multi-clause coverage for compound tasks.
 */
export class HybridSearchBackend implements SearchBackend {
  readonly mode = "hybrid" as const;
  readonly embedder: EmbeddingSearchBackend;
  private readonly useBatchEmbedding: boolean;

  constructor(opts: HybridSearchOptions = {}) {
    this.embedder = new EmbeddingSearchBackend({ model: opts.model });
    this.useBatchEmbedding =
      opts.useBatchEmbedding ?? this.embedder.spec.queryPrefix.length > 0;
  }

  async init(): Promise<SearchBackendMetrics> {
    return this.embedder.init();
  }

  private scoreQueryWithVector(
    tools: UpstreamToolInfo[],
    q: string,
    qVec: Float32Array,
  ): QueryScoreBreakdown {
    const semPairs = tools
      .map((tool) => {
        const tVec = this.embedder.getCachedToolVector(tool)!;
        return {
          key: toolKey(tool),
          score: Math.max(0, cosineDot(qVec, tVec)),
        };
      })
      .sort((a, b) => b.score - a.score);

    const semRank = new Map<string, number>();
    const semScores = new Map<string, number>();
    semPairs.forEach((p, idx) => {
      semRank.set(p.key, idx + 1);
      semScores.set(p.key, p.score);
    });

    const bm25Ranked = rankToolsBm25(tools, q);
    const maxBm25 = bm25Ranked[0]?.score ?? 0;
    const bm25Confidence = Math.min(1, maxBm25 / 10);

    const bm25Rank = new Map<string, number>();
    const bm25Norms = new Map<string, number>();
    let positiveIdx = 0;
    for (const r of bm25Ranked) {
      if (r.score <= 0) continue;
      positiveIdx += 1;
      const key = toolKey(r.tool);
      bm25Rank.set(key, positiveIdx);
      bm25Norms.set(key, maxBm25 > 0 ? r.score / maxBm25 : 0);
    }

    const fused = new Map<string, number>();
    for (const tool of tools) {
      const key = toolKey(tool);
      const rSem = semRank.get(key) ?? tools.length + 1;
      const rBm25 = bm25Rank.get(key);
      const cosine = semScores.get(key) ?? 0;
      const bm25Norm = bm25Norms.get(key) ?? 0;

      const semRrf = 0.58 / (RRF_K + rSem);
      const bm25Rrf =
        rBm25 !== undefined
          ? (0.42 * bm25Confidence * (0.5 + 0.5 * bm25Norm)) / (RRF_K + rBm25)
          : 0;
      const score =
        semRrf + bm25Rrf + 0.03 * cosine + 0.01 * bm25Confidence * bm25Norm;
      fused.set(key, score);
    }

    return { fused, semScores, bm25Norms };
  }

  async rank(tools: UpstreamToolInfo[], query: string, limit: number): Promise<RankedTool[]> {
    await this.init();
    if (!query.trim() || tools.length === 0) {
      return tools.slice(0, limit).map((tool) => ({ tool, score: 1 }));
    }

    await this.embedder.ensureToolEmbeddings(tools);

    const { positiveQuery, positiveClauses, negativeClauses } = extractQueryClauses(query);
    const hasMultiClauses = positiveClauses.length > 1;
    const hasNegatives = negativeClauses.length > 0;
    const negativeText = negativeClauses.join("; ");

    const textsToEmbed: string[] = [positiveQuery];
    if (hasMultiClauses) {
      textsToEmbed.push(...positiveClauses);
    }
    if (hasNegatives) {
      textsToEmbed.push(negativeText);
    }

    let queryVecs: Float32Array[];
    if (this.useBatchEmbedding) {
      queryVecs = await this.embedder.embedBatch(textsToEmbed, true);
    } else {
      queryVecs = [];
      for (const text of textsToEmbed) {
        queryVecs.push(await this.embedder.embedText(text, true));
      }
    }

    const posVec = queryVecs[0];
    const clauseVecs = hasMultiClauses
      ? queryVecs.slice(1, 1 + positiveClauses.length)
      : [];
    const negVec = hasNegatives ? queryVecs[queryVecs.length - 1] : null;

    const fullBreakdown = this.scoreQueryWithVector(tools, positiveQuery, posVec);
    const finalScores = new Map<string, number>(fullBreakdown.fused);

    if (hasMultiClauses) {
      const clauseBreakdowns = positiveClauses.map((clause, i) =>
        this.scoreQueryWithVector(tools, clause, clauseVecs[i]),
      );

      for (const tool of tools) {
        const key = toolKey(tool);
        const fullScore = fullBreakdown.fused.get(key) ?? 0;
        let maxClauseScore = 0;
        for (const cb of clauseBreakdowns) {
          const s = cb.fused.get(key) ?? 0;
          if (s > maxClauseScore) maxClauseScore = s;
        }
        finalScores.set(key, 0.58 * fullScore + 0.42 * maxClauseScore);
      }

      // Clause-winner coverage boost so multi-intent queries surface tools for each sub-intent
      const boostedWinners = new Set<string>();
      for (const cb of clauseBreakdowns) {
        let bestKey: string | null = null;
        let bestScore = -1;
        for (const tool of tools) {
          const key = toolKey(tool);
          const sem = cb.semScores.get(key) ?? 0;
          const lex = cb.bm25Norms.get(key) ?? 0;
          if (sem < 0.25 && lex < 0.5) continue;
          const s = cb.fused.get(key) ?? 0;
          if (s > bestScore) {
            bestScore = s;
            bestKey = key;
          }
        }
        if (bestKey && !boostedWinners.has(bestKey)) {
          boostedWinners.add(bestKey);
          finalScores.set(bestKey, (finalScores.get(bestKey) ?? 0) + 0.022);
        }
      }
    }

    if (hasNegatives && negVec) {
      const posTokens = new Set(tokenizeText(positiveQuery));
      const negOnlyTokens = new Set(
        tokenizeText(negativeText).filter(
          (t) => !posTokens.has(t) && !GENERIC_ACTION_VERBS.has(t),
        ),
      );

      for (const tool of tools) {
        const key = toolKey(tool);
        let score = finalScores.get(key) ?? 0;

        // 1. Semantic Rocchio demotion when tool aligns closer to excluded concepts
        const tVec = this.embedder.getCachedToolVector(tool)!;
        const negSim = Math.max(0, cosineDot(negVec, tVec));
        const posSim = fullBreakdown.semScores.get(key) ?? 0;
        if (negSim > 0.85 * posSim) {
          score -= 0.14 * (negSim - 0.85 * posSim);
        }

        // 2. Negative-only lexical demotion
        if (negOnlyTokens.size > 0) {
          const nameHits = new Set(
            tokenizeText(tool.name).filter((t) => negOnlyTokens.has(t)),
          ).size;
          const descHits = new Set(
            tokenizeText(tool.description).filter((t) => negOnlyTokens.has(t)),
          ).size;
          if (nameHits > 0 || descHits > 0) {
            const factor = Math.max(0.2, 1 - 0.3 * nameHits - 0.12 * descHits);
            score *= factor;
          }
        }

        finalScores.set(key, Math.max(0, score));
      }
    }

    return tools
      .map((tool) => ({ tool, score: finalScores.get(toolKey(tool)) ?? 0 }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}
