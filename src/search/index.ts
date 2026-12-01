import { Bm25FallbackSearchBackend } from "./bm25-fallback.js";
import { Bm25SearchBackend } from "./bm25.js";
import { EmbeddingSearchBackend } from "./embedding.js";
import { HybridSearchBackend } from "./hybrid.js";
import { LayaSearchBackend, startLayaDaemon } from "./laya.js";
import { NliDecisionSearchBackend } from "./nli.js";
import { SearchBackend, SearchMode } from "./types.js";

export * from "./types.js";
export {
  Bm25FallbackSearchBackend,
  Bm25SearchBackend,
  EmbeddingSearchBackend,
  HybridSearchBackend,
  LayaSearchBackend,
  NliDecisionSearchBackend,
  startLayaDaemon,
};

export function createSearchBackend(
  mode: SearchMode = "bm25",
  opts: { layaUrl?: string } = {},
): SearchBackend {
  switch (mode) {
    case "bm25-fallback":
      return new Bm25FallbackSearchBackend();
    case "embedding":
      return new EmbeddingSearchBackend();
    case "hybrid":
      return new HybridSearchBackend();
    case "nli":
      return new NliDecisionSearchBackend();
    case "laya":
      return new LayaSearchBackend({ layaUrl: opts.layaUrl });
    case "bm25":
    default:
      return new Bm25SearchBackend();
  }
}
