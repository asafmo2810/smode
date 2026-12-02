# Security

`smode execute` runs guest JavaScript in QuickJS WebAssembly. Guest code has no direct access to the filesystem, network, or `process.env`. The host owns upstream MCP connections and their credentials. Guest code can call the wrapped MCP tools through the `mcp` bridge and can read the data those tools return. An upstream tool may itself access files, send network requests, or return sensitive information.

Each execution runs in a worker with a separate QuickJS context, a deadline, a 32 MiB guest memory limit, and a 1 MiB guest stack limit. Returned values have a 256 KiB JSON budget and logs have a 16 KiB JSON budget. MCP image, audio, and embedded resource attachments have a separate 8 MiB budget. Timeouts and cancellation stop guest execution and cancel pending requests where possible. An upstream action may already have taken effect when execution ends.

## Approvals and prompt injection

MCP tool annotations are advisory. The client decides how to use them for display and approval. A single approval for `execute` can cover several upstream tool calls, so approval at that boundary can be coarser than native per-tool approvals.

A wrapped stack can combine the “lethal trifecta” of access to private data, exposure to untrusted content, and the ability to send data externally. A prompt injection in a tool result can influence the model's next action, including asking it to pass private data to another tool. The sandbox controls how guest code runs. The upstream credentials and tools determine what actions the guest can request.

## Operating smode

- Keep high-privilege or destructive servers in the client with `smode enable --exclude <server1,server2>`. This preserves the client's native approval workflow for those servers. Use comma-separated server names in place of the placeholder.
- Prefer least-privilege upstream credentials. Use read-only tokens when the workflow only needs reads.
- Keep registry files and config backups private. They can contain the same credentials as the original client configuration.

Report vulnerabilities privately through GitHub's Security tab when private vulnerability reporting is available for the repository.
