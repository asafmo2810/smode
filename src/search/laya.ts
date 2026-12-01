import type { Laya, NoulQuestion } from "@receptron/laya";
import http from "node:http";
import { rankToolsBm25 } from "../upstream/catalog.js";
import { UpstreamToolInfo } from "../upstream/manager.js";
import { formatToolForSemanticSearch } from "./embedding.js";
import { RankedTool, SearchBackend, SearchBackendMetrics } from "./types.js";

async function loadLayaInstance(): Promise<Laya> {
  try {
    const mod = await import("@receptron/laya");
    return await mod.Laya.load();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("darwin/x64") || msg.includes("onnxruntime_binding.node")) {
      throw new Error(
        `Laya requires native onnxruntime-node binaries which are unavailable for macOS Intel (darwin/x64). Use --search-mode embedding or reranker on this host, or run Laya on Apple Silicon / Linux / Windows (${msg}).`,
      );
    }
    throw err;
  }
}

async function scoreBatchWithLaya(
  laya: Laya,
  query: string,
  candidates: UpstreamToolInfo[],
): Promise<RankedTool[]> {
  // Score in chunks of 10 tools per single forward pass
  const scored: RankedTool[] = [];
  for (let i = 0; i < candidates.length; i += 10) {
    const chunk = candidates.slice(i, i + 10);
    const state: Record<string, string> = {
      user_request: query,
    };
    const questions: Record<string, NoulQuestion> = {};
    chunk.forEach((t, idx) => {
      const key = `tool_${idx}`;
      state[key] = formatToolForSemanticSearch(t);
      questions[key] = {
        type: "noul",
        instructions: `Is ${key} (${t.name}) directly useful for answering user_request?`,
      };
    });

    const pred = await laya.systemOne(state, questions);
    chunk.forEach((t, idx) => {
      const key = `tool_${idx}`;
      const ans = pred.answers[key];
      const p = typeof ans?.noul === "number" ? ans.noul : 0;
      scored.push({ tool: t, score: p });
    });
  }
  return scored;
}

export class LayaSearchBackend implements SearchBackend {
  readonly mode = "laya" as const;
  private readonly layaUrl?: string;
  private laya: Laya | null = null;
  private initPromise: Promise<SearchBackendMetrics> | null = null;

  constructor(opts: { layaUrl?: string } = {}) {
    this.layaUrl = opts.layaUrl;
  }

  async init(): Promise<SearchBackendMetrics> {
    if (this.laya || this.layaUrl) {
      return { loadTimeMs: 0, rssDeltaMb: 0 };
    }
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const t0 = performance.now();
      const rssBefore = process.memoryUsage().rss;
      this.laya = await loadLayaInstance();
      const loadTimeMs = performance.now() - t0;
      const rssDeltaMb = (process.memoryUsage().rss - rssBefore) / (1024 * 1024);
      return { loadTimeMs, rssDeltaMb };
    })();

    return this.initPromise;
  }

  async rank(tools: UpstreamToolInfo[], query: string, limit: number): Promise<RankedTool[]> {
    if (!query.trim()) {
      return tools.slice(0, limit).map((tool) => ({ tool, score: 1 }));
    }

    // Pre-filter to top 20 candidates via BM25/synonym or first 20 if BM25 returns few
    const bm25 = rankToolsBm25(tools, query).map((r) => r.tool);
    const shortlist =
      bm25.length >= 10
        ? bm25.slice(0, 20)
        : [...bm25, ...tools.filter((t) => !bm25.includes(t))].slice(0, 20);

    if (this.layaUrl) {
      const res = await fetch(`${this.layaUrl.replace(/\/+$/, "")}/rank`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, tools: shortlist }),
      });
      if (!res.ok) {
        throw new Error(`Laya daemon error ${res.status}: ${await res.text()}`);
      }
      const data = (await res.json()) as { scores: number[] };
      return shortlist
        .map((tool, i) => ({ tool, score: data.scores[i] ?? 0 }))
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
    }

    await this.init();
    const scored = await scoreBatchWithLaya(this.laya!, query, shortlist);
    return scored.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}

/**
 * Runs a shared local HTTP Laya decision daemon so multiple `smode serve` processes
 * share one ~2GB Laya session in memory.
 */
export async function startLayaDaemon(port = 4848): Promise<http.Server> {
  const laya = await loadLayaInstance();

  const server = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, model: "laya" }));
      return;
    }

    if (req.method === "POST" && req.url === "/rank") {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          query: string;
          tools: UpstreamToolInfo[];
        };
        const scored = await scoreBatchWithLaya(laya, body.query ?? "", body.tools ?? []);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ scores: scored.map((s) => s.score) }));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return server;
}
