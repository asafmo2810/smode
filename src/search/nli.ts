import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Tokenizer } from "@huggingface/tokenizers";
import { InferenceSession, Tensor } from "onnxruntime-web";
import { rankToolsBm25, stemWord } from "../upstream/catalog.js";
import { UpstreamToolInfo } from "../upstream/manager.js";
import { ensureModelFiles, formatToolForSemanticSearch } from "./embedding.js";
import { RankedTool, SearchBackend, SearchBackendMetrics } from "./types.js";

const HF_REPO = "Xenova/deberta-v3-xsmall-mnli-fever-anli-ling-binary";
const CACHE_DIR = path.join(os.homedir(), ".cache", "smode-models", "deberta-v3-xsmall-nli");

const MODEL_FILES: Array<[string, string]> = [
  [`https://huggingface.co/${HF_REPO}/resolve/main/onnx/model_quantized.onnx`, "model_quantized.onnx"],
  [`https://huggingface.co/${HF_REPO}/resolve/main/tokenizer.json`, "tokenizer.json"],
  [`https://huggingface.co/${HF_REPO}/resolve/main/tokenizer_config.json`, "tokenizer_config.json"],
];

const ACTION_VERBS = new Set([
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
  "read",
  "write",
  "run",
]);

const NEGATION_CLAUSE_RE =
  /^(?:not|no|excluding|except|without|rather\s+than|instead\s+of|don't|do\s+not|never)\b/i;

function entailmentProb(logitEntail: number, logitNotEntail: number): number {
  const maxL = Math.max(logitEntail, logitNotEntail);
  const e0 = Math.exp(logitEntail - maxL);
  const e1 = Math.exp(logitNotEntail - maxL);
  return e0 / (e0 + e1);
}

/**
 * Extracts positive semantic clauses from compound / multi-tool / negation queries
 * so each sub-intent can activate its own domain cluster without negation bleed.
 */
export function extractPositiveClauses(query: string): string[] {
  const cleaned = query.trim();
  if (!cleaned) return [];

  const parts = cleaned
    .split(
      /\s*(?:,\s*(?:and\s+)?|\band\b|\bthen\b|\bwhile\b|\bversus\b|\bvs\.?\b|\bagainst\b|;|—|--|\s-\s)\s*/i,
    )
    .map((p) => p.trim())
    .filter((p) => p.length > 2 && !NEGATION_CLAUSE_RE.test(p));

  // Merge ultra-short fragments (< 3 words) into the previous positive clause if possible
  const merged: string[] = [];
  for (const part of parts) {
    const words = part.split(/\s+/).filter(Boolean);
    if (words.length <= 2 && merged.length > 0) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}, ${part}`;
    } else {
      merged.push(part);
    }
  }

  if (merged.length === 0) return [cleaned];
  return merged.slice(0, 4);
}

interface ToolCluster {
  id: string;
  server: string;
  domain: string;
  tools: UpstreamToolInfo[];
  summary: string;
}

/**
 * Groups tools into compact domain clusters within each MCP server.
 */
export function clusterTools(tools: UpstreamToolInfo[]): ToolCluster[] {
  const byKey = new Map<string, { server: string; domain: string; tools: UpstreamToolInfo[] }>();

  for (const tool of tools) {
    const parts = tool.name
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1 && !ACTION_VERBS.has(w) && !/^\d+$/.test(w));
    const domain = parts.length > 0 ? stemWord(parts[0]) : "general";
    const key = `${tool.server}::${domain}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.tools.push(tool);
    } else {
      byKey.set(key, { server: tool.server, domain, tools: [tool] });
    }
  }

  const clusters: ToolCluster[] = [];
  for (const [id, entry] of byKey.entries()) {
    const toolPreview = entry.tools
      .slice(0, 5)
      .map((t) => {
        const clean = t.name.replace(/[_-]+/g, " ");
        const shortDesc = t.description.replace(/\s+/g, " ").slice(0, 60);
        return `${clean} (${shortDesc})`;
      })
      .join("; ");
    clusters.push({
      id,
      server: entry.server,
      domain: entry.domain,
      tools: entry.tools,
      summary: `${entry.server} ${entry.domain} tools: ${toolPreview}`,
    });
  }
  return clusters;
}

/**
 * CPU-compatible Laya-equivalent ("System 1" binary decision model) using
 * Hierarchical Domain Clustering + Clause-Decomposed DeBERTa-v3-xsmall NLI
 * (~83 MB Q8 ONNX over onnxruntime-web WASM).
 *
 * Works on Intel Mac (darwin/x64), Apple Silicon, Linux, and Windows.
 */
export class NliDecisionSearchBackend implements SearchBackend {
  readonly mode = "nli" as const;
  private session: InferenceSession | null = null;
  private tokenizer: Tokenizer | null = null;
  private initPromise: Promise<SearchBackendMetrics> | null = null;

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

  private async decideEntailment(premise: string, hypothesis: string): Promise<number> {
    const enc = this.tokenizer!.encode(premise, { text_pair: hypothesis });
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

    const clauses = extractPositiveClauses(query);
    const combinedPositive = clauses.join("; ");
    const clusters = clusterTools(tools);
    const clusterByTool = new Map<string, ToolCluster>();
    for (const c of clusters) {
      for (const t of c.tools) {
        clusterByTool.set(`${t.server}::${t.name}`, c);
      }
    }

    // Stage 1: Zero-RAM BM25 shortlist across each positive clause -> unique candidate clusters (max 6)
    const perClauseRanked = clauses.map((cl) => rankToolsBm25(tools, cl));
    const candidateClusters: ToolCluster[] = [];
    const seenClusterIds = new Set<string>();
    const maxShortlistClusters = Math.min(clusters.length, 6);

    for (let rankIdx = 0; rankIdx < 12 && candidateClusters.length < maxShortlistClusters; rankIdx++) {
      for (const rankedList of perClauseRanked) {
        const hit = rankedList[rankIdx];
        if (!hit) continue;
        const cl = clusterByTool.get(`${hit.tool.server}::${hit.tool.name}`);
        if (cl && !seenClusterIds.has(cl.id)) {
          seenClusterIds.add(cl.id);
          candidateClusters.push(cl);
          if (candidateClusters.length >= maxShortlistClusters) break;
        }
      }
    }

    if (candidateClusters.length === 0) {
      candidateClusters.push(...clusters.slice(0, maxShortlistClusters));
    }

    // Score candidate clusters with NLI (max-pooling across positive clauses)
    const scoredClusters: Array<{
      cluster: ToolCluster;
      score: number;
      bestClause: string;
    }> = [];

    for (const cl of candidateClusters) {
      let bestScore = -1;
      let bestClause = combinedPositive;
      const clusterHyp = `This request needs a tool from: ${cl.summary}`;
      for (const clause of clauses) {
        const p = await this.decideEntailment(clause, clusterHyp);
        if (p > bestScore) {
          bestScore = p;
          bestClause = clause;
        }
      }
      scoredClusters.push({ cluster: cl, score: bestScore, bestClause });
    }

    scoredClusters.sort((a, b) => b.score - a.score);

    // Multi-label activation: keep all strong clusters (>= 0.35), capped at 3 (minimum 2 if available)
    const activated = scoredClusters.filter((c) => c.score >= 0.35).slice(0, 3);
    if (activated.length < Math.min(2, scoredClusters.length)) {
      for (const c of scoredClusters) {
        if (!activated.includes(c)) {
          activated.push(c);
          if (activated.length >= Math.min(3, scoredClusters.length)) break;
        }
      }
    }

    // Stage 2: Score top tools inside each activated cluster via NLI against the cluster's bestClause
    const perClusterLists: RankedTool[][] = [];
    for (const act of activated) {
      const bm25InCluster = rankToolsBm25(act.cluster.tools, `${act.bestClause} ${combinedPositive}`);
      const maxBm25 = bm25InCluster[0]?.score ?? 1;
      const bm25NormMap = new Map(
        bm25InCluster.map((r) => [`${r.tool.server}::${r.tool.name}`, maxBm25 > 0 ? r.score / maxBm25 : 0]),
      );

      const candidatesInCluster =
        bm25InCluster.length > 0
          ? bm25InCluster.slice(0, 3).map((r) => r.tool)
          : act.cluster.tools.slice(0, 3);

      const list: RankedTool[] = [];
      for (const tool of candidatesInCluster) {
        const toolHyp = `This tool helps with part of the request: ${formatToolForSemanticSearch(tool)}`;
        const pTool = await this.decideEntailment(act.bestClause, toolHyp);
        const lex = bm25NormMap.get(`${tool.server}::${tool.name}`) ?? 0;
        list.push({
          tool,
          score: 0.7 * pTool + 0.15 * act.score + 0.15 * lex,
        });
      }
      list.sort((a, b) => b.score - a.score);
      perClusterLists.push(list);
    }

    // Round-robin merge across activated clusters when multiple clauses/clusters exist so multi-tool queries get full coverage
    const merged: RankedTool[] = [];
    const emitted = new Set<string>();

    if (clauses.length > 1 && perClusterLists.length > 1) {
      const maxDepth = Math.max(...perClusterLists.map((l) => l.length));
      for (let d = 0; d < maxDepth && merged.length < limit; d++) {
        for (const list of perClusterLists) {
          const item = list[d];
          if (!item) continue;
          const key = `${item.tool.server}::${item.tool.name}`;
          if (!emitted.has(key)) {
            emitted.add(key);
            merged.push(item);
            if (merged.length >= limit) break;
          }
        }
      }
    } else {
      const flat = perClusterLists.flat().sort((a, b) => b.score - a.score);
      for (const item of flat) {
        const key = `${item.tool.server}::${item.tool.name}`;
        if (!emitted.has(key)) {
          emitted.add(key);
          merged.push(item);
          if (merged.length >= limit) break;
        }
      }
    }

    return merged.slice(0, limit);
  }
}
