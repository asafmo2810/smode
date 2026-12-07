import { describe, expect, it } from "vitest";
import { REAL_WORLD_STACK } from "../src/bench/real-world-stack.js";
import {
  createContext7MockHandlers,
  createRepomixMockHandlers,
  REPOMIX_CONTEXT7_FIXTURES,
} from "../src/bench/mocks/repomix-context7-mock.js";

describe("repomix & context7 stateful mock handlers", () => {
  it("covers 100% of REAL_WORLD_STACK.repomix (6 tools) and REAL_WORLD_STACK.context7 (2 tools)", () => {
    const repomixHandlers = createRepomixMockHandlers();
    const context7Handlers = createContext7MockHandlers();

    const expectedRepomixTools = REAL_WORLD_STACK.repomix.map((t) => t.name).sort();
    const actualRepomixTools = Object.keys(repomixHandlers).sort();
    expect(expectedRepomixTools).toHaveLength(6);
    expect(actualRepomixTools).toEqual(expectedRepomixTools);

    const expectedContext7Tools = REAL_WORLD_STACK.context7.map((t) => t.name).sort();
    const actualContext7Tools = Object.keys(context7Handlers).sort();
    expect(expectedContext7Tools).toEqual(["query-docs", "resolve-library-id"]);
    expect(actualContext7Tools).toEqual(expectedContext7Tools);

    expect(Object.keys(REPOMIX_CONTEXT7_FIXTURES.workspaces)).toEqual([
      "/workspace/billing-service",
      "/workspace/web-checkout",
    ]);
  });

  it("packs /workspace/billing-service and greps STRIPE_WEBHOOK_SECRET with context lines", () => {
    const repomix = createRepomixMockHandlers();

    const packed = repomix.pack_codebase({
      directory: "/workspace/billing-service",
    }) as {
      outputId: string;
      totalFiles: number;
      totalLines: number;
      totalTokens: number;
    };

    expect(packed.outputId).toBe("rmx_1");
    expect(packed.totalFiles).toBe(4);
    expect(packed.totalLines).toBeGreaterThan(40);
    expect(packed.totalTokens).toBeGreaterThan(100);

    const grep = repomix.grep_repomix_output({
      outputId: packed.outputId,
      pattern: "STRIPE_WEBHOOK_SECRET",
      contextLines: 1,
    }) as {
      outputId: string;
      matchCount: number;
      matches: Array<{ lineNumber: number; line: string; context: string[] }>;
    };

    expect(grep.outputId).toBe("rmx_1");
    expect(grep.matchCount).toBeGreaterThanOrEqual(4);
    expect(grep.matches.some((m) => m.line.includes("process.env.STRIPE_WEBHOOK_SECRET"))).toBe(true);
    expect(grep.matches.every((m) => m.context.length >= 2)).toBe(true);

    const constructEventGrep = repomix.grep_repomix_output({
      outputId: packed.outputId,
      pattern: "stripe\\.webhooks\\.constructEvent",
      beforeLines: 2,
      afterLines: 1,
    }) as {
      matchCount: number;
      matches: Array<{ lineNumber: number; line: string; context: string[] }>;
    };
    expect(constructEventGrep.matchCount).toBe(1);
    expect(constructEventGrep.matches[0].context).toHaveLength(4);

    const caseInsensitive = repomix.grep_repomix_output({
      outputId: packed.outputId,
      pattern: "verifywebhooksignature",
      ignoreCase: true,
    }) as { matchCount: number };
    expect(caseInsensitive.matchCount).toBeGreaterThanOrEqual(2);
  });

  it("packs /workspace/web-checkout and finds deprecated .superRefine usages with pattern filters", () => {
    const repomix = createRepomixMockHandlers();

    const packed = repomix.pack_codebase({
      directory: "/workspace/web-checkout",
      includePatterns: "src/schemas/**/*.ts",
    }) as {
      outputId: string;
      totalFiles: number;
      totalLines: number;
      totalTokens: number;
    };

    expect(packed.outputId).toBe("rmx_1");
    expect(packed.totalFiles).toBe(2);

    const grep = repomix.grep_repomix_output({
      outputId: packed.outputId,
      pattern: "\\.superRefine\\(",
    }) as {
      outputId: string;
      matchCount: number;
      matches: Array<{ lineNumber: number; line: string; context: string[] }>;
    };

    expect(grep.matchCount).toBe(2);
    expect(grep.matches.every((m) => m.line.includes(".superRefine((val, ctx) =>"))).toBe(true);

    const compressed = repomix.pack_codebase({
      directory: "/workspace/web-checkout",
      ignorePatterns: "package.json",
      compress: true,
    }) as { outputId: string; totalFiles: number; totalTokens: number };
    expect(compressed.outputId).toBe("rmx_2");
    expect(compressed.totalFiles).toBe(3);
    expect(compressed.totalTokens).toBeGreaterThan(0);
  });

  it("supports pack_remote_repository and read_repomix_output line ranges", () => {
    const repomix = createRepomixMockHandlers();

    const remotePacked = repomix.pack_remote_repository({
      remote: "https://github.com/acme/billing-service",
    }) as { outputId: string; totalFiles: number; totalLines: number };

    expect(remotePacked.outputId).toBe("rmx_1");
    expect(remotePacked.totalFiles).toBe(4);

    const range = repomix.read_repomix_output({
      outputId: remotePacked.outputId,
      startLine: 1,
      endLine: 5,
    }) as {
      outputId: string;
      startLine: number;
      endLine: number;
      totalLines: number;
      content: string;
    };

    expect(range.startLine).toBe(1);
    expect(range.endLine).toBe(5);
    expect(range.totalLines).toBe(remotePacked.totalLines);
    expect(range.content).toContain("# Repomix Packed Report");
    expect(range.content.split("\n")).toHaveLength(5);

    expect(() =>
      repomix.read_repomix_output({ outputId: "rmx_999" }),
    ).toThrow(/not found/i);
    expect(() =>
      repomix.grep_repomix_output({ outputId: "rmx_999", pattern: "foo" }),
    ).toThrow(/not found/i);
    expect(() =>
      repomix.pack_remote_repository({ remote: "acme/unknown-repo" }),
    ).toThrow(/not found/i);
  });

  it("reads virtual files with token counts and lists virtual directories", () => {
    const repomix = createRepomixMockHandlers();

    const file = repomix.file_system_read_file({
      path: "/workspace/billing-service/src/webhooks/verify.ts",
    }) as { path: string; content: string; lineCount: number; tokenCount: number };

    expect(file.path).toBe("/workspace/billing-service/src/webhooks/verify.ts");
    expect(file.content).toContain("export function verifyWebhookSignature(");
    expect(file.lineCount).toBeGreaterThan(10);
    expect(file.tokenCount).toBeGreaterThan(50);

    const rootDir = repomix.file_system_read_directory({
      path: "/workspace/billing-service/src",
    }) as {
      path: string;
      entries: Array<{ name: string; path: string; type: "file" | "directory" }>;
    };

    expect(rootDir.path).toBe("/workspace/billing-service/src");
    expect(rootDir.entries).toEqual([
      { name: "config", path: "/workspace/billing-service/src/config", type: "directory" },
      { name: "webhooks", path: "/workspace/billing-service/src/webhooks", type: "directory" },
    ]);

    const webhooksDir = repomix.file_system_read_directory({
      path: "/workspace/billing-service/src/webhooks",
    }) as {
      entries: Array<{ name: string; type: "file" | "directory" }>;
    };
    expect(webhooksDir.entries.map((e) => e.name)).toEqual(["stripe.ts", "verify.ts"]);

    expect(() =>
      repomix.file_system_read_file({ path: "/workspace/billing-service/missing.ts" }),
    ).toThrow(/not found/i);
    expect(() =>
      repomix.file_system_read_directory({ path: "/workspace/does-not-exist" }),
    ).toThrow(/not found/i);
  });

  it("isolates packed report state between handler instances", () => {
    const repomixA = createRepomixMockHandlers();
    const repomixB = createRepomixMockHandlers();

    const packedA = repomixA.pack_codebase({ directory: "/workspace/billing-service" }) as {
      outputId: string;
    };
    expect(packedA.outputId).toBe("rmx_1");
    expect(() => repomixB.read_repomix_output({ outputId: "rmx_1" })).toThrow(/not found/i);
  });

  it("resolves library IDs case-insensitively and returns Zod v4 .check() migration docs", () => {
    const context7 = createContext7MockHandlers();

    const resolvedZod = context7["resolve-library-id"]({
      libraryName: "Zod",
      query: "How do I migrate deprecated superRefine in Zod v4?",
    }) as {
      libraryId: string;
      name: string;
      versions: string[];
    };

    expect(resolvedZod.libraryId).toBe("/colinhacks/zod");
    expect(resolvedZod.name).toBe("Zod");
    expect(resolvedZod.versions).toEqual(["v3", "v4"]);

    const resolvedNext = context7["resolve-library-id"]({
      libraryName: "next",
      query: "route handler headers",
    }) as { libraryId: string };
    expect(resolvedNext.libraryId).toBe("/vercel/next.js");

    const resolvedSupabase = context7["resolve-library-id"]({
      libraryName: "SUPABASE",
      query: "select rows",
    }) as { libraryId: string };
    expect(resolvedSupabase.libraryId).toBe("/supabase/supabase-js");

    const resolvedReact = context7["resolve-library-id"]({
      libraryName: "react",
      query: "useActionState",
    }) as { libraryId: string };
    expect(resolvedReact.libraryId).toBe("/facebook/react");

    const docs = context7["query-docs"]({
      libraryId: resolvedZod.libraryId,
      query: "migrate superRefine to Zod v4 check ctx.issues.push",
    }) as {
      libraryId: string;
      sections: Array<{ title: string; content: string; codeExamples: string[] }>;
      content: string;
    };

    expect(docs.libraryId).toBe("/colinhacks/zod");
    expect(docs.sections.length).toBeGreaterThanOrEqual(1);
    expect(docs.sections[0].content).toContain(".superRefine");
    expect(docs.sections[0].content).toContain(".check((ctx) => { ctx.issues.push(...); })");
    expect(docs.content).toContain("ctx.issues.push({");

    expect(() =>
      context7["query-docs"]({
        libraryId: "/unknown/library",
        query: "anything",
      }),
    ).toThrow(/unknown libraryid/i);
  });
});
