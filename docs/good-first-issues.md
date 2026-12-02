# Good first issues for smode — Code-Mode MCP Wrapper

Use each heading as a GitHub issue title and apply the `good first issue` label.

## Add round-trip coverage for Cursor and Windsurf MCP adapters

Cursor and Windsurf adapters already handle JSON configs. Add focused fixture tests to catch regressions when the adapters wrap and restore server entries.

- Extend [tests/adapters.test.ts](../tests/adapters.test.ts) with Cursor project and user fixtures and a Windsurf user fixture. Use temporary project and home directories.
- Include a stdio server and an HTTP server with placeholder headers, and preserve an unrelated config field.
- Verify discovery uses each client’s configured path and that `scan → enable → disable` returns each original server entry.

## Add a paginated support-ticket benchmark fixture

The benchmark covers branching, joins, and large payloads. Add a local support-ticket fixture that exercises pagination with bulky results the model can summarize.

- Start from [src/bench/mock-mcp-server.ts](../src/bench/mock-mcp-server.ts) and [src/bench/tasks.ts](../src/bench/tasks.ts).
- Build two deterministic pages of synthetic tickets with repeated tags and long descriptions.
- Define one task that returns the count of open tickets by tag across both pages. Assert the same expected answer for direct MCP and smode.
- Record the raw and returned payload sizes in the offline report. Keep the fixture independent of credentials and external services.

## Draft a per-tool allow and deny design

`--exclude` keeps an entire server under direct client control. Design a registry option for teams that need to allow or deny individual tools on a wrapped server.

- Base the design on the registry types in [src/types.ts](../src/types.ts) and the discovery and call paths in [src/upstream/manager.ts](../src/upstream/manager.ts).
- Propose rule precedence, server and tool name matching, and the default behavior for existing registries.
- Show how the same policy would apply to discovery and actual calls, including parallel calls from one `execute`.
- Include three examples and a small test matrix for maintainer review. This issue is complete with the design write-up.

## Cover Windows PowerShell paths in VS Code MCP config tests

Windows users can have spaces in their profile or working directory and in arguments passed to `pwsh.exe`. Add coverage for config discovery and config round-tripping.

- Use a temporary profile fixture with an `APPDATA` override and a VS Code User config under `Code\User\mcp.json`.
- Add a stdio entry with a full `pwsh.exe` path, an array of arguments containing spaces, and a Windows-style `cwd`.
- Verify that enable and disable preserve the command and each argument as separate fields. Confirm that the temporary profile is the only profile used by the test.
- Put platform-specific discovery assertions behind a Windows test condition. Keep config round-trip assertions runnable on every platform.
