export type MockToolHandler = (args: Record<string, unknown>) => unknown;

export interface VirtualWorkspaceFixtures {
  readonly [workspaceRoot: string]: Readonly<Record<string, string>>;
}

export interface Context7LibraryEntry {
  readonly libraryId: string;
  readonly name: string;
  readonly versions: readonly string[];
  readonly aliases: readonly string[];
  readonly description: string;
}

export interface Context7DocSection {
  readonly title: string;
  readonly topic: string;
  readonly keywords: readonly string[];
  readonly content: string;
  readonly codeExamples: readonly string[];
}

export const REPOMIX_CONTEXT7_FIXTURES = {
  workspaces: {
    "/workspace/billing-service": {
      "package.json": JSON.stringify(
        {
          name: "@acme/billing-service",
          version: "1.4.2",
          type: "module",
          dependencies: {
            stripe: "^17.3.0",
          },
        },
        null,
        2,
      ),
      "src/config/env.ts": [
        "export interface BillingEnv {",
        "  STRIPE_API_KEY: string;",
        "  STRIPE_WEBHOOK_SECRET: string;",
        "  PORT: number;",
        "}",
        "",
        "export function loadBillingEnv(env: NodeJS.ProcessEnv = process.env): BillingEnv {",
        "  const apiKey = env.STRIPE_API_KEY;",
        "  const webhookSecret = env.STRIPE_WEBHOOK_SECRET;",
        "  if (!apiKey) {",
        '    throw new Error("Missing required env var: STRIPE_API_KEY");',
        "  }",
        "  if (!webhookSecret) {",
        '    throw new Error("Missing required env var: STRIPE_WEBHOOK_SECRET");',
        "  }",
        "  return {",
        "    STRIPE_API_KEY: apiKey,",
        "    STRIPE_WEBHOOK_SECRET: webhookSecret,",
        "    PORT: Number(env.PORT ?? 4100),",
        "  };",
        "}",
      ].join("\n"),
      "src/webhooks/verify.ts": [
        'import { createHmac, timingSafeEqual } from "node:crypto";',
        "",
        "export interface SignatureCheckResult {",
        "  valid: boolean;",
        "  timestamp: number;",
        "}",
        "",
        "export function verifyWebhookSignature(",
        "  payload: string,",
        "  signatureHeader: string,",
        "  secret: string,",
        "): SignatureCheckResult {",
        '  const parts = Object.fromEntries(signatureHeader.split(",").map((kv) => kv.split("=")));',
        "  const timestamp = Number(parts.t ?? 0);",
        '  const expected = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");',
        "  const provided = parts.v1 ?? \"\";",
        "  const a = Buffer.from(expected, \"utf8\");",
        "  const b = Buffer.from(provided, \"utf8\");",
        "  const valid = a.length === b.length && timingSafeEqual(a, b);",
        "  return { valid, timestamp };",
        "}",
      ].join("\n"),
      "src/webhooks/stripe.ts": [
        'import Stripe from "stripe";',
        'import { verifyWebhookSignature } from "./verify.js";',
        "",
        'const stripe = new Stripe(process.env.STRIPE_API_KEY ?? "");',
        "",
        "export async function handleStripeWebhook(rawBody: string, signature: string) {",
        "  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;",
        "  if (!webhookSecret) {",
        '    throw new Error("STRIPE_WEBHOOK_SECRET is not configured");',
        "  }",
        "",
        "  const precheck = verifyWebhookSignature(rawBody, signature, webhookSecret);",
        "  if (!precheck.valid) {",
        '    throw new Error("Invalid Stripe webhook signature");',
        "  }",
        "",
        "  const event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);",
        "  switch (event.type) {",
        '    case "invoice.payment_succeeded":',
        '      return { handled: true, type: event.type, id: event.id };',
        '    case "customer.subscription.deleted":',
        '      return { handled: true, type: event.type, id: event.id };',
        "    default:",
        "      return { handled: false, type: event.type, id: event.id };",
        "  }",
        "}",
      ].join("\n"),
    },
    "/workspace/web-checkout": {
      "package.json": JSON.stringify(
        {
          name: "@acme/web-checkout",
          version: "2.1.0",
          type: "module",
          dependencies: {
            zod: "^3.23.8",
          },
        },
        null,
        2,
      ),
      "src/schemas/cart.ts": [
        'import { z } from "zod";',
        "",
        "export const cartItemSchema = z.object({",
        "  sku: z.string().min(1),",
        "  quantity: z.number().int().positive(),",
        "  unitPriceCents: z.number().int().nonnegative(),",
        "});",
        "",
        "export const cartSchema = z",
        "  .object({",
        "    items: z.array(cartItemSchema).min(1),",
        "    couponCode: z.string().optional(),",
        "    discountCents: z.number().int().nonnegative().default(0),",
        "  })",
        "  .superRefine((val, ctx) => {",
        "    const subtotal = val.items.reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0);",
        "    if (val.discountCents > subtotal) {",
        "      ctx.addIssue({",
        "        code: z.ZodIssueCode.custom,",
        '        path: ["discountCents"],',
        '        message: "Discount cannot exceed cart subtotal",',
        "      });",
        "    }",
        "  });",
      ].join("\n"),
      "src/schemas/shipping.ts": [
        'import { z } from "zod";',
        "",
        "export const shippingSchema = z",
        "  .object({",
        '    country: z.enum(["US", "CA", "GB"]),',
        "    postalCode: z.string().min(3),",
        "    expedited: z.boolean().default(false),",
        "  })",
        "  .superRefine((val, ctx) => {",
        '    if (val.country === "US" && !/^\\d{5}(-\\d{4})?$/.test(val.postalCode)) {',
        "      ctx.addIssue({",
        "        code: z.ZodIssueCode.custom,",
        '        path: ["postalCode"],',
        '        message: "US shipments require a 5-digit ZIP code",',
        "      });",
        "    }",
        "  });",
      ].join("\n"),
      "src/checkout/validate.ts": [
        'import { cartSchema } from "../schemas/cart.js";',
        'import { shippingSchema } from "../schemas/shipping.js";',
        "",
        "export function validateCheckoutPayload(cart: unknown, shipping: unknown) {",
        "  return {",
        "    cart: cartSchema.parse(cart),",
        "    shipping: shippingSchema.parse(shipping),",
        "  };",
        "}",
      ].join("\n"),
    },
  } satisfies VirtualWorkspaceFixtures,

  remoteRepositories: {
    "acme/billing-service": "/workspace/billing-service",
    "https://github.com/acme/billing-service": "/workspace/billing-service",
    "acme/web-checkout": "/workspace/web-checkout",
    "https://github.com/acme/web-checkout": "/workspace/web-checkout",
  } as Readonly<Record<string, string>>,

  libraries: [
    {
      libraryId: "/colinhacks/zod",
      name: "Zod",
      versions: ["v3", "v4"],
      aliases: ["zod", "colinhacks/zod", "/colinhacks/zod"],
      description: "TypeScript-first schema validation with static type inference.",
    },
    {
      libraryId: "/vercel/next.js",
      name: "Next.js",
      versions: ["v14", "v15"],
      aliases: ["next", "nextjs", "next.js", "vercel/next.js", "/vercel/next.js"],
      description: "The React Framework for full-stack web applications.",
    },
    {
      libraryId: "/supabase/supabase-js",
      name: "Supabase",
      versions: ["v2"],
      aliases: ["supabase", "supabase-js", "@supabase/supabase-js", "supabase/supabase-js", "/supabase/supabase-js"],
      description: "Isomorphic JavaScript client for Supabase Postgres, Auth, and Edge Functions.",
    },
    {
      libraryId: "/facebook/react",
      name: "React",
      versions: ["v18", "v19"],
      aliases: ["react", "facebook/react", "/facebook/react"],
      description: "Library for building interactive user interfaces.",
    },
  ] satisfies readonly Context7LibraryEntry[],

  docs: {
    "/colinhacks/zod": [
      {
        title: "Zod v4 Migration: Replacing .superRefine() with .check()",
        topic: "v4-migration-superrefine-check",
        keywords: ["superrefine", "check", "v4", "migration", "deprecated", "issues", "ctx", "addissue", "refine"],
        content: [
          "In Zod v4, `.superRefine((val, ctx) => ...)` is deprecated and superseded by `.check((ctx) => { ctx.issues.push(...); })`.",
          "Instead of calling `ctx.addIssue({ code: z.ZodIssueCode.custom, ... })`, push issue objects directly onto `ctx.issues` and read the parsed value from `ctx.value`.",
          "Using `.check()` enables composable low-level refinements with consistent issue reporting across Zod v4 and Zod Mini.",
        ].join("\n"),
        codeExamples: [
          [
            "// Before (Zod v3 - deprecated .superRefine)",
            "const cartSchema = z.object({",
            "  subtotal: z.number(),",
            "  discountCents: z.number(),",
            "}).superRefine((val, ctx) => {",
            "  if (val.discountCents > val.subtotal) {",
            "    ctx.addIssue({",
            "      code: z.ZodIssueCode.custom,",
            '      path: ["discountCents"],',
            '      message: "Discount cannot exceed cart subtotal",',
            "    });",
            "  }",
            "});",
          ].join("\n"),
          [
            "// After (Zod v4 - .check with ctx.issues.push)",
            "const cartSchema = z.object({",
            "  subtotal: z.number(),",
            "  discountCents: z.number(),",
            "}).check((ctx) => {",
            "  if (ctx.value.discountCents > ctx.value.subtotal) {",
            "    ctx.issues.push({",
            '      code: "custom",',
            "      input: ctx.value,",
            '      path: ["discountCents"],',
            '      message: "Discount cannot exceed cart subtotal",',
            "    });",
            "  }",
            "});",
          ].join("\n"),
        ],
      },
      {
        title: "Zod v4 Error Formatting and z.treeifyError",
        topic: "v4-error-formatting",
        keywords: ["error", "format", "flatten", "treeifyerror", "v4", "issues"],
        content:
          "Zod v4 introduces `z.treeifyError(error)` and `z.prettifyError(error)` as replacements for `.format()` and `.flatten()`.",
        codeExamples: [
          [
            'import { z } from "zod";',
            "const result = schema.safeParse(input);",
            "if (!result.success) {",
            "  const tree = z.treeifyError(result.error);",
            "  console.error(tree);",
            "}",
          ].join("\n"),
        ],
      },
    ],
    "/vercel/next.js": [
      {
        title: "App Router Route Handlers and Async Request APIs",
        topic: "app-router-route-handlers",
        keywords: ["route", "handler", "headers", "cookies", "params", "async", "v15", "webhook"],
        content:
          "In Next.js 15, dynamic request APIs (`cookies()`, `headers()`, `params`, `searchParams`) are asynchronous and must be awaited.",
        codeExamples: [
          [
            'import { headers } from "next/headers";',
            "export async function POST(request: Request) {",
            "  const headerStore = await headers();",
            '  const signature = headerStore.get("stripe-signature");',
            "  const rawBody = await request.text();",
            "  return Response.json({ received: Boolean(signature && rawBody) });",
            "}",
          ].join("\n"),
        ],
      },
    ],
    "/supabase/supabase-js": [
      {
        title: "Creating a Typed Supabase Client and Querying Tables",
        topic: "client-queries",
        keywords: ["createclient", "from", "select", "rls", "auth", "database", "query"],
        content:
          "Initialize the Supabase client with `createClient<Database>(url, publishableKey)` and chain `.from(table).select()` for typed queries.",
        codeExamples: [
          [
            'import { createClient } from "@supabase/supabase-js";',
            "const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!);",
            'const { data, error } = await supabase.from("invoices").select("id, status, amount_cents");',
          ].join("\n"),
        ],
      },
    ],
    "/facebook/react": [
      {
        title: "React 19 Actions and useActionState",
        topic: "react-19-actions",
        keywords: ["actions", "useactionstate", "form", "v19", "transition", "hooks"],
        content:
          "React 19 introduces `useActionState` to manage pending state and results from async form actions without manual state boilerplate.",
        codeExamples: [
          [
            'import { useActionState } from "react";',
            "const [state, submitAction, isPending] = useActionState(saveCheckout, initialState);",
          ].join("\n"),
        ],
      },
    ],
  } satisfies Readonly<Record<string, readonly Context7DocSection[]>>,
} as const;

interface PackedReport {
  outputId: string;
  source: string;
  content: string;
  lines: string[];
  totalFiles: number;
  totalLines: number;
  totalTokens: number;
}

function normalizePath(inputPath: string): string {
  const trimmed = inputPath.trim().replace(/\\/g, "/");
  if (!trimmed || trimmed === "/") {
    return "/";
  }
  const collapsed = trimmed.replace(/\/+/g, "/").replace(/\/$/, "");
  return collapsed.startsWith("/") ? collapsed : `/${collapsed}`;
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Missing or invalid required parameter "${key}"`);
  }
  return value;
}

function optionalInteger(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`Parameter "${key}" must be an integer`);
  }
  return value;
}

function estimateTokens(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  return Math.max(1, Math.ceil(text.length / 4));
}

function globToRegExp(glob: string): RegExp {
  const normalized = glob.trim().replace(/^\.\//, "");
  let pattern = "^";
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        i += 1;
        if (normalized[i + 1] === "/") {
          i += 1;
          pattern += "(?:.*/)?";
        } else {
          pattern += ".*";
        }
      } else {
        pattern += "[^/]*";
      }
    } else if (ch === "?") {
      pattern += "[^/]";
    } else if ("\\.^$+{}()|[]".includes(ch)) {
      pattern += `\\${ch}`;
    } else {
      pattern += ch;
    }
  }
  pattern += "$";
  return new RegExp(pattern);
}

function parseGlobList(patterns: unknown): RegExp[] {
  if (typeof patterns !== "string" || patterns.trim().length === 0) {
    return [];
  }
  return patterns
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map(globToRegExp);
}

function compressFileContent(content: string): string {
  const kept = content.split("\n").filter((line) => {
    const trimmed = line.trim();
    return (
      trimmed.startsWith("import ") ||
      trimmed.startsWith("export ") ||
      trimmed.startsWith("interface ") ||
      trimmed.startsWith("type ") ||
      trimmed.startsWith("const ") ||
      trimmed.startsWith("function ")
    );
  });
  return kept.length > 0 ? kept.join("\n") : content.split("\n").slice(0, 5).join("\n");
}

function buildVirtualFileIndex(): Map<string, string> {
  const index = new Map<string, string>();
  for (const [workspaceRoot, files] of Object.entries(REPOMIX_CONTEXT7_FIXTURES.workspaces)) {
    const normalizedRoot = normalizePath(workspaceRoot);
    for (const [relPath, content] of Object.entries(files)) {
      index.set(`${normalizedRoot}/${relPath}`, content);
    }
  }
  return index;
}

function resolveDirectoryFiles(
  fileIndex: Map<string, string>,
  directory: string,
): Array<{ relativePath: string; content: string }> {
  const normalizedDir = normalizePath(directory);
  const prefix = normalizedDir === "/" ? "/" : `${normalizedDir}/`;
  const matched: Array<{ relativePath: string; content: string }> = [];

  for (const [absPath, content] of fileIndex.entries()) {
    if (absPath.startsWith(prefix)) {
      matched.push({
        relativePath: absPath.slice(prefix.length),
        content,
      });
    }
  }

  matched.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return matched;
}

function resolveRemoteDirectory(remote: string): string {
  const cleaned = remote.trim().replace(/\.git$/, "").replace(/\/$/, "");
  const direct = REPOMIX_CONTEXT7_FIXTURES.remoteRepositories[cleaned];
  if (direct) {
    return direct;
  }
  const lower = cleaned.toLowerCase();
  if (lower.endsWith("billing-service")) {
    return "/workspace/billing-service";
  }
  if (lower.endsWith("web-checkout")) {
    return "/workspace/web-checkout";
  }
  throw new Error(`Remote repository not found: ${remote}`);
}

export function createRepomixMockHandlers(): Record<string, MockToolHandler> {
  const fileIndex = buildVirtualFileIndex();
  const packedReports = new Map<string, PackedReport>();
  let nextOutputSeq = 1;

  function packFiles(
    source: string,
    files: Array<{ relativePath: string; content: string }>,
    args: Record<string, unknown>,
  ): { outputId: string; totalFiles: number; totalLines: number; totalTokens: number } {
    const includeRegexes = parseGlobList(args.includePatterns);
    const ignoreRegexes = parseGlobList(args.ignorePatterns);
    const compress = args.compress === true;

    const filtered = files.filter(({ relativePath }) => {
      if (includeRegexes.length > 0 && !includeRegexes.some((rx) => rx.test(relativePath))) {
        return false;
      }
      if (ignoreRegexes.some((rx) => rx.test(relativePath))) {
        return false;
      }
      return true;
    });

    const sections: string[] = [
      "# Repomix Packed Report",
      `Source: ${source}`,
      `Total Files: ${filtered.length}`,
      "",
    ];

    for (const file of filtered) {
      const body = compress ? compressFileContent(file.content) : file.content;
      sections.push("================================================================");
      sections.push(`File: ${file.relativePath}`);
      sections.push("================================================================");
      sections.push(body);
      sections.push("");
    }

    const content = sections.join("\n");
    const lines = content.split("\n");
    const outputId = `rmx_${nextOutputSeq}`;
    nextOutputSeq += 1;

    const report: PackedReport = {
      outputId,
      source,
      content,
      lines,
      totalFiles: filtered.length,
      totalLines: lines.length,
      totalTokens: estimateTokens(content),
    };
    packedReports.set(outputId, report);

    return {
      outputId: report.outputId,
      totalFiles: report.totalFiles,
      totalLines: report.totalLines,
      totalTokens: report.totalTokens,
    };
  }

  return {
    pack_codebase: (args) => {
      const directory = requireString(args, "directory");
      const normalizedDir = normalizePath(directory);
      const files = resolveDirectoryFiles(fileIndex, normalizedDir);
      if (files.length === 0) {
        throw new Error(`Directory not found or empty: ${directory}`);
      }
      return packFiles(normalizedDir, files, args);
    },

    pack_remote_repository: (args) => {
      const remote = requireString(args, "remote");
      const workspaceDir = resolveRemoteDirectory(remote);
      const files = resolveDirectoryFiles(fileIndex, workspaceDir);
      return packFiles(remote, files, args);
    },

    read_repomix_output: (args) => {
      const outputId = requireString(args, "outputId");
      const report = packedReports.get(outputId);
      if (!report) {
        throw new Error(`Repomix output not found: ${outputId}`);
      }
      const requestedStart = optionalInteger(args, "startLine") ?? 1;
      const requestedEnd = optionalInteger(args, "endLine") ?? report.totalLines;
      const startLine = Math.max(1, Math.min(requestedStart, report.totalLines));
      const endLine = Math.max(startLine, Math.min(requestedEnd, report.totalLines));
      const slice = report.lines.slice(startLine - 1, endLine);

      return {
        outputId,
        startLine,
        endLine,
        totalLines: report.totalLines,
        content: slice.join("\n"),
      };
    },

    grep_repomix_output: (args) => {
      const outputId = requireString(args, "outputId");
      const pattern = requireString(args, "pattern");
      const report = packedReports.get(outputId);
      if (!report) {
        throw new Error(`Repomix output not found: ${outputId}`);
      }

      const ignoreCase = args.ignoreCase === true;
      const contextLines = Math.max(0, optionalInteger(args, "contextLines") ?? 0);
      const beforeLines = Math.max(0, optionalInteger(args, "beforeLines") ?? contextLines);
      const afterLines = Math.max(0, optionalInteger(args, "afterLines") ?? contextLines);

      const regex = new RegExp(pattern, ignoreCase ? "i" : "");
      const matches: Array<{ lineNumber: number; line: string; context: string[] }> = [];

      for (let i = 0; i < report.lines.length; i += 1) {
        const line = report.lines[i];
        if (regex.test(line)) {
          const from = Math.max(0, i - beforeLines);
          const to = Math.min(report.lines.length - 1, i + afterLines);
          matches.push({
            lineNumber: i + 1,
            line,
            context: report.lines.slice(from, to + 1),
          });
        }
      }

      return {
        outputId,
        matchCount: matches.length,
        matches,
      };
    },

    file_system_read_file: (args) => {
      const requestedPath = requireString(args, "path");
      const normalizedPath = normalizePath(requestedPath);
      const content = fileIndex.get(normalizedPath);
      if (content === undefined) {
        throw new Error(`File not found: ${requestedPath}`);
      }
      return {
        path: normalizedPath,
        content,
        lineCount: content.split("\n").length,
        tokenCount: estimateTokens(content),
      };
    },

    file_system_read_directory: (args) => {
      const requestedPath = requireString(args, "path");
      const normalizedPath = normalizePath(requestedPath);
      const prefix = normalizedPath === "/" ? "/" : `${normalizedPath}/`;
      const entryMap = new Map<string, { name: string; path: string; type: "file" | "directory" }>();

      for (const absPath of fileIndex.keys()) {
        if (!absPath.startsWith(prefix)) {
          continue;
        }
        const remainder = absPath.slice(prefix.length);
        const slashIdx = remainder.indexOf("/");
        if (slashIdx === -1) {
          entryMap.set(remainder, {
            name: remainder,
            path: `${prefix}${remainder}`,
            type: "file",
          });
        } else {
          const dirName = remainder.slice(0, slashIdx);
          if (!entryMap.has(dirName)) {
            entryMap.set(dirName, {
              name: dirName,
              path: `${prefix}${dirName}`,
              type: "directory",
            });
          }
        }
      }

      if (entryMap.size === 0) {
        throw new Error(`Directory not found: ${requestedPath}`);
      }

      const entries = [...entryMap.values()].sort((a, b) => a.name.localeCompare(b.name));
      return {
        path: normalizedPath,
        entries,
      };
    },
  };
}

function tokenizeQuery(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2);
}

export function createContext7MockHandlers(): Record<string, MockToolHandler> {
  return {
    "resolve-library-id": (args) => {
      const libraryName = requireString(args, "libraryName");
      const query = requireString(args, "query");
      const needle = libraryName.trim().toLowerCase();

      const matches = REPOMIX_CONTEXT7_FIXTURES.libraries.filter(
        (lib) =>
          lib.aliases.some((alias) => alias.toLowerCase() === needle) ||
          lib.name.toLowerCase() === needle ||
          lib.name.toLowerCase().includes(needle) ||
          lib.libraryId.toLowerCase().includes(needle),
      );

      if (matches.length === 0) {
        return {
          query,
          libraryId: null,
          name: null,
          versions: [],
          matches: [],
        };
      }

      const primary = matches[0];
      return {
        query,
        libraryId: primary.libraryId,
        name: primary.name,
        versions: [...primary.versions],
        description: primary.description,
        matches: matches.map((lib) => ({
          libraryId: lib.libraryId,
          name: lib.name,
          versions: [...lib.versions],
          description: lib.description,
        })),
      };
    },

    "query-docs": (args) => {
      const libraryId = requireString(args, "libraryId");
      const query = requireString(args, "query");
      const normalizedId = libraryId.trim();

      const docsRecord: Record<string, readonly Context7DocSection[]> = REPOMIX_CONTEXT7_FIXTURES.docs;
      const sections = docsRecord[normalizedId];
      if (!sections) {
        throw new Error(`Unknown libraryId: ${libraryId}`);
      }

      const libraryMeta = REPOMIX_CONTEXT7_FIXTURES.libraries.find((lib) => lib.libraryId === normalizedId);
      const queryTokens = tokenizeQuery(query);

      const scored = sections.map((section, idx) => {
        const haystack = `${section.title} ${section.topic} ${section.content} ${section.keywords.join(" ")}`.toLowerCase();
        const score = queryTokens.reduce((acc, token) => acc + (haystack.includes(token) ? 1 : 0), 0);
        return { section, score, idx };
      });

      const hasMatch = scored.some((item) => item.score > 0);
      const ordered = (hasMatch ? scored.filter((item) => item.score > 0) : scored)
        .sort((a, b) => b.score - a.score || a.idx - b.idx)
        .map((item) => ({
          title: item.section.title,
          topic: item.section.topic,
          content: item.section.content,
          codeExamples: [...item.section.codeExamples],
        }));

      const content = ordered
        .map((sec) => [`## ${sec.title}`, sec.content, ...sec.codeExamples].join("\n\n"))
        .join("\n\n---\n\n");

      return {
        libraryId: normalizedId,
        libraryName: libraryMeta?.name ?? normalizedId,
        query,
        sections: ordered,
        content,
      };
    },
  };
}
