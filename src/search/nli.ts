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

const HF_REPO = "Xenova/deberta-v3-xsmall-mnli-fever-anli-ling-binary";
const CACHE_DIR = path.join(os.homedir(), ".cache", "smode-models", "deberta-v3-xsmall-nli");

const MODEL_FILES: Array<[string, string]> = [
  [`https://huggingface.co/${HF_REPO}/resolve/main/onnx/model_quantized.onnx`, "model_quantized.onnx"],
  [`https://huggingface.co/${HF_REPO}/resolve/main/tokenizer.json`, "tokenizer.json"],
  [`https://huggingface.co/${HF_REPO}/resolve/main/tokenizer_config.json`, "tokenizer_config.json"],
];

function entailmentProb(logitEntail: number, logitNotEntail: number): number {
  const maxL = Math.max(logitEntail, logitNotEntail);
  const e0 = Math.exp(logitEntail - maxL);
  const e1 = Math.exp(logitNotEntail - maxL);
  return e0 / (e0 + e1);
}

/**
 * CPU-compatible Laya-equivalent ("System 1" binary decision model) using
 * DeBERTa-v3-xsmall NLI (~83 MB Q8 ONNX) over onnxruntime-web WASM.
 *
 * Works on Intel Mac (darwin/x64), Apple Silicon, Linux, and Windows.
 */
export class NliDecisionSearchBackend implements SearchBackend {
  readonly mode = "nli" as const;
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

  private async decideEntailment(query: string, tool: UpstreamToolInfo): Promise<number> {
    const hypothesis = `The request requires calling the tool: ${formatToolForSemanticSearch(tool)}`;
    const enc = this.tokenizer!.encode(query, { text_pair: hypothesis });
    const maxLen = Math.min(enc.ids.length, 256);
    const ids = BigInt64Array.from(enc.ids.slice(0, maxLen).map(BigInt));
    const mask = BigInt64Array.from(enc.attention_mask.slice(0, maxLen).map(BigInt));

    const feeds: Record<string, Tensor> = {
      input_ids: new Tensor("int64", ids, [1, maxLen]),
      attention_mask: new Tensor("int64", mask, [1, maxLen]),
    };

    if (this.session!.inputNames.includes("token_type_ids")) {
      const typeIds = new BigInt64Array(maxLen);
      const sep = enc.tokens.indexOf("[SEP]");
      if (sep !== -1 && sep < maxLen) {
        for (let i = sep + 1; i < maxLen; i++) typeIds[i] = 1n;
      }
      feeds.token_type_ids = new Tensor("int64", typeIds, [1, maxLen]);
    }

    const out = await this.session!.run(feeds);
    const logits = out.logits.data as Float32Array;
    return entailmentProb(Number(logits[0] ?? 0), Number(logits[1] ?? 0));
  }

  async rank(tools: UpstreamToolInfo[], query: string, limit: number): Promise<RankedTool[]> {
    await this.init();
    if (!query.trim()) {
      return tools.slice(0, limit).map((tool) => ({ tool, score: 1 }));
    }

    // Two-stage: fast bi-encoder shortlist (top 12), then NLI binary entailment decision
    const shortlistCount = Math.min(tools.length, Math.max(12, limit * 2));
    const candidates = await this.embedder.rank(tools, query, shortlistCount);

    const decided: RankedTool[] = [];
    for (const c of candidates) {
      const pEntail = await this.decideEntailment(query, c.tool);
      decided.push({
        tool: c.tool,
        score: 0.75 * pEntail + 0.25 * c.score,
      });
    }

    return decided.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}
