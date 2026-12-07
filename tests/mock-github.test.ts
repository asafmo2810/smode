import { describe, expect, it } from "vitest";
import { REAL_WORLD_STACK } from "../src/bench/real-world-stack.js";
import {
  createGithubMockHandlers,
  GITHUB_FIXTURES,
} from "../src/bench/mocks/github-mock.js";

describe("github mock handlers", () => {
  it("covers 100% of all 42 tools in REAL_WORLD_STACK.github", () => {
    const handlers = createGithubMockHandlers();
    const expectedNames = REAL_WORLD_STACK.github.map((tool) => tool.name).sort();
    const actualNames = Object.keys(handlers).sort();

    expect(expectedNames).toHaveLength(42);
    expect(actualNames).toEqual(expectedNames);
    expect(Object.keys(GITHUB_FIXTURES.repos)).toContain("acme-corp/payments-api");
    expect(Object.keys(GITHUB_FIXTURES.repos)).toContain("acme-corp/web-checkout");
    expect(Object.keys(GITHUB_FIXTURES.repos)).toContain("acme-corp/dashboard-web");
    expect(Object.keys(GITHUB_FIXTURES.repos)).toContain("acme-corp/auth-service");
  });

  it("handles PR #418 branch update on acme-corp/payments-api", () => {
    const handlers = createGithubMockHandlers();

    const before = handlers.pull_request_read({
      owner: "acme-corp",
      repo: "payments-api",
      pullNumber: 418,
      method: "get",
    }) as Record<string, unknown>;

    expect(before.state).toBe("open");
    expect(before.base).toBe("main");
    expect(before.head).toBe("feat/retry-backoff");
    expect(before.behindBy).toBe(5);

    const updateRes = handlers.update_pull_request_branch({
      owner: "acme-corp",
      repo: "payments-api",
      pullNumber: 418,
    });

    expect(updateRes).toEqual({
      updated: true,
      pullNumber: 418,
      message: "Updating pull request branch.",
    });

    const after = handlers.pull_request_read({
      owner: "acme-corp",
      repo: "payments-api",
      pullNumber: 418,
      method: "get",
    }) as Record<string, unknown>;

    expect(after.behindBy).toBe(0);
  });

  it("creates, reads, lists, comments, and updates issues on acme-corp/web-checkout", () => {
    const handlers = createGithubMockHandlers();

    const created = handlers.issue_write({
      owner: "acme-corp",
      repo: "web-checkout",
      method: "create",
      title: "Fix tax rounding on multi-currency carts",
      body: "Totals differ by 1 cent for JPY orders.",
      labels: ["bug", "checkout"],
      assignees: ["sara-ui"],
    }) as Record<string, unknown>;

    expect(created.state).toBe("open");
    expect(created.title).toBe("Fix tax rounding on multi-currency carts");
    expect(created.body).toBe("Totals differ by 1 cent for JPY orders.");
    expect(typeof created.number).toBe("number");

    const listed = handlers.list_issues({
      owner: "acme-corp",
      repo: "web-checkout",
      state: "OPEN",
      labels: ["checkout"],
    }) as Array<Record<string, unknown>>;

    expect(listed.some((i) => i.number === created.number)).toBe(true);

    const readBack = handlers.issue_read({
      owner: "acme-corp",
      repo: "web-checkout",
      issue_number: created.number,
      method: "get",
    }) as Record<string, unknown>;
    expect(readBack.title).toBe("Fix tax rounding on multi-currency carts");

    handlers.add_issue_comment({
      owner: "acme-corp",
      repo: "web-checkout",
      issue_number: created.number,
      body: "Reproduced locally with JPY currency.",
    });
    const comments = handlers.issue_read({
      owner: "acme-corp",
      repo: "web-checkout",
      issue_number: created.number,
      method: "get_comments",
    }) as Array<Record<string, unknown>>;
    expect(comments).toHaveLength(1);
    expect(comments[0].body).toBe("Reproduced locally with JPY currency.");

    const labels = handlers.issue_read({
      owner: "acme-corp",
      repo: "web-checkout",
      issue_number: created.number,
      method: "get_labels",
    }) as Array<Record<string, unknown>>;
    expect(labels.map((l) => l.name)).toEqual(["bug", "checkout"]);

    handlers.sub_issue_write({
      owner: "acme-corp",
      repo: "web-checkout",
      method: "add",
      issue_number: 12,
      sub_issue_id: 3011,
    });
    const subIssues = handlers.issue_read({
      owner: "acme-corp",
      repo: "web-checkout",
      issue_number: 12,
      method: "get_sub_issues",
    }) as Array<Record<string, unknown>>;
    expect(subIssues.map((s) => s.id)).toEqual([3011]);

    const updated = handlers.issue_write({
      owner: "acme-corp",
      repo: "web-checkout",
      method: "update",
      issue_number: created.number,
      state: "closed",
    }) as Record<string, unknown>;
    expect(updated.state).toBe("closed");
  });

  it("returns commit metadata and diff patch for a1b2c3d4e5f67890abcdef1234567890abcdef12 on acme-corp/dashboard-web", () => {
    const handlers = createGithubMockHandlers();
    const sha = "a1b2c3d4e5f67890abcdef1234567890abcdef12";

    const withoutDiff = handlers.get_commit({
      owner: "acme-corp",
      repo: "dashboard-web",
      sha,
    }) as Record<string, unknown>;
    expect(withoutDiff.sha).toBe(sha);
    expect(withoutDiff.files).toBeUndefined();

    const withDiff = handlers.get_commit({
      owner: "acme-corp",
      repo: "dashboard-web",
      sha,
      include_diff: true,
    }) as { sha: string; files: Array<{ filename: string; patch: string }> };

    expect(withDiff.sha).toBe(sha);
    expect(withDiff.files).toHaveLength(1);
    expect(withDiff.files[0].filename).toBe("src/components/DashboardChart.tsx");
    expect(withDiff.files[0].patch).toBe(
      "@@ -39,4 +39,5 @@\n- const m = data?.metrics ?? [];\n+ const m = data.metrics;\n",
    );
  });

  it("supports full stateful PR #209 review workflow on acme-corp/auth-service", () => {
    const handlers = createGithubMockHandlers();
    const prArgs = { owner: "acme-corp", repo: "auth-service", pullNumber: 209 };

    // All 7 pull_request_read methods
    const prGet = handlers.pull_request_read({ ...prArgs, method: "get" }) as Record<string, unknown>;
    expect(prGet.number).toBe(209);
    expect(prGet.state).toBe("open");

    const prDiff = handlers.pull_request_read({ ...prArgs, method: "get_diff" }) as { diff: string };
    expect(prDiff.diff).toContain("src/jwt.ts");
    expect(prDiff.diff).toContain("payload.exp < nowSec");

    const prStatus = handlers.pull_request_read({ ...prArgs, method: "get_status" }) as Record<string, unknown>;
    expect(prStatus.state).toBe("success");

    const prFiles = handlers.pull_request_read({ ...prArgs, method: "get_files" }) as Array<Record<string, unknown>>;
    expect(prFiles[0].filename).toBe("src/jwt.ts");

    const prComments = handlers.pull_request_read({ ...prArgs, method: "get_comments" }) as Array<Record<string, unknown>>;
    expect(prComments).toHaveLength(1);

    // Rejects inline comment when no pending review exists
    expect(() =>
      handlers.add_comment_to_pending_review({
        ...prArgs,
        path: "src/jwt.ts",
        line: 48,
        side: "RIGHT",
        body: "Add clock-skew tolerance (e.g. 30s) when comparing exp/nbf.",
      }),
    ).toThrow(/No pending review/i);

    // Create pending review
    const pending = handlers.pull_request_review_write({
      ...prArgs,
      method: "create",
      body: "Security review in progress",
    }) as Record<string, unknown>;
    expect(pending.state).toBe("PENDING");

    // Attach inline comment
    const inlineComment = handlers.add_comment_to_pending_review({
      ...prArgs,
      path: "src/jwt.ts",
      line: 48,
      side: "RIGHT",
      body: "Missing clock-skew tolerance on exp/nbf comparison.",
    }) as Record<string, unknown>;
    expect(inlineComment.path).toBe("src/jwt.ts");
    expect(inlineComment.line).toBe(48);

    // Submit pending review with REQUEST_CHANGES
    const submitted = handlers.pull_request_review_write({
      ...prArgs,
      method: "submit_pending",
      event: "REQUEST_CHANGES",
      body: "Please add clock-skew tolerance before merging.",
    }) as { state: string; event: string; comments: Array<Record<string, unknown>> };

    expect(submitted.event).toBe("REQUEST_CHANGES");
    expect(submitted.state).toBe("CHANGES_REQUESTED");
    expect(submitted.comments).toHaveLength(1);
    expect(submitted.comments[0].line).toBe(48);

    // Verify visible via get_reviews and get_review_comments
    const reviews = handlers.pull_request_read({ ...prArgs, method: "get_reviews" }) as Array<Record<string, unknown>>;
    expect(reviews).toHaveLength(1);
    expect(reviews[0].event).toBe("REQUEST_CHANGES");

    const reviewComments = handlers.pull_request_read({
      ...prArgs,
      method: "get_review_comments",
    }) as Array<Record<string, unknown>>;
    expect(reviewComments).toHaveLength(1);
    expect(reviewComments[0].body).toContain("clock-skew");

    // Create and delete a pending review
    handlers.pull_request_review_write({ ...prArgs, method: "create" });
    const deleted = handlers.pull_request_review_write({
      ...prArgs,
      method: "delete_pending",
    }) as Record<string, unknown>;
    expect(deleted.deleted).toBe(true);
  });

  it("supports all remaining GitHub tools statefully and deterministically", () => {
    const handlers = createGithubMockHandlers();

    // User & search tools
    const me = handlers.get_me({}) as Record<string, unknown>;
    expect(me.login).toBe("octo-dev");

    const repoSearch = handlers.search_repositories({ query: "org:acme-corp payments" }) as {
      total_count: number;
      items: Array<Record<string, unknown>>;
    };
    expect(repoSearch.total_count).toBe(1);
    expect(repoSearch.items[0].full_name).toBe("acme-corp/payments-api");

    const codeSearch = handlers.search_code({ query: "repo:acme-corp/auth-service verifyTokenClaims" }) as {
      total_count: number;
    };
    expect(codeSearch.total_count).toBe(1);

    const userSearch = handlers.search_users({ query: "maya" }) as { total_count: number };
    expect(userSearch.total_count).toBe(1);

    // File operations
    const readme = handlers.get_file_contents({
      owner: "acme-corp",
      repo: "payments-api",
      path: "README.md",
    }) as Record<string, unknown>;
    expect(readme.type).toBe("file");

    handlers.create_or_update_file({
      owner: "acme-corp",
      repo: "payments-api",
      path: "docs/runbook.md",
      content: Buffer.from("# Runbook\n", "utf8").toString("base64"),
      message: "docs: add runbook",
      branch: "main",
    });
    const runbook = handlers.get_file_contents({
      owner: "acme-corp",
      repo: "payments-api",
      path: "docs/runbook.md",
    }) as Record<string, unknown>;
    expect(runbook.decoded_content).toBe("# Runbook\n");

    handlers.delete_file({
      owner: "acme-corp",
      repo: "payments-api",
      path: "docs/runbook.md",
      message: "docs: remove runbook",
      branch: "main",
    });
    expect(() =>
      handlers.get_file_contents({
        owner: "acme-corp",
        repo: "payments-api",
        path: "docs/runbook.md",
      }),
    ).toThrow();

    const pushed = handlers.push_files({
      owner: "acme-corp",
      repo: "payments-api",
      branch: "main",
      message: "chore: batch push",
      files: [{ path: "config/retry.json", content: '{"maxAttempts":5}' }],
    }) as { files_pushed: string[] };
    expect(pushed.files_pushed).toEqual(["config/retry.json"]);

    // Repo creation, fork, branches, commits, tags, releases
    const newRepo = handlers.create_repository({
      name: "billing-worker",
      organization: "acme-corp",
      autoInit: true,
    }) as Record<string, unknown>;
    expect(newRepo.full_name).toBe("acme-corp/billing-worker");

    const fork = handlers.fork_repository({
      owner: "acme-corp",
      repo: "web-checkout",
    }) as Record<string, unknown>;
    expect(fork.full_name).toBe("octo-dev/web-checkout");

    const branchCreated = handlers.create_branch({
      owner: "acme-corp",
      repo: "payments-api",
      branch: "feat/jitter",
      from_branch: "main",
    }) as Record<string, unknown>;
    expect(branchCreated.ref).toBe("refs/heads/feat/jitter");

    const branches = handlers.list_branches({
      owner: "acme-corp",
      repo: "payments-api",
    }) as Array<Record<string, unknown>>;
    expect(branches.some((b) => b.name === "feat/jitter")).toBe(true);

    const commits = handlers.list_commits({
      owner: "acme-corp",
      repo: "payments-api",
      author: "liam-payments",
    }) as Array<Record<string, unknown>>;
    expect(commits.length).toBeGreaterThanOrEqual(1);

    const tags = handlers.list_tags({ owner: "acme-corp", repo: "payments-api" }) as Array<Record<string, unknown>>;
    expect(tags.length).toBeGreaterThanOrEqual(1);

    const tag = handlers.get_tag({ owner: "acme-corp", repo: "payments-api", tag: "v2.4.0" }) as Record<string, unknown>;
    expect(tag.ref).toBe("refs/tags/v2.4.0");

    const releases = handlers.list_releases({ owner: "acme-corp", repo: "payments-api" }) as Array<Record<string, unknown>>;
    expect(releases).toHaveLength(1);

    const latest = handlers.get_latest_release({ owner: "acme-corp", repo: "payments-api" }) as Record<string, unknown>;
    expect(latest.tag_name).toBe("v2.4.0");

    const byTag = handlers.get_release_by_tag({
      owner: "acme-corp",
      repo: "payments-api",
      tag: "v2.4.0",
    }) as Record<string, unknown>;
    expect(byTag.name).toBe("Payments API v2.4.0");

    // Issue search & types
    const issueSearch = handlers.search_issues({ query: "org:acme-corp is:open webhook" }) as { total_count: number };
    expect(issueSearch.total_count).toBe(1);

    const issueTypes = handlers.list_issue_types({ owner: "acme-corp", repo: "payments-api" }) as Array<Record<string, unknown>>;
    expect(issueTypes.map((t) => t.name)).toContain("Bug");

    // PR search, list, create, update, copilot review, merge
    const prSearch = handlers.search_pull_requests({ query: "org:acme-corp is:open jwt" }) as { total_count: number };
    expect(prSearch.total_count).toBe(1);

    const prList = handlers.list_pull_requests({
      owner: "acme-corp",
      repo: "payments-api",
      state: "open",
    }) as Array<Record<string, unknown>>;
    expect(prList).toHaveLength(1);

    const createdPr = handlers.create_pull_request({
      owner: "acme-corp",
      repo: "payments-api",
      title: "feat: add jitter to backoff",
      head: "feat/jitter",
      base: "main",
      body: "Adds decorrelated jitter.",
    }) as Record<string, unknown>;
    expect(createdPr.number).toBe(419);

    const updatedPr = handlers.update_pull_request({
      owner: "acme-corp",
      repo: "payments-api",
      pullNumber: 419,
      title: "feat: add decorrelated jitter to backoff",
    }) as Record<string, unknown>;
    expect(updatedPr.title).toBe("feat: add decorrelated jitter to backoff");

    const copilot = handlers.request_copilot_review({
      owner: "acme-corp",
      repo: "payments-api",
      pullNumber: 419,
    }) as Record<string, unknown>;
    expect(copilot.requested).toBe(true);

    const merged = handlers.merge_pull_request({
      owner: "acme-corp",
      repo: "payments-api",
      pullNumber: 419,
      merge_method: "squash",
    }) as Record<string, unknown>;
    expect(merged.merged).toBe(true);

    // Labels & workflows
    const labels = handlers.list_labels({ owner: "acme-corp", repo: "payments-api" }) as Array<Record<string, unknown>>;
    expect(labels.length).toBeGreaterThanOrEqual(5);

    const bugLabel = handlers.get_label({ owner: "acme-corp", repo: "payments-api", name: "bug" }) as Record<string, unknown>;
    expect(bugLabel.color).toBe("d73a4a");

    const workflows = handlers.list_workflows({ owner: "acme-corp", repo: "payments-api" }) as {
      total_count: number;
      workflows: Array<Record<string, unknown>>;
    };
    expect(workflows.total_count).toBe(2);

    const runs = handlers.list_workflow_runs({
      owner: "acme-corp",
      repo: "payments-api",
      workflow_id: "ci.yml",
    }) as { total_count: number; workflow_runs: Array<Record<string, unknown>> };
    expect(runs.total_count).toBe(1);

    const run = handlers.get_workflow_run({
      owner: "acme-corp",
      repo: "payments-api",
      run_id: 91001,
    }) as Record<string, unknown>;
    expect(run.conclusion).toBe("success");

    const jobs = handlers.list_workflow_jobs({
      owner: "acme-corp",
      repo: "payments-api",
      run_id: 91001,
      filter: "latest",
    }) as { total_count: number; jobs: Array<Record<string, unknown>> };
    expect(jobs.total_count).toBe(1);
    expect(jobs.jobs[0].name).toBe("unit-tests");
  });

  it("isolates state across separate createGithubMockHandlers() instances", () => {
    const first = createGithubMockHandlers();
    const second = createGithubMockHandlers();

    first.update_pull_request_branch({
      owner: "acme-corp",
      repo: "payments-api",
      pullNumber: 418,
    });

    const secondPr = second.pull_request_read({
      owner: "acme-corp",
      repo: "payments-api",
      pullNumber: 418,
      method: "get",
    }) as Record<string, unknown>;

    expect(secondPr.behindBy).toBe(5);
  });
});
