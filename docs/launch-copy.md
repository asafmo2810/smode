# smode launch copy

Use after npm and the official registry are live. Replace fields in square brackets with verified values, and check each current channel’s rules and posting surface. The media and timing are in the [launch playbook](launch-playbook.md).

## Hand-written channels

- **Show HN** — Direct GitHub repo URL. Title facts for the maker to phrase by hand include the project name, configured MCP servers, two tools, and QuickJS/WASM. Three first-comment topics are intermediate payload size and cross-client differences, compact discovery and parallel calls in `execute`, and a reproducible benchmark plus a question about write-tool approval. For ranking, describe reciprocal rank fusion only for the documented mode exercised in the demo. Include how `disable` restores entries. A 100-tool benchmark catalog is a workload size. Claims about client caps need client-specific sources. [Show HN guidelines](https://news.ycombinator.com/showhn.html)
- **Engineering blog and r/programming** — Outline the tool schema and tool result lifecycles, the call bridge, scheduling independent calls, output byte accounting, and the design tradeoffs. Explain the six-task Antigravity comparison and separate the offline estimate from measured wall time. Link the author-written implementation article. Use the same hand-written body and original `canonical_url` when cross-posting to DEV. [Moderator policy](https://www.reddit.com/r/programming/comments/1tlh5aj/announcement_weve_updated_the_rules_and_april_is/) · [DEV editor guide](https://dev.to/p/editor_guide)
- **r/LocalLLaMA** — Lead facts for the maker are the estimated 7.27s → 2.73s on the offline 250-tool workload, the simulation assumptions and the difference between context savings and time savings. Include upstream output size, model and hardware if running a real local follow-up, context window, pass criteria and creator disclosure. Review the current self-promotion and participation rules. [Moderator rules update](https://www.reddit.com/r/LocalLLaMA/comments/1su3ao4/rlocalllama_rule_updates/)

## Warmup invitation

> I’m looking for feedback on a local CLI that wraps a project’s MCP servers. If you have a few minutes on [OS/shell], would you run `npx smode scan --scope project` and `npx smode enable --scope project --dry-run` in a test project? The dry run should leave the config unchanged. Node version, client and a sanitized error are enough if something breaks. Thanks for trying it.

## X

**Root with native MP4, zero links**

> Tool Search defers schemas. smode filters intermediate MCP results and batches calls. In a 100-tool mock catalog, both Antigravity runs got 6/6. Estimated context fell 113.8K → 8.4K (−92.6%) and time fell 144.9s → 55.9s (2.6×). One-command rollback.

**Reply 1**

> GitHub https://github.com/asafmo2810/smode\
> Try `npx smode scan` and `npx smode enable --scope project --dry-run`. Node.js 22+, MIT.

**Reply 2, attach benchmark PNG**

> `execute` runs in QuickJS WASM. Wrapped servers still have the permissions you gave them. Keep write-capable servers outside the wrapper with `--exclude` when you want separate approval. The chart compares six tasks on a 100-tool mock catalog.

**Day 2 quote-post of the root**

> Since yesterday’s demo, I shipped [fix and version/PR] after [sanitized report]. [Verified traction or reproducible result]. Try it with `npx smode enable --scope project --dry-run`. [Release link]

## Bluesky

**1 of 4, attach native MP4**

> MCP Tool Search defers schemas. smode adds a place to filter tool results and batch calls before they return to the model. It wraps configured servers behind search and execute, with QuickJS WASM running the code. Here’s the project-scope flow.

**2 of 4, attach benchmark PNG**

> One live Antigravity comparison, six tasks, 100 mock tools. Both runs passed 6/6. Estimated context was 113.8K → 8.4K tokens. Measured wall time was 144.9s → 55.9s.

**3 of 4**

> Try `npx smode scan` and `npx smode enable --scope project --dry-run`. Works with Claude Code, Codex, Antigravity and VS Code/Copilot configs. Node 22+, MIT. https://github.com/asafmo2810/smode

**4 of 4**

> `execute` has no direct filesystem, network or environment access. Upstream MCP calls use the server’s own permissions. `--exclude` keeps selected servers outside the wrapper. `npx smode disable --scope project` restores the wrapped entries.

**Graphic alt text**

> Six tasks against 100 mock MCP tools, both Antigravity runs passed all six. Estimated context fell from 113.8K to 8.4K tokens. Measured wall time fell from 144.9 to 55.9 seconds.

## Official communities

**Model Context Protocol Discord** — Use the designated showcase channel if available. [MCP community](https://discord.com/invite/model-context-protocol-1312302100125843476)

> I’m the maker of smode, a local stdio MCP server that presents configured upstream tools through `search` and `execute`. I’m interested in how others expose approvals when one `execute` dispatches several tool calls. If you’ve built a similar bridge, I’d love to hear where you put that policy. Demo and source https://github.com/asafmo2810/smode

**Claude Developers Discord** — Use the designated developer projects channel where eligible.

> I built smode to aggregate large MCP tool results before Claude Code has to read them. Tool Search can keep schemas deferred. The QuickJS wrapper handles the separate problem of selecting fields and batching calls after discovery. If you use project MCP configs, `npx smode enable --client claude --scope project --dry-run` previews the change. https://github.com/asafmo2810/smode

**OpenAI Developer Community** — Use the appropriate Codex/community category after checking the rules. [Forum guidelines](https://community.openai.com/guidelines)

> I maintain smode, a local MCP wrapper with a Codex TOML adapter. I’m testing a workflow where an agent fetches a list, looks up owners in parallel and returns a small result in one `execute` call. The project-scope adapter backs up `.codex/config.toml` before changing entries and supports rollback. I’d appreciate feedback from developers running multiple servers in Codex. https://github.com/asafmo2810/smode

**Google AI Developers Forum** — Use the current Antigravity showcase or approved category. [Google AI Developers Forum](https://discuss.ai.google.dev/)

> I ran six tasks in Antigravity against the same 100-tool mock catalog with regular MCP and with my smode wrapper. Both runs passed all six. Wall time fell from 144.9s to 55.9s in this comparison. I’d like feedback on the benchmark setup, especially which real Antigravity workflows would make good follow-up cases. https://github.com/asafmo2810/smode

## Reddit

**r/mcp · Showcase flair** — Use this draft as background for a creator-written final post with a substantive technical detail or result you reproduced. The rules require creator disclosure and restrict AI-generated promotional content. [r/mcp rules](https://www.reddit.com/r/mcp/#subreddit-rules)

> I made smode to keep bulky intermediate MCP results out of the model context. It discovers tool signatures through `search` and filters or batches calls inside QuickJS WASM through `execute`. I tried the same six tasks in Antigravity with a 100-tool mock catalog. Both setups passed 6/6, with 144.9s vs. 55.9s elapsed in that run.
>
> To inspect what it would wrap in your project, run `npx smode enable --scope project --dry-run`. I’d appreciate feedback on how you handle per-call approval when sandbox code chains several upstream calls. Repo and methodology https://github.com/asafmo2810/smode

**r/ClaudeCode · Weekly Showcase** — Add one factual sentence about how Claude Code was used to build or test the project, if applicable. Mention `alwaysLoad`, headless `-p` or Bedrock only after testing that client configuration. The release’s VS Code adapter is a separate path. [Weekly Showcase example](https://www.reddit.com/r/ClaudeCode/comments/1y95wv2/weekly_showcase_thread_what_are_you_building_with/)

> I built smode for cases where Claude Code gets a big response from an MCP server and needs only a few fields. It can also fetch independent records together with `Promise.all`. The same wrapper has a VS Code/Copilot adapter. For a Claude project, `npx smode enable --client claude --scope project --dry-run` shows which entries would move. I’m interested in how this fits your native Tool Search setup, particularly which servers you prefer to keep individually visible. https://github.com/asafmo2810/smode

Optional sentence after verifying the published adapter and host behavior: “The Claude adapter uses `alwaysLoad` for the gateway so its two tools stay visible while Claude defers other eligible tools.” Add any tested `-p` or Bedrock configuration as a specific setup with the relevant version. [Claude Code MCP configuration](https://code.claude.com/docs/en/mcp)

**r/ClaudeAI · Claude Project Showcase Discussion Hub** — Use the current hub and fill in applicable Rule 7 disclosures, including verified Claude involvement. Attach the GIF if the hub permits it. [Showcase hub example](https://www.reddit.com/r/ClaudeAI/comments/1y7ki1t/claude_project_showcase_discussion_hub_updated_on/)

> - I made smode to reduce the size of intermediate tool results in Claude Code.
> - The local MCP wrapper exposes two tools for discovery and execution.
> - QuickJS runs the code locally and upstream servers retain their own permissions.
> - `npx smode enable --client claude --scope project --dry-run` previews config changes.
> - It’s MIT licensed. Source and demo https://github.com/asafmo2810/smode

**r/codex · Show-Us-What-You-Built thread**

> I’m the maker of smode. Codex can use it to turn an N+1 MCP lookup into one `execute` call: list the items, fetch owners concurrently, then return counts. The adapter makes a backup of `.codex/config.toml` before wrapping the entries. `npx smode disable --client codex --scope project` restores them. I’d like to compare which Codex workflows actually benefit from fewer model round trips. https://github.com/asafmo2810/smode

**r/GithubCopilot · Showcase** — Include [a verified Copilot experience and server count] before posting. The Copilot CLI adapter writes `deferTools: "never"`. Include the effect in the post after confirming it with your CLI version. Showcase eligibility centers on actual Copilot use. [Moderator rule example](https://www.reddit.com/r/GithubCopilot/comments/1y5ixz4/removed/)

> I built a wrapper for testing multi-server MCP workflows in VS Code and Copilot. [Describe the five-server Copilot setup, the task, and what changed in the tool picker or execution.] With smode installed, the wrapper handles discovery and execution, and each client can still call servers excluded from the wrapper. If you want to see the diff in a test workspace, use `npx smode enable --client copilot --scope project --dry-run`. https://github.com/asafmo2810/smode

**r/javascript · Showoff Saturday thread** — Use the current weekly thread and include the source. [r/javascript](https://www.reddit.com/r/javascript/)

> I made smode, a TypeScript CLI for Node 22+ that loads a QuickJS WASM runtime and bridges asynchronous calls to locally configured MCP servers. I’m interested in how other JavaScript developers structure async host callbacks, timeouts and cleanup at a WASM boundary. The repo has the bridge code and an offline benchmark you can run. https://github.com/asafmo2810/smode

## Directory and launch board submissions

**Short description**

> Local MCP wrapper that filters intermediate tool results and batches calls through two QuickJS WASM tools.

**`punkpeye/awesome-mcp-servers` entry and PR body** — Use the Aggregators section and verify the README backlink. Substitute the badge markup as issued by Glama.

```markdown
- [asafmo2810/smode](https://github.com/asafmo2810/smode) [GLAMA BADGE MARKUP] 📇 🏠 - Local MCP wrapper that discovers tools and runs parallel calls through QuickJS WASM across multiple clients.
```

> Adds smode to Aggregators in alphabetical order. smode is an MIT-licensed local stdio MCP wrapper with `search` and `execute`. The Glama listing and score are at [listing URL]. The public project README includes the Glama backlink at [README permalink].

**GitHub Registry inquiry · `partnerships@github.com` from the brief**

**Subject** — MCP Registry inclusion inquiry for smode

> Hi GitHub MCP Registry team,
>
> I maintain smode, an MIT-licensed local stdio wrapper for MCP servers in environments including VS Code and Copilot. The official registry ID is `io.github.asafmo2810/smode` and the package is `smode` on npm.
>
> It complements deferred tool discovery by filtering intermediate results and batching upstream calls in QuickJS WASM. In a six-task Antigravity comparison with 100 mock tools, both paths passed all six. Estimated context dropped from 113.8K to 8.4K tokens, and measured wall time from 144.9s to 55.9s.
>
> Could you point me to the current inclusion process for GitHub’s MCP Registry and VS Code discovery? Repo and benchmark https://github.com/asafmo2810/smode. Official registry record [URL].
>
> Thanks,\
> [Maker name]

**DevHunt**

> smode wraps the MCP servers already configured for your coding agent. Search for tools, run several MCP calls inside QuickJS WASM and return just the result you need. Start with `npx smode enable --scope project --dry-run`. MIT, Node 22+.

**LibHunt**

> TypeScript CLI and stdio MCP server for compact tool discovery, local result filtering, and parallel calls across Claude Code, Codex, Antigravity and Copilot configs. MIT. https://github.com/asafmo2810/smode

**MCP Servers**

> smode is an installable stdio MCP wrapper for existing local client configurations. Its `search` tool exposes compact signatures, and `execute` runs asynchronous code in QuickJS WASM. npm `smode`. Registry `io.github.asafmo2810/smode`. Repo https://github.com/asafmo2810/smode

## Editorial tips

**Console.dev · `hello@console.dev`**

> I maintain smode, a local CLI for keeping intermediate MCP payloads small. The easiest way to evaluate it is `npx smode enable --scope project --dry-run` in a project with MCP servers. It’s MIT and runs on Node 22+. The repo includes the demo and a six-task comparison. https://github.com/asafmo2810/smode

**Changelog News**

> smode makes MCP result filtering and multi-step calls available through a local two-tool wrapper. The useful part for developers is the QuickJS host bridge and the ability to try the config migration in a dry run. The source and a reproducible offline suite are public. https://github.com/asafmo2810/smode

**Node Weekly**

> smode is a Node 22+ CLI for previewing and wrapping MCP client configs. It ships a local stdio daemon and uses QuickJS WASM for asynchronous orchestration, including parallel calls with `Promise.all`. Repo and bench command https://github.com/asafmo2810/smode

**JavaScript Weekly**

> smode is an MIT TypeScript project that runs short scripts in QuickJS WASM, maps async host calls to MCP tools, and sends a compact result back to the agent. The execution bridge and offline benchmark are in the repo. https://github.com/asafmo2810/smode

**TLDR Dev / AI**

> A six-task live Antigravity comparison kept accuracy at 6/6 while dropping wall time from 144.9s to 55.9s on a 100-tool mock catalog. smode is the MIT wrapper behind the comparison. It batches calls in a local WASM runtime and filters tool responses before they return to the model. https://github.com/asafmo2810/smode

**Web Tools Weekly**

> Tool tip for Louis: smode is an MIT Node CLI that turns existing MCP configs into a two-tool local wrapper, with preview and rollback for the config changes. https://github.com/asafmo2810/smode

## Individual creator outreach

Send after the stars and package-smoke gates. Add the verified public GIF link in each note and use the creator’s published contact route.

**Simon Willison**

> I built an MCP bridge with a synchronous QuickJS WASM runtime for tool orchestration.\
> I’d value your feedback on the safeguards in `SECURITY.md` for stacks that mix private data, untrusted content and write-capable tools.\
> `npx smode enable --scope project --dry-run`\
> Source and GIF https://github.com/asafmo2810/smode · [GIF link]

**IndyDevDan**

> I built smode for Claude Code workflows where tool responses crowd the context.\
> It filters payloads locally and bundles independent lookups into one execution. I’d be curious which context-engineering workflow you’d test first.\
> `npx smode enable --client claude --scope project --dry-run`\
> Source and GIF https://github.com/asafmo2810/smode · [GIF link]

**Cole Medin**

> I’m testing smode with stacks that have multiple MCP servers connected.\
> I’d value your take on a realistic five-server benchmark, especially the tasks you would use to measure orchestration and check correctness.\
> `npx smode scan --scope project`\
> Source and GIF https://github.com/asafmo2810/smode · [GIF link]

**Matt Pocock**

> I built a TypeScript MCP wrapper with compact signatures and an async QuickJS WASM bridge.\
> I’m interested in whether the discovery output is readable and useful in a Claude Code workflow.\
> `npx smode enable --client claude --scope project --dry-run`\
> Source and GIF https://github.com/asafmo2810/smode · [GIF link]

**Theo**

> I built smode to test how much tool response processing can move inside one MCP call.\
> The repo shows a six-task head-to-head with estimated tokens, measured time, and identical pass counts. I’d appreciate feedback on the baseline.\
> `npx smode bench --mode offline`\
> Source and GIF https://github.com/asafmo2810/smode · [GIF link]
