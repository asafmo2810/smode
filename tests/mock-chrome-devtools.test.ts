import { describe, expect, it } from "vitest";
import {
  CHROME_DEVTOOLS_FIXTURES,
  createChromeDevtoolsMockHandlers,
} from "../src/bench/mocks/chrome-devtools-mock.js";
import { REAL_WORLD_STACK } from "../src/bench/real-world-stack.js";

describe("chrome_devtools stateful mock handlers", () => {
  it("covers 100% of the 26 tools in REAL_WORLD_STACK.chrome_devtools", () => {
    const handlers = createChromeDevtoolsMockHandlers();
    const expectedToolNames = REAL_WORLD_STACK.chrome_devtools.map((t) => t.name).sort();
    const actualHandlerNames = Object.keys(handlers).sort();

    expect(expectedToolNames).toHaveLength(26);
    expect(actualHandlerNames).toEqual(expectedToolNames);
    expect(CHROME_DEVTOOLS_FIXTURES.pages).toHaveLength(5);
  });

  it("Page 1: lists filtered/paginated network requests and returns stale orders body for reqid 101", () => {
    const handlers = createChromeDevtoolsMockHandlers();

    const fetchOnly = handlers.list_network_requests({
      pageId: 1,
      resourceTypes: ["fetch"],
    }) as {
      pageId: number;
      total: number;
      requests: Array<{ reqid: number; url: string; method: string; resourceType: string; status: number }>;
    };

    expect(fetchOnly.pageId).toBe(1);
    expect(fetchOnly.total).toBe(1);
    expect(fetchOnly.requests[0]).toMatchObject({
      reqid: 101,
      url: "https://staging.acme.io/api/orders",
      method: "GET",
      resourceType: "fetch",
      status: 200,
    });

    const paged = handlers.list_network_requests({
      pageId: 1,
      pageIdx: 1,
      pageSize: 2,
    }) as { total: number; requests: Array<{ reqid: number }> };
    expect(paged.total).toBe(4);
    expect(paged.requests).toHaveLength(2);
    expect(paged.requests.map((r) => r.reqid)).toEqual([102, 103]);

    const req101 = handlers.get_network_request({ pageId: 1, reqid: 101 }) as {
      reqid: number;
      url: string;
      status: number;
      responseBody: Array<{ id: string; total_cents: number; status: string }>;
    };
    expect(req101.reqid).toBe(101);
    expect(req101.status).toBe(200);
    expect(req101.responseBody).toEqual([
      { id: "ord_901", total_cents: 11500, status: "paid" },
      { id: "ord_902", total_cents: 4550, status: "paid" },
      { id: "ord_903", total_cents: 7900, status: "pending" },
    ]);
  });

  it("Page 2: safely evaluates storage/cookie scripts without exposing HttpOnly auth_session", () => {
    const handlers = createChromeDevtoolsMockHandlers();

    const storageResult = handlers.evaluate_script({
      pageId: 2,
      function:
        "() => ({ localStorage: Object.fromEntries(Object.entries(localStorage)), sessionStorage: Object.fromEntries(Object.entries(sessionStorage)), cookie: document.cookie })",
    }) as {
      localStorage: Record<string, string>;
      sessionStorage: Record<string, string>;
      cookie: string;
    };

    expect(storageResult.localStorage).toEqual({
      cart_items: '[{"sku":"pro-plan","qty":1}]',
      theme: "light",
    });
    expect(storageResult.sessionStorage).toEqual({
      checkout_step: "payment",
    });
    expect(storageResult.cookie).toBe("ab_variant=B; locale=en-US");
    expect(storageResult.cookie).not.toContain("auth_session");

    const genericResult = handlers.evaluate_script({
      pageId: 2,
      function: "() => document.title",
    }) as { evaluated: boolean; pageId: number; title: string; url: string };
    expect(genericResult).toEqual({
      evaluated: true,
      pageId: 2,
      title: "Checkout — Acme Staging",
      url: "https://staging.acme.io/checkout",
    });
  });

  it("Page 3: returns __APP_BUILD_SHA__ and filters/retrieves console error msgid 301", () => {
    const handlers = createChromeDevtoolsMockHandlers();

    const buildSha = handlers.evaluate_script({
      pageId: 3,
      function: "() => window.__APP_BUILD_SHA__",
    });
    expect(buildSha).toBe("a1b2c3d4e5f67890abcdef1234567890abcdef12");

    const errorsOnly = handlers.list_console_messages({
      pageId: 3,
      types: ["error"],
    }) as {
      total: number;
      messages: Array<{ msgid: number; type: string; text: string }>;
    };
    expect(errorsOnly.total).toBe(1);
    expect(errorsOnly.messages[0]).toMatchObject({
      msgid: 301,
      type: "error",
      text: "TypeError: Cannot read properties of undefined (reading 'metrics') at DashboardChart.tsx:42",
    });

    const msg301 = handlers.get_console_message({ pageId: 3, msgid: 301 }) as {
      msgid: number;
      type: string;
      text: string;
      source: string;
      lineNumber: number;
      stackTrace: string[];
    };
    expect(msg301.msgid).toBe(301);
    expect(msg301.source).toBe("DashboardChart.tsx");
    expect(msg301.lineNumber).toBe(42);
    expect(msg301.stackTrace.length).toBeGreaterThan(0);
  });

  it("Page 4: records emulation settings and tracks navigation history and uncached reloads", () => {
    const handlers = createChromeDevtoolsMockHandlers();

    const emulated = handlers.emulate({
      pageId: 4,
      geolocation: { latitude: 37.7749, longitude: -122.4194 },
      networkConditions: "Slow 3G",
      cpuThrottlingRate: 4,
    }) as {
      applied: boolean;
      pageId: number;
      emulation: {
        geolocation: { latitude: number; longitude: number };
        networkConditions: string;
        cpuThrottlingRate: number;
      };
    };

    expect(emulated).toEqual({
      applied: true,
      pageId: 4,
      emulation: {
        geolocation: { latitude: 37.7749, longitude: -122.4194 },
        networkConditions: "Slow 3G",
        cpuThrottlingRate: 4,
      },
    });

    const reload1 = handlers.navigate_page({
      pageId: 4,
      type: "reload",
      ignoreCache: true,
    });
    expect(reload1).toEqual({
      pageId: 4,
      url: "https://locator.acme.io",
      type: "reload",
      ignoreCache: true,
      reloadCount: 1,
    });

    const navUrl = handlers.navigate_page({
      pageId: 4,
      type: "url",
      url: "https://locator.acme.io/stores/sf",
    });
    expect(navUrl).toEqual({
      pageId: 4,
      url: "https://locator.acme.io/stores/sf",
      type: "url",
      ignoreCache: false,
      reloadCount: 1,
    });

    const navBack = handlers.navigate_page({ pageId: 4, type: "back" });
    expect(navBack).toMatchObject({ url: "https://locator.acme.io", type: "back" });

    const navForward = handlers.navigate_page({ pageId: 4, type: "forward" });
    expect(navForward).toMatchObject({ url: "https://locator.acme.io/stores/sf", type: "forward" });
  });

  it("Page 5: returns verbose accessibility snapshot exposing btn_submit WCAG regression", () => {
    const handlers = createChromeDevtoolsMockHandlers();

    const concise = handlers.take_snapshot({ pageId: 5, verbose: false }) as {
      verbose: boolean;
      nodes: Array<{ uid: string; role: string; name: string; ariaStates?: Record<string, unknown> }>;
    };
    expect(concise.verbose).toBe(false);
    expect(concise.nodes.find((n) => n.uid === "btn_submit")?.ariaStates).toBeUndefined();

    const verbose = handlers.take_snapshot({ pageId: 5, verbose: true }) as {
      verbose: boolean;
      nodes: Array<{
        uid: string;
        role: string;
        name: string;
        ariaStates: {
          disabled: boolean;
          expanded: boolean;
          invalid: boolean;
          focusable: boolean;
          tabIndex: number;
        };
      }>;
    };
    expect(verbose.verbose).toBe(true);
    const submitBtn = verbose.nodes.find((n) => n.uid === "btn_submit");
    expect(submitBtn).toBeDefined();
    expect(submitBtn?.role).toBe("button");
    expect(submitBtn?.ariaStates).toEqual({
      disabled: false,
      expanded: false,
      invalid: false,
      focusable: false,
      tabIndex: -1,
    });
  });

  it("supports stateful page management, form input, interactions, performance traces, and screenshots", () => {
    const handlers = createChromeDevtoolsMockHandlers();

    // Page lifecycle
    const initialList = handlers.list_pages({}) as { selectedPageId: number; pages: Array<{ pageId: number }> };
    expect(initialList.pages.map((p) => p.pageId)).toEqual([1, 2, 3, 4, 5]);
    expect(initialList.selectedPageId).toBe(1);

    const created = handlers.new_page({ url: "https://staging.acme.io/help", background: false }) as {
      pageId: number;
      selected: boolean;
    };
    expect(created.pageId).toBe(6);
    expect(created.selected).toBe(true);

    const selected = handlers.select_page({ pageId: 2 }) as { selected: boolean; pageId: number };
    expect(selected.selected).toBe(true);
    expect(selected.pageId).toBe(2);

    const closed = handlers.close_page({ pageId: 6 }) as { closed: boolean; remainingPageIds: number[] };
    expect(closed.closed).toBe(true);
    expect(closed.remainingPageIds).toEqual([1, 2, 3, 4, 5]);

    // Form input & interactions on Page 2
    handlers.fill({ pageId: 2, uid: "input_email", value: "alice@acme.io" });
    handlers.fill_form({
      pageId: 2,
      elements: [{ uid: "input_promo", value: "SAVE20" }],
    });
    handlers.click({ pageId: 2, uid: "input_promo" });
    const typed = handlers.type_text({ pageId: 2, text: "-VIP" }) as { value: string };
    expect(typed.value).toBe("SAVE20-VIP");

    const snapshotAfterFill = handlers.take_snapshot({ pageId: 2 }) as {
      nodes: Array<{ uid: string; value?: string }>;
    };
    expect(snapshotAfterFill.nodes.find((n) => n.uid === "input_email")?.value).toBe("alice@acme.io");
    expect(snapshotAfterFill.nodes.find((n) => n.uid === "input_promo")?.value).toBe("SAVE20-VIP");

    expect(handlers.hover({ pageId: 2, uid: "btn_continue_checkout" })).toMatchObject({ hovered: true });
    expect(handlers.drag({ pageId: 2, from_uid: "item_pro_plan", to_uid: "dropzone_saved" })).toMatchObject({
      dragged: true,
    });
    expect(handlers.press_key({ pageId: 2, key: "Enter" })).toMatchObject({ pressed: true, key: "Enter" });
    expect(handlers.handle_dialog({ pageId: 2, action: "accept" })).toMatchObject({
      handled: true,
      action: "accept",
      hadDialog: true,
    });

    // Wait, resize, screenshot
    expect(handlers.wait_for({ pageId: 2, text: ["SAVE20-VIP"] })).toMatchObject({
      matched: true,
      matchedText: "SAVE20-VIP",
    });
    expect(handlers.resize_page({ pageId: 2, width: 390, height: 844 })).toEqual({
      resized: true,
      pageId: 2,
      viewport: { width: 390, height: 844 },
    });
    expect(handlers.take_screenshot({ pageId: 2, format: "webp", fullPage: true })).toMatchObject({
      captured: true,
      width: 390,
      height: 1688,
      format: "webp",
      mimeType: "image/webp",
    });

    // Performance tracing
    const started = handlers.performance_start_trace({ pageId: 3, reload: true, autoStop: false }) as {
      tracing: boolean;
      insightSetId: string;
    };
    expect(started.tracing).toBe(true);
    const stopped = handlers.performance_stop_trace({ pageId: 3 }) as {
      stopped: boolean;
      insightSetId: string;
      availableInsights: string[];
    };
    expect(stopped.stopped).toBe(true);
    expect(stopped.insightSetId).toBe(started.insightSetId);
    expect(stopped.availableInsights).toContain("LCPBreakdown");

    const insight = handlers.performance_analyze_insight({
      pageId: 3,
      insightSetId: stopped.insightSetId,
      insightName: "LCPBreakdown",
    }) as { insightName: string; metrics: { lcpMs: number } };
    expect(insight.insightName).toBe("LCPBreakdown");
    expect(insight.metrics.lcpMs).toBeGreaterThan(0);

    // State isolation check
    const freshHandlers = createChromeDevtoolsMockHandlers();
    const freshList = freshHandlers.list_pages({}) as { pages: Array<{ pageId: number }> };
    expect(freshList.pages).toHaveLength(5);
  });
});
