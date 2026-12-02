import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Tokenizer } from "@huggingface/tokenizers";
import { InferenceSession, Tensor } from "onnxruntime-web";
import { rankToolsBm25 } from "../upstream/catalog.js";
import { UpstreamToolInfo } from "../upstream/manager.js";
import { RankedTool, SearchBackend, SearchBackendMetrics } from "./types.js";

export type EmbeddingModelId =
  | "all-MiniLM-L6-v2"
  | "snowflake-arctic-embed-xs"
  | "snowflake-arctic-embed-s"
  | "bge-small-en-v1.5"
  | "gte-small";

export interface EmbeddingModelSpec {
  id: EmbeddingModelId;
  hfRepo: string;
  cacheSubdir: string;
  pooling: "mean" | "cls";
  queryPrefix: string;
}

export const EMBEDDING_MODEL_SPECS: Record<EmbeddingModelId, EmbeddingModelSpec> = {
  "all-MiniLM-L6-v2": {
    id: "all-MiniLM-L6-v2",
    hfRepo: "Xenova/all-MiniLM-L6-v2",
    cacheSubdir: "all-MiniLM-L6-v2",
    pooling: "mean",
    queryPrefix: "",
  },
  "snowflake-arctic-embed-xs": {
    id: "snowflake-arctic-embed-xs",
    hfRepo: "Snowflake/snowflake-arctic-embed-xs",
    cacheSubdir: "snowflake-arctic-embed-xs",
    pooling: "cls",
    queryPrefix: "Represent this sentence for searching relevant passages: ",
  },
  "snowflake-arctic-embed-s": {
    id: "snowflake-arctic-embed-s",
    hfRepo: "Snowflake/snowflake-arctic-embed-s",
    cacheSubdir: "snowflake-arctic-embed-s",
    pooling: "cls",
    queryPrefix: "Represent this sentence for searching relevant passages: ",
  },
  "bge-small-en-v1.5": {
    id: "bge-small-en-v1.5",
    hfRepo: "Xenova/bge-small-en-v1.5",
    cacheSubdir: "bge-small-en-v1.5",
    pooling: "cls",
    queryPrefix: "Represent this sentence for searching relevant passages: ",
  },
  "gte-small": {
    id: "gte-small",
    hfRepo: "Xenova/gte-small",
    cacheSubdir: "gte-small",
    pooling: "mean",
    queryPrefix: "",
  },
};

export const DEFAULT_EMBEDDING_MODEL: EmbeddingModelId = "all-MiniLM-L6-v2";

function resolveModelSpec(modelOpt?: EmbeddingModelId): EmbeddingModelSpec {
  const raw = modelOpt ?? (process.env.SMODE_EMBED_MODEL as EmbeddingModelId | undefined);
  if (raw && raw in EMBEDDING_MODEL_SPECS) {
    return EMBEDDING_MODEL_SPECS[raw];
  }
  return EMBEDDING_MODEL_SPECS[DEFAULT_EMBEDDING_MODEL];
}

export async function ensureModelFiles(
  cacheDir: string,
  files: Array<[string, string]>,
): Promise<string> {
  await mkdir(cacheDir, { recursive: true });
  for (const [url, localName] of files) {
    const dest = path.join(cacheDir, localName);
    if (existsSync(dest)) continue;
    const res = await fetch(url, { redirect: "follow" });
    if (!res.ok) {
      throw new Error(`Failed to download ${url}: ${res.status} ${res.statusText}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const tmp = `${dest}.tmp-${process.pid}`;
    await writeFile(tmp, buf);
    await rename(tmp, dest);
  }
  return cacheDir;
}

export function formatToolForSemanticSearch(tool: UpstreamToolInfo): string {
  const cleanName = tool.name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");
  const props = Object.entries((tool.inputSchema?.properties ?? {}) as Record<string, unknown>)
    .map(([k, v]) => {
      const enums =
        v && typeof v === "object" && Array.isArray((v as { enum?: unknown }).enum)
          ? ` (${((v as { enum: unknown[] }).enum).join("/")})`
          : "";
      return `${k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ")}${enums}`;
    })
    .join(", ");
  return `${cleanName}: ${tool.description}${props ? ` Inputs: ${props}.` : ""} (${tool.jsServer})`;
}

export function cosineDot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

function l2Normalize(vec: Float32Array): Float32Array {
  let norm = 0;
  for (let i = 0; i < vec.length; i++) {
    norm += vec[i] * vec[i];
  }
  const inv = 1 / Math.max(1e-12, Math.sqrt(norm));
  for (let i = 0; i < vec.length; i++) {
    vec[i] *= inv;
  }
  return vec;
}

export function toolEmbeddingCacheKey(tool: UpstreamToolInfo): string {
  return `${tool.server}::${tool.name}::${tool.description}`;
}

export interface EmbeddingSearchOptions {
  model?: EmbeddingModelId;
}

export class EmbeddingSearchBackend implements SearchBackend {
  readonly mode = "embedding" as const;
  readonly spec: EmbeddingModelSpec;
  private session: InferenceSession | null = null;
  private tokenizer: Tokenizer | null = null;
  private usesTokenTypeIds = true;
  private initPromise: Promise<SearchBackendMetrics> | null = null;
  private readonly toolEmbeddings = new Map<string, Float32Array>();

  constructor(opts: EmbeddingSearchOptions = {}) {
    this.spec = resolveModelSpec(opts.model);
  }

  async init(): Promise<SearchBackendMetrics> {
    if (this.session && this.tokenizer) {
      return { loadTimeMs: 0, rssDeltaMb: 0 };
    }
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const t0 = performance.now();
      const rssBefore = process.memoryUsage().rss;
      const cacheDir = path.join(os.homedir(), ".cache", "smode-models", this.spec.cacheSubdir);
      const files: Array<[string, string]> = [
        [
          `https://huggingface.co/${this.spec.hfRepo}/resolve/main/onnx/model_quantized.onnx`,
          "model_quantized.onnx",
        ],
        [
          `https://huggingface.co/${this.spec.hfRepo}/resolve/main/tokenizer.json`,
          "tokenizer.json",
        ],
        [
          `https://huggingface.co/${this.spec.hfRepo}/resolve/main/tokenizer_config.json`,
          "tokenizer_config.json",
        ],
      ];
      await ensureModelFiles(cacheDir, files);

      const tokJson = JSON.parse(await readFile(path.join(cacheDir, "tokenizer.json"), "utf8"));
      const tokCfg = JSON.parse(
        await readFile(path.join(cacheDir, "tokenizer_config.json"), "utf8"),
      );
      this.tokenizer = new Tokenizer(tokJson, tokCfg);
      this.session = await InferenceSession.create(path.join(cacheDir, "model_quantized.onnx"), {
        executionProviders: ["wasm"],
      });
      this.usesTokenTypeIds = this.session.inputNames.includes("token_type_ids");

      const loadTimeMs = performance.now() - t0;
      const rssDeltaMb = (process.memoryUsage().rss - rssBefore) / (1024 * 1024);
      return { loadTimeMs, rssDeltaMb };
    })();

    return this.initPromise;
  }

  async embedBatch(texts: string[], isQuery = false): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    if (!this.session || !this.tokenizer) {
      await this.init();
    }

    const prefix = isQuery ? this.spec.queryPrefix : "";
    const encodings = texts.map((text) => this.tokenizer!.encode(`${prefix}${text}`));
    const batchSize = encodings.length;
    const seqLen = Math.max(
      1,
      Math.min(256, ...[Math.max(...encodings.map((e) => e.ids.length))]),
    );

    const ids = new BigInt64Array(batchSize * seqLen);
    const mask = new BigInt64Array(batchSize * seqLen);
    for (let b = 0; b < batchSize; b++) {
      const enc = encodings[b];
      const len = Math.min(enc.ids.length, seqLen);
      const base = b * seqLen;
      for (let t = 0; t < len; t++) {
        ids[base + t] = BigInt(enc.ids[t]);
        mask[base + t] = BigInt(enc.attention_mask[t]);
      }
    }

    const feeds: Record<string, Tensor> = {
      input_ids: new Tensor("int64", ids, [batchSize, seqLen]),
      attention_mask: new Tensor("int64", mask, [batchSize, seqLen]),
    };
    if (this.usesTokenTypeIds) {
      feeds.token_type_ids = new Tensor("int64", new BigInt64Array(batchSize * seqLen), [
        batchSize,
        seqLen,
      ]);
    }

    const out = await this.session!.run(feeds);
    const tensor = out.last_hidden_state ?? out.token_embeddings ?? Object.values(out)[0];
    const data = tensor.data as Float32Array;
    const hidden = tensor.dims[2];
    const results: Float32Array[] = [];

    for (let b = 0; b < batchSize; b++) {
      const vec = new Float32Array(hidden);
      const enc = encodings[b];
      const len = Math.min(enc.ids.length, seqLen);

      if (this.spec.pooling === "cls") {
        const offset = b * seqLen * hidden;
        for (let h = 0; h < hidden; h++) {
          vec[h] = data[offset + h];
        }
        results.push(l2Normalize(vec));
        continue;
      }

      let count = 0;
      for (let t = 0; t < len; t++) {
        if (enc.attention_mask[t] === 0) continue;
        count += 1;
        const offset = (b * seqLen + t) * hidden;
        for (let h = 0; h < hidden; h++) {
          vec[h] += data[offset + h];
        }
      }
      if (count > 0) {
        for (let h = 0; h < hidden; h++) {
          vec[h] /= count;
        }
        l2Normalize(vec);
      }
      results.push(vec);
    }

    return results;
  }

  async embedText(text: string, isQuery = false): Promise<Float32Array> {
    const [vec] = await this.embedBatch([text], isQuery);
    return vec;
  }

  async ensureToolEmbeddings(tools: UpstreamToolInfo[]): Promise<void> {
    const missing: Array<{ key: string; text: string }> = [];
    const seenKeys = new Set<string>();
    for (const tool of tools) {
      const key = toolEmbeddingCacheKey(tool);
      if (!this.toolEmbeddings.has(key) && !seenKeys.has(key)) {
        seenKeys.add(key);
        missing.push({ key, text: formatToolForSemanticSearch(tool) });
      }
    }
    if (missing.length === 0) return;

    const CHUNK = 16;
    for (let i = 0; i < missing.length; i += CHUNK) {
      const slice = missing.slice(i, i + CHUNK);
      const vecs = await this.embedBatch(
        slice.map((m) => m.text),
        false,
      );
      for (let j = 0; j < slice.length; j++) {
        this.toolEmbeddings.set(slice[j].key, vecs[j]);
      }
    }
  }

  getCachedToolVector(tool: UpstreamToolInfo): Float32Array | undefined {
    return this.toolEmbeddings.get(toolEmbeddingCacheKey(tool));
  }

  async rankSemanticOnly(tools: UpstreamToolInfo[], query: string): Promise<RankedTool[]> {
    await this.init();
    if (!query.trim()) {
      return tools.map((tool) => ({ tool, score: 1 }));
    }

    await this.ensureToolEmbeddings(tools);
    const qVec = await this.embedText(query, true);

    return tools
      .map((tool) => {
        const tVec = this.toolEmbeddings.get(toolEmbeddingCacheKey(tool))!;
        return {
          tool,
          score: Math.max(0, cosineDot(qVec, tVec)),
        };
      })
      .sort((a, b) => b.score - a.score);
  }

  async rank(tools: UpstreamToolInfo[], query: string, limit: number): Promise<RankedTool[]> {
    await this.init();
    if (!query.trim()) {
      return tools.slice(0, limit).map((tool) => ({ tool, score: 1 }));
    }

    await this.ensureToolEmbeddings(tools);
    const qVec = await this.embedText(query, true);

    const bm25Scores = new Map<string, number>();
    const bm25Ranked = rankToolsBm25(tools, query);
    const maxBm25 = bm25Ranked[0]?.score ?? 1;
    for (const r of bm25Ranked) {
      bm25Scores.set(`${r.tool.server}::${r.tool.name}`, maxBm25 > 0 ? r.score / maxBm25 : 0);
    }

    const scored: RankedTool[] = tools.map((tool) => {
      const tVec = this.toolEmbeddings.get(toolEmbeddingCacheKey(tool))!;
      const sem = Math.max(0, cosineDot(qVec, tVec));
      const lex = bm25Scores.get(`${tool.server}::${tool.name}`) ?? 0;
      return {
        tool,
        score: 0.78 * sem + 0.22 * lex,
      };
    });

    return scored.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}
