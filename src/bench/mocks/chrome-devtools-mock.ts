export type MockToolHandler = (args: Record<string, unknown>) => unknown;

export type ResourceType = "document" | "stylesheet" | "image" | "script" | "xhr" | "fetch";
export type ConsoleLevel = "log" | "info" | "warn" | "error";
export type NetworkCondition = "Offline" | "Slow 3G" | "Fast 4G";
export type NavigationType = "url" | "back" | "forward" | "reload";
export type ScreenshotFormat = "png" | "jpeg" | "webp";

export interface AriaStates {
  disabled: boolean;
  expanded: boolean;
  invalid: boolean;
  focusable: boolean;
  tabIndex: number;
}

export interface AccessibilityNode {
  uid: string;
  role: string;
  name: string;
  value?: string;
  ariaStates: AriaStates;
}

export interface NetworkRequestEntry {
  reqid: number;
  url: string;
  method: string;
  resourceType: ResourceType;
  status: number;
  statusText: string;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  responseBody: unknown;
  durationMs: number;
}

export interface ConsoleMessageEntry {
  msgid: number;
  type: ConsoleLevel;
  text: string;
  source: string;
  lineNumber: number;
  columnNumber: number;
  timestamp: string;
  stackTrace?: string[];
}

export interface EmulationState {
  networkConditions: NetworkCondition | null;
  cpuThrottlingRate: number | null;
  geolocation: { latitude: number; longitude: number } | null;
}

export interface PerformanceInsightDetail {
  insightName: string;
  summary: string;
  score: number;
  findings: string[];
  metrics: Record<string, number>;
}

export interface PerformanceTraceRecord {
  insightSetId: string;
  filePath: string | null;
  metrics: {
    lcpMs: number;
    cls: number;
    inpMs: number;
    fcpMs: number;
    ttfbMs: number;
  };
  insights: Record<string, PerformanceInsightDetail>;
}

export interface DialogState {
  open: boolean;
  type: "alert" | "confirm" | "prompt";
  message: string;
  lastAction?: "accept" | "dismiss";
  lastPromptText?: string | null;
}

export interface MockPageFixture {
  pageId: number;
  url: string;
  title: string;
  viewport: { width: number; height: number };
  history: string[];
  historyIndex: number;
  reloadCount: number;
  localStorage: Record<string, string>;
  sessionStorage: Record<string, string>;
  cookie: string;
  globals: Record<string, unknown>;
  networkRequests: NetworkRequestEntry[];
  consoleMessages: ConsoleMessageEntry[];
  accessibilityTree: AccessibilityNode[];
  emulation: EmulationState;
  focusedUid: string | null;
  hoveredUid: string | null;
  lastKeyPressed: string | null;
  dragLog: Array<{ from_uid: string; to_uid: string }>;
  clickLog: Array<{ uid: string; dblClick: boolean }>;
  dialog: DialogState;
  activeTrace: {
    insightSetId: string;
    filePath: string | null;
    reload: boolean;
    autoStop: boolean;
  } | null;
  traces: Record<string, PerformanceTraceRecord>;
}

function buildDefaultTrace(pageId: number, insightSetId: string, filePath: string | null): PerformanceTraceRecord {
  const baseLcp = 1420 + pageId * 110;
  const baseTtfb = 180 + pageId * 25;
  return {
    insightSetId,
    filePath,
    metrics: {
      lcpMs: baseLcp,
      cls: Number((0.02 * pageId).toFixed(3)),
      inpMs: 64 + pageId * 12,
      fcpMs: 620 + pageId * 45,
      ttfbMs: baseTtfb,
    },
    insights: {
      LCPBreakdown: {
        insightName: "LCPBreakdown",
        summary: `Largest Contentful Paint completed in ${baseLcp}ms on page ${pageId}.`,
        score: 0.84,
        findings: [
          `TTFB accounted for ${baseTtfb}ms of total LCP.`,
          "Hero image resource load delay was 310ms.",
        ],
        metrics: { lcpMs: baseLcp, ttfbMs: baseTtfb, loadDelayMs: 310 },
      },
      RenderBlocking: {
        insightName: "RenderBlocking",
        summary: "1 stylesheet delayed first paint by 145ms.",
        score: 0.78,
        findings: ["/assets/app.css blocked initial render for 145ms."],
        metrics: { blockingResources: 1, wastedMs: 145 },
      },
      DocumentLatency: {
        insightName: "DocumentLatency",
        summary: `Initial document response took ${baseTtfb}ms with compression enabled.`,
        score: 0.92,
        findings: ["Server response time is within acceptable threshold."],
        metrics: { ttfbMs: baseTtfb, redirects: 0 },
      },
    },
  };
}

export const CHROME_DEVTOOLS_FIXTURES: {
  selectedPageId: number;
  pages: MockPageFixture[];
} = {
  selectedPageId: 1,
  pages: [
    {
      pageId: 1,
      url: "https://staging.acme.io/orders",
      title: "Orders — Acme Staging",
      viewport: { width: 1280, height: 720 },
      history: ["https://staging.acme.io/orders"],
      historyIndex: 0,
      reloadCount: 0,
      localStorage: { orders_filter: "all" },
      sessionStorage: {},
      cookie: "locale=en-US",
      globals: {},
      networkRequests: [
        {
          reqid: 100,
          url: "https://staging.acme.io/orders",
          method: "GET",
          resourceType: "document",
          status: 200,
          statusText: "OK",
          requestHeaders: { accept: "text/html" },
          responseHeaders: { "content-type": "text/html; charset=utf-8" },
          responseBody: "<!doctype html><html><title>Orders — Acme Staging</title></html>",
          durationMs: 42,
        },
        {
          reqid: 101,
          url: "https://staging.acme.io/api/orders",
          method: "GET",
          resourceType: "fetch",
          status: 200,
          statusText: "OK",
          requestHeaders: { accept: "application/json" },
          responseHeaders: {
            "content-type": "application/json",
            "x-cache": "HIT-STALE",
          },
          responseBody: [
            { id: "ord_901", total_cents: 11500, status: "paid" },
            { id: "ord_902", total_cents: 4550, status: "paid" },
            { id: "ord_903", total_cents: 7900, status: "pending" },
          ],
          durationMs: 18,
        },
        {
          reqid: 102,
          url: "https://staging.acme.io/assets/orders.css",
          method: "GET",
          resourceType: "stylesheet",
          status: 200,
          statusText: "OK",
          requestHeaders: { accept: "text/css" },
          responseHeaders: { "content-type": "text/css" },
          responseBody: "body { font-family: Inter, sans-serif; }",
          durationMs: 14,
        },
        {
          reqid: 103,
          url: "https://staging.acme.io/assets/orders.js",
          method: "GET",
          resourceType: "script",
          status: 200,
          statusText: "OK",
          requestHeaders: { accept: "*/*" },
          responseHeaders: { "content-type": "application/javascript" },
          responseBody: "// orders bundle",
          durationMs: 29,
        },
      ],
      consoleMessages: [
        {
          msgid: 101,
          type: "info",
          text: "Loaded 3 cached orders from /api/orders",
          source: "orders.js",
          lineNumber: 18,
          columnNumber: 9,
          timestamp: "2026-12-07T15:00:00.000Z",
        },
      ],
      accessibilityTree: [
        {
          uid: "root_1",
          role: "RootWebArea",
          name: "Orders — Acme Staging",
          ariaStates: { disabled: false, expanded: false, invalid: false, focusable: false, tabIndex: -1 },
        },
        {
          uid: "heading_orders",
          role: "heading",
          name: "Recent Orders",
          ariaStates: { disabled: false, expanded: false, invalid: false, focusable: false, tabIndex: -1 },
        },
        {
          uid: "btn_refresh_orders",
          role: "button",
          name: "Refresh Orders",
          ariaStates: { disabled: false, expanded: false, invalid: false, focusable: true, tabIndex: 0 },
        },
      ],
      emulation: { networkConditions: null, cpuThrottlingRate: null, geolocation: null },
      focusedUid: null,
      hoveredUid: null,
      lastKeyPressed: null,
      dragLog: [],
      clickLog: [],
      dialog: { open: false, type: "alert", message: "" },
      activeTrace: null,
      traces: {
        insight_set_p1_default: buildDefaultTrace(1, "insight_set_p1_default", null),
      },
    },
    {
      pageId: 2,
      url: "https://staging.acme.io/checkout",
      title: "Checkout — Acme Staging",
      viewport: { width: 1280, height: 720 },
      history: ["https://staging.acme.io/checkout"],
      historyIndex: 0,
      reloadCount: 0,
      localStorage: {
        cart_items: '[{"sku":"pro-plan","qty":1}]',
        theme: "light",
      },
      sessionStorage: {
        checkout_step: "payment",
      },
      cookie: "ab_variant=B; locale=en-US",
      globals: {},
      networkRequests: [
        {
          reqid: 201,
          url: "https://staging.acme.io/checkout",
          method: "GET",
          resourceType: "document",
          status: 200,
          statusText: "OK",
          requestHeaders: { accept: "text/html" },
          responseHeaders: {
            "content-type": "text/html; charset=utf-8",
            "set-cookie": "auth_session=redacted; HttpOnly; Secure; SameSite=Lax",
          },
          responseBody: "<!doctype html><html><title>Checkout — Acme Staging</title></html>",
          durationMs: 36,
        },
      ],
      consoleMessages: [],
      accessibilityTree: [
        {
          uid: "root_2",
          role: "RootWebArea",
          name: "Checkout — Acme Staging",
          ariaStates: { disabled: false, expanded: false, invalid: false, focusable: false, tabIndex: -1 },
        },
        {
          uid: "input_email",
          role: "textbox",
          name: "Billing Email",
          value: "",
          ariaStates: { disabled: false, expanded: false, invalid: false, focusable: true, tabIndex: 0 },
        },
        {
          uid: "input_promo",
          role: "textbox",
          name: "Promo Code",
          value: "",
          ariaStates: { disabled: false, expanded: false, invalid: false, focusable: true, tabIndex: 0 },
        },
        {
          uid: "item_pro_plan",
          role: "listitem",
          name: "Pro Plan (1x)",
          ariaStates: { disabled: false, expanded: false, invalid: false, focusable: true, tabIndex: 0 },
        },
        {
          uid: "dropzone_saved",
          role: "region",
          name: "Save for Later",
          ariaStates: { disabled: false, expanded: false, invalid: false, focusable: false, tabIndex: -1 },
        },
        {
          uid: "btn_continue_checkout",
          role: "button",
          name: "Continue to Confirmation",
          ariaStates: { disabled: false, expanded: false, invalid: false, focusable: true, tabIndex: 0 },
        },
      ],
      emulation: { networkConditions: null, cpuThrottlingRate: null, geolocation: null },
      focusedUid: null,
      hoveredUid: null,
      lastKeyPressed: null,
      dragLog: [],
      clickLog: [],
      dialog: { open: true, type: "confirm", message: "Apply stored promo discount?" },
      activeTrace: null,
      traces: {
        insight_set_p2_default: buildDefaultTrace(2, "insight_set_p2_default", null),
      },
    },
    {
      pageId: 3,
      url: "https://dashboard.acme.io",
      title: "Analytics Dashboard — Acme",
      viewport: { width: 1440, height: 900 },
      history: ["https://dashboard.acme.io"],
      historyIndex: 0,
      reloadCount: 0,
      localStorage: { dashboard_range: "7d" },
      sessionStorage: {},
      cookie: "locale=en-US",
      globals: {
        __APP_BUILD_SHA__: "a1b2c3d4e5f67890abcdef1234567890abcdef12",
      },
      networkRequests: [
        {
          reqid: 301,
          url: "https://dashboard.acme.io/api/telemetry",
          method: "GET",
          resourceType: "fetch",
          status: 200,
          statusText: "OK",
          requestHeaders: { accept: "application/json" },
          responseHeaders: { "content-type": "application/json" },
          responseBody: { status: "ok", series: null },
          durationMs: 65,
        },
      ],
      consoleMessages: [
        {
          msgid: 300,
          type: "info",
          text: "Dashboard booted build a1b2c3d4e5f67890abcdef1234567890abcdef12",
          source: "main.tsx",
          lineNumber: 12,
          columnNumber: 5,
          timestamp: "2026-12-07T15:05:00.000Z",
        },
        {
          msgid: 301,
          type: "error",
          text: "TypeError: Cannot read properties of undefined (reading 'metrics') at DashboardChart.tsx:42",
          source: "DashboardChart.tsx",
          lineNumber: 42,
          columnNumber: 19,
          timestamp: "2026-12-07T15:05:01.240Z",
          stackTrace: [
            "at renderMetricsSeries (DashboardChart.tsx:42:19)",
            "at DashboardChart (DashboardChart.tsx:18:11)",
            "at renderWithHooks (react-dom.production.min.js:14985:18)",
          ],
        },
        {
          msgid: 302,
          type: "warn",
          text: "Chart container resized before data hydration completed",
          source: "DashboardChart.tsx",
          lineNumber: 55,
          columnNumber: 7,
          timestamp: "2026-12-07T15:05:01.310Z",
        },
      ],
      accessibilityTree: [
        {
          uid: "root_3",
          role: "RootWebArea",
          name: "Analytics Dashboard — Acme",
          ariaStates: { disabled: false, expanded: false, invalid: false, focusable: false, tabIndex: -1 },
        },
        {
          uid: "chart_region",
          role: "region",
          name: "Revenue Metrics Chart",
          ariaStates: { disabled: false, expanded: false, invalid: true, focusable: false, tabIndex: -1 },
        },
      ],
      emulation: { networkConditions: null, cpuThrottlingRate: null, geolocation: null },
      focusedUid: null,
      hoveredUid: null,
      lastKeyPressed: null,
      dragLog: [],
      clickLog: [],
      dialog: { open: false, type: "alert", message: "" },
      activeTrace: null,
      traces: {
        insight_set_p3_default: buildDefaultTrace(3, "insight_set_p3_default", null),
      },
    },
    {
      pageId: 4,
      url: "https://locator.acme.io",
      title: "Store Locator — Acme",
      viewport: { width: 1280, height: 720 },
      history: ["https://locator.acme.io"],
      historyIndex: 0,
      reloadCount: 0,
      localStorage: {},
      sessionStorage: {},
      cookie: "locale=en-US",
      globals: {},
      networkRequests: [
        {
          reqid: 401,
          url: "https://locator.acme.io/api/stores",
          method: "GET",
          resourceType: "fetch",
          status: 200,
          statusText: "OK",
          requestHeaders: { accept: "application/json" },
          responseHeaders: { "content-type": "application/json" },
          responseBody: [{ id: "store_sf", city: "San Francisco", distanceKm: 1.4 }],
          durationMs: 92,
        },
      ],
      consoleMessages: [],
      accessibilityTree: [
        {
          uid: "root_4",
          role: "RootWebArea",
          name: "Store Locator — Acme",
          ariaStates: { disabled: false, expanded: false, invalid: false, focusable: false, tabIndex: -1 },
        },
        {
          uid: "btn_locate_me",
          role: "button",
          name: "Use My Location",
          ariaStates: { disabled: false, expanded: false, invalid: false, focusable: true, tabIndex: 0 },
        },
      ],
      emulation: { networkConditions: null, cpuThrottlingRate: null, geolocation: null },
      focusedUid: null,
      hoveredUid: null,
      lastKeyPressed: null,
      dragLog: [],
      clickLog: [],
      dialog: { open: false, type: "alert", message: "" },
      activeTrace: null,
      traces: {
        insight_set_p4_default: buildDefaultTrace(4, "insight_set_p4_default", null),
      },
    },
    {
      pageId: 5,
      url: "https://staging.acme.io/checkout/confirm",
      title: "Confirm Order — Acme Staging",
      viewport: { width: 1280, height: 720 },
      history: ["https://staging.acme.io/checkout", "https://staging.acme.io/checkout/confirm"],
      historyIndex: 1,
      reloadCount: 0,
      localStorage: {
        cart_items: '[{"sku":"pro-plan","qty":1}]',
      },
      sessionStorage: {
        checkout_step: "confirm",
      },
      cookie: "ab_variant=B; locale=en-US",
      globals: {},
      networkRequests: [],
      consoleMessages: [],
      accessibilityTree: [
        {
          uid: "root_5",
          role: "RootWebArea",
          name: "Confirm Order — Acme Staging",
          ariaStates: { disabled: false, expanded: false, invalid: false, focusable: false, tabIndex: -1 },
        },
        {
          uid: "heading_confirm",
          role: "heading",
          name: "Review & Confirm Order",
          ariaStates: { disabled: false, expanded: false, invalid: false, focusable: false, tabIndex: -1 },
        },
        {
          uid: "chk_terms",
          role: "checkbox",
          name: "I agree to the Terms of Service",
          ariaStates: { disabled: false, expanded: false, invalid: false, focusable: true, tabIndex: 0 },
        },
        {
          uid: "btn_submit",
          role: "button",
          name: "Submit Order",
          ariaStates: {
            disabled: false,
            expanded: false,
            invalid: false,
            focusable: false,
            tabIndex: -1,
          },
        },
      ],
      emulation: { networkConditions: null, cpuThrottlingRate: null, geolocation: null },
      focusedUid: null,
      hoveredUid: null,
      lastKeyPressed: null,
      dragLog: [],
      clickLog: [],
      dialog: { open: false, type: "alert", message: "" },
      activeTrace: null,
      traces: {
        insight_set_p5_default: buildDefaultTrace(5, "insight_set_p5_default", null),
      },
    },
  ],
};

function cloneFixtures(): { selectedPageId: number; pages: Map<number, MockPageFixture> } {
  const cloned = structuredClone(CHROME_DEVTOOLS_FIXTURES);
  const pages = new Map<number, MockPageFixture>();
  for (const page of cloned.pages) {
    pages.set(page.pageId, page);
  }
  return { selectedPageId: cloned.selectedPageId, pages };
}

function asInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`Invalid or missing integer parameter: ${field}`);
  }
  return value;
}

function asString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new Error(`Invalid or missing string parameter: ${field}`);
  }
  return value;
}

function requirePage(pages: Map<number, MockPageFixture>, args: Record<string, unknown>): MockPageFixture {
  const pageId = asInteger(args.pageId, "pageId");
  const page = pages.get(pageId);
  if (!page) {
    throw new Error(`Page not found: ${pageId}`);
  }
  return page;
}

function requireNode(page: MockPageFixture, uid: string): AccessibilityNode {
  const node = page.accessibilityTree.find((n) => n.uid === uid);
  if (!node) {
    throw new Error(`Element not found on page ${page.pageId}: ${uid}`);
  }
  return node;
}

export function createChromeDevtoolsMockHandlers(): Record<string, MockToolHandler> {
  const state = cloneFixtures();
  let nextPageId = Math.max(...state.pages.keys(), 0) + 1;
  let traceCounter = 1;

  return {
    click: (args) => {
      const page = requirePage(state.pages, args);
      const uid = asString(args.uid, "uid");
      const dblClick = args.dblClick === true;
      const node = requireNode(page, uid);
      page.focusedUid = uid;
      page.clickLog.push({ uid, dblClick });
      return {
        clicked: true,
        pageId: page.pageId,
        uid,
        dblClick,
        element: { uid: node.uid, role: node.role, name: node.name },
      };
    },

    drag: (args) => {
      const page = requirePage(state.pages, args);
      const fromUid = asString(args.from_uid, "from_uid");
      const toUid = asString(args.to_uid, "to_uid");
      requireNode(page, fromUid);
      requireNode(page, toUid);
      page.dragLog.push({ from_uid: fromUid, to_uid: toUid });
      return {
        dragged: true,
        pageId: page.pageId,
        from_uid: fromUid,
        to_uid: toUid,
      };
    },

    fill: (args) => {
      const page = requirePage(state.pages, args);
      const uid = asString(args.uid, "uid");
      const value = asString(args.value, "value");
      const node = requireNode(page, uid);
      node.value = value;
      page.focusedUid = uid;
      return {
        filled: true,
        pageId: page.pageId,
        uid,
        value,
      };
    },

    fill_form: (args) => {
      const page = requirePage(state.pages, args);
      if (!Array.isArray(args.elements)) {
        throw new Error("Invalid or missing array parameter: elements");
      }
      const updated: Array<{ uid: string; value: string }> = [];
      for (const entry of args.elements) {
        if (!entry || typeof entry !== "object") {
          throw new Error("Invalid element entry in fill_form");
        }
        const record = entry as Record<string, unknown>;
        const uid = asString(record.uid, "elements[].uid");
        const value = asString(record.value, "elements[].value");
        const node = requireNode(page, uid);
        node.value = value;
        page.focusedUid = uid;
        updated.push({ uid, value });
      }
      return {
        filled: true,
        pageId: page.pageId,
        count: updated.length,
        elements: updated,
      };
    },

    handle_dialog: (args) => {
      const page = requirePage(state.pages, args);
      const action = asString(args.action, "action");
      if (action !== "accept" && action !== "dismiss") {
        throw new Error(`Invalid dialog action: ${action}`);
      }
      const promptText = typeof args.promptText === "string" ? args.promptText : null;
      const hadDialog = page.dialog.open;
      const message = page.dialog.message;
      page.dialog = {
        ...page.dialog,
        open: false,
        lastAction: action,
        lastPromptText: promptText,
      };
      return {
        handled: true,
        pageId: page.pageId,
        action,
        promptText,
        hadDialog,
        message,
      };
    },

    hover: (args) => {
      const page = requirePage(state.pages, args);
      const uid = asString(args.uid, "uid");
      const node = requireNode(page, uid);
      page.hoveredUid = uid;
      return {
        hovered: true,
        pageId: page.pageId,
        uid,
        element: { uid: node.uid, role: node.role, name: node.name },
      };
    },

    press_key: (args) => {
      const page = requirePage(state.pages, args);
      const key = asString(args.key, "key");
      page.lastKeyPressed = key;
      return {
        pressed: true,
        pageId: page.pageId,
        key,
        focusedUid: page.focusedUid,
      };
    },

    type_text: (args) => {
      const page = requirePage(state.pages, args);
      const text = asString(args.text, "text");
      let value = text;
      if (page.focusedUid) {
        const node = page.accessibilityTree.find((n) => n.uid === page.focusedUid);
        if (node) {
          node.value = `${node.value ?? ""}${text}`;
          value = node.value;
        }
      }
      return {
        typed: true,
        pageId: page.pageId,
        text,
        focusedUid: page.focusedUid,
        value,
      };
    },

    close_page: (args) => {
      const page = requirePage(state.pages, args);
      state.pages.delete(page.pageId);
      if (state.selectedPageId === page.pageId) {
        const nextSelected = state.pages.keys().next().value;
        state.selectedPageId = typeof nextSelected === "number" ? nextSelected : -1;
      }
      return {
        closed: true,
        pageId: page.pageId,
        selectedPageId: state.selectedPageId,
        remainingPageIds: [...state.pages.keys()],
      };
    },

    list_pages: () => {
      const pages = [...state.pages.values()].map((p) => ({
        pageId: p.pageId,
        url: p.url,
        title: p.title,
        selected: p.pageId === state.selectedPageId,
      }));
      return {
        selectedPageId: state.selectedPageId,
        pages,
      };
    },

    navigate_page: (args) => {
      const page = requirePage(state.pages, args);
      const rawType = args.type;
      const navType: NavigationType =
        rawType === "url" || rawType === "back" || rawType === "forward" || rawType === "reload"
          ? rawType
          : typeof args.url === "string"
            ? "url"
            : "reload";
      const ignoreCache = args.ignoreCache === true;

      if (navType === "url") {
        const nextUrl = asString(args.url, "url");
        page.history = page.history.slice(0, page.historyIndex + 1);
        page.history.push(nextUrl);
        page.historyIndex = page.history.length - 1;
        page.url = nextUrl;
      } else if (navType === "back") {
        if (page.historyIndex > 0) {
          page.historyIndex -= 1;
          page.url = page.history[page.historyIndex];
        }
      } else if (navType === "forward") {
        if (page.historyIndex < page.history.length - 1) {
          page.historyIndex += 1;
          page.url = page.history[page.historyIndex];
        }
      } else if (navType === "reload") {
        page.reloadCount += 1;
      }

      return {
        pageId: page.pageId,
        url: page.url,
        type: navType,
        ignoreCache,
        reloadCount: page.reloadCount,
      };
    },

    new_page: (args) => {
      const url = asString(args.url, "url");
      const background = args.background === true;
      const pageId = nextPageId++;
      const title = `Page ${pageId} — ${url}`;
      const newPage: MockPageFixture = {
        pageId,
        url,
        title,
        viewport: { width: 1280, height: 720 },
        history: [url],
        historyIndex: 0,
        reloadCount: 0,
        localStorage: {},
        sessionStorage: {},
        cookie: "",
        globals: {},
        networkRequests: [],
        consoleMessages: [],
        accessibilityTree: [
          {
            uid: `root_${pageId}`,
            role: "RootWebArea",
            name: title,
            ariaStates: { disabled: false, expanded: false, invalid: false, focusable: false, tabIndex: -1 },
          },
        ],
        emulation: { networkConditions: null, cpuThrottlingRate: null, geolocation: null },
        focusedUid: null,
        hoveredUid: null,
        lastKeyPressed: null,
        dragLog: [],
        clickLog: [],
        dialog: { open: false, type: "alert", message: "" },
        activeTrace: null,
        traces: {
          [`insight_set_p${pageId}_default`]: buildDefaultTrace(pageId, `insight_set_p${pageId}_default`, null),
        },
      };
      state.pages.set(pageId, newPage);
      if (!background) {
        state.selectedPageId = pageId;
      }
      return {
        pageId,
        url,
        title,
        selected: state.selectedPageId === pageId,
      };
    },

    select_page: (args) => {
      const page = requirePage(state.pages, args);
      state.selectedPageId = page.pageId;
      return {
        selected: true,
        pageId: page.pageId,
        url: page.url,
        title: page.title,
      };
    },

    wait_for: (args) => {
      const page = requirePage(state.pages, args);
      if (!Array.isArray(args.text) || args.text.length === 0) {
        throw new Error("Invalid or missing non-empty array parameter: text");
      }
      const candidates = args.text.map((t) => asString(t, "text[]"));
      const timeout = typeof args.timeout === "number" ? args.timeout : 5000;
      const haystack = [
        page.title,
        page.url,
        ...page.accessibilityTree.flatMap((n) => [n.name, n.value ?? ""]),
      ].join("\n");

      const matchedText = candidates.find((candidate) => haystack.includes(candidate)) ?? null;
      if (matchedText !== null) {
        return {
          matched: true,
          pageId: page.pageId,
          matchedText,
          waitedMs: 12,
        };
      }
      return {
        matched: false,
        pageId: page.pageId,
        matchedText: null,
        timedOut: true,
        timeout,
      };
    },

    emulate: (args) => {
      const page = requirePage(state.pages, args);
      if (typeof args.networkConditions === "string") {
        page.emulation.networkConditions = args.networkConditions as NetworkCondition;
      }
      if (typeof args.cpuThrottlingRate === "number") {
        page.emulation.cpuThrottlingRate = args.cpuThrottlingRate;
      }
      if (args.geolocation && typeof args.geolocation === "object") {
        const geo = args.geolocation as Record<string, unknown>;
        if (typeof geo.latitude === "number" && typeof geo.longitude === "number") {
          page.emulation.geolocation = {
            latitude: geo.latitude,
            longitude: geo.longitude,
          };
        }
      }
      return {
        applied: true,
        pageId: page.pageId,
        emulation: structuredClone(page.emulation),
      };
    },

    resize_page: (args) => {
      const page = requirePage(state.pages, args);
      const width = asInteger(args.width, "width");
      const height = asInteger(args.height, "height");
      page.viewport = { width, height };
      return {
        resized: true,
        pageId: page.pageId,
        viewport: { width, height },
      };
    },

    performance_start_trace: (args) => {
      const page = requirePage(state.pages, args);
      const reload = args.reload === true;
      const autoStop = args.autoStop === true;
      const filePath = typeof args.filePath === "string" ? args.filePath : null;
      const insightSetId = `insight_set_p${page.pageId}_${traceCounter++}`;

      if (reload) {
        page.reloadCount += 1;
      }

      if (autoStop) {
        const record = buildDefaultTrace(page.pageId, insightSetId, filePath);
        page.traces[insightSetId] = record;
        page.activeTrace = null;
        return {
          started: true,
          stopped: true,
          pageId: page.pageId,
          tracing: false,
          reload,
          autoStop,
          insightSetId,
          filePath,
          metrics: record.metrics,
        };
      }

      page.activeTrace = { insightSetId, filePath, reload, autoStop };
      return {
        started: true,
        pageId: page.pageId,
        tracing: true,
        reload,
        autoStop,
        insightSetId,
        filePath,
      };
    },

    performance_stop_trace: (args) => {
      const page = requirePage(state.pages, args);
      const insightSetId = page.activeTrace?.insightSetId ?? `insight_set_p${page.pageId}_${traceCounter++}`;
      const filePath = page.activeTrace?.filePath ?? null;
      const record = buildDefaultTrace(page.pageId, insightSetId, filePath);
      page.traces[insightSetId] = record;
      page.activeTrace = null;
      return {
        stopped: true,
        pageId: page.pageId,
        insightSetId: record.insightSetId,
        filePath: record.filePath,
        metrics: record.metrics,
        availableInsights: Object.keys(record.insights),
      };
    },

    performance_analyze_insight: (args) => {
      const page = requirePage(state.pages, args);
      const insightSetId = asString(args.insightSetId, "insightSetId");
      const insightName = asString(args.insightName, "insightName");
      const trace = page.traces[insightSetId];
      if (!trace) {
        throw new Error(`Insight set not found on page ${page.pageId}: ${insightSetId}`);
      }
      const insight = trace.insights[insightName];
      if (!insight) {
        throw new Error(`Insight not found in ${insightSetId}: ${insightName}`);
      }
      return {
        pageId: page.pageId,
        insightSetId,
        ...structuredClone(insight),
      };
    },

    get_network_request: (args) => {
      const page = requirePage(state.pages, args);
      let entry: NetworkRequestEntry | undefined;
      if (args.reqid !== undefined) {
        const reqid = asInteger(args.reqid, "reqid");
        entry = page.networkRequests.find((r) => r.reqid === reqid);
        if (!entry) {
          throw new Error(`Network request not found on page ${page.pageId}: ${reqid}`);
        }
      } else {
        entry = page.networkRequests[page.networkRequests.length - 1];
        if (!entry) {
          throw new Error(`No network requests recorded on page ${page.pageId}`);
        }
      }
      return structuredClone(entry);
    },

    list_network_requests: (args) => {
      const page = requirePage(state.pages, args);
      const resourceTypes = Array.isArray(args.resourceTypes)
        ? (args.resourceTypes.filter((t): t is string => typeof t === "string") as ResourceType[])
        : null;
      const pageIdx = typeof args.pageIdx === "number" && Number.isInteger(args.pageIdx) && args.pageIdx >= 0 ? args.pageIdx : 0;
      const pageSize =
        typeof args.pageSize === "number" && Number.isInteger(args.pageSize) && args.pageSize > 0
          ? args.pageSize
          : page.networkRequests.length || 50;

      const filtered = resourceTypes && resourceTypes.length > 0
        ? page.networkRequests.filter((r) => resourceTypes.includes(r.resourceType))
        : page.networkRequests;

      const start = pageIdx * pageSize;
      const slice = filtered.slice(start, start + pageSize).map((r) => ({
        reqid: r.reqid,
        url: r.url,
        method: r.method,
        resourceType: r.resourceType,
        status: r.status,
        durationMs: r.durationMs,
      }));

      return {
        pageId: page.pageId,
        pageIdx,
        pageSize,
        total: filtered.length,
        requests: slice,
      };
    },

    evaluate_script: (args) => {
      const page = requirePage(state.pages, args);
      const fnSource = asString(args.function, "function");
      const lower = fnSource.toLowerCase();

      if (lower.includes("__app_build_sha__")) {
        return page.globals.__APP_BUILD_SHA__ ?? null;
      }

      const wantsLocalStorage = lower.includes("localstorage");
      const wantsSessionStorage = lower.includes("sessionstorage");
      const wantsCookie = lower.includes("cookie");

      if (wantsLocalStorage || wantsSessionStorage || wantsCookie) {
        const result: Record<string, unknown> = {};
        if (wantsLocalStorage) {
          result.localStorage = { ...page.localStorage };
        }
        if (wantsSessionStorage) {
          result.sessionStorage = { ...page.sessionStorage };
        }
        if (wantsCookie) {
          result.cookie = page.cookie;
        }
        return result;
      }

      return {
        evaluated: true,
        pageId: page.pageId,
        title: page.title,
        url: page.url,
      };
    },

    get_console_message: (args) => {
      const page = requirePage(state.pages, args);
      const msgid = asInteger(args.msgid, "msgid");
      const entry = page.consoleMessages.find((m) => m.msgid === msgid);
      if (!entry) {
        throw new Error(`Console message not found on page ${page.pageId}: ${msgid}`);
      }
      return structuredClone(entry);
    },

    list_console_messages: (args) => {
      const page = requirePage(state.pages, args);
      const types = Array.isArray(args.types)
        ? (args.types.filter((t): t is string => typeof t === "string") as ConsoleLevel[])
        : null;
      const pageIdx = typeof args.pageIdx === "number" && Number.isInteger(args.pageIdx) && args.pageIdx >= 0 ? args.pageIdx : 0;
      const pageSize =
        typeof args.pageSize === "number" && Number.isInteger(args.pageSize) && args.pageSize > 0
          ? args.pageSize
          : page.consoleMessages.length || 50;

      const filtered = types && types.length > 0
        ? page.consoleMessages.filter((m) => types.includes(m.type))
        : page.consoleMessages;

      const start = pageIdx * pageSize;
      const slice = filtered.slice(start, start + pageSize).map((m) => ({
        msgid: m.msgid,
        type: m.type,
        text: m.text,
        source: m.source,
        lineNumber: m.lineNumber,
        timestamp: m.timestamp,
      }));

      return {
        pageId: page.pageId,
        pageIdx,
        pageSize,
        total: filtered.length,
        messages: slice,
      };
    },

    take_screenshot: (args) => {
      const page = requirePage(state.pages, args);
      const uid = typeof args.uid === "string" ? args.uid : null;
      if (uid !== null) {
        requireNode(page, uid);
      }
      const fullPage = args.fullPage === true;
      const format: ScreenshotFormat =
        args.format === "jpeg" || args.format === "webp" || args.format === "png" ? args.format : "png";
      const quality = typeof args.quality === "number" ? args.quality : format === "png" ? 100 : 80;
      const filePath = typeof args.filePath === "string" ? args.filePath : null;
      return {
        captured: true,
        pageId: page.pageId,
        uid,
        fullPage,
        format,
        quality,
        width: page.viewport.width,
        height: fullPage ? page.viewport.height * 2 : page.viewport.height,
        filePath,
        mimeType: `image/${format}`,
        dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      };
    },

    take_snapshot: (args) => {
      const page = requirePage(state.pages, args);
      const verbose = args.verbose === true;
      const filePath = typeof args.filePath === "string" ? args.filePath : null;
      const nodes = page.accessibilityTree.map((node) => {
        const base: Record<string, unknown> = {
          uid: node.uid,
          role: node.role,
          name: node.name,
        };
        if (node.value !== undefined) {
          base.value = node.value;
        }
        if (verbose) {
          base.ariaStates = { ...node.ariaStates };
        }
        return base;
      });
      return {
        pageId: page.pageId,
        url: page.url,
        title: page.title,
        verbose,
        filePath,
        nodes,
      };
    },
  };
}
