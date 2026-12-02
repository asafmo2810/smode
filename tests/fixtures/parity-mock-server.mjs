#!/usr/bin/env node
/**
 * Configurable stdio MCP server fixture for comparing direct MCP behavior
 * against smode-wrapped behavior across edge cases and protocol capabilities.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const args = process.argv.slice(2);
const modeIdx = args.indexOf("--mode");
const mode = modeIdx !== -1 ? args[modeIdx + 1] : "parity";

if (mode === "hang") {
  // Intentionally keep stdin open and never answer JSON-RPC initialize
  process.stdin.resume();
  setInterval(() => {}, 60_000);
} else {
  runServer(mode).catch((err) => {
    process.stderr.write(`parity-mock-server error: ${err instanceof Error ? err.stack : String(err)}\n`);
    process.exit(1);
  });
}

async function runServer(serverMode) {
  let dynamicToolEnabled = false;

  const capabilities =
    serverMode === "parity"
      ? { tools: { listChanged: true }, resources: {}, prompts: {} }
      : { tools: { listChanged: true } };

  const server = new Server(
    { name: `parity-mock-${serverMode}`, version: "0.1.0" },
    { capabilities },
  );

  const parityTools = [
    {
      name: "return_image",
      description: "Returns a single PNG image content block.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "return_audio",
      description: "Returns a single WAV audio content block.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "return_resource",
      description: "Returns an embedded resource content block.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "return_multi_content",
      description: "Returns multiple mixed content blocks (text + text + image).",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "return_structured_and_text",
      description: "Returns both structuredContent and a human-readable text content block.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "return_text_json_like",
      description: "Returns raw text that happens to be valid JSON (e.g. reading a config file).",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "return_annotated_text",
      description: "Returns a text content block with MCP annotations.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "return_is_error",
      description: "Returns a tool-level error with isError: true and structured JSON details.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "return_large_payload",
      description: "Returns a JSON payload larger than 64KB.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "foo-bar",
      description: "Hyphenated tool name.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "foo.bar",
      description: "Dotted tool name that collides with foo-bar after sanitization.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "foo_bar_2",
      description: "Raw tool literally named foo_bar_2 (collides with allocated suffix).",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "123-start",
      description: "Tool name starting with digits.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "delete",
      description: "Tool named after a JavaScript reserved word.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "default",
      description: "Another tool named after a JavaScript reserved word.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "__proto__",
      description: "Tool literally named __proto__.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "get",
      description: "Retrieve a key-value entry by key.",
      inputSchema: {
        type: "object",
        properties: { key: { type: "string", description: "Key to look up" } },
        required: ["key"],
      },
    },
    {
      name: "echo_args",
      description: "Echoes back received arguments verbatim.",
      inputSchema: {
        type: "object",
        properties: {
          value: { type: "string", description: "Value to echo" },
        },
        required: ["value"],
      },
    },
    {
      name: "complex_schema",
      description:
        "Performs a complex query with nested filters, nullable fields, $ref definitions, allOf intersections, and const versions. Always validate dates before calling. CRITICAL_CAVEAT_AT_END: must pass tz=UTC.",
      inputSchema: {
        type: "object",
        $defs: {
          Address: {
            type: "object",
            properties: { city: { type: "string" } },
            required: ["city"],
          },
        },
        properties: {
          nullableField: {
            type: ["string", "null"],
            description: "ISO date YYYY-MM-DD or null",
            default: null,
          },
          refField: { $ref: "#/$defs/Address" },
          allOfField: {
            allOf: [
              { type: "object", properties: { a: { type: "string" } }, required: ["a"] },
              { type: "object", properties: { b: { type: "number" } }, required: ["b"] },
            ],
          },
          constField: { const: "v2" },
          mapField: { type: "object", additionalProperties: { type: "number" } },
          deepNested: {
            type: "object",
            properties: {
              l2: {
                type: "object",
                properties: {
                  l3: {
                    type: "object",
                    properties: {
                      l4: {
                        type: "object",
                        properties: {
                          leaf: { type: "string" },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        required: ["nullableField"],
      },
    },
    {
      name: "capture_viewport",
      description: "Take a visual snapshot of the current browser page.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "schedule_event",
      description: "Book a time slot on the team calendar.",
      inputSchema: { type: "object", properties: {} },
    },
  ];

  const largeCatalogTools = Array.from({ length: 120 }, (_, i) => ({
    name: `catalog_tool_${String(i + 1).padStart(3, "0")}`,
    description: `Synthetic catalog tool #${i + 1}`,
    inputSchema: { type: "object", properties: {} },
  }));

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    if (serverMode === "large-catalog") {
      return { tools: largeCatalogTools };
    }
    if (serverMode === "dynamic") {
      const base = [
        {
          name: "enable_extra_tool",
          description: "Dynamically registers newly_added_tool and emits tools/list_changed.",
          inputSchema: { type: "object", properties: {} },
        },
      ];
      if (dynamicToolEnabled) {
        base.push({
          name: "newly_added_tool",
          description: "Dynamically registered tool.",
          inputSchema: { type: "object", properties: {} },
        });
      }
      return { tools: base };
    }
    if (serverMode === "crash-on-call") {
      return {
        tools: [
          {
            name: "ping",
            description: "Returns pong.",
            inputSchema: { type: "object", properties: {} },
          },
          {
            name: "crash_now",
            description: "Terminates the upstream server process immediately.",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      };
    }
    if (serverMode === "simple-tag") {
      const tagIdx = args.indexOf("--tag");
      const tag = tagIdx !== -1 ? args[tagIdx + 1] : "default";
      return {
        tools: [
          {
            name: "whoami",
            description: `Returns tag ${tag}.`,
            inputSchema: { type: "object", properties: {} },
          },
        ],
      };
    }
    return { tools: parityTools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: toolArgs = {} } = req.params;

    if (serverMode === "simple-tag") {
      const tagIdx = args.indexOf("--tag");
      const tag = tagIdx !== -1 ? args[tagIdx + 1] : "default";
      return { content: [{ type: "text", text: JSON.stringify({ tag }) }] };
    }

    if (serverMode === "crash-on-call") {
      if (name === "crash_now") {
        setTimeout(() => process.exit(1), 5);
        return { content: [{ type: "text", text: "crashing" }] };
      }
      return { content: [{ type: "text", text: JSON.stringify({ pong: true, pid: process.pid }) }] };
    }

    if (serverMode === "dynamic") {
      if (name === "enable_extra_tool") {
        dynamicToolEnabled = true;
        await server.sendToolListChanged();
        return { content: [{ type: "text", text: JSON.stringify({ enabled: true }) }] };
      }
      if (name === "newly_added_tool" && dynamicToolEnabled) {
        return { content: [{ type: "text", text: JSON.stringify({ dynamic: "ok" }) }] };
      }
      return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
    }

    if (serverMode === "large-catalog") {
      return { content: [{ type: "text", text: JSON.stringify({ called: name }) }] };
    }

    switch (name) {
      case "return_image":
        return {
          content: [
            {
              type: "image",
              data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
              mimeType: "image/png",
            },
          ],
        };
      case "return_audio":
        return {
          content: [
            {
              type: "audio",
              data: "UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=",
              mimeType: "audio/wav",
            },
          ],
        };
      case "return_resource":
        return {
          content: [
            {
              type: "resource",
              resource: {
                uri: "file:///doc.txt",
                mimeType: "text/plain",
                text: "hello resource",
              },
            },
          ],
        };
      case "return_multi_content":
        return {
          content: [
            { type: "text", text: "part 1" },
            { type: "text", text: "part 2" },
            { type: "image", data: "AAAA", mimeType: "image/png" },
          ],
        };
      case "return_structured_and_text":
        return {
          content: [{ type: "text", text: "Human summary: 3 items" }],
          structuredContent: { items: [1, 2, 3], count: 3 },
        };
      case "return_text_json_like":
        return {
          content: [{ type: "text", text: '{"raw": true}' }],
        };
      case "return_annotated_text":
        return {
          content: [
            {
              type: "text",
              text: "secret note",
              annotations: { audience: ["assistant"], priority: 0.9 },
            },
          ],
        };
      case "return_is_error":
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({ code: "RATE_LIMIT", retryAfterSec: 30 }),
            },
          ],
        };
      case "return_large_payload":
        return {
          content: [{ type: "text", text: JSON.stringify({ blob: "A".repeat(80_000) }) }],
        };
      case "foo-bar":
      case "foo.bar":
      case "foo_bar_2":
      case "123-start":
      case "delete":
      case "default":
      case "__proto__":
        return { content: [{ type: "text", text: JSON.stringify({ rawTool: name }) }] };
      case "get":
        return { content: [{ type: "text", text: JSON.stringify({ key: toolArgs.key, value: "found" }) }] };
      case "echo_args":
        return { content: [{ type: "text", text: JSON.stringify({ received: toolArgs }) }] };
      case "complex_schema":
      case "capture_viewport":
      case "schedule_event":
        return { content: [{ type: "text", text: JSON.stringify({ called: name, args: toolArgs }) }] };
      default:
        return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
    }
  });

  if (serverMode === "parity") {
    server.setRequestHandler(ListResourcesRequestSchema, async () => ({
      resources: [
        {
          uri: "docs://readme",
          name: "README",
          description: "Project documentation resource",
          mimeType: "text/plain",
        },
      ],
    }));

    server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
      if (req.params.uri === "docs://readme") {
        return {
          contents: [
            {
              uri: "docs://readme",
              mimeType: "text/plain",
              text: "Hello from MCP resource",
            },
          ],
        };
      }
      throw new Error(`Resource not found: ${req.params.uri}`);
    });

    server.setRequestHandler(ListPromptsRequestSchema, async () => ({
      prompts: [
        {
          name: "summarize_code",
          description: "Summarize a code snippet",
          arguments: [{ name: "language", required: true }],
        },
      ],
    }));

    server.setRequestHandler(GetPromptRequestSchema, async (req) => ({
      description: "Summarize code prompt",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Summarize this ${req.params.arguments?.language ?? "unknown"} code.`,
          },
        },
      ],
    }));
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
