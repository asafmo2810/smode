import os from "node:os";
import { mergeToolPolicies } from "../policy.js";
import { getDefaultRegistryPath, loadRegistry } from "../registry.js";
import { SandboxExecuteResult } from "../sandbox/quickjs.js";
import { executeInWorker } from "../sandbox/worker-executor.js";
import { ConfigScope, ToolPolicy, UpstreamServerConfig } from "../types.js";
import { UpstreamManager } from "../upstream/manager.js";

export interface RunScriptOptions {
  code: string;
  scopes?: ConfigScope[];
  registryPath?: string;
  servers?: Record<string, UpstreamServerConfig>;
  policy?: ToolPolicy;
  timeoutMs?: number;
  connectTimeoutMs?: number;
  cwd?: string;
  homeDir?: string;
}

export async function runSandboxScript(opts: RunScriptOptions): Promise<SandboxExecuteResult> {
  if (!opts.code.trim()) {
    throw new Error("No code provided to run.");
  }

  const cwd = opts.cwd ?? process.cwd();
  const homeDir = opts.homeDir ?? os.homedir();
  const configs: Record<string, UpstreamServerConfig> = Object.create(null);
  let effectivePolicy: ToolPolicy | undefined;

  if (opts.servers) {
    effectivePolicy = opts.policy;
    Object.assign(configs, opts.servers);
  } else if (opts.registryPath) {
    const reg = await loadRegistry(opts.registryPath);
    for (const [name, entry] of Object.entries(reg.servers)) {
      configs[name] = entry.config;
    }
    effectivePolicy = mergeToolPolicies(reg.policy, opts.policy);
  } else {
    const scopes: ConfigScope[] =
      opts.scopes && opts.scopes.length > 0 ? opts.scopes : ["project", "global"];
    for (const scope of scopes) {
      const regPath = getDefaultRegistryPath(scope, cwd, homeDir);
      const reg = await loadRegistry(regPath, scope);
      for (const [name, entry] of Object.entries(reg.servers)) {
        if (!Object.hasOwn(configs, name)) {
          configs[name] = entry.config;
        }
      }
      effectivePolicy = mergeToolPolicies(effectivePolicy, reg.policy);
    }
    effectivePolicy = mergeToolPolicies(effectivePolicy, opts.policy);
  }

  const upstream = new UpstreamManager(configs, {
    connectTimeoutMs: opts.connectTimeoutMs,
    policy: effectivePolicy,
  });

  try {
    return await executeInWorker(opts.code, upstream, opts.timeoutMs, new AbortController().signal);
  } finally {
    await upstream.closeAll();
  }
}
