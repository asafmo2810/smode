export interface ParamValidationIssue {
  field: string;
  reason: "missing_required" | "invalid_type" | "invalid_enum" | "unknown_param";
  expected?: string;
  actual?: string;
}

export interface ToolCallValidationResult {
  toolName: string;
  toolExists: boolean;
  isDistractor: boolean;
  validParams: boolean;
  issues: ParamValidationIssue[];
}

function actualType(val: unknown): string {
  if (val === null) return "null";
  if (Array.isArray(val)) return "array";
  return typeof val;
}

function matchesJsonType(val: unknown, expectedType: string): boolean {
  if (expectedType === "string") return typeof val === "string";
  if (expectedType === "number") return typeof val === "number" && Number.isFinite(val);
  if (expectedType === "integer") return typeof val === "number" && Number.isInteger(val);
  if (expectedType === "boolean") return typeof val === "boolean";
  if (expectedType === "array") return Array.isArray(val);
  if (expectedType === "object") {
    return typeof val === "object" && val !== null && !Array.isArray(val);
  }
  if (expectedType === "null") return val === null;
  return true;
}

export function validateToolCall(
  toolName: string,
  args: Record<string, unknown>,
  toolMap: Map<string, { inputSchema: Record<string, unknown> }>,
  coreToolNames: Set<string>,
): ToolCallValidationResult {
  const toolDef = toolMap.get(toolName);
  if (!toolDef) {
    return {
      toolName,
      toolExists: false,
      isDistractor: false,
      validParams: false,
      issues: [
        {
          field: "$tool",
          reason: "unknown_param",
          expected: "known tool name",
          actual: toolName,
        },
      ],
    };
  }

  const isDistractor = !coreToolNames.has(toolName);
  const schema = toolDef.inputSchema ?? {};
  const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const required = Array.isArray(schema.required)
    ? schema.required.filter((r): r is string => typeof r === "string")
    : [];

  const issues: ParamValidationIssue[] = [];
  const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? args : {};

  // 1. Check required fields
  for (const reqKey of required) {
    if (!(reqKey in safeArgs) || safeArgs[reqKey] === undefined) {
      issues.push({
        field: reqKey,
        reason: "missing_required",
        expected: typeof properties[reqKey]?.type === "string" ? properties[reqKey].type : "defined",
        actual: "undefined",
      });
    }
  }

  // 2. Check provided fields against properties, types, and enums
  for (const [key, val] of Object.entries(safeArgs)) {
    if (val === undefined) continue;
    const propSchema = properties[key];
    if (!propSchema) {
      if (schema.additionalProperties === false || Object.keys(properties).length > 0) {
        issues.push({
          field: key,
          reason: "unknown_param",
          expected: Object.keys(properties).join(" | ") || "none",
          actual: key,
        });
      }
      continue;
    }

    const expectedType = Array.isArray(propSchema.type)
      ? propSchema.type[0]
      : propSchema.type;

    if (typeof expectedType === "string" && !matchesJsonType(val, expectedType)) {
      issues.push({
        field: key,
        reason: "invalid_type",
        expected: expectedType,
        actual: actualType(val),
      });
      continue;
    }

    if (Array.isArray(propSchema.enum) && propSchema.enum.length > 0) {
      if (!propSchema.enum.includes(val)) {
        issues.push({
          field: key,
          reason: "invalid_enum",
          expected: propSchema.enum.map((v) => JSON.stringify(v)).join(" | "),
          actual: JSON.stringify(val),
        });
      }
    }
  }

  return {
    toolName,
    toolExists: true,
    isDistractor,
    validParams: issues.length === 0,
    issues,
  };
}
