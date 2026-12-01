import { Bm25SearchBackend } from "./bm25.js";
import { EmbeddingSearchBackend } from "./embedding.js";
import { LayaSearchBackend, startLayaDaemon } from "./laya.js";
import { RerankerSearchBackend } from "./reranker.js";
import { SearchBackend, SearchMode } from "./types.js";

export * from "./types.js";
export {
  Bm25SearchBackend,
  EmbeddingSearchBackend,
  LayaSearchBackend,
  RerankerSearchBackend,
  startLayaDaemon,
};

export function createSearchBackend(
  mode: SearchMode = "bm25",
  opts: { layaUrl?: string } = {},
): SearchBackend {
  switch (mode) {
    case "embedding":
      return new EmbeddingSearchBackend();
    case "reranker":
      return new RerankerSearchBackend();
    case "laya":
      return new LayaSearchBackend({ layaUrl: opts.layaUrl });
    case "bm25":
    default:
      return new Bm25SearchBackend();
  }
}
