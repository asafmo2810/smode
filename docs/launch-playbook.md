# smode 48-hour launch playbook

**Release status as of 2 December 2026, Israel time.** GitHub shows a public repository with two stars. npm returned “Not found” for `smode`, the official registry returned zero matches for `io.github.asafmo2810/smode`, and Glama had no listing at the expected URL. Phase A opens when the npm package and official registry record are live. Record published versions, URLs and timestamps as each entry goes live. [GitHub](https://github.com/asafmo2810/smode) · [npm registry](https://registry.npmjs.org/smode) · [MCP Registry API](https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.asafmo2810%2Fsmode) · [Glama](https://glama.ai/mcp/servers/@asafmo2810/smode)

**Provisional launch window.** Tuesday, 22 December at 15:00 through Thursday, 24 December at 15:00, all Israel time (`Asia/Jerusalem`). This leaves the full warmup period. Move the entire countdown to a later Tuesday if publication, the author-written essay, or the maker’s response window slips. Use the [channel drafts](launch-copy.md), [25-second MP4](demo.mp4), [GIF](demo.gif), and [benchmark graphic](benchmark.png).

## Claims and benchmarks

Native Tool Search defers schema loading. `smode` complements it by letting the model run sequences or parallel batches of MCP calls inside one `execute` and return a filtered result. `search` supports discovery. The original configuration is backed up and `disable` restores wrapped entries for the selected scope. Claude Code, Codex, Antigravity and GitHub Copilot / VS Code are the four launch audiences in this playbook. [VS Code Tool Search overview](https://code.visualstudio.com/blogs/2026/06/17/improving-token-efficiency-in-github-copilot) · [smode README](https://github.com/asafmo2810/smode#readme)

| Claim | What the public evidence supports |
| --- | --- |
| 113.8K → 8.4K tokens, 144.9s → 55.9s, 6/6 in each run | One blind Antigravity comparison on six tasks and a 100-tool mock MCP catalog. Context was estimated, wall time was measured, and 2.6× is the ratio of the elapsed times. The baseline was regular MCP exposure. [Live benchmark](https://github.com/asafmo2810/smode/blob/5a4190d36bef386ad04c2c9f990d625b13866227/README.md#live-blind-agent-benchmark-100-tool-fake-mcp-vs-smode-antigravity-environment) |
| 315.3× average payload compression | Offline protocol workload on five scripted tasks. This is the ratio of intermediate payload bytes to output bytes in the sandbox filtering path. [Offline benchmark](https://github.com/asafmo2810/smode/blob/5a4190d36bef386ad04c2c9f990d625b13866227/README.md#offline-protocol-benchmark-smode-vs-native-mcp) |
| 7.27s → 2.73s, 62.5% lower | Estimated end-to-end time from the published 250-tool offline small-model simulation. Label it as an estimate if citing it and include the estimator behind the figures. [Offline benchmark](https://github.com/asafmo2810/smode/blob/5a4190d36bef386ad04c2c9f990d625b13866227/README.md#offline-protocol-benchmark-smode-vs-native-mcp) |

Keep the two benchmark setups explicit in charts and posts. For the essay, describe tool exposure, the six tasks, how task correctness was judged, what went into the token estimate, and the reason parallel calls can reduce model round trips. Link the public source and the exact release ref used for reproduction. Call out any configuration difference from current native Tool Search.

## A. Directory fan-out after npm and registry publication

Confirm the package owner, npm version and official record match the repository. Verify `npm view smode version license mcpName` and use a clean Node install to run `npx smode scan --scope project` and `npx smode enable --scope project --dry-run`. Search the official registry for the exact ID and verify the npm package version in the record. Keep the initial tag and the release workflow on the approved release commit. [Official registry](https://github.com/modelcontextprotocol/registry) · [Release workflow](../.github/workflows/release.yml)

| Destination | Action after the release | Evidence to log |
| --- | --- | --- |
| Glama | Search by repo first. If missing, use Add MCP Server with the public GitHub URL. Glama documents automatic import for Streamable HTTP connectors. `smode` is a repository-backed stdio server. Sign in with the repo owner’s GitHub account, claim through the listing admin, copy the real score badge and add it to public `README.md`. Review Glama build checks if the grade is pending. [Glama FAQ](https://glama.ai/mcp/faq) | Listing URL, claim status, score and README commit |
| `punkpeye/awesome-mcp-servers` | After the public README backlink is live, fork and add one alphabetical line under **Aggregators**. Include the score badge and link the upstream README backlink in the PR. [Aggregators](https://github.com/punkpeye/awesome-mcp-servers#aggregators) · [Contribution guide](https://github.com/punkpeye/awesome-mcp-servers/blob/main/CONTRIBUTING.md) · [Badge checks](https://github.com/punkpeye/awesome-mcp-servers/blob/main/.github/workflows/check-glama.yml) | PR URL and review outcome |
| GitHub MCP Registry and VS Code `@mcp` | Search both surfaces. If absent, use the GitHub partnership outreach draft from the brief. GitHub’s public announcement describes its catalog and partners. Treat the email as a route to ask about intake and log any response. [GitHub MCP Registry](https://github.com/mcp) · [GitHub announcement](https://github.blog/ai-and-ml/github-copilot/meet-the-github-mcp-registry-the-fastest-way-to-discover-mcp-servers/) | Email or verified intake route, then listing URL |
| LobeHub and API Tracker | Check by ID and repo after publication, then at H+48 and D+7. API Tracker documents that it indexes official registry records. Verify LobeHub pickup directly and use an offered free review route if necessary. [LobeHub](https://lobehub.com/mcp) · [API Tracker sources](https://www.apitracker.io/data) | Listing URLs or date of last check |
| Claude Plugin Directory, optional | Package an actual plugin with `.claude-plugin/plugin.json` and a tested install path before submitting via the portal. Confirm portal eligibility and local stdio support. [Anthropic submission guide](https://claude.com/resources/articles/build-plugins-for-claude) · [Portal](https://claude.ai/directory/manage) | Plugin install test and submission status |
| Smithery and PulseMCP | Skip Smithery’s retired hosted proxy. Check PulseMCP for pickup after directory submissions resume. [Smithery retirement notice](https://smithery.ai/future) · [PulseMCP submissions](https://www.pulsemcp.com/submit) | PulseMCP listing when available |

## B. Warmup and release checks

- **8–20 December (T−14 to T−2).** Invite a few developer peers individually to try the CLI. A private tarball from `npm pack` can start OS testing before the release. Repeat from public npm after release. Record OS, shell, Node version, client, package version and results. Use sanitized fixture configs and collect failure output privately. Organic stars are an outcome to measure. The brief’s 30–100 star range and 80+ Reddit comment karma are planning targets. Help people with real questions in r/mcp, r/ClaudeCode, r/codex and r/LocalLLaMA. Verify each community’s own participation requirements and avoid vote requests or reciprocal promotion. [r/LocalLLaMA moderator update](https://www.reddit.com/r/LocalLLaMA/comments/1su3ao4/rlocalllama_rule_updates/)
- **Smoke matrix.** Run the two npm preview commands on macOS, Linux and Windows PowerShell using a clean install. Compare config bytes or a hash before and after dry-run. On disposable configs, also exercise enable, client restart, `search`, `execute` against trusted fixtures, `disable` and restart. Record the config backup path and confirm selected MCP entries return. Log the actual Node version against the advertised minimum. Initial state for the public-package matrix is pending on all three OSes.
- **Sunday, 20 December at 15:00 (T−48h).** Publish the fully hand-written engineering essay on the author’s blog or Hashnode. Verify the live URL and track Google indexing via Search Console where available. Use the original article URL for `canonical_url` in the DEV cross-post. For r/programming, use the original engineering article only if it meets the current implementation-focused AI policy. [DEV editor guide](https://dev.to/p/editor_guide) · [r/programming moderator policy](https://www.reddit.com/r/programming/comments/1tlh5aj/announcement_weve_updated_the_rules_and_april_is/)
- **Monday, 21 December (T−1).** Check installation and media links in a signed-out session. Verify the live rules, thread and flair for each planned community. Review the launch drafts for placeholder fields and update the tracker with the final URLs. If npm or the official registry is still pending, move T0 and notify testers.

| Environment | Preflight evidence | Public npm retest |
| --- | --- | --- |
| macOS, Node 24.13.0 | A local `0.1.0` tarball passed CLI scan, byte-identical dry-run, enable with backup and rollback on a disposable Claude Code config. | Pending release |
| Linux | Awaiting a runner with the package. | Pending release |
| Windows PowerShell | Awaiting a runner with the package. | Pending release |

## C. Tuesday–Thursday launch schedule

| Israel time | Action |
| --- | --- |
| Tue 22 Dec, 15:00 (H0) | Maker posts Show HN by hand with the direct repository URL. Keep 15:00–21:00 free for technical replies. [Show HN](https://news.ycombinator.com/showhn.html) · [HN guidelines](https://news.ycombinator.com/newsguidelines.html) |
| Tue 22 Dec, 17:00–18:00 (H2–3) | Post the X video, then the two replies. Post the four-part Bluesky thread and the permitted MCP / Claude Discord, OpenAI Developer Community and Google AI Developers Forum showcases. Spread posts through the evening if busy with HN. |
| Tue 22 Dec, 19:00–21:00 (H4–6) | Publish the distinct r/mcp and r/GithubCopilot showcases and comment in the current r/ClaudeCode, r/ClaudeAI and r/codex threads if eligible. Where the scheduled thread is missing, wait for the thread. [r/codex thread guidance example](https://www.reddit.com/r/codex/comments/1wgfmpv/ai_code_sessions_lookbacks/) |
| Wed 23 Dec, 15:00–19:00 (H24–28) | Quote-post the original X video with actual shipped Day 1 fixes and verified traction. Submit the hand-written r/LocalLLaMA benchmark and the original essay link to r/programming, subject to their rules. |
| Wed 23 Dec, 17:00 → Thu 24 Dec, 15:00 (H26–48) | Submit free launch board and newsletter tips. Check all submission statuses, triage feedback, capture traffic and respond to technical questions. |
| Sat 26 Dec (outside H48) | Use the current r/javascript Showoff Saturday thread if it is live and allows project links. |

Use facts and outline bullets only for Show HN, r/LocalLLaMA, and r/programming. The maker writes the title, body, first comment, and any replies in their own words. Keep the essay and its DEV syndication hand-written. Share each community post once and avoid coordinated votes or comments. On HN, keep the original discussion active without deleting and resubmitting.

### Launch boards and newsletters

| Channel | Route and angle |
| --- | --- |
| DevHunt | Free submission, if available. Use the CLI category, short description, video and repo URL. [DevHunt](https://devhunt.org/) |
| LibHunt | Submit the public GitHub repository and select the relevant TypeScript category. [LibHunt](https://www.libhunt.com/repo/submit) |
| MCP Servers | Submit the local stdio server with package and registry URLs. Check separately for a `wong2/awesome-mcp-servers` listing. [MCP Servers](https://mcpservers.org/) · [wong2 list](https://github.com/wong2/awesome-mcp-servers) |
| Console.dev | Email `hello@console.dev` with a developer-tool pitch and the quick try command. [Console.dev](https://console.dev/) |
| Changelog News | Submit via its signed-in form, using the project link and why the release matters to developers. [Changelog form](https://changelog.com/news/submit) |
| Node Weekly and JavaScript Weekly | Use current Cooperpress editorial intake. Lead with the Node CLI for Node Weekly and JavaScript/WASM execution for JavaScript Weekly. [Cooperpress](https://cooperpress.com/) · [Node Weekly](https://nodeweekly.com/) · [JavaScript Weekly](https://javascriptweekly.com/) |
| TLDR Dev / AI | Use current editorial contact from TLDR. Lead with tool-call payloads or report methodology for the relevant edition. [TLDR](https://tldr.tech/) |
| Web Tools Weekly | Send one tool tip to Louis Lazaris through the available outlet, with the public project URL and the developer workflow. [Web Tools Weekly](https://webtoolsweekly.com/) |

## D. Days 3–30

- **Launch week.** Check issues, PRs, and posted threads daily and acknowledge reports within 24 hours. For an OS issue, request the Node version, OS/shell, client, command and sanitized output. Track the fix and link it from the original report.
- **After 100 organic stars and clean public npm runs.** Use the individual creator notes in the copy sheet. Send one personalized message each with the repo, one try command and the GIF. Check the security policy before citing it and use the product’s actual sandbox boundaries.
- **Days 7–10.** Review feedback before picking v0.2.0 scope. Candidates include per-tool policy hooks and a five-server benchmark. Check the actual state of Cursor and Windsurf adapters before describing them as future work. Bump the package, lock and official registry versions together. After the release gates pass, tag and push `v0.2.0` from the approved release commit for the OIDC workflow. Use a substantive second-wave update or a delayed Product Hunt launch.
- **At T−1, H+24, H+48, and D+7, +14, +21, +30.** Capture stars, GitHub referrers, unique cloners, npm downloads, Glama score and confirmed installation outcomes. Treat GitHub Trending as an observed outcome and use no fixed star threshold as a prediction. [GitHub traffic analytics](https://docs.github.com/en/repositories/viewing-activity-and-data-for-your-repository/viewing-traffic-to-a-repository)

| UTC timestamp | Channel or metric | Public URL or source | Status / value | Follow-up |
| --- | --- | --- | --- | --- |
| Add one row at each checkpoint | Submission, traffic, npm, GitHub or Glama | Link or analytics export | Pending, submitted, listed, declined, or measured value | Owner and next check |
