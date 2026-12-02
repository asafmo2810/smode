import { describe, expect, it } from "vitest";
import packageMetadata from "../package.json";
import serverMetadata from "../server.json";

describe("release metadata", () => {
  it("uses matching npm and MCP Registry versions and names", () => {
    const serverPackage = serverMetadata.packages[0];
    expect(serverMetadata.version).toBe(packageMetadata.version);
    expect(serverPackage.version).toBe(packageMetadata.version);
    expect(serverMetadata.name).toBe(packageMetadata.mcpName);
    expect(serverPackage.identifier).toBe(packageMetadata.name);
  });

  it("uses an ASCII description within the MCP Registry's character limit", () => {
    expect(serverMetadata.description.length).toBeLessThanOrEqual(100);
    expect(serverMetadata.description).not.toMatch(/[^\x00-\x7f]/);
  });
});
