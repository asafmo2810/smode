import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Tokenizer } from "@huggingface/tokenizers";
import { InferenceSession, Tensor } from "onnxruntime-web";
import { UpstreamToolInfo } from "../upstream/manager.js";
import {
  EmbeddingSearchBackend,
  ensureModelFiles,
  formatToolForSemanticSearch,
} from "./embedding.js";
import { RankedTool, SearchBackend, SearchBackendMetrics } from "./types.js";

const HF_REPO = "Xenova/ms-marco-MiniLM-L-6-v2";
const CACHE_DIR = path.join(os.homedir(), ".cache", "smode-models", "ms-marco-MiniLM-L-6-v2");

const MODEL_FILES: Array<[string, string]> = [
  [`https://huggingface.co/${HF_REPO}/resolve/main/onnx/model_quantized.onnx`, "model_quantized.onnx"],
  [`https://huggingface.co/${HF_REPO}/resolve/main/tokenizer.json`, "tokenizer.json"],
  [`https://huggingface.co/${HF_REPO}/resolve/main/tokenizer_config.json`, "tokenizer_config.json"],
];

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

/**
 * Single-pass Cross-Encoder reranker (Jev/Laya-style relevance scoring)
 * running locally on CPU/WASM via MiniLM-L-6-v2 Q8 (~23 MB).
 */
export class RerankerSearchBackend implements SearchBackend {
  readonly mode = "reranker" as const;
  private session: InferenceSession | null = null;
  private tokenizer: Tokenizer | null = null;
  private initPromise: Promise<SearchBackendMetrics> | null = null;
  private readonly embedder = new EmbeddingSearchBackend();

  async init(): Promise<SearchBackendMetrics> {
    if (this.session && this.tokenizer) {
      return { loadTimeMs: 0, rssDeltaMb: 0 };
    }
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const t0 = performance.now();
      const rssBefore = process.memoryUsage().rss;

      await Promise.all([
        this.embedder.init(),
        ensureModelFiles(CACHE_DIR, MODEL_FILES),
      ]);

      const tokJson = JSON.parse(await readFile(path.join(CACHE_DIR, "tokenizer.json"), "utf8"));
      const tokCfg = JSON.parse(
        await readFile(path.join(CACHE_DIR, "tokenizer_config.json"), "utf8"),
      );
      this.tokenizer = new Tokenizer(tokJson, tokCfg);
      this.session = await InferenceSession.create(
        path.join(CACHE_DIR, "model_quantized.onnx"),
        { executionProviders: ["wasm"] },
      );

      const loadTimeMs = performance.now() - t0;
      const rssDeltaMb = (process.memoryUsage().rss - rssBefore) / (1024 * 1024);
      return { loadTimeMs, rssDeltaMb };
    })();

    return this.initPromise;
  }

  private async scorePair(query: string, docText: string): Promise<number> {
    const enc = this.tokenizer!.encode(query, { text_pair: docText });
    const maxLen = Math.min(enc.ids.length, 256);
    const ids = BigInt64Array.from(enc.ids.slice(0, maxLen).map(BigInt));
    const mask = BigInt64Array.from(enc.attention_mask.slice(0, maxLen).map(BigInt));
    const typeIds = new BigInt64Array(maxLen);
    const firstSep = enc.tokens.indexOf("[SEP]");
    if (firstSep !== -1 && firstSep < maxLen) {
      for (let i = firstSep + 1; i < maxLen; i++) {
        typeIds[i] = 1n;
      }
    }

    const out = await this.session!.run({
      input_ids: new Tensor("int64", ids, [1, maxLen]),
      attention_mask: new Tensor("int64", mask, [1, maxLen]),
      token_type_ids: new Tensor("int64", typeIds, [1, maxLen]),
    });

    const logit = Number(out.logits.data[0] ?? -10);
    return sigmoid(logit);
  }

  async rank(tools: UpstreamToolInfo[], query: string, limit: number): Promise<RankedTool[]> {
    await this.init();
    if (!query.trim()) {
      return tools.slice(0, limit).map((tool) => ({ tool, score: 1 }));
    }

    // Two-stage retrieval: shortlist top-25 via fast bi-encoder embeddings, then cross-encode
    const shortlistCount = Math.min(tools.length, Math.max(25, limit * 2));
    const candidates = await this.embedder.rank(tools, query, shortlistCount);

    const reranked: RankedTool[] = [];
    for (const c of candidates) {
      const prob = await this.scorePair(query, formatToolForSemanticSearch(c.tool));
      reranked.push({
        tool: c.tool,
        score: 0.75 * prob + 0.25 * c.score,
      });
    }

    return reranked.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}
