import type { ToolPolicy } from "./types.js";

export interface PolicyToolTarget {
  server: string;
  jsServer?: string;
  name: string;
  jsName?: string;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
  };
}

export interface PolicyEvaluation {
  allowed: boolean;
  reason?: string;
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

export function matchToolGlob(pattern: string, tool: PolicyToolTarget): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) return false;
  const re = globToRegExp(trimmed);

  const candidates = new Set<string>([
    `${tool.server}.${tool.name}`,
    `${tool.server}/${tool.name}`,
  ]);
  if (tool.jsServer) {
    candidates.add(`${tool.jsServer}.${tool.name}`);
  }
  if (tool.jsName) {
    candidates.add(`${tool.server}.${tool.jsName}`);
  }
  if (tool.jsServer && tool.jsName) {
    candidates.add(`${tool.jsServer}.${tool.jsName}`);
  }

  // Patterns without a server qualifier match tool names across any server.
  if (!trimmed.includes(".") && !trimmed.includes("/")) {
    candidates.add(tool.name);
    if (tool.jsName) candidates.add(tool.jsName);
  }

  for (const candidate of candidates) {
    if (re.test(candidate)) return true;
  }
  return false;
}

export function normalizeToolPolicy(policy?: ToolPolicy): ToolPolicy | undefined {
  if (!policy) return undefined;
  const readOnly = Boolean(policy.readOnly);
  const deny = (policy.deny ?? []).map((p) => p.trim()).filter(Boolean);
  const [allow, ...additionalAllowlists] = [policy.allow ?? [], ...(policy.additionalAllowlists ?? [])]
    .map((list) => list.map((pattern) => pattern.trim()).filter(Boolean))
    .filter((list) => list.length > 0);
  if (!readOnly && deny.length === 0 && !allow) {
    return undefined;
  }
  return {
    ...(readOnly ? { readOnly: true } : {}),
    ...(deny.length > 0 ? { deny } : {}),
    ...(allow ? { allow } : {}),
    ...(additionalAllowlists.length > 0 ? { additionalAllowlists } : {}),
  };
}

export function mergeToolPolicies(base?: ToolPolicy, override?: ToolPolicy): ToolPolicy | undefined {
  const b = normalizeToolPolicy(base);
  const o = normalizeToolPolicy(override);
  if (!b && !o) return undefined;
  const readOnly = Boolean(b?.readOnly || o?.readOnly);
  const deny = Array.from(new Set([...(b?.deny ?? []), ...(o?.deny ?? [])]));
  const additionalAllowlists = [
    b?.allow ?? [],
    ...(b?.additionalAllowlists ?? []),
    o?.allow ?? [],
    ...(o?.additionalAllowlists ?? []),
  ];
  return normalizeToolPolicy({ readOnly, deny, additionalAllowlists });
}

export function evaluateToolPolicy(
  policy: ToolPolicy | undefined,
  tool: PolicyToolTarget,
): PolicyEvaluation {
  const normalized = normalizeToolPolicy(policy);
  if (!normalized) return { allowed: true };

  if (normalized.readOnly) {
    if (tool.annotations?.destructiveHint === true) {
      return {
        allowed: false,
        reason: "blocked by readOnly policy (tool is annotated destructiveHint=true)",
      };
    }
    if (tool.annotations?.readOnlyHint !== true) {
      return {
        allowed: false,
        reason: "blocked by readOnly policy (tool lacks readOnlyHint=true)",
      };
    }
  }

  if (normalized.deny) {
    for (const pattern of normalized.deny) {
      if (matchToolGlob(pattern, tool)) {
        return {
          allowed: false,
          reason: `matched deny rule "${pattern}"`,
        };
      }
    }
  }

  const allowlists = normalized.allow
    ? [normalized.allow, ...(normalized.additionalAllowlists ?? [])]
    : [];
  if (!allowlists.every((list) => list.some((pattern) => matchToolGlob(pattern, tool)))) {
    return {
      allowed: false,
      reason: "did not match every applicable allowlist",
    };
  }

  return { allowed: true };
}
