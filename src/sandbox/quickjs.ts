import { stripTypeScriptTypes } from "node:module";
import {
  getQuickJS,
  QuickJSDeferredPromise,
  QuickJSHandle,
  QuickJSWASMModule,
} from "quickjs-emscripten";
import { UpstreamManager } from "../upstream/manager.js";

let cachedQuickJS: Promise<QuickJSWASMModule> | null = null;

function loadQuickJS(): Promise<QuickJSWASMModule> {
  if (!cachedQuickJS) {
    cachedQuickJS = getQuickJS();
  }
  return cachedQuickJS;
}

export interface SandboxExecuteOptions {
  timeoutMs?: number;
  memoryLimitBytes?: number;
  maxStackSizeBytes?: number;
  maxToolCalls?: number;
  maxOutputBytes?: number;
}

export interface ToolCallDetail {
  server: string;
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  durationMs: number;
}

export interface SandboxExecutionMetrics {
  durationMs: number;
  toolCallsCount: number;
  upstreamLatencyMs: number;
  upstreamRawBytes: number;
  outputBytes: number;
  toolsCalled: string[];
  toolCallDetails: ToolCallDetail[];
}

export interface SandboxExecuteResult {
  ok: boolean;
  result?: unknown;
  multimodal?: Array<Record<string, unknown>>;
  logs: string[];
  error?: string;
  truncated?: boolean;
  metrics: SandboxExecutionMetrics;
}

const REDACTED_MULTIMODAL_PLACEHOLDER_RE =
  /^\[attached as MCP (?:image|audio|resource) content block \(\d+ (?:base64 )?chars\)\]$/;

export function isMultimodalContentBlock(item: unknown): item is Record<string, unknown> {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const block = item as Record<string, unknown>;
  if (
    (block.type === "image" || block.type === "audio") &&
    typeof block.data === "string" &&
    typeof block.mimeType === "string" &&
    !REDACTED_MULTIMODAL_PLACEHOLDER_RE.test(block.data)
  ) {
    return true;
  }
  if (
    block.type === "resource" &&
    block.resource &&
    typeof block.resource === "object" &&
    !Array.isArray(block.resource)
  ) {
    const res = block.resource as Record<string, unknown>;
    if (typeof res.uri !== "string") return false;
    const hasValidText =
      typeof res.text === "string" && !REDACTED_MULTIMODAL_PLACEHOLDER_RE.test(res.text);
    const hasValidBlob =
      typeof res.blob === "string" && !REDACTED_MULTIMODAL_PLACEHOLDER_RE.test(res.blob);
    return hasValidText || hasValidBlob;
  }
  return false;
}

export function extractMultimodalContentBlocks(
  value: unknown,
  depth = 0,
): Array<Record<string, unknown>> {
  if (depth > 4 || !value || typeof value !== "object") return [];
  if (isMultimodalContentBlock(value)) {
    return [value];
  }
  if (Array.isArray(value)) {
    const out: Array<Record<string, unknown>> = [];
    for (const item of value) {
      out.push(...extractMultimodalContentBlocks(item, depth + 1));
    }
    return out;
  }
  const out: Array<Record<string, unknown>> = [];
  for (const propVal of Object.values(value as Record<string, unknown>)) {
    out.push(...extractMultimodalContentBlocks(propVal, depth + 1));
  }
  return out;
}

export function redactMultimodalForText(value: unknown, depth = 0): unknown {
  if (depth > 4 || !value || typeof value !== "object") return value;
  if (isMultimodalContentBlock(value)) {
    if (value.type === "image" || value.type === "audio") {
      const dataLen = (value.data as string).length;
      return {
        ...value,
        data: `[attached as MCP ${String(value.type)} content block (${dataLen} base64 chars)]`,
      };
    }
    const resObj = value.resource as Record<string, unknown>;
    if (typeof resObj.blob === "string") {
      return {
        ...value,
        resource: {
          ...resObj,
          blob: `[attached as MCP resource content block (${resObj.blob.length} base64 chars)]`,
        },
      };
    }
    if (typeof resObj.text === "string" && resObj.text.length > 4096) {
      return {
        ...value,
        resource: {
          ...resObj,
          text: `[attached as MCP resource content block (${resObj.text.length} chars)]`,
        },
      };
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactMultimodalForText(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = redactMultimodalForText(v, depth + 1);
  }
  return out;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

function decodeFormComponent(raw: string): string {
  const spaced = raw.replace(/\+/g, " ");
  if (!spaced.includes("%")) return spaced;
  return spaced.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    const bytes = new Uint8Array(run.length / 3);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(run.slice(i * 3 + 1, i * 3 + 3), 16);
    }
    return utf8Decoder.decode(bytes);
  });
}

function serializeUrlParts(u: URL): Record<string, string> {
  return {
    href: u.href,
    origin: u.origin,
    protocol: u.protocol,
    username: u.username,
    password: u.password,
    host: u.host,
    hostname: u.hostname,
    port: u.port,
    pathname: u.pathname,
    search: u.search,
    hash: u.hash,
  };
}

const MUTABLE_URL_PROPS = new Set([
  "protocol",
  "username",
  "password",
  "host",
  "hostname",
  "port",
  "pathname",
  "search",
  "hash",
]);

function stripTsIfNeeded(code: string): string {
  try {
    return stripTypeScriptTypes(code, { mode: "strip" });
  } catch {
    try {
      return stripTypeScriptTypes(code, { mode: "transform" });
    } catch {
      return code;
    }
  }
}

function formatLogArg(val: unknown): string {
  if (typeof val === "string") return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export async function executeInSandbox(
  code: string,
  upstream: UpstreamManager,
  options: SandboxExecuteOptions = {},
): Promise<SandboxExecuteResult> {
  const startTime = performance.now();
  const timeoutMs = Math.max(100, Math.min(options.timeoutMs ?? 30_000, 120_000));
  const memoryLimitBytes = options.memoryLimitBytes ?? 32 * 1024 * 1024;
  const maxStackSizeBytes = options.maxStackSizeBytes ?? 1024 * 1024;
  const maxToolCalls = options.maxToolCalls ?? 50;
  const maxOutputBytes = options.maxOutputBytes ?? 256 * 1024;

  const logs: string[] = [];
  let totalLogBytes = 0;
  let toolCallsCount = 0;
  let upstreamLatencyMs = 0;
  let upstreamRawBytes = 0;
  const toolsCalled: string[] = [];
  const toolCallDetails: ToolCallDetail[] = [];
  const lastToolResponseShape = { tool: "", shape: "" };

  const buildMetrics = (outputBytes: number): SandboxExecutionMetrics => ({
    durationMs: performance.now() - startTime,
    toolCallsCount,
    upstreamLatencyMs,
    upstreamRawBytes,
    outputBytes,
    toolsCalled,
    toolCallDetails,
  });

  // Ensure server/tool bindings are discovered before building the `mcp` global object.
  const bindings = await upstream.getConnectedBindings();

  const qjs = await loadQuickJS();
  const runtime = qjs.newRuntime();
  runtime.setMemoryLimit(memoryLimitBytes);
  runtime.setMaxStackSize(maxStackSizeBytes);

  const deadline = Date.now() + timeoutMs;
  let timedOut = false;
  let disposed = false;
  let finished = false;

  runtime.setInterruptHandler(() => {
    if (finished || disposed) return false;
    if (Date.now() > deadline) {
      timedOut = true;
      return true;
    }
    return false;
  });

  const vm = runtime.newContext();
  const hostJsonGlobal = vm.getProp(vm.global, "JSON");
  const hostJsonStringify = vm.getProp(hostJsonGlobal, "stringify");
  const hostJsonParse = vm.getProp(hostJsonGlobal, "parse");

  const marshalJsonIntoVm = (value: unknown): QuickJSHandle => {
    if (value === undefined) {
      return vm.undefined;
    }
    const jsonStr = JSON.stringify(value);
    if (jsonStr === undefined) {
      return vm.undefined;
    }
    const strHandle = vm.newString(jsonStr);
    const callRes = vm.callFunction(hostJsonParse, hostJsonGlobal, strHandle);
    strHandle.dispose();
    return vm.unwrapResult(callRes);
  };

  const stringifyVmHandle = (
    handle: QuickJSHandle,
  ): { ok: true; json: string | undefined } | { ok: false; error: string } => {
    if (vm.typeof(handle) === "undefined") {
      return { ok: true, json: undefined };
    }
    const stringifyRes = vm.callFunction(hostJsonStringify, hostJsonGlobal, handle);
    if (stringifyRes.error) {
      const errVal = vm.dump(stringifyRes.error);
      stringifyRes.error.dispose();
      const msg =
        errVal && typeof errVal === "object" && "message" in errVal
          ? String((errVal as { message: unknown }).message)
          : String(errVal);
      return { ok: false, error: msg };
    }
    if (vm.typeof(stringifyRes.value) === "undefined") {
      stringifyRes.value.dispose();
      return { ok: true, json: undefined };
    }
    const json = vm.getString(stringifyRes.value);
    stringifyRes.value.dispose();
    return { ok: true, json };
  };

  const pendingPromises = new Set<QuickJSDeferredPromise>();
  const activeTimers = new Map<number, { timer: NodeJS.Timeout; handles: QuickJSHandle[] }>();
  let nextTimerId = 1;

  const rejectPromiseImmediate = (message: string): QuickJSHandle => {
    const promise = vm.newPromise();
    pendingPromises.add(promise);
    promise.settled.then(() => {
      pendingPromises.delete(promise);
    });
    const errH = vm.newError(message);
    promise.reject(errH);
    errH.dispose();
    promise.settled.then(() => {
      if (!disposed && !timedOut) runtime.executePendingJobs();
    });
    return promise.handle;
  };

  const appendLog = (prefix: string, argHandles: QuickJSHandle[]) => {
    if (totalLogBytes >= maxOutputBytes) return;
    const parts = argHandles.map((h) => {
      try {
        return formatLogArg(vm.dump(h));
      } catch {
        return "[Unserializable]";
      }
    });
    const line = prefix ? `${prefix}: ${parts.join(" ")}` : parts.join(" ");
    const lineBytes = Buffer.byteLength(line, "utf8");
    if (totalLogBytes + lineBytes > maxOutputBytes) {
      const remaining = Math.max(0, maxOutputBytes - totalLogBytes);
      logs.push(line.slice(0, remaining) + "... [log truncated]");
      totalLogBytes = maxOutputBytes;
      return;
    }
    logs.push(line);
    totalLogBytes += lineBytes;
  };

  const invokeUpstream = (
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
  ): QuickJSHandle => {
    const promise = vm.newPromise();
    pendingPromises.add(promise);
    promise.settled.then(() => {
      pendingPromises.delete(promise);
    });

    if (toolCallsCount >= maxToolCalls) {
      const errH = vm.newError(
        `Tool call budget exceeded (max ${maxToolCalls} upstream calls per execution).`,
      );
      promise.reject(errH);
      errH.dispose();
      promise.settled.then(() => {
        if (!disposed) runtime.executePendingJobs();
      });
      return promise.handle;
    }

    toolCallsCount += 1;
    toolsCalled.push(`${serverName}.${toolName}`);
    const callStart = performance.now();

    upstream
      .callTool(serverName, toolName, args)
      .then((res) => {
        const dur = performance.now() - callStart;
        upstreamLatencyMs += dur;
        upstreamRawBytes += res.rawBytes;
        lastToolResponseShape.tool = `${serverName}.${toolName}`;
        lastToolResponseShape.shape = res.responseShape;
        toolCallDetails.push({
          server: serverName,
          tool: toolName,
          args,
          ok: !res.isError,
          durationMs: Math.round(dur * 100) / 100,
        });
        if (disposed || timedOut) return;
        try {
          const valH = marshalJsonIntoVm(res.parsed);
          promise.resolve(valH);
          valH.dispose();
        } catch (marshalErr) {
          const msg = marshalErr instanceof Error ? marshalErr.message : String(marshalErr);
          const errH = vm.newError(`Failed to marshal tool result: ${msg}`);
          promise.reject(errH);
          errH.dispose();
        }
        promise.settled.then(() => {
          if (!disposed && !timedOut) {
            runtime.executePendingJobs();
          }
        });
      })
      .catch((err) => {
        const dur = performance.now() - callStart;
        upstreamLatencyMs += dur;
        toolCallDetails.push({
          server: serverName,
          tool: toolName,
          args,
          ok: false,
          durationMs: Math.round(dur * 100) / 100,
        });
        if (disposed || timedOut) return;
        const msg = err instanceof Error ? err.message : String(err);
        const errH = vm.newError(msg);
        promise.reject(errH);
        errH.dispose();
        promise.settled.then(() => {
          if (!disposed && !timedOut) {
            runtime.executePendingJobs();
          }
        });
      });

    return promise.handle;
  };

  try {
    // 1. Setup captured `console`
    const consoleObj = vm.newObject();
    const logFn = vm.newFunction("log", (...args) => appendLog("", args));
    const warnFn = vm.newFunction("warn", (...args) => appendLog("WARN", args));
    const errorFn = vm.newFunction("error", (...args) => appendLog("ERROR", args));
    vm.setProp(consoleObj, "log", logFn);
    vm.setProp(consoleObj, "info", logFn);
    vm.setProp(consoleObj, "warn", warnFn);
    vm.setProp(consoleObj, "error", errorFn);
    vm.setProp(vm.global, "console", consoleObj);
    logFn.dispose();
    warnFn.dispose();
    errorFn.dispose();
    consoleObj.dispose();

    // 1b. Setup safe web utilities (`atob`, `btoa`, `setTimeout`, `clearTimeout`, `URL`, `URLSearchParams`)
    const atobFn = vm.newFunction("atob", (strH) => {
      const input = String(strH ? vm.dump(strH) : "");
      try {
        return vm.newString(globalThis.atob(input));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { error: vm.newError(`InvalidCharacterError: ${msg}`) };
      }
    });
    vm.setProp(vm.global, "atob", atobFn);
    atobFn.dispose();

    const btoaFn = vm.newFunction("btoa", (strH) => {
      const input = String(strH ? vm.dump(strH) : "");
      try {
        return vm.newString(globalThis.btoa(input));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { error: vm.newError(`InvalidCharacterError: ${msg}`) };
      }
    });
    vm.setProp(vm.global, "btoa", btoaFn);
    btoaFn.dispose();

    const setTimeoutFn = vm.newFunction("setTimeout", (fnH, delayH, ...cbArgs) => {
      if (!fnH || vm.typeof(fnH) !== "function") {
        return vm.newNumber(0);
      }
      const rawDelay = delayH ? Number(vm.dump(delayH)) : 0;
      const clampedDelay = Math.max(0, Math.min(Number.isFinite(rawDelay) ? rawDelay : 0, timeoutMs));
      const id = nextTimerId++;
      const dupFn = fnH.dup();
      const dupArgs = cbArgs.map((a) => a.dup());
      const handles = [dupFn, ...dupArgs];

      const timer = setTimeout(() => {
        activeTimers.delete(id);
        if (disposed || timedOut) {
          for (const h of handles) {
            if (h.alive) h.dispose();
          }
          return;
        }
        try {
          const callRes = vm.callFunction(dupFn, vm.undefined, ...dupArgs);
          if (callRes.error) {
            callRes.error.dispose();
          } else {
            callRes.value.dispose();
          }
        } finally {
          for (const h of handles) {
            if (h.alive) h.dispose();
          }
        }
        if (!disposed && !timedOut) {
          runtime.executePendingJobs();
        }
      }, clampedDelay);

      activeTimers.set(id, { timer, handles });
      return vm.newNumber(id);
    });
    vm.setProp(vm.global, "setTimeout", setTimeoutFn);
    setTimeoutFn.dispose();

    const clearTimeoutFn = vm.newFunction("clearTimeout", (idH) => {
      const id = idH ? Number(vm.dump(idH)) : 0;
      const entry = activeTimers.get(id);
      if (entry) {
        clearTimeout(entry.timer);
        for (const h of entry.handles) {
          if (h.alive) h.dispose();
        }
        activeTimers.delete(id);
      }
      return vm.undefined;
    });
    vm.setProp(vm.global, "clearTimeout", clearTimeoutFn);
    clearTimeoutFn.dispose();

    const parseUrlHostFn = vm.newFunction("__parseUrlHost", (inputH, baseH) => {
      const input = String(inputH ? vm.dump(inputH) : "");
      const baseVal = baseH ? vm.dump(baseH) : undefined;
      const u = baseVal !== undefined ? new URL(input, String(baseVal)) : new URL(input);
      return marshalJsonIntoVm(serializeUrlParts(u));
    });
    const mutateUrlHostFn = vm.newFunction("__mutateUrlHost", (hrefH, propH, valH) => {
      const href = String(hrefH ? vm.dump(hrefH) : "");
      const prop = String(propH ? vm.dump(propH) : "");
      const val = String(valH ? vm.dump(valH) : "");
      const u = new URL(href);
      if (MUTABLE_URL_PROPS.has(prop)) {
        (u as unknown as Record<string, string>)[prop] = val;
      }
      return marshalJsonIntoVm(serializeUrlParts(u));
    });
    const decodeFormPartFn = vm.newFunction("__decodeFormPart", (rawH) => {
      const raw = String(rawH ? vm.dump(rawH) : "");
      return vm.newString(decodeFormComponent(raw));
    });
    const urlShimRes = vm.evalCode(
      `(function(parseUrlHost, mutateUrlHost, decodeFormPart) {
        class URLSearchParams {
          constructor(init, onChange) {
            this._entries = [];
            this._onChange = typeof onChange === "function" ? onChange : null;
            this._load(init);
          }
          _load(init) {
            this._entries = [];
            if (typeof init === "string") {
              const s = init.startsWith("?") ? init.slice(1) : init;
              if (s) {
                for (const part of s.split("&")) {
                  if (!part) continue;
                  const idx = part.indexOf("=");
                  const k = idx === -1 ? part : part.slice(0, idx);
                  const v = idx === -1 ? "" : part.slice(idx + 1);
                  this._entries.push([decodeFormPart(k), decodeFormPart(v)]);
                }
              }
            } else if (init instanceof URLSearchParams) {
              for (const [k, v] of init._entries) this._entries.push([k, v]);
            } else if (Array.isArray(init)) {
              for (const [k, v] of init) this._entries.push([String(k), String(v)]);
            } else if (init && typeof init === "object") {
              for (const [k, v] of Object.entries(init)) this._entries.push([String(k), String(v)]);
            }
          }
          _notify() {
            if (this._onChange) this._onChange(this.toString());
          }
          get(name) { const e = this._entries.find(([k]) => k === String(name)); return e ? e[1] : null; }
          getAll(name) { return this._entries.filter(([k]) => k === String(name)).map(([, v]) => v); }
          has(name) { return this._entries.some(([k]) => k === String(name)); }
          set(name, value) {
            const k = String(name), v = String(value);
            let found = false;
            this._entries = this._entries.filter(([ek]) => {
              if (ek === k) { if (!found) { found = true; return true; } return false; }
              return true;
            });
            if (found) { const e = this._entries.find(([ek]) => ek === k); if (e) e[1] = v; }
            else this._entries.push([k, v]);
            this._notify();
          }
          append(name, value) { this._entries.push([String(name), String(value)]); this._notify(); }
          delete(name) { this._entries = this._entries.filter(([k]) => k !== String(name)); this._notify(); }
          sort() { this._entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)); this._notify(); }
          entries() { return this._entries[Symbol.iterator](); }
          keys() { return this._entries.map(([k]) => k)[Symbol.iterator](); }
          values() { return this._entries.map(([, v]) => v)[Symbol.iterator](); }
          [Symbol.iterator]() { return this.entries(); }
          toString() {
            return this._entries.map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&");
          }
        }
        class URL {
          constructor(input, base) {
            this._parts = parseUrlHost(String(input), base === undefined ? undefined : String(base));
            this.searchParams = new URLSearchParams(this._parts.search, (serialized) => {
              this._parts = mutateUrlHost(this._parts.href, "search", serialized ? "?" + serialized : "");
            });
          }
          get href() { return this._parts.href; }
          set href(val) {
            this._parts = parseUrlHost(String(val));
            this.searchParams._load(this._parts.search);
          }
          get origin() { return this._parts.origin; }
          get protocol() { return this._parts.protocol; }
          set protocol(val) { this._parts = mutateUrlHost(this._parts.href, "protocol", String(val)); }
          get username() { return this._parts.username; }
          set username(val) { this._parts = mutateUrlHost(this._parts.href, "username", String(val)); }
          get password() { return this._parts.password; }
          set password(val) { this._parts = mutateUrlHost(this._parts.href, "password", String(val)); }
          get host() { return this._parts.host; }
          set host(val) { this._parts = mutateUrlHost(this._parts.href, "host", String(val)); }
          get hostname() { return this._parts.hostname; }
          set hostname(val) { this._parts = mutateUrlHost(this._parts.href, "hostname", String(val)); }
          get port() { return this._parts.port; }
          set port(val) { this._parts = mutateUrlHost(this._parts.href, "port", String(val)); }
          get pathname() { return this._parts.pathname; }
          set pathname(val) { this._parts = mutateUrlHost(this._parts.href, "pathname", String(val)); }
          get search() { return this._parts.search; }
          set search(val) {
            this._parts = mutateUrlHost(this._parts.href, "search", String(val));
            this.searchParams._load(this._parts.search);
          }
          get hash() { return this._parts.hash; }
          set hash(val) { this._parts = mutateUrlHost(this._parts.href, "hash", String(val)); }
          toString() { return this.href; }
          toJSON() { return this.href; }
        }
        globalThis.URL = URL;
        globalThis.URLSearchParams = URLSearchParams;
      })`,
      "url-shim.js",
    );
    if (!urlShimRes.error) {
      const initRes = vm.callFunction(
        urlShimRes.value,
        vm.undefined,
        parseUrlHostFn,
        mutateUrlHostFn,
        decodeFormPartFn,
      );
      if (initRes.error) initRes.error.dispose();
      else initRes.value.dispose();
      urlShimRes.value.dispose();
    } else {
      urlShimRes.error.dispose();
    }
    parseUrlHostFn.dispose();
    mutateUrlHostFn.dispose();
    decodeFormPartFn.dispose();

    // 2. Setup `mcp` global namespace: `mcp.<server>.<tool>(args)` and `mcp.call(server, tool, args)`
    const mcpObj = vm.newObject();

    const extractToolArgs = (
      fnArgs: QuickJSHandle[],
      label: string,
    ): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } => {
      if (fnArgs.length > 1) {
        return {
          ok: false,
          error: `Invalid arguments for ${label}: expected a single arguments object, received ${fnArgs.length} positional arguments.`,
        };
      }
      if (fnArgs.length === 0) {
        return { ok: true, args: {} };
      }
      const argH = fnArgs[0];
      const argType = vm.typeof(argH);
      if (argType === "undefined") {
        return { ok: true, args: {} };
      }
      if (argType !== "object") {
        return {
          ok: false,
          error: `Invalid arguments for ${label}: expected a plain object, received ${argType}.`,
        };
      }
      const stringified = stringifyVmHandle(argH);
      if (!stringified.ok) {
        return {
          ok: false,
          error: `Invalid arguments for ${label}: arguments are not JSON-serializable (${stringified.error}).`,
        };
      }
      if (stringified.json === undefined) {
        return { ok: true, args: {} };
      }
      const rawArgs: unknown = JSON.parse(stringified.json);
      if (rawArgs === null || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
        const receivedType = rawArgs === null ? "null" : Array.isArray(rawArgs) ? "array" : typeof rawArgs;
        return {
          ok: false,
          error: `Invalid arguments for ${label}: expected a plain object, received ${receivedType}.`,
        };
      }
      return { ok: true, args: rawArgs as Record<string, unknown> };
    };

    const genericCallFn = vm.newFunction("call", (srvH, toolH, ...rest) => {
      const serverName = String(srvH ? vm.dump(srvH) : "");
      const toolName = String(toolH ? vm.dump(toolH) : "");
      const parsed = extractToolArgs(rest, `mcp.call(${serverName}, ${toolName})`);
      if (!parsed.ok) {
        return rejectPromiseImmediate(parsed.error);
      }
      return invokeUpstream(serverName, toolName, parsed.args);
    });
    vm.defineProp(mcpObj, "call", {
      value: genericCallFn,
      enumerable: true,
      configurable: true,
    });
    genericCallFn.dispose();

    for (const binding of bindings) {
      const srvObj = vm.newObject();
      for (const tool of binding.tools) {
        const toolFn = vm.newFunction(tool.jsName, (...fnArgs) => {
          const parsed = extractToolArgs(fnArgs, `mcp.${binding.jsServer}.${tool.jsName}`);
          if (!parsed.ok) {
            return rejectPromiseImmediate(parsed.error);
          }
          return invokeUpstream(binding.rawServer, tool.rawName, parsed.args);
        });
        vm.defineProp(srvObj, tool.jsName, {
          value: toolFn,
          enumerable: true,
          configurable: true,
        });
        toolFn.dispose();
      }
      vm.defineProp(mcpObj, binding.jsServer, {
        value: srvObj,
        enumerable: true,
        configurable: true,
      });
      srvObj.dispose();
    }

    vm.setProp(vm.global, "mcp", mcpObj);
    mcpObj.dispose();

    // 3. Wrap in async IIFE first (so top-level `return` is valid TS) then strip TypeScript annotations
    const wrappedRaw = `(async () => {\n${code}\n})()`;
    const wrappedCode = stripTsIfNeeded(wrappedRaw);

    const evalRes = vm.evalCode(wrappedCode, "sandbox.js");
    if (evalRes.error) {
      const errVal = vm.dump(evalRes.error);
      evalRes.error.dispose();
      const errMsg =
        errVal && typeof errVal === "object" && "message" in errVal
          ? String((errVal as { message: unknown }).message)
          : String(errVal);
      return {
        ok: false,
        logs,
        error: timedOut ? `Execution timed out after ${timeoutMs}ms` : errMsg,
        metrics: buildMetrics(0),
      };
    }

    const promiseHandle = evalRes.value;
    const resolvedPromise = vm.resolvePromise(promiseHandle);
    runtime.executePendingJobs();

    let timeoutTimer: NodeJS.Timeout | undefined;
    const timeoutRace = new Promise<"__SMODE_TIMEOUT__">((resolve) => {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        resolve("__SMODE_TIMEOUT__");
      }, timeoutMs + 50);
    });

    const settledOrTimeout = await Promise.race([
      resolvedPromise,
      timeoutRace,
    ]);
    finished = true;
    if (timeoutTimer) clearTimeout(timeoutTimer);
    promiseHandle.dispose();

    if (settledOrTimeout === "__SMODE_TIMEOUT__") {
      return {
        ok: false,
        logs,
        error: `Execution timed out after ${timeoutMs}ms`,
        metrics: buildMetrics(0),
      };
    }

    if (settledOrTimeout.error) {
      const errVal = vm.dump(settledOrTimeout.error);
      settledOrTimeout.error.dispose();
      const baseMsg =
        errVal && typeof errVal === "object" && "message" in errVal
          ? String((errVal as { message: unknown }).message)
          : String(errVal);
      const shapeHint =
        !timedOut && lastToolResponseShape.tool
          ? ` [Hint: last call ${lastToolResponseShape.tool} returned shape: ${lastToolResponseShape.shape}]`
          : "";
      return {
        ok: false,
        logs,
        error: timedOut ? `Execution timed out after ${timeoutMs}ms` : `${baseMsg}${shapeHint}`,
        metrics: buildMetrics(0),
      };
    }

    let rawResult: unknown;
    let serialized: string;
    try {
      const stringified = stringifyVmHandle(settledOrTimeout.value);
      if (!stringified.ok) {
        return {
          ok: false,
          logs,
          error: `Result is not JSON-serializable: ${stringified.error}`,
          metrics: buildMetrics(0),
        };
      }
      if (stringified.json === undefined) {
        rawResult = undefined;
        serialized = "null";
      } else {
        serialized = stringified.json;
        rawResult = JSON.parse(serialized);
      }
    } catch (serializeErr) {
      const msg = serializeErr instanceof Error ? serializeErr.message : String(serializeErr);
      return {
        ok: false,
        logs,
        error: `Result is not JSON-serializable: ${msg}`,
        metrics: buildMetrics(0),
      };
    } finally {
      settledOrTimeout.value.dispose();
    }

    if (timedOut) {
      return {
        ok: false,
        logs,
        error: `Execution timed out after ${timeoutMs}ms`,
        metrics: buildMetrics(0),
      };
    }

    const multimodal = extractMultimodalContentBlocks(rawResult);
    let result = rawResult;
    let truncated = false;
    let outputBytes = Buffer.byteLength(serialized, "utf8");

    if (multimodal.length > 0 && outputBytes > maxOutputBytes) {
      const redacted = redactMultimodalForText(rawResult);
      const redactedJson = JSON.stringify(redacted ?? null);
      const redactedBytes = Buffer.byteLength(redactedJson, "utf8");
      if (redactedBytes <= maxOutputBytes) {
        result = redacted;
        outputBytes = redactedBytes;
      } else {
        truncated = true;
        const sliced = Buffer.from(redactedJson, "utf8").subarray(0, maxOutputBytes).toString("utf8");
        result =
          sliced + `\n... [output truncated from ${redactedBytes} bytes to ${maxOutputBytes} bytes]`;
        outputBytes = maxOutputBytes;
      }
    } else if (outputBytes > maxOutputBytes) {
      truncated = true;
      const sliced = Buffer.from(serialized, "utf8").subarray(0, maxOutputBytes).toString("utf8");
      result =
        sliced + `\n... [output truncated from ${outputBytes} bytes to ${maxOutputBytes} bytes]`;
      outputBytes = maxOutputBytes;
    }

    return {
      ok: true,
      result,
      ...(multimodal.length > 0 ? { multimodal } : {}),
      logs,
      ...(truncated ? { truncated: true } : {}),
      metrics: buildMetrics(outputBytes),
    };
  } finally {
    disposed = true;
    for (const { timer, handles } of activeTimers.values()) {
      clearTimeout(timer);
      for (const h of handles) {
        if (h.alive) h.dispose();
      }
    }
    activeTimers.clear();
    for (const p of pendingPromises) {
      if (p.alive) p.dispose();
    }
    pendingPromises.clear();
    hostJsonParse.dispose();
    hostJsonStringify.dispose();
    hostJsonGlobal.dispose();
    vm.dispose();
    runtime.dispose();
  }
}
