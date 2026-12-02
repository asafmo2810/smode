export interface ParsedQueryClauses {
  positiveQuery: string;
  positiveClauses: string[];
  negativeClauses: string[];
}

const STRONG_EXCLUSION_RE =
  /(?:^|[\s,;—–-])(?:excluding|except(?:\s+for)?|without|rather\s+than|instead\s+of|not\s+including)\b/i;

const BOUNDED_NEGATION_RE =
  /(?:,\s*|;\s*|—\s*|–\s*|--\s*|\s+-\s+|\bbut\s+)(?:not|no|never|don't|do\s+not)\b/i;

const LEADING_NEG_PREFIX_RE =
  /^(?:[,;\s—–-]+)?(?:excluding|except(?:\s+for)?|without|rather\s+than|instead\s+of|not\s+including|but\s+not|not|no|never|don't|do\s+not)\b[\s,:;-]*/i;

const POSITIVE_SPLIT_RE =
  /\s*(?:,\s*(?:and\s+)?|\band\b|\bthen\b|\bwhile\b|\bversus\b|\bvs\.?\b|\bagainst\b|;|—|–|--|\s-\s)\s*/i;

function findEarliestExclusionMatch(segment: string): { index: number; length: number } | null {
  const m1 = STRONG_EXCLUSION_RE.exec(segment);
  const m2 = BOUNDED_NEGATION_RE.exec(segment);
  if (m1 && m2) {
    return m1.index <= m2.index
      ? { index: m1.index, length: m1[0].length }
      : { index: m2.index, length: m2[0].length };
  }
  if (m1) return { index: m1.index, length: m1[0].length };
  if (m2) return { index: m2.index, length: m2[0].length };
  return null;
}

/**
 * Separates positive intent scopes from exclusion/negation scopes before
 * splitting positive sub-intents on commas or conjunctions, preventing
 * multi-item negations ("excluding A and B") from leaking B as positive.
 */
export function extractQueryClauses(query: string): ParsedQueryClauses {
  const cleaned = query.trim();
  if (!cleaned) {
    return { positiveQuery: "", positiveClauses: [], negativeClauses: [] };
  }

  const segments = cleaned
    .split(/\s*;\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  const positiveSegments: string[] = [];
  const negativeClauses: string[] = [];

  for (const segment of segments) {
    const hit = findEarliestExclusionMatch(segment);
    if (!hit) {
      positiveSegments.push(segment);
      continue;
    }

    const before = segment.slice(0, hit.index).replace(/[,;\s—–-]+$/, "").trim();
    const afterRaw = segment.slice(hit.index + hit.length).trim();
    const after = afterRaw.replace(LEADING_NEG_PREFIX_RE, "").trim();

    if (before.length > 0) {
      positiveSegments.push(before);
    }
    if (after.length > 2) {
      negativeClauses.push(after);
    }
  }

  const positiveQuery = positiveSegments.join("; ").trim() || cleaned;

  const rawParts = positiveQuery
    .split(POSITIVE_SPLIT_RE)
    .map((p) => p.trim())
    .filter((p) => p.length > 2);

  const positiveClauses: string[] = [];
  for (const part of rawParts) {
    const words = part.split(/\s+/).filter(Boolean);
    if (words.length <= 2 && positiveClauses.length > 0) {
      positiveClauses[positiveClauses.length - 1] =
        `${positiveClauses[positiveClauses.length - 1]}, ${part}`;
    } else {
      positiveClauses.push(part);
    }
  }

  return {
    positiveQuery,
    positiveClauses: positiveClauses.length > 0 ? positiveClauses.slice(0, 4) : [positiveQuery],
    negativeClauses,
  };
}

/**
 * Extracts positive semantic clauses from compound / multi-tool / negation queries
 * so each sub-intent can activate its own domain cluster without negation bleed.
 */
export function extractPositiveClauses(query: string): string[] {
  return extractQueryClauses(query).positiveClauses;
}
