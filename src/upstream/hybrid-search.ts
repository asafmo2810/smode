import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  applyServerDiversityDecay,
  formatSearchMatches,
  rankToolsBm25,
  SearchQuery,
} from "./catalog.js";
import { ServerConnectionStatus, UpstreamToolInfo } from "./manager.js";

function sanitizeUrlForId(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return u.toString().replace(/\/+$/, "");
  } catch {
    return rawUrl.split(/[?#]/)[0].replace(/\/\/[^/@]+@/, "//").replace(/\/+$/, "");
  }
}

// ---------------------------------------------------------------------------
// Semantic Embedder Interface & Built-in Implementations
// ---------------------------------------------------------------------------

export interface SemanticEmbedder {
  /** Stable identifier used for disk cache keying (e.g., "openai:text-embedding-3-small"). */
  readonly id: string;
  embed(texts: string[]): Promise<number[][]>;
}

export interface OpenAICompatibleEmbedderOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  headers?: Record<string, string>;
  batchSize?: number;
}

const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_OPENAI_MODEL = "text-embedding-3-small";
const DEFAULT_EMBED_TIMEOUT_MS = 15_000;
const DEFAULT_EMBED_BATCH_SIZE = 64;

/**
 * Zero-dependency embedder using Node 22's built-in `fetch` against any
 * OpenAI-compatible `/embeddings` endpoint (OpenAI, Ollama, vLLM, LiteLLM, etc.).
 */
export class OpenAICompatibleEmbedder implements SemanticEmbedder {
  readonly id: string;
  private readonly apiKey?: string;
  private readonly endpointUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly headers: Record<string, string>;
  private readonly batchSize: number;

  constructor(options: OpenAICompatibleEmbedderOptions = {}) {
    this.apiKey = options.apiKey;
    const rawBase = (options.baseUrl ?? DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, "");
    this.endpointUrl = rawBase.endsWith("/embeddings") ? rawBase : `${rawBase}/embeddings`;
    this.model = options.model ?? DEFAULT_OPENAI_MODEL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_EMBED_TIMEOUT_MS;
    this.headers = { ...(options.headers ?? {}) };
    this.batchSize = Math.max(1, options.batchSize ?? DEFAULT_EMBED_BATCH_SIZE);
    const safeBase = sanitizeUrlForId(rawBase);
    this.id =
      safeBase === DEFAULT_OPENAI_BASE_URL
        ? `openai:${this.model}`
        : `openai:${this.model}@${safeBase}`;
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];

    const allVectors: number[][] = [];
    for (let start = 0; start < texts.length; start += this.batchSize) {
      const batch = texts.slice(start, start + this.batchSize);
      const batchVectors = await this.embedBatch(batch);
      allVectors.push(...batchVectors);
    }
    return allVectors;
  }

  private async embedBatch(texts: string[]): Promise<number[][]> {
    const controller = new AbortController();
    const timer =
      this.timeoutMs > 0
        ? setTimeout(() => controller.abort(), this.timeoutMs)
        : undefined;

    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        ...this.headers,
      };
      if (this.apiKey) {
        headers.authorization = `Bearer ${this.apiKey}`;
      }

      const response = await fetch(this.endpointUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: this.model,
          input: texts,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(
          `Embedding request failed (${response.status} ${response.statusText}): ${body.slice(0, 300)}`,
        );
      }

      const json = (await response.json()) as {
        data?: Array<{ index?: number; embedding?: unknown }>;
      };

      if (!json || !Array.isArray(json.data) || json.data.length !== texts.length) {
        throw new Error(
          `Unexpected embedding response: expected ${texts.length} vectors, got ${json?.data?.length ?? 0}`,
        );
      }

      const sorted = [...json.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      return sorted.map((item, idx) => {
        if (!Array.isArray(item.embedding)) {
          throw new Error(`Invalid embedding vector at index ${idx}`);
        }
        return l2Normalize(item.embedding as number[]);
      });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new Error(`Embedding request timed out after ${this.timeoutMs}ms`);
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export interface TransformersJsEmbedderOptions {
  model?: string;
  dtype?: string;
  device?: string;
  pooling?: "mean" | "cls" | "none";
  normalize?: boolean;
}

const DEFAULT_TRANSFORMERS_MODEL = "Snowflake/snowflake-arctic-embed-xs";
const DEFAULT_TRANSFORMERS_DTYPE = "q8";

type FeatureExtractionPipeline = (
  texts: string[],
  options: { pooling: string; normalize: boolean },
) => Promise<{ tolist?: () => unknown; data?: ArrayLike<number>; dims?: number[] }>;

/**
 * Opt-in local CPU ONNX embedder powered by `@huggingface/transformers`.
 * Dynamically imports `@huggingface/transformers` at runtime so it is never
 * required at install or build time.
 */
export class TransformersJsEmbedder implements SemanticEmbedder {
  readonly id: string;
  private readonly model: string;
  private readonly dtype: string;
  private readonly device?: string;
  private readonly pooling: "mean" | "cls" | "none";
  private readonly normalize: boolean;
  private pipelinePromise?: Promise<FeatureExtractionPipeline>;

  constructor(options: TransformersJsEmbedderOptions = {}) {
    this.model = options.model ?? DEFAULT_TRANSFORMERS_MODEL;
    this.dtype = options.dtype ?? DEFAULT_TRANSFORMERS_DTYPE;
    this.device = options.device;
    this.pooling = options.pooling ?? "mean";
    this.normalize = options.normalize ?? true;
    this.id = `transformersjs:${this.model}:${this.dtype}`;
  }

  private async getPipeline(): Promise<FeatureExtractionPipeline> {
    if (!this.pipelinePromise) {
      this.pipelinePromise = (async () => {
        const moduleName: string = "@huggingface/transformers";
        let mod: {
          pipeline?: (
            task: string,
            model: string,
            opts?: Record<string, unknown>,
          ) => Promise<FeatureExtractionPipeline>;
        };
        try {
          mod = (await import(moduleName)) as typeof mod;
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          throw new Error(
            `TransformersJsEmbedder requires the optional "@huggingface/transformers" package. ` +
              `Install it with \`npm install @huggingface/transformers\` and retry. (Underlying error: ${reason})`,
          );
        }

        if (typeof mod.pipeline !== "function") {
          throw new Error(
            `Loaded "@huggingface/transformers", but \`pipeline\` export was not found.`,
          );
        }

        const pipelineOpts: Record<string, unknown> = { dtype: this.dtype };
        if (this.device) pipelineOpts.device = this.device;
        return mod.pipeline("feature-extraction", this.model, pipelineOpts);
      })().catch((err) => {
        this.pipelinePromise = undefined;
        throw err;
      });
    }
    return this.pipelinePromise;
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const pipe = await this.getPipeline();
    const output = await pipe(texts, {
      pooling: this.pooling,
      normalize: this.normalize,
    });

    if (typeof output?.tolist === "function") {
      const raw = output.tolist();
      if (Array.isArray(raw)) {
        // Single-text pipelines occasionally return 1D number[] instead of number[][]
        if (raw.length > 0 && typeof raw[0] === "number") {
          return [l2Normalize(raw as number[])];
        }
        return (raw as number[][]).map((vec) => l2Normalize(vec));
      }
    }

    if (output?.data && Array.isArray(output.dims) && output.dims.length >= 2) {
      const rows = output.dims[0];
      const cols = output.dims[output.dims.length - 1];
      const vectors: number[][] = [];
      for (let r = 0; r < rows; r++) {
        const vec = new Array<number>(cols);
        const offset = r * cols;
        for (let c = 0; c < cols; c++) {
          vec[c] = Number(output.data[offset + c]);
        }
        vectors.push(l2Normalize(vec));
      }
      return vectors;
    }

    throw new Error("Unexpected tensor output from @huggingface/transformers pipeline");
  }
}

export interface CreateEmbedderFromEnvOptions {
  env?: Record<string, string | undefined>;
  provider?: string;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
  dtype?: string;
}

/**
 * Creates a `SemanticEmbedder` from explicit options or environment variables:
 * - `SMODE_EMBEDDING_PROVIDER`: "openai" | "openai-compatible" | "transformers" | "transformersjs" | "local" | "none"
 * - `SMODE_EMBEDDING_MODEL`: model name
 * - `OPENAI_API_KEY` (or `SMODE_EMBEDDING_API_KEY`): API key for OpenAI-compatible endpoints
 * - `SMODE_EMBEDDING_BASE_URL`: base URL for OpenAI-compatible endpoints
 * - `SMODE_EMBEDDING_TIMEOUT_MS`: request timeout in ms
 * - `SMODE_EMBEDDING_DTYPE`: quantization dtype for transformers.js (default "q8")
 *
 * Returns `undefined` when no embedding provider is configured (pure opt-in).
 */
export function createEmbedderFromEnv(
  options: CreateEmbedderFromEnvOptions = {},
): SemanticEmbedder | undefined {
  const env = options.env ?? process.env;
  const rawProvider = (options.provider ?? env.SMODE_EMBEDDING_PROVIDER ?? "")
    .trim()
    .toLowerCase();
  const model = options.model ?? env.SMODE_EMBEDDING_MODEL?.trim() ?? undefined;
  const apiKey =
    options.apiKey ??
    env.SMODE_EMBEDDING_API_KEY?.trim() ??
    env.OPENAI_API_KEY?.trim() ??
    undefined;
  const baseUrl =
    options.baseUrl ?? env.SMODE_EMBEDDING_BASE_URL?.trim() ?? undefined;
  const dtype = options.dtype ?? env.SMODE_EMBEDDING_DTYPE?.trim() ?? undefined;
  const parsedTimeout =
    options.timeoutMs ??
    (env.SMODE_EMBEDDING_TIMEOUT_MS ? Number(env.SMODE_EMBEDDING_TIMEOUT_MS) : undefined);
  const timeoutMs =
    parsedTimeout !== undefined && Number.isFinite(parsedTimeout) && parsedTimeout > 0
      ? parsedTimeout
      : undefined;

  if (rawProvider === "none" || rawProvider === "off" || rawProvider === "false") {
    return undefined;
  }

  if (
    rawProvider === "transformers" ||
    rawProvider === "transformersjs" ||
    rawProvider === "local"
  ) {
    return new TransformersJsEmbedder({ model, dtype });
  }

  if (
    rawProvider === "openai" ||
    rawProvider === "openai-compatible" ||
    rawProvider === "openai_compatible"
  ) {
    return new OpenAICompatibleEmbedder({ apiKey, baseUrl, model, timeoutMs });
  }

  // Implicit auto-enable when an API key or custom embedding base URL is provided
  if (!rawProvider && (apiKey || baseUrl)) {
    return new OpenAICompatibleEmbedder({ apiKey, baseUrl, model, timeoutMs });
  }

  return undefined;
}

// ---------------------------------------------------------------------------
// Vector Math Helpers
// ---------------------------------------------------------------------------

export function l2Normalize(vec: readonly number[]): number[] {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i];
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq);
  if (!Number.isFinite(norm) || norm === 0) {
    return vec.map(() => 0);
  }
  return vec.map((v) => v / norm);
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (!Number.isFinite(denom) || denom === 0) return 0;
  return dot / denom;
}

// ---------------------------------------------------------------------------
// TDWA Field Extraction & SHA-256 Disk Cache
// ---------------------------------------------------------------------------

export interface TdwaWeights {
  name: number;
  description: number;
  params: number;
}

export const DEFAULT_TDWA_WEIGHTS: TdwaWeights = {
  name: 0.35,
  description: 0.45,
  params: 0.2,
};

export interface ToolFieldTexts {
  nameText: string;
  descText: string;
  paramText: string;
  combinedText: string;
}

function humanizeIdentifier(raw: string): string {
  return raw
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-./:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractSchemaText(schema: Record<string, unknown> | undefined, depth = 0): string {
  if (!schema || typeof schema !== "object" || depth > 3) return "";
  const parts: string[] = [];

  if (typeof schema.description === "string" && schema.description.trim()) {
    parts.push(schema.description.trim());
  }

  const props = schema.properties as Record<string, unknown> | undefined;
  if (props && typeof props === "object") {
    for (const [key, val] of Object.entries(props)) {
      if (!val || typeof val !== "object") {
        parts.push(key);
        continue;
      }
      const propObj = val as Record<string, unknown>;
      const bits: string[] = [key];
      if (typeof propObj.type === "string") bits.push(propObj.type);
      if (typeof propObj.description === "string" && propObj.description.trim()) {
        bits.push(propObj.description.trim());
      }
      if (Array.isArray(propObj.enum) && propObj.enum.length > 0) {
        bits.push(propObj.enum.map(String).join(" "));
      }
      if (propObj.properties && typeof propObj.properties === "object") {
        const nested = extractSchemaText(propObj, depth + 1);
        if (nested) bits.push(nested);
      }
      parts.push(bits.join(" "));
    }
  }

  return parts.join("; ").trim();
}

/**
 * Extracts separate TDWA field texts (`nameText`, `descText`, `paramText`) and
 * their combined representation for a tool.
 */
export function buildToolFieldTexts(tool: UpstreamToolInfo): ToolFieldTexts {
  const humanizedName = humanizeIdentifier(tool.name);
  const nameText = `${tool.server} ${tool.name}${
    humanizedName && humanizedName.toLowerCase() !== tool.name.toLowerCase()
      ? ` (${humanizedName})`
      : ""
  }`.trim();

  const descText = (tool.description ?? "").replace(/\s+/g, " ").trim();

  const paramParts: string[] = [];
  const inputText = extractSchemaText(tool.inputSchema);
  if (inputText) paramParts.push(`inputs: ${inputText}`);
  const outputText = extractSchemaText(tool.outputSchema);
  if (outputText) paramParts.push(`outputs: ${outputText}`);
  if (tool.observedOutputShape?.trim()) {
    paramParts.push(`shape: ${tool.observedOutputShape.trim()}`);
  }
  const paramText = paramParts.join(" | ").trim();

  const combinedText = [nameText, descText, paramText].filter(Boolean).join("\n");
  return { nameText, descText, paramText, combinedText };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(",")}}`;
}

export function resolveTdwaWeights(partial?: Partial<TdwaWeights>): TdwaWeights {
  return {
    name: partial?.name ?? DEFAULT_TDWA_WEIGHTS.name,
    description: partial?.description ?? DEFAULT_TDWA_WEIGHTS.description,
    params: partial?.params ?? DEFAULT_TDWA_WEIGHTS.params,
  };
}

/**
 * Computes a deterministic SHA-256 cache key for a tool's embedding.
 */
export function computeToolEmbeddingHash(
  embedderId: string,
  tool: UpstreamToolInfo,
  tdwa = true,
  weights: TdwaWeights = DEFAULT_TDWA_WEIGHTS,
): string {
  const payload = stableStringify({
    embedderId,
    tdwa,
    weights: tdwa ? weights : undefined,
    server: tool.server,
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema ?? null,
    outputSchema: tool.outputSchema ?? null,
    observedOutputShape: tool.observedOutputShape ?? null,
  });
  return createHash("sha256").update(payload).digest("hex");
}

interface EmbeddingCacheEntry {
  vector: number[];
  updatedAt: number;
}

interface EmbeddingCacheFile {
  version: 1;
  entries: Record<string, EmbeddingCacheEntry>;
}

const MAX_CACHE_ENTRIES = 5_000;
const MAX_MEMORY_CACHE_FILES = 8;

interface MemoryDiskCacheSnapshot {
  mtimeMs: number;
  size: number;
  entries: Record<string, EmbeddingCacheEntry>;
}

const MEMORY_DISK_CACHE = new Map<string, MemoryDiskCacheSnapshot>();

export function clearEmbeddingMemoryCache(): void {
  MEMORY_DISK_CACHE.clear();
}

function setMemoryDiskCache(cachePath: string, snapshot: MemoryDiskCacheSnapshot): void {
  if (MEMORY_DISK_CACHE.has(cachePath)) {
    MEMORY_DISK_CACHE.delete(cachePath);
  } else if (MEMORY_DISK_CACHE.size >= MAX_MEMORY_CACHE_FILES) {
    const oldest = MEMORY_DISK_CACHE.keys().next().value;
    if (oldest !== undefined) MEMORY_DISK_CACHE.delete(oldest);
  }
  MEMORY_DISK_CACHE.set(cachePath, snapshot);
}

export function getDefaultEmbeddingCachePath(): string {
  return path.join(os.homedir(), ".smode", "cache", "embeddings.json");
}

async function readDiskCache(cachePath: string): Promise<Record<string, EmbeddingCacheEntry>> {
  try {
    const st = await stat(cachePath);
    const mem = MEMORY_DISK_CACHE.get(cachePath);
    if (mem && mem.mtimeMs === st.mtimeMs && mem.size === st.size) {
      setMemoryDiskCache(cachePath, mem);
      return { ...mem.entries };
    }

    const raw = await readFile(cachePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<EmbeddingCacheFile>;
    if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === "object") {
      setMemoryDiskCache(cachePath, {
        mtimeMs: st.mtimeMs,
        size: st.size,
        entries: { ...parsed.entries },
      });
      return { ...parsed.entries };
    }
    return {};
  } catch {
    MEMORY_DISK_CACHE.delete(cachePath);
    return {};
  }
}

async function writeDiskCacheAtomic(
  cachePath: string,
  entries: Record<string, EmbeddingCacheEntry>,
): Promise<void> {
  // Prune oldest entries if cache grows beyond limit
  const keys = Object.keys(entries);
  let trimmed = entries;
  if (keys.length > MAX_CACHE_ENTRIES) {
    const sorted = keys.sort(
      (a, b) => (entries[b]?.updatedAt ?? 0) - (entries[a]?.updatedAt ?? 0),
    );
    trimmed = {};
    for (const k of sorted.slice(0, MAX_CACHE_ENTRIES)) {
      trimmed[k] = entries[k];
    }
  }

  const payload: EmbeddingCacheFile = {
    version: 1,
    entries: trimmed,
  };

  const tmpPath = `${cachePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await mkdir(path.dirname(cachePath), { recursive: true, mode: 0o700 });
    await writeFile(tmpPath, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
    await rename(tmpPath, cachePath);
    const st = await stat(cachePath);
    setMemoryDiskCache(cachePath, {
      mtimeMs: st.mtimeMs,
      size: st.size,
      entries: { ...trimmed },
    });
  } catch {
    // Graceful fallback if disk I/O fails (e.g., read-only filesystem)
    try {
      await unlink(tmpPath);
    } catch {
      // Ignore cleanup error
    }
  }
}

function toolKey(tool: UpstreamToolInfo): string {
  return `${tool.server}\0${tool.name}`;
}

export interface ToolVectorBatchResult {
  vectors: Map<string, number[]>;
  cacheHits: number;
  cacheMisses: number;
}

/**
 * Computes or retrieves cached tool vectors (TDWA or combined) for `tools`.
 * Only uncached or modified tools are sent to `embedder.embed(...)`.
 */
export async function getOrComputeToolVectors(
  tools: UpstreamToolInfo[],
  embedder: SemanticEmbedder,
  options: {
    cachePath?: string | null;
    tdwa?: boolean;
    tdwaWeights?: Partial<TdwaWeights>;
  } = {},
): Promise<ToolVectorBatchResult> {
  const tdwa = options.tdwa ?? true;
  const weights = resolveTdwaWeights(options.tdwaWeights);
  const resolvedCachePath =
    options.cachePath === null ? null : (options.cachePath ?? getDefaultEmbeddingCachePath());

  const diskEntries = resolvedCachePath ? await readDiskCache(resolvedCachePath) : {};
  const vectors = new Map<string, number[]>();

  interface PendingTool {
    tool: UpstreamToolInfo;
    hash: string;
    slices: Array<{ index: number; weight: number }>;
  }

  const textsToEmbed: string[] = [];
  const pending: PendingTool[] = [];
  let cacheHits = 0;

  for (const tool of tools) {
    const hash = computeToolEmbeddingHash(embedder.id, tool, tdwa, weights);
    const cached = diskEntries[hash];
    if (cached && Array.isArray(cached.vector) && cached.vector.length > 0) {
      vectors.set(toolKey(tool), cached.vector);
      cacheHits += 1;
      continue;
    }

    const fields = buildToolFieldTexts(tool);
    const slices: Array<{ index: number; weight: number }> = [];

    if (tdwa) {
      if (fields.nameText && weights.name > 0) {
        slices.push({ index: textsToEmbed.length, weight: weights.name });
        textsToEmbed.push(fields.nameText);
      }
      if (fields.descText && weights.description > 0) {
        slices.push({ index: textsToEmbed.length, weight: weights.description });
        textsToEmbed.push(fields.descText);
      }
      if (fields.paramText && weights.params > 0) {
        slices.push({ index: textsToEmbed.length, weight: weights.params });
        textsToEmbed.push(fields.paramText);
      }
      if (slices.length === 0) {
        slices.push({ index: textsToEmbed.length, weight: 1 });
        textsToEmbed.push(tool.name);
      }
    } else {
      slices.push({ index: textsToEmbed.length, weight: 1 });
      textsToEmbed.push(fields.combinedText || tool.name);
    }

    pending.push({ tool, hash, slices });
  }

  const cacheMisses = pending.length;
  if (cacheMisses > 0) {
    const embedded = await embedder.embed(textsToEmbed);
    const now = Date.now();

    for (const item of pending) {
      const firstVec = embedded[item.slices[0].index];
      if (!firstVec || firstVec.length === 0) continue;

      const dim = firstVec.length;
      const acc = new Array<number>(dim).fill(0);
      for (const slice of item.slices) {
        const vec = l2Normalize(embedded[slice.index] ?? []);
        for (let d = 0; d < dim && d < vec.length; d++) {
          acc[d] += slice.weight * vec[d];
        }
      }

      const finalVec = l2Normalize(acc);
      vectors.set(toolKey(item.tool), finalVec);
      diskEntries[item.hash] = { vector: finalVec, updatedAt: now };
    }

    if (resolvedCachePath) {
      await writeDiskCacheAtomic(resolvedCachePath, diskEntries);
    }
  }

  return { vectors, cacheHits, cacheMisses };
}

// ---------------------------------------------------------------------------
// Confidence-Gated Hybrid Retrieval + RRF (k = 60)
// ---------------------------------------------------------------------------

export interface ConfidenceGateOptions {
  /** Minimum BM25F top-1 score required to skip semantic pass (default 2.5). */
  minTopScore?: number;
  /** Minimum top1 / top2 score ratio required to skip semantic pass (default 1.35). */
  minMarginRatio?: number;
  /** Bypass the confidence gate and always run the semantic pass. */
  forceSemantic?: boolean;
}

export const DEFAULT_MIN_TOP_SCORE = 2.5;
export const DEFAULT_MIN_MARGIN_RATIO = 1.35;
export const DEFAULT_RRF_K = 60;

/**
 * Decides whether to run the semantic embedding pass based on BM25F confidence.
 * Returns `false` (skip semantic) when BM25F already has a strong top score and
 * clear margin over the runner-up.
 */
export function shouldRunSemanticPass(
  bm25Results: ReadonlyArray<{ tool: UpstreamToolInfo; score: number }>,
  options: ConfidenceGateOptions = {},
): boolean {
  if (options.forceSemantic) return true;
  if (bm25Results.length === 0) return true;

  const minTopScore = options.minTopScore ?? DEFAULT_MIN_TOP_SCORE;
  const minMarginRatio = options.minMarginRatio ?? DEFAULT_MIN_MARGIN_RATIO;

  const top1 = bm25Results[0].score;
  if (top1 < minTopScore) return true;

  if (bm25Results.length >= 2) {
    const top2 = bm25Results[1].score;
    const ratio = top2 > 0 ? top1 / top2 : Number.POSITIVE_INFINITY;
    if (ratio < minMarginRatio) return true;
  }

  return false;
}

export interface HybridSearchOptions extends ConfidenceGateOptions {
  embedder?: SemanticEmbedder;
  /** Path to SHA-256 disk cache JSON file, or `null` to disable disk caching. */
  cachePath?: string | null;
  /** Use Tool Document Weighted Average across name/description/params (default `true`). */
  tdwa?: boolean;
  /** Field weights for TDWA (default `{ name: 0.35, description: 0.45, params: 0.20 }`). */
  tdwaWeights?: Partial<TdwaWeights>;
  /** Reciprocal Rank Fusion constant `k` (default `60`). */
  rrfK?: number;
  /** Weight of BM25F rank list in RRF fusion (default `1.0`). */
  bm25Weight?: number;
  /** Weight of dense semantic rank list in RRF fusion (default `1.0`). */
  semanticWeight?: number;
  /** Minimum cosine similarity for a tool to enter the dense ranking (default `0.05`). */
  minCosineSimilarity?: number;
}

export interface HybridSearchMeta {
  usedSemantic: boolean;
  bm25TopScore: number;
  cacheHits: number;
  cacheMisses: number;
  fallbackError?: string;
}

export interface HybridRankResult {
  results: Array<{ tool: UpstreamToolInfo; score: number }>;
  meta: HybridSearchMeta;
}

/**
 * Confidence-gated hybrid ranking:
 * 1. Always runs `rankToolsBm25` first (sub-millisecond).
 * 2. Skips embedding when BM25F already has high confidence.
 * 3. When gated ON, computes/loads cached TDWA tool vectors, ranks by cosine
 *    similarity, and fuses BM25F + dense rankings via RRF (`1 / (k + rank)`).
 * 4. Gracefully falls back to BM25F if the embedder throws or times out.
 */
export async function rankToolsHybrid(
  tools: UpstreamToolInfo[],
  rawQuery: string,
  options: HybridSearchOptions = {},
): Promise<HybridRankResult> {
  const bm25Results = rankToolsBm25(tools, rawQuery);
  const bm25TopScore = bm25Results.length > 0 ? bm25Results[0].score : 0;

  if (!rawQuery.trim() || !options.embedder || tools.length === 0) {
    return {
      results: bm25Results,
      meta: {
        usedSemantic: false,
        bm25TopScore,
        cacheHits: 0,
        cacheMisses: 0,
      },
    };
  }

  if (!shouldRunSemanticPass(bm25Results, options)) {
    return {
      results: bm25Results,
      meta: {
        usedSemantic: false,
        bm25TopScore,
        cacheHits: 0,
        cacheMisses: 0,
      },
    };
  }

  let cacheHits = 0;
  let cacheMisses = 0;

  try {
    const batch = await getOrComputeToolVectors(tools, options.embedder, {
      cachePath: options.cachePath,
      tdwa: options.tdwa,
      tdwaWeights: options.tdwaWeights,
    });
    cacheHits = batch.cacheHits;
    cacheMisses = batch.cacheMisses;

    const queryVectors = await options.embedder.embed([rawQuery]);
    const queryVec = queryVectors[0] ? l2Normalize(queryVectors[0]) : [];
    if (queryVec.length === 0) {
      return {
        results: bm25Results,
        meta: {
          usedSemantic: false,
          bm25TopScore,
          cacheHits,
          cacheMisses,
          fallbackError: "Embedder returned empty query vector",
        },
      };
    }

    const minSim = options.minCosineSimilarity ?? 0.05;
    const denseResults = tools
      .map((tool) => {
        const vec = batch.vectors.get(toolKey(tool));
        const sim = vec ? cosineSimilarity(queryVec, vec) : 0;
        return { tool, score: sim };
      })
      .filter((item) => item.score >= minSim)
      .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));

    const k = options.rrfK ?? DEFAULT_RRF_K;
    const bm25Weight = options.bm25Weight ?? 1.0;
    const semanticWeight = options.semanticWeight ?? 1.0;

    const fused = new Map<string, { tool: UpstreamToolInfo; score: number }>();

    for (let i = 0; i < bm25Results.length; i++) {
      const item = bm25Results[i];
      const id = toolKey(item.tool);
      const contrib = bm25Weight / (k + i + 1);
      const existing = fused.get(id);
      if (existing) {
        existing.score += contrib;
      } else {
        fused.set(id, { tool: item.tool, score: contrib });
      }
    }

    for (let i = 0; i < denseResults.length; i++) {
      const item = denseResults[i];
      const id = toolKey(item.tool);
      const contrib = semanticWeight / (k + i + 1);
      const existing = fused.get(id);
      if (existing) {
        existing.score += contrib;
      } else {
        fused.set(id, { tool: item.tool, score: contrib });
      }
    }

    const ranked = Array.from(fused.values()).sort(
      (a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name),
    );

    return {
      results: ranked,
      meta: {
        usedSemantic: true,
        bm25TopScore,
        cacheHits,
        cacheMisses,
      },
    };
  } catch (err) {
    const fallbackError = err instanceof Error ? err.message : String(err);
    return {
      results: bm25Results,
      meta: {
        usedSemantic: false,
        bm25TopScore,
        cacheHits,
        cacheMisses,
        fallbackError,
      },
    };
  }
}

export interface HybridCatalogSearchResult {
  text: string;
  results: Array<{ tool: UpstreamToolInfo; score: number }>;
  meta: HybridSearchMeta;
}

/**
 * High-level catalog search backed by confidence-gated hybrid retrieval.
 * Mirrors `searchToolCatalog` filtering (`server`, `regex`, `query`, `queries`)
 * and formatting (`formatSearchMatches`), returning formatted output plus metadata.
 */
export async function searchToolCatalogHybrid(
  tools: UpstreamToolInfo[],
  statuses: ServerConnectionStatus[],
  query: SearchQuery = {},
  options: HybridSearchOptions = {},
): Promise<HybridCatalogSearchResult> {
  let filtered = tools;
  if (query.server) {
    const target = query.server.toLowerCase();
    filtered = filtered.filter(
      (t) => t.server.toLowerCase() === target || t.jsServer.toLowerCase() === target,
    );
  }

  if (query.regex) {
    let re: RegExp;
    try {
      re = new RegExp(query.regex, "i");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        text: `Invalid regex pattern "${query.regex}": ${msg}`,
        results: [],
        meta: { usedSemantic: false, bm25TopScore: 0, cacheHits: 0, cacheMisses: 0 },
      };
    }
    filtered = filtered.filter(
      (t) =>
        re.test(t.name) ||
        re.test(t.jsName) ||
        re.test(`${t.server}.${t.name}`) ||
        re.test(t.description),
    );
  }

  const allQueries = [
    ...(query.query?.trim() ? [query.query.trim()] : []),
    ...(query.queries ?? []).map((q) => q.trim()).filter(Boolean),
  ];

  let results: Array<{ tool: UpstreamToolInfo; score: number }>;
  let meta: HybridSearchMeta;

  if (allQueries.length <= 1) {
    const ranked = await rankToolsHybrid(filtered, allQueries[0] ?? "", options);
    results = ranked.results;
    meta = ranked.meta;
  } else {
    const k = options.rrfK ?? DEFAULT_RRF_K;
    const merged = new Map<string, { tool: UpstreamToolInfo; score: number }>();
    let usedSemantic = false;
    let bm25TopScore = 0;
    let cacheHits = 0;
    let cacheMisses = 0;
    let fallbackError: string | undefined;

    for (const q of allQueries) {
      const sub = await rankToolsHybrid(filtered, q, options);
      if (sub.meta.usedSemantic) usedSemantic = true;
      if (sub.meta.bm25TopScore > bm25TopScore) bm25TopScore = sub.meta.bm25TopScore;
      cacheHits += sub.meta.cacheHits;
      cacheMisses += sub.meta.cacheMisses;
      if (sub.meta.fallbackError && !fallbackError) {
        fallbackError = sub.meta.fallbackError;
      }

      for (let i = 0; i < sub.results.length; i++) {
        const item = sub.results[i];
        const id = toolKey(item.tool);
        const contrib = 1 / (k + i + 1);
        const existing = merged.get(id);
        if (existing) {
          existing.score += contrib;
        } else {
          merged.set(id, { tool: item.tool, score: contrib });
        }
      }
    }

    results = Array.from(merged.values()).sort(
      (a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name),
    );
    meta = { usedSemantic, bm25TopScore, cacheHits, cacheMisses, fallbackError };
  }

  if (!query.server && allQueries.length > 0) {
    results = applyServerDiversityDecay(results);
  }

  const text = formatSearchMatches(results, tools, statuses, query);
  return { text, results, meta };
}
