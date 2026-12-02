import { ServerConnectionStatus, UpstreamToolInfo } from "./manager.js";

export type SearchDetail = "summary" | "signatures" | "schema";

export interface SearchQuery {
  query?: string;
  queries?: string[];
  server?: string;
  regex?: string;
  detail?: SearchDetail;
  limit?: number;
  offset?: number;
}

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "of",
  "to",
  "in",
  "for",
  "with",
  "by",
  "on",
  "at",
  "from",
  "is",
  "are",
  "be",
  "all",
  "currently",
  "right",
  "now",
  "waiting",
  "need",
  "needs",
]);

/**
 * Common CRUD / action verbs. Instead of stripping them as stopwords (which breaks
 * disambiguation between `list_users`, `get_user`, `delete_user`, or a literal `get` tool),
 * we down-weight them when entity/domain nouns are also present in the query.
 */
const ACTION_VERBS_RAW = [
  "get",
  "list",
  "find",
  "check",
  "create",
  "update",
  "delete",
  "fetch",
  "search",
  "set",
  "add",
  "remove",
  "send",
  "run",
  "read",
  "write",
  "show",
  "view",
];

/**
 * Directional, low-weight domain-agnostic verb & dev-ops/SaaS concept expansions.
 * Unlike flat cliques, directional mappings avoid cross-polluting unrelated nouns
 * (e.g., "active" no longer expands to "incident"/"outage").
 */
const DIRECTIONAL_EXPANSIONS: Record<string, string[]> = {
  // Action verb equivalences
  fetch: ["get", "read", "list"],
  retrieve: ["get", "read"],
  lookup: ["get", "search", "find"],
  query: ["search", "list", "get"],
  erase: ["delete", "remove"],
  drop: ["delete", "remove"],
  revoke: ["delete", "remove"],
  notify: ["send", "message", "alert"],
  post: ["send", "create"],
  // Billing & finance
  bill: ["invoice", "billing", "charge", "payment"],
  charge: ["invoice", "billing", "payment"],
  payment: ["invoice", "billing", "charge"],
  unpaid: ["invoice", "overdue", "billing"],
  overdue: ["invoice", "billing"],
  finance: ["billing", "invoice"],
  // Reliability & observability
  active: ["open", "ongoing"],
  outage: ["incident", "downtime"],
  downtime: ["incident", "outage"],
  degradation: ["incident", "alert"],
  alarm: ["alert", "monitoring"],
  severe: ["alert", "critical", "incident"],
  critical: ["alert", "incident"],
  warning: ["alert"],
  playbook: ["runbook", "remediation"],
  procedure: ["runbook", "playbook"],
  remediation: ["runbook", "mitigation"],
  mitigation: ["runbook"],
  trace: ["log", "audit", "event"],
  audit: ["log", "event"],
  // Engineering & git
  pr: ["pull", "request", "merge", "review"],
  change: ["pull", "request", "commit", "diff"],
  merge: ["pull", "request"],
  repo: ["repository", "git"],
  k8s: ["kubernetes", "cluster", "pod"],
  db: ["database", "sql", "table"],
  // People, orgs, plans & auth
  squad: ["team", "group", "roster"],
  roster: ["team", "oncall"],
  department: ["team", "group"],
  account: ["user", "customer", "member"],
  customer: ["user", "account"],
  member: ["user", "team"],
  owner: ["user", "author"],
  author: ["user", "owner"],
  plan: ["subscription", "tier", "seat"],
  tier: ["subscription", "plan"],
  seat: ["subscription", "allowance"],
  enterprise: ["subscription", "plan"],
  auth: ["authentication", "login", "token", "sso"],
  signin: ["login", "authentication"],
  sso: ["authentication", "login"],
  perms: ["permission", "role", "rbac", "access"],
  rbac: ["permission", "role", "access"],
  acl: ["permission", "access"],
  role: ["permission", "rbac", "access"],
  access: ["permission", "role", "rbac"],
  // Common productivity / browser / calendar domains
  screenshot: ["capture", "viewport", "screen", "image"],
  meeting: ["schedule", "event", "calendar"],
  calendar: ["schedule", "event", "meeting"],
};

export function stemWord(raw: string): string {
  let w = raw.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (w.length <= 3) return w;

  // Plurals
  if (w.endsWith("ies") && w.length > 4) {
    w = w.slice(0, -3) + "y";
  } else if (w.endsWith("sses") && w.length > 5) {
    w = w.slice(0, -2);
  } else if (
    w.endsWith("s") &&
    !w.endsWith("ss") &&
    !w.endsWith("us") &&
    !w.endsWith("is") &&
    w.length > 3
  ) {
    w = w.slice(0, -1);
  }

  // Common verbal/nominal suffixes with silent-e & double-consonant handling
  if (w.endsWith("ation") && w.length > 7) {
    w = w.slice(0, -5);
  } else if (w.endsWith("ition") && w.length > 7) {
    w = w.slice(0, -5);
  } else if (w.endsWith("ing") && w.length > 5) {
    w = w.slice(0, -3);
    if (w.length >= 3 && w[w.length - 1] === w[w.length - 2] && /[bcdfghjklmnpqrstvwxyz]/.test(w[w.length - 1])) {
      w = w.slice(0, -1);
    }
  } else if (w.endsWith("ed") && w.length > 4) {
    w = w.slice(0, -2);
    if (w.length >= 3 && w[w.length - 1] === w[w.length - 2] && /[bcdfghjklmnpqrstvwxyz]/.test(w[w.length - 1])) {
      w = w.slice(0, -1);
    }
  } else if (w.endsWith("ate") && w.length > 6) {
    w = w.slice(0, -3);
  }

  // Normalize trailing silent 'e' on longer stems so "archive"/"archiving" and "create"/"creating" converge
  if (w.endsWith("e") && w.length > 4 && /[bcdfghjklmnpqrstvwxyz]/.test(w[w.length - 2])) {
    w = w.slice(0, -1);
  }

  return w;
}

const ACTION_VERBS = new Set(ACTION_VERBS_RAW.map(stemWord));

const EXPANSION_MAP = new Map<string, string[]>();
for (const [key, targets] of Object.entries(DIRECTIONAL_EXPANSIONS)) {
  const stemmedKey = stemWord(key);
  const existing = EXPANSION_MAP.get(stemmedKey) ?? [];
  for (const t of targets) {
    const st = stemWord(t);
    if (st && st !== stemmedKey && !existing.includes(st)) {
      existing.push(st);
    }
  }
  EXPANSION_MAP.set(stemmedKey, existing);
}

function splitCodeIdentifiers(text: string): string {
  return text
    // Split acronym boundaries: "getHTTPResponse" -> "get HTTP Response"
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    // Split camelCase / digit boundaries: "parseJSON2" -> "parse JSON2"
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    // Split separators
    .replace(/[_\-./:()[\]{},;]+/g, " ");
}

function extractRawWords(text: string): string[] {
  return splitCodeIdentifiers(text)
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^a-z0-9]/g, ""))
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

export function tokenizeText(text: string): string[] {
  return extractRawWords(text)
    .map(stemWord)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

function extractBigrams(tokens: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i] !== tokens[i + 1]) {
      out.push(`${tokens[i]}_${tokens[i + 1]}`);
    }
  }
  return out;
}

function charTrigrams(word: string): Set<string> {
  const padded = ` ${word} `;
  const set = new Set<string>();
  for (let i = 0; i <= padded.length - 3; i++) {
    set.add(padded.slice(i, i + 3));
  }
  return set;
}

function trigramDice(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let overlap = 0;
  for (const g of a) {
    if (b.has(g)) overlap += 1;
  }
  return (2 * overlap) / (a.size + b.size);
}

/**
 * Bounded Damerau-Levenshtein distance (optimal string alignment) returning `maxDist + 1`
 * early when the strings diverge beyond `maxDist`.
 */
function boundedDamerauLevenshtein(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (a === b) return 0;

  const d: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) d[i][0] = i;
  for (let j = 0; j <= n; j++) d[0][j] = j;

  for (let i = 1; i <= m; i++) {
    let rowMin = maxDist + 1;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, d[i - 2][j - 2] + 1);
      }
      d[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return d[m][n];
}

function resolveJsonPointer(root: Record<string, unknown>, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  const parts = ref
    .slice(2)
    .split("/")
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur: unknown = root;
  for (const part of parts) {
    if (!cur || typeof cur !== "object" || !(part in (cur as Record<string, unknown>))) {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function jsonSchemaToTs(
  schema: unknown,
  depth = 0,
  rootSchema?: Record<string, unknown>,
  visitedRefs?: Set<string>,
): string {
  if (!schema || typeof schema !== "object") return "unknown";
  if (depth > 8) return "unknown";

  const s = schema as Record<string, unknown>;
  const root = rootSchema ?? s;

  if (typeof s.$ref === "string") {
    const visited = visitedRefs ?? new Set<string>();
    if (visited.has(s.$ref)) return "unknown";
    const resolved = resolveJsonPointer(root, s.$ref);
    if (resolved !== undefined) {
      const nextVisited = new Set(visited);
      nextVisited.add(s.$ref);
      return jsonSchemaToTs(resolved, depth + 1, root, nextVisited);
    }
    return "unknown";
  }

  if ("const" in s) {
    return JSON.stringify(s.const);
  }

  if (Array.isArray(s.enum) && s.enum.length > 0) {
    return s.enum.map((v) => JSON.stringify(v)).join(" | ");
  }

  if (Array.isArray(s.allOf) && s.allOf.length > 0) {
    return s.allOf.map((sub) => jsonSchemaToTs(sub, depth + 1, root, visitedRefs)).join(" & ");
  }

  if (Array.isArray(s.anyOf) && s.anyOf.length > 0) {
    return s.anyOf.map((sub) => jsonSchemaToTs(sub, depth + 1, root, visitedRefs)).join(" | ");
  }

  if (Array.isArray(s.oneOf) && s.oneOf.length > 0) {
    return s.oneOf.map((sub) => jsonSchemaToTs(sub, depth + 1, root, visitedRefs)).join(" | ");
  }

  if (Array.isArray(s.type) && s.type.length > 0) {
    const parts = Array.from(
      new Set(
        s.type.map((t) => jsonSchemaToTs({ ...s, type: t }, depth, root, visitedRefs)),
      ),
    );
    return parts.join(" | ");
  }

  const type = s.type;

  if (type === "string") return "string";
  if (type === "number" || type === "integer") return "number";
  if (type === "boolean") return "boolean";
  if (type === "null") return "null";

  if (type === "array") {
    const itemType = s.items ? jsonSchemaToTs(s.items, depth + 1, root, visitedRefs) : "unknown";
    return itemType.includes("|") || itemType.includes("&") ? `(${itemType})[]` : `${itemType}[]`;
  }

  if (type === "object" || s.properties) {
    const props = s.properties as Record<string, unknown> | undefined;
    const addl = s.additionalProperties;
    const hasAddlSchema = Boolean(addl && typeof addl === "object");

    if (!props || Object.keys(props).length === 0) {
      if (hasAddlSchema) {
        return `Record<string, ${jsonSchemaToTs(addl, depth + 1, root, visitedRefs)}>`;
      }
      return "Record<string, unknown>";
    }
    const requiredSet = new Set(
      Array.isArray(s.required)
        ? s.required.filter((r): r is string => typeof r === "string")
        : [],
    );
    const entries = Object.entries(props).map(([key, propSchema]) => {
      const safeKey = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
      const opt = requiredSet.has(key) ? "" : "?";
      return `${safeKey}${opt}: ${jsonSchemaToTs(propSchema, depth + 1, root, visitedRefs)}`;
    });
    if (hasAddlSchema) {
      entries.push(`[key: string]: ${jsonSchemaToTs(addl, depth + 1, root, visitedRefs)}`);
    }
    return `{ ${entries.join("; ")} }`;
  }

  return "unknown";
}

export function formatToolSignature(tool: UpstreamToolInfo): string {
  const schema = tool.inputSchema ?? {};
  const props = (schema.properties ?? {}) as Record<string, unknown>;
  const hasProps =
    Object.keys(props).length > 0 ||
    typeof schema.$ref === "string" ||
    (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) ||
    (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) ||
    (Array.isArray(schema.allOf) && schema.allOf.length > 0) ||
    (Boolean(schema.additionalProperties) && typeof schema.additionalProperties === "object");
  const argType = hasProps ? jsonSchemaToTs(tool.inputSchema, 0) : "{}";
  const callArgs = hasProps ? `args: ${argType}` : `args?: {}`;
  const returnType = tool.observedOutputShape
    ? tool.observedOutputShape
    : tool.outputSchema
      ? jsonSchemaToTs(tool.outputSchema, 0)
      : "unknown";
  return `mcp.${tool.jsServer}.${tool.jsName}(${callArgs}): Promise<${returnType}>`;
}

function formatAnnotationTag(tool: UpstreamToolInfo): string {
  const ann = tool.annotations;
  if (!ann) return "";
  const tags: string[] = [];
  if (ann.destructiveHint === true) tags.push("destructive");
  else if (ann.readOnlyHint === true) tags.push("read-only");
  if (ann.idempotentHint === true && ann.readOnlyHint !== true) tags.push("idempotent");
  return tags.length > 0 ? ` [${tags.join(", ")}]` : "";
}

function countTokens(tokens: string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const t of tokens) {
    map.set(t, (map.get(t) ?? 0) + 1);
  }
  return map;
}

function extractSchemaPropertyText(schema: Record<string, unknown> | undefined): string {
  if (!schema || typeof schema !== "object") return "";
  const props = schema.properties as Record<string, unknown> | undefined;
  if (!props || typeof props !== "object") return "";
  return Object.entries(props)
    .map(([k, v]) => {
      if (!v || typeof v !== "object") return k;
      const propObj = v as { description?: unknown; enum?: unknown; type?: unknown };
      const d = typeof propObj.description === "string" ? propObj.description : "";
      const enums = Array.isArray(propObj.enum) ? propObj.enum.map(String).join(" ") : "";
      const t = typeof propObj.type === "string" ? propObj.type : "";
      return `${k} ${d} ${enums} ${t}`;
    })
    .join(" ");
}

interface IndexedTool {
  tool: UpstreamToolInfo;
  lowerName: string;
  rawNameWords: string[];
  rawNameTrigrams: Set<string>[];
  nameTf: Map<string, number>;
  serverTf: Map<string, number>;
  paramTf: Map<string, number>;
  descTf: Map<string, number>;
  nameBigrams: Set<string>;
  bodyBigrams: Set<string>;
  allTf: Map<string, number>;
  tfidfNorm: number;
  nameLen: number;
  serverLen: number;
  paramLen: number;
  descLen: number;
}

interface ToolSearchIndex {
  docs: IndexedTool[];
  idf: Map<string, number>;
  avgNameLen: number;
  avgServerLen: number;
  avgParamLen: number;
  avgDescLen: number;
  serverProfiles: Map<string, { weights: Map<string, number>; norm: number; nameTokens: Set<string> }>;
}

const INDEX_CACHE = new Map<string, ToolSearchIndex>();
const MAX_INDEX_CACHE_SIZE = 16;

function fnv1aHash(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function fingerprintTools(tools: UpstreamToolInfo[]): string {
  let acc = `${tools.length}|`;
  for (const t of tools) {
    const inputStr = t.inputSchema ? JSON.stringify(t.inputSchema) : "";
    const outputStr = t.outputSchema ? JSON.stringify(t.outputSchema) : "";
    const annStr = t.annotations ? JSON.stringify(t.annotations) : "";
    acc += `${t.server}\0${t.jsServer}\0${t.name}\0${t.jsName}\0${t.description}\0${inputStr}\0${outputStr}\0${t.observedOutputShape ?? ""}\0${annStr}\n`;
  }
  return `${tools.length}_${fnv1aHash(acc)}`;
}

export function clearToolIndexCache(): void {
  INDEX_CACHE.clear();
}

function getOrBuildToolIndex(tools: UpstreamToolInfo[]): ToolSearchIndex {
  const key = fingerprintTools(tools);
  const cached = INDEX_CACHE.get(key);
  if (cached) {
    // Refresh LRU order
    INDEX_CACHE.delete(key);
    INDEX_CACHE.set(key, cached);
    return cached;
  }

  const built = buildToolIndex(tools);
  if (INDEX_CACHE.size >= MAX_INDEX_CACHE_SIZE) {
    const oldest = INDEX_CACHE.keys().next().value;
    if (oldest !== undefined) INDEX_CACHE.delete(oldest);
  }
  INDEX_CACHE.set(key, built);
  return built;
}

function buildToolIndex(tools: UpstreamToolInfo[]): ToolSearchIndex {
  const df = new Map<string, number>();
  const docs: IndexedTool[] = [];

  let totalNameLen = 0;
  let totalServerLen = 0;
  let totalParamLen = 0;
  let totalDescLen = 0;

  for (const tool of tools) {
    const nameTokenList = tokenizeText(tool.name);
    const serverTokenList = [...tokenizeText(tool.server), ...tokenizeText(tool.jsServer)];
    const descTokenList = tokenizeText(tool.description);
    const inputPropText = extractSchemaPropertyText(tool.inputSchema);
    const outputPropText = extractSchemaPropertyText(tool.outputSchema);
    const observedText = tool.observedOutputShape ?? "";
    const paramTokenList = tokenizeText(`${inputPropText} ${outputPropText} ${observedText}`);

    const nameTf = countTokens(nameTokenList);
    const serverTf = countTokens(serverTokenList);
    const paramTf = countTokens(paramTokenList);
    const descTf = countTokens(descTokenList);

    const allTf = new Map<string, number>();
    for (const [t, c] of nameTf) allTf.set(t, (allTf.get(t) ?? 0) + c * 3);
    for (const [t, c] of serverTf) allTf.set(t, (allTf.get(t) ?? 0) + c * 1.5);
    for (const [t, c] of paramTf) allTf.set(t, (allTf.get(t) ?? 0) + c * 1.5);
    for (const [t, c] of descTf) allTf.set(t, (allTf.get(t) ?? 0) + c);

    for (const tok of allTf.keys()) {
      df.set(tok, (df.get(tok) ?? 0) + 1);
    }

    const nameBigrams = new Set(extractBigrams(nameTokenList));
    const bodyBigrams = new Set([
      ...extractBigrams(descTokenList),
      ...extractBigrams(paramTokenList),
    ]);

    const rawNameWords = Array.from(
      new Set([...extractRawWords(tool.name), ...extractRawWords(tool.server)]),
    );
    const rawNameTrigrams = rawNameWords.map(charTrigrams);

    const nameLen = Math.max(1, nameTokenList.length);
    const serverLen = Math.max(1, serverTokenList.length);
    const paramLen = Math.max(1, paramTokenList.length);
    const descLen = Math.max(1, descTokenList.length);

    totalNameLen += nameLen;
    totalServerLen += serverLen;
    totalParamLen += paramLen;
    totalDescLen += descLen;

    docs.push({
      tool,
      lowerName: `${tool.server}_${tool.name}`.toLowerCase(),
      rawNameWords,
      rawNameTrigrams,
      nameTf,
      serverTf,
      paramTf,
      descTf,
      nameBigrams,
      bodyBigrams,
      allTf,
      tfidfNorm: 1,
      nameLen,
      serverLen,
      paramLen,
      descLen,
    });
  }

  const N = Math.max(1, docs.length);
  const idf = new Map<string, number>();
  for (const [term, freq] of df.entries()) {
    // Smooth BM25 IDF
    idf.set(term, Math.log(1 + (N - freq + 0.5) / (freq + 0.5)));
  }

  // Precompute TF-IDF L2 norms for cosine blend & hierarchical server profiles
  const serverTermAcc = new Map<string, Map<string, number>>();
  const serverNameTokens = new Map<string, Set<string>>();

  for (const doc of docs) {
    let normSq = 0;
    for (const [term, tf] of doc.allTf.entries()) {
      const w = (1 + Math.log(tf)) * (idf.get(term) ?? 0.5);
      normSq += w * w;
    }
    doc.tfidfNorm = Math.sqrt(normSq) || 1;

    let srvMap = serverTermAcc.get(doc.tool.server);
    if (!srvMap) {
      srvMap = new Map<string, number>();
      serverTermAcc.set(doc.tool.server, srvMap);
      serverNameTokens.set(
        doc.tool.server,
        new Set([...tokenizeText(doc.tool.server), ...tokenizeText(doc.tool.jsServer)]),
      );
    }
    for (const [term, tf] of doc.nameTf.entries()) {
      srvMap.set(term, (srvMap.get(term) ?? 0) + tf * 2);
    }
    for (const [term, tf] of doc.descTf.entries()) {
      srvMap.set(term, (srvMap.get(term) ?? 0) + tf * 0.5);
    }
  }

  const serverProfiles = new Map<
    string,
    { weights: Map<string, number>; norm: number; nameTokens: Set<string> }
  >();
  for (const [srv, termMap] of serverTermAcc.entries()) {
    const weights = new Map<string, number>();
    let normSq = 0;
    for (const [term, tf] of termMap.entries()) {
      const w = (1 + Math.log(tf)) * (idf.get(term) ?? 0.5);
      weights.set(term, w);
      normSq += w * w;
    }
    serverProfiles.set(srv, {
      weights,
      norm: Math.sqrt(normSq) || 1,
      nameTokens: serverNameTokens.get(srv) ?? new Set(),
    });
  }

  const denom = Math.max(1, docs.length);
  return {
    docs,
    idf,
    avgNameLen: totalNameLen / denom,
    avgServerLen: totalServerLen / denom,
    avgParamLen: totalParamLen / denom,
    avgDescLen: totalDescLen / denom,
    serverProfiles,
  };
}

interface ExpandedQuery {
  terms: Array<{ term: string; raw: string; weight: number; isPrimary: boolean; trigrams: Set<string> }>;
  bigrams: string[];
  rawWords: string[];
}

function expandQueryTerms(rawQuery: string): ExpandedQuery {
  const rawWords = extractRawWords(rawQuery);
  const stemmedSeq = rawWords.map(stemWord).filter((w) => w.length > 1 && !STOPWORDS.has(w));
  const bigrams = Array.from(new Set(extractBigrams(stemmedSeq)));

  const uniqueRoots: Array<{ term: string; raw: string }> = [];
  const seen = new Set<string>();
  for (let i = 0; i < rawWords.length; i++) {
    const st = stemWord(rawWords[i]);
    if (st.length <= 1 || STOPWORDS.has(st) || seen.has(st)) continue;
    seen.add(st);
    uniqueRoots.push({ term: st, raw: rawWords[i] });
  }

  // Only down-weight action verbs if the query also includes non-verb entity/domain terms
  const hasNonVerbRoot = uniqueRoots.some((r) => !ACTION_VERBS.has(r.term));

  const weighted = new Map<
    string,
    { term: string; raw: string; weight: number; isPrimary: boolean; trigrams: Set<string> }
  >();

  for (const r of uniqueRoots) {
    const weight = hasNonVerbRoot && ACTION_VERBS.has(r.term) ? 0.35 : 1.0;
    weighted.set(r.term, {
      term: r.term,
      raw: r.raw,
      weight,
      isPrimary: true,
      trigrams: charTrigrams(r.raw),
    });

    const syns = EXPANSION_MAP.get(r.term) ?? [];
    for (const syn of syns) {
      if (!weighted.has(syn)) {
        weighted.set(syn, {
          term: syn,
          raw: syn,
          weight: hasNonVerbRoot && ACTION_VERBS.has(r.term) ? 0.25 : 0.48,
          isPrimary: false,
          trigrams: charTrigrams(syn),
        });
      }
    }
  }

  return {
    terms: Array.from(weighted.values()),
    bigrams,
    rawWords,
  };
}

function fuzzyMatchWordScore(
  rawQueryWord: string,
  queryTrigrams: Set<string>,
  doc: IndexedTool,
): number {
  if (rawQueryWord.length < 3) return 0;

  // 1. Substring match on tool/server name
  if (rawQueryWord.length >= 4 && doc.lowerName.includes(rawQueryWord)) {
    return 1.8;
  }

  // 2. Bounded Damerau-Levenshtein & trigram Dice similarity on name/server words
  const maxDist = rawQueryWord.length >= 7 ? 2 : rawQueryWord.length >= 4 ? 1 : 0;
  let best = 0;
  for (let i = 0; i < doc.rawNameWords.length; i++) {
    const candidate = doc.rawNameWords[i];
    if (maxDist > 0) {
      const dist = boundedDamerauLevenshtein(rawQueryWord, candidate, maxDist);
      if (dist <= maxDist) {
        const s = 1.6 * (1 - dist / Math.max(rawQueryWord.length, candidate.length));
        if (s > best) best = s;
      }
    }
    if (rawQueryWord.length >= 4) {
      const dice = trigramDice(queryTrigrams, doc.rawNameTrigrams[i]);
      if (dice >= 0.45) {
        const s = 1.2 * dice;
        if (s > best) best = s;
      }
    }
  }
  return best;
}

function computeServerAffinities(
  index: ToolSearchIndex,
  query: ExpandedQuery,
): Map<string, number> {
  const affinities = new Map<string, number>();
  if (index.serverProfiles.size < 2 || query.terms.length === 0) return affinities;

  // Build query TF-IDF vector
  let qNormSq = 0;
  const qVec = new Map<string, number>();
  for (const qt of query.terms) {
    const w = qt.weight * (index.idf.get(qt.term) ?? 0.5);
    qVec.set(qt.term, w);
    qNormSq += w * w;
  }
  const qNorm = Math.sqrt(qNormSq) || 1;

  for (const [srv, profile] of index.serverProfiles.entries()) {
    let dot = 0;
    let directNameHit = false;
    for (const [term, qw] of qVec.entries()) {
      const sw = profile.weights.get(term);
      if (sw) dot += qw * sw;
      if (profile.nameTokens.has(term)) directNameHit = true;
    }
    const cos = dot / (qNorm * profile.norm);
    const boost = Math.min(1, cos + (directNameHit ? 0.5 : 0));
    if (boost > 0.05) {
      affinities.set(srv, boost);
    }
  }
  return affinities;
}

function scoreDocBm25F(
  doc: IndexedTool,
  query: ExpandedQuery,
  index: ToolSearchIndex,
  serverAffinities: Map<string, number>,
): number {
  if (query.terms.length === 0) return 1;

  const k1 = 1.2;
  const nameNorm = 1 - 0.3 + 0.3 * (doc.nameLen / Math.max(1, index.avgNameLen));
  const serverNorm = 1 - 0.2 + 0.2 * (doc.serverLen / Math.max(1, index.avgServerLen));
  const paramNorm = 1 - 0.5 + 0.5 * (doc.paramLen / Math.max(1, index.avgParamLen));
  const descNorm = 1 - 0.75 + 0.75 * (doc.descLen / Math.max(1, index.avgDescLen));

  let bm25Score = 0;
  let matchedPrimaryRoots = 0;
  let cosineDot = 0;
  let queryNormSq = 0;
  let queryIdfSum = 0;

  for (const qt of query.terms) {
    const termIdf = index.idf.get(qt.term) ?? 0.7;
    const qWeight = qt.weight * termIdf;
    queryNormSq += qWeight * qWeight;
    if (qt.isPrimary) queryIdfSum += termIdf;

    // True BM25F weighted normalized term frequency across fields
    let pseudoTf = 0;
    const nameHits = doc.nameTf.get(qt.term) ?? 0;
    const serverHits = doc.serverTf.get(qt.term) ?? 0;
    const paramHits = doc.paramTf.get(qt.term) ?? 0;
    const descHits = doc.descTf.get(qt.term) ?? 0;

    if (nameHits > 0) pseudoTf += 3.6 * (nameHits / nameNorm);
    if (serverHits > 0) pseudoTf += 1.8 * (serverHits / serverNorm);
    if (paramHits > 0) pseudoTf += 1.6 * (paramHits / paramNorm);
    if (descHits > 0) pseudoTf += 1.2 * (descHits / descNorm);

    // Substring + OOV fuzzy/trigram fallback for primary query terms when exact stem misses
    let fuzzyFallback = false;
    if (pseudoTf === 0 && qt.isPrimary) {
      if (qt.raw.length >= 4 && doc.lowerName.includes(qt.raw)) {
        pseudoTf = 1.8;
        fuzzyFallback = true;
      } else if (!index.idf.has(qt.term)) {
        // Only run edit-distance/trigram fuzzy matching for out-of-vocabulary terms (typos/abbreviations)
        const fuzzy = fuzzyMatchWordScore(qt.raw, qt.trigrams, doc);
        if (fuzzy > 0) {
          pseudoTf = fuzzy;
          fuzzyFallback = true;
        }
      }
    }

    if (pseudoTf > 0) {
      const sat = (pseudoTf * (k1 + 1)) / (pseudoTf + k1);
      const effectiveWeight = fuzzyFallback ? qt.weight * 0.45 : qt.weight;
      bm25Score += effectiveWeight * termIdf * sat;
      if (qt.isPrimary && !fuzzyFallback) {
        matchedPrimaryRoots += 1;
      }
    }

    const docAllTf = doc.allTf.get(qt.term);
    if (docAllTf) {
      const dWeight = (1 + Math.log(docAllTf)) * termIdf;
      cosineDot += qWeight * dWeight;
    }
  }

  if (bm25Score === 0) return 0;

  // Adjacent bigram phrase boost (improves lookalike disambiguation like "login history" vs "audit log")
  for (const bg of query.bigrams) {
    const [a, b] = bg.split("_");
    const avgIdf = ((index.idf.get(a) ?? 0.7) + (index.idf.get(b) ?? 0.7)) / 2;
    if (doc.nameBigrams.has(bg)) {
      bm25Score += 0.55 * avgIdf;
    } else if (doc.bodyBigrams.has(bg)) {
      bm25Score += 0.25 * avgIdf;
    }
  }

  // Concept coverage bonus for matching multiple distinct primary query concepts
  if (matchedPrimaryRoots > 1) {
    bm25Score *= 1 + 0.12 * (matchedPrimaryRoots - 1);
  }

  // Blend BM25F (80%) with TF-IDF cosine similarity (20%) to sharpen rare-entity Top-1 precision
  const qNorm = Math.sqrt(queryNormSq) || 1;
  const cosine = cosineDot / (qNorm * doc.tfidfNorm);
  let finalScore = 0.8 * bm25Score + 0.2 * cosine * Math.max(1, queryIdfSum);

  // Hierarchical server-level prior (MCP-Zero pattern)
  const srvAffinity = serverAffinities.get(doc.tool.server) ?? 0;
  if (srvAffinity > 0) {
    finalScore *= 1 + 0.2 * srvAffinity;
  }

  return finalScore;
}

const GENERIC_VERBS = new Set([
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
  "run",
  "check",
  "tool",
  "tools",
  "data",
  "info",
  "item",
  "items",
]);

/**
 * Builds a compact, high-level domain capability summary per wrapped MCP server
 * (~10-15 tokens per server) for injection into MCP `instructions` and `search` description.
 * Uses TF-IDF distinctive terms across servers when multiple servers are present.
 */
export function buildServerCapabilitySummary(
  tools: UpstreamToolInfo[],
  statuses: ServerConnectionStatus[],
  maxCharsPerServer = 120,
): string {
  if (statuses.length === 0) return "";

  // Collect per-server term frequencies first so we can compute cross-server DF
  const perServerFreq = new Map<string, Map<string, number>>();
  const serverDf = new Map<string, number>();

  for (const s of statuses) {
    const serverTools = tools.filter((t) => t.server === s.name);
    const freq = new Map<string, number>();
    for (const t of serverTools) {
      const nameParts = splitCodeIdentifiers(t.name)
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 2 && !GENERIC_VERBS.has(w) && !/^\d+$/.test(w));
      const seenInTool = new Set<string>();
      for (const p of nameParts) {
        if (seenInTool.has(p)) continue;
        seenInTool.add(p);
        freq.set(p, (freq.get(p) ?? 0) + 1);
      }
    }
    perServerFreq.set(s.name, freq);
    for (const word of freq.keys()) {
      serverDf.set(word, (serverDf.get(word) ?? 0) + 1);
    }
  }

  const activeServers = Math.max(1, statuses.filter((s) => (perServerFreq.get(s.name)?.size ?? 0) > 0).length);
  const lines: string[] = [];

  for (const s of statuses) {
    const serverTools = tools.filter((t) => t.server === s.name);
    if (serverTools.length === 0) {
      lines.push(`- ${s.jsName} (${s.status})`);
      continue;
    }

    const freq = perServerFreq.get(s.name) ?? new Map<string, number>();
    const topTopics = Array.from(freq.entries())
      .map(([word, count]) => {
        // TF-IDF across servers when >=2 servers exist; plain TF for single-server catalogs
        const idfWeight =
          activeServers > 1 ? Math.log(1 + activeServers / (serverDf.get(word) ?? 1)) : 1;
        return { word, score: count * idfWeight };
      })
      .sort((a, b) => b.score - a.score || a.word.localeCompare(b.word))
      .map((item) => item.word);

    let topicStr = "";
    for (const word of topTopics) {
      const next = topicStr ? `${topicStr}, ${word}` : word;
      if (next.length > maxCharsPerServer) break;
      topicStr = next;
    }

    lines.push(
      `- ${s.jsName} (${serverTools.length} tools): ${topicStr || serverTools.slice(0, 5).map((t) => t.jsName).join(", ")}`,
    );
  }

  return lines.join("\n");
}

export function applyServerDiversityDecay(
  ranked: Array<{ tool: UpstreamToolInfo; score: number }>,
  softCapPerServer = 3,
  decayFactor = 0.88,
): Array<{ tool: UpstreamToolInfo; score: number }> {
  const distinctServers = new Set(ranked.map((r) => r.tool.server));
  if (distinctServers.size < 2) return ranked;

  const counts = new Map<string, number>();
  return ranked
    .map((item) => {
      const count = (counts.get(item.tool.server) ?? 0) + 1;
      counts.set(item.tool.server, count);
      if (count <= softCapPerServer) return item;
      return {
        tool: item.tool,
        score: item.score * Math.pow(decayFactor, count - softCapPerServer),
      };
    })
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
}

export function rankToolsBm25(
  tools: UpstreamToolInfo[],
  rawQuery: string,
): Array<{ tool: UpstreamToolInfo; score: number }> {
  const index = getOrBuildToolIndex(tools);
  const query = expandQueryTerms(rawQuery);
  const serverAffinities = computeServerAffinities(index, query);

  return index.docs
    .map((doc) => ({
      tool: doc.tool,
      score: scoreDocBm25F(doc, query, index, serverAffinities),
    }))
    .filter((item) => query.terms.length === 0 || item.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
}

/**
 * Multi-query batch ranking merged via Reciprocal Rank Fusion (RRF, k=60).
 */
export function rankToolsMultiQuery(
  tools: UpstreamToolInfo[],
  queries: string[],
): Array<{ tool: UpstreamToolInfo; score: number }> {
  const cleaned = queries.map((q) => q.trim()).filter(Boolean);
  if (cleaned.length === 0) return rankToolsBm25(tools, "");
  if (cleaned.length === 1) return rankToolsBm25(tools, cleaned[0]);

  const k = 60;
  const rrfScores = new Map<string, { tool: UpstreamToolInfo; score: number }>();

  for (const q of cleaned) {
    const ranked = rankToolsBm25(tools, q);
    for (let i = 0; i < ranked.length; i++) {
      const item = ranked[i];
      const id = `${item.tool.server}\0${item.tool.name}`;
      const existing = rrfScores.get(id);
      const contrib = 1 / (k + i + 1);
      if (existing) {
        existing.score += contrib;
      } else {
        rrfScores.set(id, { tool: item.tool, score: contrib });
      }
    }
  }

  return Array.from(rrfScores.values()).sort(
    (a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name),
  );
}

function findNearMissTools(
  tools: UpstreamToolInfo[],
  rawQuery: string,
  maxResults = 5,
): UpstreamToolInfo[] {
  const words = extractRawWords(rawQuery);
  if (words.length === 0) return [];

  const index = getOrBuildToolIndex(tools);
  const queryTrigrams = words.map(charTrigrams);

  const scored = index.docs
    .map((doc) => {
      let best = 0;
      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        const s = fuzzyMatchWordScore(w, queryTrigrams[i], doc);
        if (s > best) best = s;
      }
      return { tool: doc.tool, score: best };
    })
    .filter((item) => item.score >= 0.5)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));

  return scored.slice(0, maxResults).map((s) => s.tool);
}

export function formatSearchMatches(
  scored: Array<{ tool: UpstreamToolInfo; score: number }>,
  allTools: UpstreamToolInfo[],
  statuses: ServerConnectionStatus[],
  query: SearchQuery = {},
): string {
  const detail: SearchDetail = query.detail ?? "signatures";
  const limit = Math.max(1, Math.min(query.limit ?? 20, 100));
  const offset = Math.max(0, Math.floor(query.offset ?? 0));
  const combinedQueries = [
    ...(query.query?.trim() ? [query.query.trim()] : []),
    ...(query.queries ?? []).map((q) => q.trim()).filter(Boolean),
  ];
  const rawQuery = combinedQueries.join(" | ");

  const lines: string[] = [];
  const errored = statuses.filter((s) => s.status === "error");
  if (errored.length > 0) {
    lines.push(
      `Upstream warnings: ${errored.map((e) => `${e.name} (${e.error ?? "error"})`).join("; ")}`,
    );
  }

  if (detail === "summary" && !rawQuery && !query.server && !query.regex && offset === 0) {
    lines.push(`Servers (${statuses.length}):`);
    for (const s of statuses) {
      const serverTools = allTools
        .filter((t) => t.server === s.name)
        .map((t) => t.jsName)
        .slice(0, 12);
      if (serverTools.length > 0) {
        const more = s.toolCount > serverTools.length ? `, +${s.toolCount - serverTools.length} more` : "";
        lines.push(`- ${s.jsName} [${s.status}, ${s.toolCount} tools]: ${serverTools.join(", ")}${more}`);
      } else {
        lines.push(`- ${s.jsName} [${s.status}, ${s.toolCount} tools]`);
      }
    }
    return lines.join("\n");
  }

  if (scored.length === 0) {
    const targetSrv = query.server?.trim().toLowerCase();
    const matchedServerStatus = targetSrv
      ? statuses.find(
          (s) => s.name.toLowerCase() === targetSrv || s.jsName.toLowerCase() === targetSrv,
        )
      : undefined;

    if (targetSrv && !matchedServerStatus) {
      lines.push(`Unknown server "${query.server}". Available servers (${statuses.length}):`);
    } else {
      const label = rawQuery || query.regex || (query.server ? `server=${query.server}` : "");
      const nearMisses = rawQuery ? findNearMissTools(allTools, rawQuery, 5) : [];
      if (nearMisses.length > 0) {
        lines.push(`No exact matches for "${label}". Closest tools:`);
        for (const t of nearMisses) {
          const desc = t.description ? ` — ${t.description.replace(/\s+/g, " ").slice(0, 140)}` : "";
          lines.push(`- mcp.${t.jsServer}.${t.jsName}${formatAnnotationTag(t)}${desc}`);
        }
        lines.push(`Showing server overview across ${allTools.length} tools:`);
      } else {
        lines.push(
          `No direct matches for "${label}" across ${allTools.length} tools. Showing server overview (try broader terms or detail="summary"):`,
        );
      }
    }
    for (const s of statuses) {
      const sample = allTools
        .filter((t) => t.server === s.name)
        .slice(0, 10)
        .map((t) => t.jsName);
      if (sample.length > 0) {
        const more = s.toolCount > sample.length ? `, +${s.toolCount - sample.length} more` : "";
        lines.push(`- ${s.jsName} (${s.toolCount} tools): ${sample.join(", ")}${more}`);
      } else {
        lines.push(`- ${s.jsName} (${s.status}, ${s.toolCount} tools)`);
      }
    }
    return lines.join("\n");
  }

  const limited = scored.slice(offset, offset + limit).map((item) => item.tool);
  const rangeNote = offset > 0 ? ` (offset ${offset})` : "";

  lines.push(
    `Matched ${limited.length} of ${scored.length} tools${rangeNote} (total catalog: ${allTools.length}):`,
  );

  for (const t of limited) {
    const annTag = formatAnnotationTag(t);
    const normalizedDesc = t.description ? t.description.replace(/\s+/g, " ") : "";
    const shortDesc = normalizedDesc ? ` — ${normalizedDesc.slice(0, 140)}` : "";
    if (detail === "summary") {
      lines.push(`- mcp.${t.jsServer}.${t.jsName}${annTag}${shortDesc}`);
    } else if (detail === "signatures") {
      lines.push(`${formatToolSignature(t)}${annTag}${shortDesc ? ` // ${shortDesc.slice(3)}` : ""}`);
    } else {
      lines.push(`${formatToolSignature(t)}${annTag}${normalizedDesc ? ` // ${normalizedDesc}` : ""}`);
      lines.push(`  schema: ${JSON.stringify(t.inputSchema)}`);
    }
  }

  const remaining = scored.length - (offset + limited.length);
  if (remaining > 0) {
    lines.push(
      `... ${remaining} more tools omitted. Narrow your query, increase limit, or pass offset=${offset + limited.length}.`,
    );
  }

  return lines.join("\n");
}

export function searchToolCatalog(
  tools: UpstreamToolInfo[],
  statuses: ServerConnectionStatus[],
  query: SearchQuery = {},
): string {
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
      return `Invalid regex pattern "${query.regex}": ${msg}`;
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

  let scored =
    allQueries.length > 1
      ? rankToolsMultiQuery(filtered, allQueries)
      : rankToolsBm25(filtered, allQueries[0] ?? "");

  // Apply soft multi-server diversity decay when searching across multiple servers
  if (!query.server && allQueries.length > 0) {
    scored = applyServerDiversityDecay(scored);
  }

  return formatSearchMatches(scored, tools, statuses, query);
}
