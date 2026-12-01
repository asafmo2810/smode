import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Tokenizer } from "@huggingface/tokenizers";
import { InferenceSession, Tensor } from "onnxruntime-web";
import { rankToolsBm25 } from "../upstream/catalog.js";
import { UpstreamToolInfo } from "../upstream/manager.js";
import { RankedTool, SearchBackend, SearchBackendMetrics } from "./types.js";

const HF_REPO = "Xenova/all-MiniLM-L6-v2";
const CACHE_DIR = path.join(os.homedir(), ".cache", "smode-models", "all-MiniLM-L6-v2");

const MODEL_FILES: Array<[string, string]> = [
  [`https://huggingface.co/${HF_REPO}/resolve/main/onnx/model_quantized.onnx`, "model_quantized.onnx"],
  [`https://huggingface.co/${HF_REPO}/resolve/main/tokenizer.json`, "tokenizer.json"],
  [`https://huggingface.co/${HF_REPO}/resolve/main/tokenizer_config.json`, "tokenizer_config.json"],
];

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
  return `${tool.jsServer} ${cleanName}. ${tool.description}${props ? ` Params: ${props}` : ""}`;
}

function cosineDot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

export class EmbeddingSearchBackend implements SearchBackend {
  readonly mode = "embedding" as const;
  private session: InferenceSession | null = null;
  private tokenizer: Tokenizer | null = null;
  private initPromise: Promise<SearchBackendMetrics> | null = null;
  private readonly toolEmbeddings = new Map<string, Float32Array>();

  async init(): Promise<SearchBackendMetrics> {
    if (this.session && this.tokenizer) {
      return { loadTimeMs: 0, rssDeltaMb: 0 };
    }
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const t0 = performance.now();
      const rssBefore = process.memoryUsage().rss;
      await ensureModelFiles(CACHE_DIR, MODEL_FILES);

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

  private async embedText(text: string): Promise<Float32Array> {
    if (!this.session || !this.tokenizer) {
      await this.init();
    }
    const enc = this.tokenizer!.encode(text);
    const maxLen = Math.min(enc.ids.length, 256);
    const ids = BigInt64Array.from(enc.ids.slice(0, maxLen).map(BigInt));
    const mask = BigInt64Array.from(enc.attention_mask.slice(0, maxLen).map(BigInt));
    const types = new BigInt64Array(maxLen);

    const out = await this.session!.run({
      input_ids: new Tensor("int64", ids, [1, maxLen]),
      attention_mask: new Tensor("int64", mask, [1, maxLen]),
      token_type_ids: new Tensor("int64", types, [1, maxLen]),
    });

    const tensor = out.last_hidden_state;
    const data = tensor.data as Float32Array;
    const hidden = tensor.dims[2];
    const vec = new Float32Array(hidden);

    let count = 0;
    for (let t = 0; t < maxLen; t++) {
      if (enc.attention_mask[t] === 0) continue;
      count += 1;
      const offset = t * hidden;
      for (let h = 0; h < hidden; h++) {
        vec[h] += data[offset + h];
      }
    }
    if (count > 0) {
      let norm = 0;
      for (let h = 0; h < hidden; h++) {
        vec[h] /= count;
        norm += vec[h] * vec[h];
      }
      const inv = 1 / Math.max(1e-12, Math.sqrt(norm));
      for (let h = 0; h < hidden; h++) {
        vec[h] *= inv;
      }
    }
    return vec;
  }

  private async ensureToolEmbeddings(tools: UpstreamToolInfo[]): Promise<void> {
    for (const tool of tools) {
      const key = `${tool.server}::${tool.name}::${tool.description}`;
      if (!this.toolEmbeddings.has(key)) {
        this.toolEmbeddings.set(key, await this.embedText(formatToolForSemanticSearch(tool)));
      }
    }
  }

  async rankSemanticOnly(tools: UpstreamToolInfo[], query: string): Promise<RankedTool[]> {
    await this.init();
    if (!query.trim()) {
      return tools.map((tool) => ({ tool, score: 1 }));
    }

    const qVec = await this.embedText(query);
    await this.ensureToolEmbeddings(tools);

    return tools
      .map((tool) => {
        const key = `${tool.server}::${tool.name}::${tool.description}`;
        const tVec = this.toolEmbeddings.get(key)!;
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

    const qVec = await this.embedText(query);
    await this.ensureToolEmbeddings(tools);

    const bm25Scores = new Map<string, number>();
    const bm25Ranked = rankToolsBm25(tools, query);
    const maxBm25 = bm25Ranked[0]?.score ?? 1;
    for (const r of bm25Ranked) {
      bm25Scores.set(`${r.tool.server}::${r.tool.name}`, maxBm25 > 0 ? r.score / maxBm25 : 0);
    }

    const scored: RankedTool[] = tools.map((tool) => {
      const key = `${tool.server}::${tool.name}::${tool.description}`;
      const tVec = this.toolEmbeddings.get(key)!;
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
