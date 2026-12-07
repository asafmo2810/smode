import type { StackServer } from "../real-world-stack.js";
import { createChromeDevtoolsMockHandlers } from "./chrome-devtools-mock.js";
import { createGithubMockHandlers } from "./github-mock.js";
import { createContext7MockHandlers, createRepomixMockHandlers } from "./repomix-context7-mock.js";
import { createSupabaseMockHandlers } from "./supabase-mock.js";

export type MockToolHandler = (args: Record<string, unknown>) => unknown;

export {
  CHROME_DEVTOOLS_FIXTURES,
  createChromeDevtoolsMockHandlers,
} from "./chrome-devtools-mock.js";
export { createGithubMockHandlers, GITHUB_FIXTURES } from "./github-mock.js";
export {
  createContext7MockHandlers,
  createRepomixMockHandlers,
  REPOMIX_CONTEXT7_FIXTURES,
} from "./repomix-context7-mock.js";
export { createSupabaseMockHandlers, SUPABASE_FIXTURES } from "./supabase-mock.js";

export function createStackServerMockHandlers(
  stackServer: StackServer,
): Record<string, MockToolHandler> {
  switch (stackServer) {
    case "supabase":
      return createSupabaseMockHandlers();
    case "chrome_devtools":
      return createChromeDevtoolsMockHandlers();
    case "github":
      return createGithubMockHandlers();
    case "repomix":
      return createRepomixMockHandlers();
    case "context7":
      return createContext7MockHandlers();
  }
}
