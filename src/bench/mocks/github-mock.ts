export type MockToolHandler = (args: Record<string, unknown>) => unknown;

export interface GithubUserFixture {
  id: number;
  login: string;
  name: string;
  email: string;
  type: "User" | "Bot" | "Organization";
  organizations?: string[];
}

export interface GithubCommitFile {
  filename: string;
  status: "added" | "modified" | "removed" | "renamed";
  additions: number;
  deletions: number;
  changes: number;
  patch: string;
}

export interface GithubCommit {
  sha: string;
  message: string;
  author: {
    name: string;
    email: string;
    login: string;
    date: string;
  };
  committer: {
    name: string;
    email: string;
    date: string;
  };
  parents: Array<{ sha: string }>;
  stats: {
    total: number;
    additions: number;
    deletions: number;
  };
  files: GithubCommitFile[];
}

export interface GithubBranch {
  name: string;
  commit: { sha: string };
  protected: boolean;
}

export interface GithubTag {
  name: string;
  commit: { sha: string };
  message: string;
}

export interface GithubRelease {
  id: number;
  tag_name: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  created_at: string;
  published_at: string;
  author: string;
  assets: Array<{ name: string; size: number; download_count: number }>;
}

export interface GithubLabel {
  name: string;
  color: string;
  description: string;
}

export interface GithubIssueComment {
  id: number;
  user: string;
  body: string;
  created_at: string;
}

export interface GithubIssue {
  id: number;
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  user: string;
  labels: string[];
  assignees: string[];
  created_at: string;
  updated_at: string;
  comments: GithubIssueComment[];
  sub_issue_ids: number[];
}

export interface GithubReviewComment {
  id: number;
  path: string;
  line: number;
  side: "LEFT" | "RIGHT";
  body: string;
  user: string;
  created_at: string;
}

export interface GithubReview {
  id: number;
  pullNumber: number;
  user: string;
  state: "PENDING" | "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED";
  event?: "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
  body: string;
  submitted_at?: string;
  comments: GithubReviewComment[];
}

export interface GithubPullRequestStatus {
  state: "success" | "pending" | "failure";
  sha: string;
  statuses: Array<{
    context: string;
    state: "success" | "pending" | "failure";
    description: string;
  }>;
  check_runs: Array<{
    name: string;
    status: "completed" | "in_progress" | "queued";
    conclusion: "success" | "failure" | "neutral" | null;
  }>;
}

export interface GithubPullRequest {
  id: number;
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  draft: boolean;
  merged: boolean;
  merge_commit_sha: string | null;
  base: string;
  head: string;
  head_sha: string;
  behindBy: number;
  user: string;
  maintainer_can_modify: boolean;
  created_at: string;
  updated_at: string;
  diff: string;
  files: GithubCommitFile[];
  status: GithubPullRequestStatus;
  comments: GithubIssueComment[];
  reviews: GithubReview[];
  reviewComments: GithubReviewComment[];
  pendingReview: GithubReview | null;
  copilotReviewRequested: boolean;
}

export interface GithubWorkflow {
  id: number;
  name: string;
  path: string;
  state: "active" | "disabled_manually";
}

export interface GithubWorkflowJob {
  id: number;
  run_id: number;
  name: string;
  status: "queued" | "in_progress" | "completed";
  conclusion: "success" | "failure" | "cancelled" | "skipped" | null;
  run_attempt: number;
  started_at: string;
  completed_at: string | null;
  steps: Array<{
    name: string;
    status: "completed" | "in_progress" | "queued";
    conclusion: "success" | "failure" | "skipped" | null;
    number: number;
  }>;
}

export interface GithubWorkflowRun {
  id: number;
  workflow_id: number;
  workflow_path: string;
  name: string;
  head_branch: string;
  head_sha: string;
  event: string;
  status: "queued" | "in_progress" | "completed";
  conclusion: "success" | "failure" | "cancelled" | null;
  run_number: number;
  run_attempt: number;
  created_at: string;
  updated_at: string;
  jobs: GithubWorkflowJob[];
}

export interface GithubRepoFixture {
  id: number;
  owner: string;
  name: string;
  full_name: string;
  description: string;
  private: boolean;
  language: string;
  topics: string[];
  default_branch: string;
  stargazers_count: number;
  forks_count: number;
  files: Record<string, { content: string; sha: string }>;
  branches: GithubBranch[];
  commits: GithubCommit[];
  tags: GithubTag[];
  releases: GithubRelease[];
  labels: GithubLabel[];
  issues: GithubIssue[];
  pullRequests: GithubPullRequest[];
  workflows: GithubWorkflow[];
  workflowRuns: GithubWorkflowRun[];
}

export interface GithubIssueType {
  id: number;
  name: string;
  description: string;
  color: string;
}

export interface GithubFixtures {
  currentUser: GithubUserFixture;
  users: GithubUserFixture[];
  issueTypes: Record<string, GithubIssueType[]>;
  repos: Record<string, GithubRepoFixture>;
}

const JWT_DIFF = [
  "diff --git a/src/jwt.ts b/src/jwt.ts",
  "index 8d21a0f..4c93e12 100644",
  "--- a/src/jwt.ts",
  "+++ b/src/jwt.ts",
  "@@ -44,8 +44,10 @@ export function verifyTokenClaims(payload: JwtPayload, nowMs: number): boolean {",
  "   if (!payload.sub || !payload.iss) {",
  "     return false;",
  "   }",
  "+  const nowSec = Math.floor(nowMs / 1000);",
  "+  if (payload.exp < nowSec || payload.nbf > nowSec) {",
  "+    return false;",
  "+  }",
  "   return payload.iss === EXPECTED_ISSUER;",
  " }",
].join("\n");

const JWT_PATCH = [
  "@@ -44,8 +44,10 @@ export function verifyTokenClaims(payload: JwtPayload, nowMs: number): boolean {",
  "   if (!payload.sub || !payload.iss) {",
  "     return false;",
  "   }",
  "+  const nowSec = Math.floor(nowMs / 1000);",
  "+  if (payload.exp < nowSec || payload.nbf > nowSec) {",
  "+    return false;",
  "+  }",
  "   return payload.iss === EXPECTED_ISSUER;",
  " }",
].join("\n");

const RETRY_DIFF = [
  "diff --git a/src/retry.ts b/src/retry.ts",
  "index 1122334..9988776 100644",
  "--- a/src/retry.ts",
  "+++ b/src/retry.ts",
  "@@ -10,4 +10,9 @@ export function computeBackoffMs(attempt: number): number {",
  "-  return attempt * 1000;",
  "+  const base = Math.min(30_000, 250 * 2 ** attempt);",
  "+  return base;",
  " }",
].join("\n");

const DEFAULT_LABELS: GithubLabel[] = [
  { name: "bug", color: "d73a4a", description: "Something isn't working" },
  { name: "enhancement", color: "a2eeef", description: "New feature or request" },
  { name: "security", color: "b60205", description: "Security vulnerability or hardening" },
  { name: "priority:high", color: "e99695", description: "Requires immediate attention" },
  { name: "checkout", color: "0075ca", description: "Web checkout flow" },
];

export const GITHUB_FIXTURES: GithubFixtures = {
  currentUser: {
    id: 1001,
    login: "octo-dev",
    name: "Octo Developer",
    email: "octo-dev@acme-corp.dev",
    type: "User",
    organizations: ["acme-corp"],
  },
  users: [
    {
      id: 1001,
      login: "octo-dev",
      name: "Octo Developer",
      email: "octo-dev@acme-corp.dev",
      type: "User",
      organizations: ["acme-corp"],
    },
    {
      id: 1002,
      login: "maya-sec",
      name: "Maya Patel",
      email: "maya@acme-corp.dev",
      type: "User",
      organizations: ["acme-corp"],
    },
    {
      id: 1003,
      login: "liam-payments",
      name: "Liam Chen",
      email: "liam@acme-corp.dev",
      type: "User",
      organizations: ["acme-corp"],
    },
    {
      id: 1004,
      login: "sara-ui",
      name: "Sara Gomez",
      email: "sara@acme-corp.dev",
      type: "User",
      organizations: ["acme-corp"],
    },
  ],
  issueTypes: {
    "acme-corp": [
      { id: 1, name: "Bug", description: "Unexpected defect in production or staging", color: "red" },
      { id: 2, name: "Feature", description: "New product capability", color: "blue" },
      { id: 3, name: "Task", description: "Engineering maintenance or operational work", color: "gray" },
      { id: 4, name: "Incident", description: "Customer-impacting outage or degradation", color: "orange" },
    ],
  },
  repos: {
    "acme-corp/payments-api": {
      id: 2001,
      owner: "acme-corp",
      name: "payments-api",
      full_name: "acme-corp/payments-api",
      description: "Core payment processing and idempotent retry service",
      private: true,
      language: "TypeScript",
      topics: ["payments", "stripe", "fintech"],
      default_branch: "main",
      stargazers_count: 42,
      forks_count: 8,
      files: {
        "README.md": {
          sha: "f001000000000000000000000000000000000001",
          content: "# payments-api\n\nIdempotent payment gateway service for Acme Corp.\n",
        },
        "src/retry.ts": {
          sha: "f001000000000000000000000000000000000002",
          content: "export function computeBackoffMs(attempt: number): number {\n  return attempt * 1000;\n}\n",
        },
      },
      branches: [
        { name: "main", commit: { sha: "1111111111111111111111111111111111111111" }, protected: true },
        { name: "feat/retry-backoff", commit: { sha: "2222222222222222222222222222222222222222" }, protected: false },
      ],
      commits: [
        {
          sha: "1111111111111111111111111111111111111111",
          message: "chore: release v2.4.0",
          author: { name: "Liam Chen", email: "liam@acme-corp.dev", login: "liam-payments", date: "2026-03-10T10:00:00Z" },
          committer: { name: "Liam Chen", email: "liam@acme-corp.dev", date: "2026-03-10T10:00:00Z" },
          parents: [{ sha: "1111111111111111111111111111111111111110" }],
          stats: { total: 4, additions: 3, deletions: 1 },
          files: [
            {
              filename: "README.md",
              status: "modified",
              additions: 3,
              deletions: 1,
              changes: 4,
              patch: "@@ -1,2 +1,4 @@\n # payments-api\n+Version 2.4.0\n",
            },
          ],
        },
        {
          sha: "2222222222222222222222222222222222222222",
          message: "feat: exponential retry backoff",
          author: { name: "Liam Chen", email: "liam@acme-corp.dev", login: "liam-payments", date: "2026-03-12T14:30:00Z" },
          committer: { name: "Liam Chen", email: "liam@acme-corp.dev", date: "2026-03-12T14:30:00Z" },
          parents: [{ sha: "1111111111111111111111111111111111111110" }],
          stats: { total: 3, additions: 2, deletions: 1 },
          files: [
            {
              filename: "src/retry.ts",
              status: "modified",
              additions: 2,
              deletions: 1,
              changes: 3,
              patch: "@@ -10,4 +10,9 @@ export function computeBackoffMs(attempt: number): number {\n-  return attempt * 1000;\n+  const base = Math.min(30_000, 250 * 2 ** attempt);\n+  return base;\n }",
            },
          ],
        },
      ],
      tags: [
        { name: "v2.4.0", commit: { sha: "1111111111111111111111111111111111111111" }, message: "Release v2.4.0" },
        { name: "v2.3.1", commit: { sha: "1111111111111111111111111111111111111110" }, message: "Patch v2.3.1" },
      ],
      releases: [
        {
          id: 5001,
          tag_name: "v2.4.0",
          name: "Payments API v2.4.0",
          body: "Adds idempotency key deduplication and telemetry.",
          draft: false,
          prerelease: false,
          created_at: "2026-03-10T10:05:00Z",
          published_at: "2026-03-10T10:10:00Z",
          author: "liam-payments",
          assets: [{ name: "payments-api-2.4.0.tar.gz", size: 245760, download_count: 19 }],
        },
      ],
      labels: [...DEFAULT_LABELS],
      issues: [
        {
          id: 3001,
          number: 410,
          title: "Webhook retries spike under transient 502 responses",
          body: "Linear 1s retries overwhelm downstream acquirer during blips.",
          state: "open",
          user: "liam-payments",
          labels: ["bug", "priority:high"],
          assignees: ["liam-payments"],
          created_at: "2026-03-09T08:00:00Z",
          updated_at: "2026-03-12T15:00:00Z",
          comments: [
            {
              id: 7001,
              user: "octo-dev",
              body: "Tracking exponential backoff implementation in PR #418.",
              created_at: "2026-03-12T15:05:00Z",
            },
          ],
          sub_issue_ids: [],
        },
      ],
      pullRequests: [
        {
          id: 4001,
          number: 418,
          title: "feat: exponential retry backoff for gateway timeouts",
          body: "Replaces linear 1s delay with capped exponential backoff.",
          state: "open",
          draft: false,
          merged: false,
          merge_commit_sha: null,
          base: "main",
          head: "feat/retry-backoff",
          head_sha: "2222222222222222222222222222222222222222",
          behindBy: 5,
          user: "liam-payments",
          maintainer_can_modify: true,
          created_at: "2026-03-12T14:35:00Z",
          updated_at: "2026-03-14T09:00:00Z",
          diff: RETRY_DIFF,
          files: [
            {
              filename: "src/retry.ts",
              status: "modified",
              additions: 2,
              deletions: 1,
              changes: 3,
              patch: "@@ -10,4 +10,9 @@ export function computeBackoffMs(attempt: number): number {\n-  return attempt * 1000;\n+  const base = Math.min(30_000, 250 * 2 ** attempt);\n+  return base;\n }",
            },
          ],
          status: {
            state: "success",
            sha: "2222222222222222222222222222222222222222",
            statuses: [
              { context: "ci/unit-tests", state: "success", description: "All 142 unit tests passed" },
            ],
            check_runs: [
              { name: "test", status: "completed", conclusion: "success" },
              { name: "lint", status: "completed", conclusion: "success" },
            ],
          },
          comments: [],
          reviews: [],
          reviewComments: [],
          pendingReview: null,
          copilotReviewRequested: false,
        },
      ],
      workflows: [
        { id: 9001, name: "CI", path: ".github/workflows/ci.yml", state: "active" },
        { id: 9002, name: "Release", path: ".github/workflows/release.yml", state: "active" },
      ],
      workflowRuns: [
        {
          id: 91001,
          workflow_id: 9001,
          workflow_path: ".github/workflows/ci.yml",
          name: "CI",
          head_branch: "feat/retry-backoff",
          head_sha: "2222222222222222222222222222222222222222",
          event: "pull_request",
          status: "completed",
          conclusion: "success",
          run_number: 812,
          run_attempt: 1,
          created_at: "2026-03-12T14:36:00Z",
          updated_at: "2026-03-12T14:40:00Z",
          jobs: [
            {
              id: 92001,
              run_id: 91001,
              name: "unit-tests",
              status: "completed",
              conclusion: "success",
              run_attempt: 1,
              started_at: "2026-03-12T14:36:10Z",
              completed_at: "2026-03-12T14:39:50Z",
              steps: [
                { name: "Checkout", status: "completed", conclusion: "success", number: 1 },
                { name: "Run vitest", status: "completed", conclusion: "success", number: 2 },
              ],
            },
          ],
        },
      ],
    },
    "acme-corp/web-checkout": {
      id: 2002,
      owner: "acme-corp",
      name: "web-checkout",
      full_name: "acme-corp/web-checkout",
      description: "Customer-facing checkout web application",
      private: false,
      language: "TypeScript",
      topics: ["checkout", "react", "frontend"],
      default_branch: "main",
      stargazers_count: 18,
      forks_count: 3,
      files: {
        "README.md": {
          sha: "f002000000000000000000000000000000000001",
          content: "# web-checkout\n\nCustomer checkout UI.\n",
        },
        "src/CheckoutForm.tsx": {
          sha: "f002000000000000000000000000000000000002",
          content: "export function CheckoutForm() {\n  return <form>Checkout</form>;\n}\n",
        },
      },
      branches: [
        { name: "main", commit: { sha: "3333333333333333333333333333333333333333" }, protected: true },
      ],
      commits: [
        {
          sha: "3333333333333333333333333333333333333333",
          message: "feat: add promo code field to checkout",
          author: { name: "Sara Gomez", email: "sara@acme-corp.dev", login: "sara-ui", date: "2026-03-11T12:00:00Z" },
          committer: { name: "Sara Gomez", email: "sara@acme-corp.dev", date: "2026-03-11T12:00:00Z" },
          parents: [],
          stats: { total: 10, additions: 10, deletions: 0 },
          files: [
            {
              filename: "src/CheckoutForm.tsx",
              status: "modified",
              additions: 10,
              deletions: 0,
              changes: 10,
              patch: "@@ -1,3 +1,13 @@\n export function CheckoutForm() {\n+  // promo code support\n   return <form>Checkout</form>;\n }\n",
            },
          ],
        },
      ],
      tags: [
        { name: "v1.2.0", commit: { sha: "3333333333333333333333333333333333333333" }, message: "Release v1.2.0" },
      ],
      releases: [
        {
          id: 5002,
          tag_name: "v1.2.0",
          name: "Web Checkout v1.2.0",
          body: "Promo code input and accessibility fixes.",
          draft: false,
          prerelease: false,
          created_at: "2026-03-11T12:30:00Z",
          published_at: "2026-03-11T12:35:00Z",
          author: "sara-ui",
          assets: [],
        },
      ],
      labels: [...DEFAULT_LABELS],
      issues: [
        {
          id: 3010,
          number: 12,
          title: "Apple Pay button hidden on Safari 18",
          body: "Button fails feature detection when viewport is narrow.",
          state: "open",
          user: "sara-ui",
          labels: ["bug", "checkout"],
          assignees: ["sara-ui"],
          created_at: "2026-03-11T16:00:00Z",
          updated_at: "2026-03-11T16:00:00Z",
          comments: [],
          sub_issue_ids: [],
        },
        {
          id: 3011,
          number: 13,
          title: "Add unit test for Safari payment sheet capability check",
          body: "Child task for issue #12.",
          state: "open",
          user: "sara-ui",
          labels: ["checkout"],
          assignees: [],
          created_at: "2026-03-11T16:10:00Z",
          updated_at: "2026-03-11T16:10:00Z",
          comments: [],
          sub_issue_ids: [],
        },
      ],
      pullRequests: [],
      workflows: [
        { id: 9010, name: "Web CI", path: ".github/workflows/web-ci.yml", state: "active" },
      ],
      workflowRuns: [],
    },
    "acme-corp/dashboard-web": {
      id: 2003,
      owner: "acme-corp",
      name: "dashboard-web",
      full_name: "acme-corp/dashboard-web",
      description: "Analytics and operational metrics dashboard",
      private: true,
      language: "TypeScript",
      topics: ["dashboard", "react", "metrics"],
      default_branch: "main",
      stargazers_count: 27,
      forks_count: 4,
      files: {
        "README.md": {
          sha: "f003000000000000000000000000000000000001",
          content: "# dashboard-web\n\nOperational analytics dashboard.\n",
        },
        "src/components/DashboardChart.tsx": {
          sha: "f003000000000000000000000000000000000002",
          content: "export function DashboardChart({ data }: { data?: { metrics?: number[] } }) {\n  const m = data.metrics;\n  return <div>{m.length}</div>;\n}\n",
        },
      },
      branches: [
        { name: "main", commit: { sha: "a1b2c3d4e5f67890abcdef1234567890abcdef12" }, protected: true },
      ],
      commits: [
        {
          sha: "a1b2c3d4e5f67890abcdef1234567890abcdef12",
          message: "refactor: simplify DashboardChart metrics access",
          author: { name: "Sara Gomez", email: "sara@acme-corp.dev", login: "sara-ui", date: "2026-03-15T11:20:00Z" },
          committer: { name: "Sara Gomez", email: "sara@acme-corp.dev", date: "2026-03-15T11:20:00Z" },
          parents: [{ sha: "9999999999999999999999999999999999999999" }],
          stats: { total: 2, additions: 1, deletions: 1 },
          files: [
            {
              filename: "src/components/DashboardChart.tsx",
              status: "modified",
              additions: 1,
              deletions: 1,
              changes: 2,
              patch: "@@ -39,4 +39,5 @@\n- const m = data?.metrics ?? [];\n+ const m = data.metrics;\n",
            },
          ],
        },
      ],
      tags: [
        { name: "v3.0.0", commit: { sha: "a1b2c3d4e5f67890abcdef1234567890abcdef12" }, message: "Release v3.0.0" },
      ],
      releases: [
        {
          id: 5003,
          tag_name: "v3.0.0",
          name: "Dashboard Web v3.0.0",
          body: "New real-time metrics charts.",
          draft: false,
          prerelease: false,
          created_at: "2026-03-15T11:30:00Z",
          published_at: "2026-03-15T11:35:00Z",
          author: "sara-ui",
          assets: [],
        },
      ],
      labels: [...DEFAULT_LABELS],
      issues: [],
      pullRequests: [],
      workflows: [
        { id: 9020, name: "Dashboard CI", path: ".github/workflows/dashboard-ci.yml", state: "active" },
      ],
      workflowRuns: [],
    },
    "acme-corp/auth-service": {
      id: 2004,
      owner: "acme-corp",
      name: "auth-service",
      full_name: "acme-corp/auth-service",
      description: "JWT issuance and verification microservice",
      private: true,
      language: "TypeScript",
      topics: ["auth", "jwt", "security"],
      default_branch: "main",
      stargazers_count: 64,
      forks_count: 11,
      files: {
        "README.md": {
          sha: "f004000000000000000000000000000000000001",
          content: "# auth-service\n\nCentralized authentication and JWT verification.\n",
        },
        "src/jwt.ts": {
          sha: "f004000000000000000000000000000000000002",
          content: [
            "export interface JwtPayload { sub: string; iss: string; exp: number; nbf: number; }",
            "const EXPECTED_ISSUER = 'https://auth.acme-corp.dev';",
            "export function verifyTokenClaims(payload: JwtPayload, nowMs: number): boolean {",
            "  if (!payload.sub || !payload.iss) return false;",
            "  const nowSec = Math.floor(nowMs / 1000);",
            "  if (payload.exp < nowSec || payload.nbf > nowSec) return false;",
            "  return payload.iss === EXPECTED_ISSUER;",
            "}",
          ].join("\n") + "\n",
        },
      },
      branches: [
        { name: "main", commit: { sha: "4444444444444444444444444444444444444444" }, protected: true },
        { name: "feat/strict-jwt-exp", commit: { sha: "5555555555555555555555555555555555555555" }, protected: false },
      ],
      commits: [
        {
          sha: "4444444444444444444444444444444444444444",
          message: "chore: initial jwt verification baseline",
          author: { name: "Maya Patel", email: "maya@acme-corp.dev", login: "maya-sec", date: "2026-03-01T09:00:00Z" },
          committer: { name: "Maya Patel", email: "maya@acme-corp.dev", date: "2026-03-01T09:00:00Z" },
          parents: [],
          stats: { total: 20, additions: 20, deletions: 0 },
          files: [],
        },
        {
          sha: "5555555555555555555555555555555555555555",
          message: "feat: enforce exp and nbf claims in verifyTokenClaims",
          author: { name: "Maya Patel", email: "maya@acme-corp.dev", login: "maya-sec", date: "2026-03-16T08:45:00Z" },
          committer: { name: "Maya Patel", email: "maya@acme-corp.dev", date: "2026-03-16T08:45:00Z" },
          parents: [{ sha: "4444444444444444444444444444444444444444" }],
          stats: { total: 4, additions: 4, deletions: 0 },
          files: [
            {
              filename: "src/jwt.ts",
              status: "modified",
              additions: 4,
              deletions: 0,
              changes: 4,
              patch: JWT_PATCH,
            },
          ],
        },
      ],
      tags: [
        { name: "v4.1.0", commit: { sha: "4444444444444444444444444444444444444444" }, message: "Release v4.1.0" },
      ],
      releases: [
        {
          id: 5004,
          tag_name: "v4.1.0",
          name: "Auth Service v4.1.0",
          body: "Key rotation and issuer validation improvements.",
          draft: false,
          prerelease: false,
          created_at: "2026-03-01T09:30:00Z",
          published_at: "2026-03-01T09:35:00Z",
          author: "maya-sec",
          assets: [],
        },
      ],
      labels: [...DEFAULT_LABELS],
      issues: [],
      pullRequests: [
        {
          id: 4002,
          number: 209,
          title: "feat: enforce exp and nbf claims in JWT verifier",
          body: "Adds strict expiration and not-before validation in `src/jwt.ts`.",
          state: "open",
          draft: false,
          merged: false,
          merge_commit_sha: null,
          base: "main",
          head: "feat/strict-jwt-exp",
          head_sha: "5555555555555555555555555555555555555555",
          behindBy: 0,
          user: "maya-sec",
          maintainer_can_modify: true,
          created_at: "2026-03-16T08:50:00Z",
          updated_at: "2026-03-16T09:10:00Z",
          diff: JWT_DIFF,
          files: [
            {
              filename: "src/jwt.ts",
              status: "modified",
              additions: 4,
              deletions: 0,
              changes: 4,
              patch: JWT_PATCH,
            },
          ],
          status: {
            state: "success",
            sha: "5555555555555555555555555555555555555555",
            statuses: [
              { context: "ci/security-suite", state: "success", description: "Security checks passed" },
            ],
            check_runs: [
              { name: "jwt-tests", status: "completed", conclusion: "success" },
            ],
          },
          comments: [
            {
              id: 7010,
              user: "maya-sec",
              body: "Ready for security review on `src/jwt.ts`.",
              created_at: "2026-03-16T08:55:00Z",
            },
          ],
          reviews: [],
          reviewComments: [],
          pendingReview: null,
          copilotReviewRequested: false,
        },
      ],
      workflows: [
        { id: 9030, name: "Auth CI", path: ".github/workflows/auth-ci.yml", state: "active" },
      ],
      workflowRuns: [
        {
          id: 93001,
          workflow_id: 9030,
          workflow_path: ".github/workflows/auth-ci.yml",
          name: "Auth CI",
          head_branch: "feat/strict-jwt-exp",
          head_sha: "5555555555555555555555555555555555555555",
          event: "pull_request",
          status: "completed",
          conclusion: "success",
          run_number: 405,
          run_attempt: 1,
          created_at: "2026-03-16T08:51:00Z",
          updated_at: "2026-03-16T08:54:00Z",
          jobs: [
            {
              id: 94001,
              run_id: 93001,
              name: "jwt-tests",
              status: "completed",
              conclusion: "success",
              run_attempt: 1,
              started_at: "2026-03-16T08:51:10Z",
              completed_at: "2026-03-16T08:53:40Z",
              steps: [
                { name: "Checkout", status: "completed", conclusion: "success", number: 1 },
                { name: "Run security tests", status: "completed", conclusion: "success", number: 2 },
              ],
            },
          ],
        },
      ],
    },
  },
};

function paginate<T>(items: T[], page?: unknown, perPage?: unknown): T[] {
  const p = typeof page === "number" && page >= 1 ? Math.floor(page) : 1;
  const pp = typeof perPage === "number" && perPage >= 1 ? Math.floor(perPage) : 30;
  const start = (p - 1) * pp;
  return items.slice(start, start + pp);
}

function asString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Missing or invalid required string parameter: ${field}`);
  }
  return value;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Missing or invalid required number parameter: ${field}`);
  }
  return value;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function eventToReviewState(event?: string): GithubReview["state"] {
  switch (event) {
    case "APPROVE":
      return "APPROVED";
    case "REQUEST_CHANGES":
      return "CHANGES_REQUESTED";
    case "COMMENT":
      return "COMMENTED";
    default:
      return "COMMENTED";
  }
}

interface ParsedQuery {
  qualifiers: Record<string, string[]>;
  terms: string[];
}

function parseSearchQuery(rawQuery: string): ParsedQuery {
  const qualifiers: Record<string, string[]> = {};
  const terms: string[] = [];
  for (const token of rawQuery.trim().split(/\s+/).filter(Boolean)) {
    const colonIdx = token.indexOf(":");
    if (colonIdx > 0 && colonIdx < token.length - 1) {
      const key = token.slice(0, colonIdx).toLowerCase();
      const val = token.slice(colonIdx + 1).replace(/^"|"$/g, "").toLowerCase();
      if (!qualifiers[key]) qualifiers[key] = [];
      qualifiers[key].push(val);
    } else {
      terms.push(token.toLowerCase());
    }
  }
  return { qualifiers, terms };
}

export function createGithubMockHandlers(): Record<string, MockToolHandler> {
  const state: GithubFixtures = structuredClone(GITHUB_FIXTURES);
  let nextId = 10000;
  let commitCounter = 1;
  let timestampTick = 0;

  const allocId = (): number => ++nextId;
  const nextTimestamp = (): string => {
    timestampTick += 1;
    const secs = String(timestampTick % 60).padStart(2, "0");
    const mins = String(Math.floor(timestampTick / 60) % 60).padStart(2, "0");
    return `2026-03-20T12:${mins}:${secs}Z`;
  };
  const nextSha = (prefix: string): string => {
    commitCounter += 1;
    const hex = commitCounter.toString(16).padStart(8, "0");
    return `${prefix}${hex}`.padEnd(40, "0").slice(0, 40);
  };

  const getRepo = (args: Record<string, unknown>): GithubRepoFixture => {
    const owner = asString(args.owner, "owner");
    const repo = asString(args.repo, "repo");
    const key = `${owner}/${repo}`;
    const found = state.repos[key];
    if (!found) {
      throw new Error(`Repository not found: ${key}`);
    }
    return found;
  };

  const getPullRequest = (repo: GithubRepoFixture, pullNumber: number): GithubPullRequest => {
    const pr = repo.pullRequests.find((item) => item.number === pullNumber);
    if (!pr) {
      throw new Error(`Pull request #${pullNumber} not found in ${repo.full_name}`);
    }
    return pr;
  };

  const getIssue = (repo: GithubRepoFixture, issueNumber: number): GithubIssue => {
    const issue = repo.issues.find((item) => item.number === issueNumber);
    if (!issue) {
      throw new Error(`Issue #${issueNumber} not found in ${repo.full_name}`);
    }
    return issue;
  };

  const summarizePr = (pr: GithubPullRequest) => ({
    id: pr.id,
    number: pr.number,
    title: pr.title,
    body: pr.body,
    state: pr.state,
    draft: pr.draft,
    merged: pr.merged,
    merge_commit_sha: pr.merge_commit_sha,
    base: pr.base,
    head: pr.head,
    head_sha: pr.head_sha,
    behindBy: pr.behindBy,
    user: pr.user,
    maintainer_can_modify: pr.maintainer_can_modify,
    created_at: pr.created_at,
    updated_at: pr.updated_at,
    copilotReviewRequested: pr.copilotReviewRequested,
  });

  const summarizeRepo = (repo: GithubRepoFixture) => ({
    id: repo.id,
    owner: repo.owner,
    name: repo.name,
    full_name: repo.full_name,
    description: repo.description,
    private: repo.private,
    language: repo.language,
    topics: repo.topics,
    default_branch: repo.default_branch,
    stargazers_count: repo.stargazers_count,
    forks_count: repo.forks_count,
  });

  const summarizeIssue = (issue: GithubIssue) => ({
    id: issue.id,
    number: issue.number,
    title: issue.title,
    body: issue.body,
    state: issue.state,
    user: issue.user,
    labels: issue.labels,
    assignees: issue.assignees,
    created_at: issue.created_at,
    updated_at: issue.updated_at,
    comments_count: issue.comments.length,
    sub_issue_ids: issue.sub_issue_ids,
  });

  const handlers: Record<string, MockToolHandler> = {
    get_me: () => ({ ...state.currentUser }),

    search_repositories: (args) => {
      const query = asString(args.query, "query");
      const { qualifiers, terms } = parseSearchQuery(query);
      const matches = Object.values(state.repos).filter((repo) => {
        if (qualifiers.org && !qualifiers.org.includes(repo.owner.toLowerCase())) return false;
        if (qualifiers.user && !qualifiers.user.includes(repo.owner.toLowerCase())) return false;
        if (qualifiers.language && !qualifiers.language.includes(repo.language.toLowerCase())) return false;
        if (qualifiers.is?.includes("private") && !repo.private) return false;
        if (qualifiers.is?.includes("public") && repo.private) return false;
        if (qualifiers.topic && !qualifiers.topic.every((t) => repo.topics.includes(t))) return false;
        const haystack = `${repo.full_name} ${repo.description} ${repo.language} ${repo.topics.join(" ")}`.toLowerCase();
        return terms.every((t) => haystack.includes(t));
      });
      const items = paginate(matches.map(summarizeRepo), args.page, args.perPage);
      return { total_count: matches.length, items };
    },

    search_code: (args) => {
      const query = asString(args.query, "query");
      const { qualifiers, terms } = parseSearchQuery(query);
      const hits: Array<{ repository: string; path: string; sha: string; snippet: string }> = [];
      for (const repo of Object.values(state.repos)) {
        if (qualifiers.repo && !qualifiers.repo.includes(repo.full_name.toLowerCase())) continue;
        if (qualifiers.org && !qualifiers.org.includes(repo.owner.toLowerCase())) continue;
        for (const [filePath, file] of Object.entries(repo.files)) {
          if (qualifiers.path && !qualifiers.path.some((p) => filePath.toLowerCase().includes(p))) continue;
          if (qualifiers.filename && !qualifiers.filename.some((f) => filePath.toLowerCase().endsWith(f))) continue;
          const haystack = `${filePath}\n${file.content}`.toLowerCase();
          if (terms.every((t) => haystack.includes(t))) {
            hits.push({
              repository: repo.full_name,
              path: filePath,
              sha: file.sha,
              snippet: file.content.slice(0, 160),
            });
          }
        }
      }
      const items = paginate(hits, args.page, args.perPage);
      return { total_count: hits.length, items };
    },

    search_users: (args) => {
      const query = asString(args.query, "query");
      const { terms } = parseSearchQuery(query);
      const matches = state.users.filter((user) => {
        const haystack = `${user.login} ${user.name} ${user.email}`.toLowerCase();
        return terms.every((t) => haystack.includes(t));
      });
      const items = paginate(matches, args.page, args.perPage);
      return { total_count: matches.length, items };
    },

    get_file_contents: (args) => {
      const repo = getRepo(args);
      const rawPath = asString(args.path, "path").replace(/^\/+/, "");
      const refValue = asOptionalString(args.ref) ?? asOptionalString(args.sha) ?? repo.default_branch;

      const direct = repo.files[rawPath];
      if (direct) {
        return {
          type: "file",
          name: rawPath.split("/").pop() ?? rawPath,
          path: rawPath,
          sha: direct.sha,
          size: Buffer.byteLength(direct.content, "utf8"),
          encoding: "base64",
          content: Buffer.from(direct.content, "utf8").toString("base64"),
          decoded_content: direct.content,
          ref: refValue,
        };
      }

      const prefix = rawPath === "" || rawPath === "." ? "" : `${rawPath.replace(/\/+$/, "")}/`;
      const entries = Object.entries(repo.files)
        .filter(([filePath]) => (prefix === "" ? true : filePath.startsWith(prefix)))
        .map(([filePath, file]) => ({
          type: "file",
          name: filePath.slice(prefix.length).split("/")[0] ?? filePath,
          path: filePath,
          sha: file.sha,
        }));

      if (entries.length > 0) {
        return entries;
      }

      throw new Error(`File or directory not found: ${rawPath} in ${repo.full_name}`);
    },

    create_or_update_file: (args) => {
      const repo = getRepo(args);
      const filePath = asString(args.path, "path").replace(/^\/+/, "");
      const encodedContent = asString(args.content, "content");
      const message = asString(args.message, "message");
      const branchName = asString(args.branch, "branch");

      const decoded = Buffer.from(encodedContent, "base64").toString("utf8");
      const fileSha = nextSha("f");
      const commitSha = nextSha("c");
      const existed = Boolean(repo.files[filePath]);
      repo.files[filePath] = { content: decoded, sha: fileSha };

      const branch = repo.branches.find((b) => b.name === branchName);
      const parentSha = branch?.commit.sha;
      if (branch) {
        branch.commit.sha = commitSha;
      } else {
        repo.branches.push({ name: branchName, commit: { sha: commitSha }, protected: false });
      }

      const now = nextTimestamp();
      repo.commits.unshift({
        sha: commitSha,
        message,
        author: {
          name: state.currentUser.name,
          email: state.currentUser.email,
          login: state.currentUser.login,
          date: now,
        },
        committer: { name: state.currentUser.name, email: state.currentUser.email, date: now },
        parents: parentSha ? [{ sha: parentSha }] : [],
        stats: { total: 1, additions: 1, deletions: existed ? 1 : 0 },
        files: [
          {
            filename: filePath,
            status: existed ? "modified" : "added",
            additions: 1,
            deletions: existed ? 1 : 0,
            changes: existed ? 2 : 1,
            patch: `@@ -0,0 +1 @@\n+${decoded.split("\n")[0] ?? ""}`,
          },
        ],
      });

      return {
        content: { path: filePath, sha: fileSha },
        commit: { sha: commitSha, message, branch: branchName },
      };
    },

    delete_file: (args) => {
      const repo = getRepo(args);
      const filePath = asString(args.path, "path").replace(/^\/+/, "");
      const message = asString(args.message, "message");
      const branchName = asString(args.branch, "branch");

      if (!repo.files[filePath]) {
        throw new Error(`File not found: ${filePath} in ${repo.full_name}`);
      }
      delete repo.files[filePath];

      const commitSha = nextSha("d");
      const branch = repo.branches.find((b) => b.name === branchName);
      const parentSha = branch?.commit.sha;
      if (branch) {
        branch.commit.sha = commitSha;
      }
      const now = nextTimestamp();
      repo.commits.unshift({
        sha: commitSha,
        message,
        author: {
          name: state.currentUser.name,
          email: state.currentUser.email,
          login: state.currentUser.login,
          date: now,
        },
        committer: { name: state.currentUser.name, email: state.currentUser.email, date: now },
        parents: parentSha ? [{ sha: parentSha }] : [],
        stats: { total: 1, additions: 0, deletions: 1 },
        files: [
          {
            filename: filePath,
            status: "removed",
            additions: 0,
            deletions: 1,
            changes: 1,
            patch: `@@ -1 +0,0 @@\n-deleted ${filePath}`,
          },
        ],
      });

      return { deleted: true, path: filePath, commit: { sha: commitSha, message, branch: branchName } };
    },

    push_files: (args) => {
      const repo = getRepo(args);
      const branchName = asString(args.branch, "branch");
      const message = asString(args.message, "message");
      if (!Array.isArray(args.files) || args.files.length === 0) {
        throw new Error("Missing or empty required array parameter: files");
      }

      const commitFiles: GithubCommitFile[] = [];
      const pushedPaths: string[] = [];
      for (const entry of args.files) {
        if (!entry || typeof entry !== "object") continue;
        const record = entry as Record<string, unknown>;
        const filePath = asString(record.path, "files[].path").replace(/^\/+/, "");
        const content = typeof record.content === "string" ? record.content : "";
        const existed = Boolean(repo.files[filePath]);
        repo.files[filePath] = { content, sha: nextSha("f") };
        pushedPaths.push(filePath);
        commitFiles.push({
          filename: filePath,
          status: existed ? "modified" : "added",
          additions: content.split("\n").length,
          deletions: 0,
          changes: content.split("\n").length,
          patch: `@@ -0,0 +1 @@\n+${content.split("\n")[0] ?? ""}`,
        });
      }

      const commitSha = nextSha("p");
      const branch = repo.branches.find((b) => b.name === branchName);
      const parentSha = branch?.commit.sha;
      if (branch) {
        branch.commit.sha = commitSha;
      } else {
        repo.branches.push({ name: branchName, commit: { sha: commitSha }, protected: false });
      }

      const now = nextTimestamp();
      repo.commits.unshift({
        sha: commitSha,
        message,
        author: {
          name: state.currentUser.name,
          email: state.currentUser.email,
          login: state.currentUser.login,
          date: now,
        },
        committer: { name: state.currentUser.name, email: state.currentUser.email, date: now },
        parents: parentSha ? [{ sha: parentSha }] : [],
        stats: { total: commitFiles.length, additions: commitFiles.length, deletions: 0 },
        files: commitFiles,
      });

      return { branch: branchName, commit: { sha: commitSha, message }, files_pushed: pushedPaths };
    },

    create_repository: (args) => {
      const name = asString(args.name, "name");
      const owner = asOptionalString(args.organization) ?? state.currentUser.login;
      const fullName = `${owner}/${name}`;
      if (state.repos[fullName]) {
        throw new Error(`Repository already exists: ${fullName}`);
      }
      const initSha = nextSha("a");
      const autoInit = args.autoInit === true;
      const newRepo: GithubRepoFixture = {
        id: allocId(),
        owner,
        name,
        full_name: fullName,
        description: asOptionalString(args.description) ?? "",
        private: args.private === true,
        language: "TypeScript",
        topics: [],
        default_branch: "main",
        stargazers_count: 0,
        forks_count: 0,
        files: autoInit
          ? { "README.md": { sha: nextSha("f"), content: `# ${name}\n` } }
          : {},
        branches: [{ name: "main", commit: { sha: initSha }, protected: false }],
        commits: autoInit
          ? [
              {
                sha: initSha,
                message: "Initial commit",
                author: {
                  name: state.currentUser.name,
                  email: state.currentUser.email,
                  login: state.currentUser.login,
                  date: nextTimestamp(),
                },
                committer: { name: state.currentUser.name, email: state.currentUser.email, date: nextTimestamp() },
                parents: [],
                stats: { total: 1, additions: 1, deletions: 0 },
                files: [],
              },
            ]
          : [],
        tags: [],
        releases: [],
        labels: structuredClone(DEFAULT_LABELS),
        issues: [],
        pullRequests: [],
        workflows: [],
        workflowRuns: [],
      };
      state.repos[fullName] = newRepo;
      return summarizeRepo(newRepo);
    },

    fork_repository: (args) => {
      const source = getRepo(args);
      const targetOwner = asOptionalString(args.organization) ?? state.currentUser.login;
      const fullName = `${targetOwner}/${source.name}`;
      if (state.repos[fullName]) {
        throw new Error(`Fork already exists: ${fullName}`);
      }
      const forked: GithubRepoFixture = {
        ...structuredClone(source),
        id: allocId(),
        owner: targetOwner,
        full_name: fullName,
        forks_count: 0,
      };
      source.forks_count += 1;
      state.repos[fullName] = forked;
      return { ...summarizeRepo(forked), fork: true, parent: source.full_name };
    },

    list_branches: (args) => {
      const repo = getRepo(args);
      return paginate(repo.branches, args.page, args.perPage);
    },

    create_branch: (args) => {
      const repo = getRepo(args);
      const branchName = asString(args.branch, "branch");
      if (repo.branches.some((b) => b.name === branchName)) {
        throw new Error(`Branch already exists: ${branchName} in ${repo.full_name}`);
      }
      const sourceBranchName = asOptionalString(args.from_branch) ?? repo.default_branch;
      const sourceBranch = repo.branches.find((b) => b.name === sourceBranchName);
      if (!sourceBranch) {
        throw new Error(`Source branch not found: ${sourceBranchName} in ${repo.full_name}`);
      }
      const created: GithubBranch = {
        name: branchName,
        commit: { sha: sourceBranch.commit.sha },
        protected: false,
      };
      repo.branches.push(created);
      return {
        name: created.name,
        ref: `refs/heads/${created.name}`,
        commit: created.commit,
        from_branch: sourceBranchName,
      };
    },

    list_commits: (args) => {
      const repo = getRepo(args);
      let commits = [...repo.commits];
      const shaFilter = asOptionalString(args.sha);
      if (shaFilter) {
        const branch = repo.branches.find((b) => b.name === shaFilter);
        const targetSha = branch ? branch.commit.sha : shaFilter;
        const exact = commits.filter((c) => c.sha === targetSha || c.sha.startsWith(targetSha));
        if (exact.length > 0) {
          commits = exact;
        }
      }
      const authorFilter = asOptionalString(args.author)?.toLowerCase();
      if (authorFilter) {
        commits = commits.filter(
          (c) =>
            c.author.login.toLowerCase() === authorFilter ||
            c.author.email.toLowerCase() === authorFilter ||
            c.author.name.toLowerCase().includes(authorFilter),
        );
      }
      return paginate(
        commits.map(({ files: _files, ...meta }) => meta),
        args.page,
        args.perPage,
      );
    },

    get_commit: (args) => {
      const repo = getRepo(args);
      const targetSha = asString(args.sha, "sha");
      const commit = repo.commits.find((c) => c.sha === targetSha || c.sha.startsWith(targetSha));
      if (!commit) {
        throw new Error(`Commit not found: ${targetSha} in ${repo.full_name}`);
      }
      const includeDiff = args.include_diff === true;
      const base = {
        sha: commit.sha,
        message: commit.message,
        author: commit.author,
        committer: commit.committer,
        parents: commit.parents,
        stats: commit.stats,
        html_url: `https://github.com/${repo.full_name}/commit/${commit.sha}`,
      };
      if (includeDiff) {
        return {
          ...base,
          files: commit.files.map((f) => ({ ...f })),
        };
      }
      return base;
    },

    list_tags: (args) => {
      const repo = getRepo(args);
      return paginate(repo.tags, args.page, args.perPage);
    },

    get_tag: (args) => {
      const repo = getRepo(args);
      const tagName = asString(args.tag, "tag");
      const tag = repo.tags.find((t) => t.name === tagName);
      if (!tag) {
        throw new Error(`Tag not found: ${tagName} in ${repo.full_name}`);
      }
      return { ...tag, ref: `refs/tags/${tag.name}` };
    },

    list_releases: (args) => {
      const repo = getRepo(args);
      return paginate(repo.releases, args.page, args.perPage);
    },

    get_latest_release: (args) => {
      const repo = getRepo(args);
      const published = repo.releases.filter((r) => !r.draft && !r.prerelease);
      if (published.length === 0) {
        throw new Error(`No published releases found in ${repo.full_name}`);
      }
      return { ...published[0] };
    },

    get_release_by_tag: (args) => {
      const repo = getRepo(args);
      const tagName = asString(args.tag, "tag");
      const release = repo.releases.find((r) => r.tag_name === tagName);
      if (!release) {
        throw new Error(`Release not found for tag ${tagName} in ${repo.full_name}`);
      }
      return { ...release };
    },

    search_issues: (args) => {
      const query = asString(args.query, "query");
      const { qualifiers, terms } = parseSearchQuery(query);
      const hits: Array<ReturnType<typeof summarizeIssue> & { repository: string }> = [];
      for (const repo of Object.values(state.repos)) {
        if (qualifiers.repo && !qualifiers.repo.includes(repo.full_name.toLowerCase())) continue;
        if (qualifiers.org && !qualifiers.org.includes(repo.owner.toLowerCase())) continue;
        for (const issue of repo.issues) {
          if (qualifiers.is?.includes("open") && issue.state !== "open") continue;
          if (qualifiers.is?.includes("closed") && issue.state !== "closed") continue;
          if (qualifiers.label && !qualifiers.label.every((l) => issue.labels.map((x) => x.toLowerCase()).includes(l))) continue;
          if (qualifiers.author && !qualifiers.author.includes(issue.user.toLowerCase())) continue;
          const haystack = `${issue.title} ${issue.body} ${issue.labels.join(" ")}`.toLowerCase();
          if (terms.every((t) => haystack.includes(t))) {
            hits.push({ ...summarizeIssue(issue), repository: repo.full_name });
          }
        }
      }
      const items = paginate(hits, args.page, args.perPage);
      return { total_count: hits.length, items };
    },

    list_issues: (args) => {
      const repo = getRepo(args);
      let issues = [...repo.issues];
      const stateFilter = asOptionalString(args.state)?.toLowerCase();
      if (stateFilter === "open" || stateFilter === "closed") {
        issues = issues.filter((i) => i.state === stateFilter);
      }
      const labelFilters = asStringArray(args.labels).map((l) => l.toLowerCase());
      if (labelFilters.length > 0) {
        issues = issues.filter((i) =>
          labelFilters.every((l) => i.labels.map((x) => x.toLowerCase()).includes(l)),
        );
      }
      const since = asOptionalString(args.since);
      if (since) {
        issues = issues.filter((i) => i.updated_at >= since);
      }
      const after = asOptionalString(args.after);
      if (after) {
        const idx = issues.findIndex((i) => String(i.id) === after || String(i.number) === after);
        if (idx >= 0) {
          issues = issues.slice(idx + 1);
        }
      }
      return paginate(issues.map(summarizeIssue), args.page, args.perPage);
    },

    issue_read: (args) => {
      const repo = getRepo(args);
      const issueNumber = asNumber(args.issue_number, "issue_number");
      const method = asString(args.method, "method");
      const issue = getIssue(repo, issueNumber);

      switch (method) {
        case "get":
          return summarizeIssue(issue);
        case "get_comments":
          return paginate(issue.comments, args.page, args.perPage);
        case "get_labels":
          return issue.labels.map((labelName) => {
            const found = repo.labels.find((l) => l.name === labelName);
            return found ?? { name: labelName, color: "ededed", description: "" };
          });
        case "get_sub_issues": {
          const children = issue.sub_issue_ids
            .map((id) => repo.issues.find((i) => i.id === id))
            .filter((i): i is GithubIssue => Boolean(i))
            .map(summarizeIssue);
          return paginate(children, args.page, args.perPage);
        }
        default:
          throw new Error(`Unsupported issue_read method: ${method}`);
      }
    },

    issue_write: (args) => {
      const repo = getRepo(args);
      const method = asString(args.method, "method");

      if (method === "create") {
        const title = asString(args.title, "title");
        const body = typeof args.body === "string" ? args.body : "";
        const nextNumber =
          repo.issues.reduce((max, i) => Math.max(max, i.number), 0) + 1;
        const now = nextTimestamp();
        const created: GithubIssue = {
          id: allocId(),
          number: nextNumber,
          title,
          body,
          state: args.state === "closed" ? "closed" : "open",
          user: state.currentUser.login,
          labels: asStringArray(args.labels),
          assignees: asStringArray(args.assignees),
          created_at: now,
          updated_at: now,
          comments: [],
          sub_issue_ids: [],
        };
        repo.issues.push(created);
        return summarizeIssue(created);
      }

      if (method === "update") {
        const issueNumber = asNumber(args.issue_number, "issue_number");
        const issue = getIssue(repo, issueNumber);
        if (typeof args.title === "string") issue.title = args.title;
        if (typeof args.body === "string") issue.body = args.body;
        if (args.state === "open" || args.state === "closed") issue.state = args.state;
        if (Array.isArray(args.labels)) issue.labels = asStringArray(args.labels);
        if (Array.isArray(args.assignees)) issue.assignees = asStringArray(args.assignees);
        issue.updated_at = nextTimestamp();
        return summarizeIssue(issue);
      }

      throw new Error(`Unsupported issue_write method: ${method}`);
    },

    add_issue_comment: (args) => {
      const repo = getRepo(args);
      const issueNumber = asNumber(args.issue_number, "issue_number");
      const body = asString(args.body, "body");
      const comment: GithubIssueComment = {
        id: allocId(),
        user: state.currentUser.login,
        body,
        created_at: nextTimestamp(),
      };
      const issue = repo.issues.find((i) => i.number === issueNumber);
      if (issue) {
        issue.comments.push(comment);
        issue.updated_at = comment.created_at;
        return { ...comment, issue_number: issueNumber };
      }
      const pr = repo.pullRequests.find((p) => p.number === issueNumber);
      if (pr) {
        pr.comments.push(comment);
        pr.updated_at = comment.created_at;
        return { ...comment, issue_number: issueNumber };
      }
      throw new Error(`Issue or pull request #${issueNumber} not found in ${repo.full_name}`);
    },

    list_issue_types: (args) => {
      const repo = getRepo(args);
      return state.issueTypes[repo.owner] ?? state.issueTypes["acme-corp"] ?? [];
    },

    sub_issue_write: (args) => {
      const repo = getRepo(args);
      const method = asString(args.method, "method");
      const issueNumber = asNumber(args.issue_number, "issue_number");
      const subIssueId = asNumber(args.sub_issue_id, "sub_issue_id");
      const parent = getIssue(repo, issueNumber);
      const child = repo.issues.find((i) => i.id === subIssueId);
      if (!child) {
        throw new Error(`Sub-issue ID ${subIssueId} not found in ${repo.full_name}`);
      }

      if (method === "add") {
        if (args.replace_parent === true) {
          for (const other of repo.issues) {
            if (other.number !== parent.number) {
              other.sub_issue_ids = other.sub_issue_ids.filter((id) => id !== subIssueId);
            }
          }
        }
        if (!parent.sub_issue_ids.includes(subIssueId)) {
          parent.sub_issue_ids.push(subIssueId);
        }
        return { method, issue_number: issueNumber, sub_issue_id: subIssueId, sub_issue_ids: [...parent.sub_issue_ids] };
      }

      if (method === "remove") {
        parent.sub_issue_ids = parent.sub_issue_ids.filter((id) => id !== subIssueId);
        return { method, issue_number: issueNumber, sub_issue_id: subIssueId, sub_issue_ids: [...parent.sub_issue_ids] };
      }

      if (method === "reprioritize") {
        parent.sub_issue_ids = [subIssueId, ...parent.sub_issue_ids.filter((id) => id !== subIssueId)];
        return { method, issue_number: issueNumber, sub_issue_id: subIssueId, sub_issue_ids: [...parent.sub_issue_ids] };
      }

      throw new Error(`Unsupported sub_issue_write method: ${method}`);
    },

    search_pull_requests: (args) => {
      const query = asString(args.query, "query");
      const { qualifiers, terms } = parseSearchQuery(query);
      const hits: Array<ReturnType<typeof summarizePr> & { repository: string }> = [];
      for (const repo of Object.values(state.repos)) {
        if (qualifiers.repo && !qualifiers.repo.includes(repo.full_name.toLowerCase())) continue;
        if (qualifiers.org && !qualifiers.org.includes(repo.owner.toLowerCase())) continue;
        for (const pr of repo.pullRequests) {
          if (qualifiers.is?.includes("open") && pr.state !== "open") continue;
          if (qualifiers.is?.includes("closed") && pr.state !== "closed") continue;
          if (qualifiers.is?.includes("merged") && !pr.merged) continue;
          if (qualifiers.base && !qualifiers.base.includes(pr.base.toLowerCase())) continue;
          if (qualifiers.head && !qualifiers.head.includes(pr.head.toLowerCase())) continue;
          const haystack = `${pr.title} ${pr.body} ${pr.head} ${pr.base}`.toLowerCase();
          if (terms.every((t) => haystack.includes(t))) {
            hits.push({ ...summarizePr(pr), repository: repo.full_name });
          }
        }
      }
      const items = paginate(hits, args.page, args.perPage);
      return { total_count: hits.length, items };
    },

    list_pull_requests: (args) => {
      const repo = getRepo(args);
      let prs = [...repo.pullRequests];
      const stateFilter = asOptionalString(args.state) ?? "open";
      if (stateFilter !== "all") {
        prs = prs.filter((pr) => pr.state === stateFilter);
      }
      const baseFilter = asOptionalString(args.base);
      if (baseFilter) {
        prs = prs.filter((pr) => pr.base === baseFilter);
      }
      const headFilter = asOptionalString(args.head);
      if (headFilter) {
        prs = prs.filter((pr) => pr.head === headFilter || headFilter.endsWith(`:${pr.head}`));
      }
      const sort = asOptionalString(args.sort);
      if (sort === "updated") {
        prs.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      } else if (sort === "created") {
        prs.sort((a, b) => b.created_at.localeCompare(a.created_at));
      } else if (sort === "popularity") {
        prs.sort((a, b) => b.comments.length - a.comments.length);
      } else if (sort === "long-running") {
        prs.sort((a, b) => a.created_at.localeCompare(b.created_at));
      }
      return paginate(prs.map(summarizePr), args.page, args.perPage);
    },

    pull_request_read: (args) => {
      const repo = getRepo(args);
      const pullNumber = asNumber(args.pullNumber, "pullNumber");
      const method = asString(args.method, "method");
      const pr = getPullRequest(repo, pullNumber);

      switch (method) {
        case "get":
          return summarizePr(pr);
        case "get_diff":
          return { pullNumber: pr.number, diff: pr.diff };
        case "get_status":
          return { ...pr.status };
        case "get_files":
          return paginate(pr.files, args.page, args.perPage);
        case "get_review_comments":
          return paginate(pr.reviewComments, args.page, args.perPage);
        case "get_reviews":
          return paginate(pr.reviews, args.page, args.perPage);
        case "get_comments":
          return paginate(pr.comments, args.page, args.perPage);
        default:
          throw new Error(`Unsupported pull_request_read method: ${method}`);
      }
    },

    create_pull_request: (args) => {
      const repo = getRepo(args);
      const title = asString(args.title, "title");
      const head = asString(args.head, "head");
      const base = asString(args.base, "base");
      const body = typeof args.body === "string" ? args.body : "";
      const nextNumber =
        repo.pullRequests.reduce((max, p) => Math.max(max, p.number), 0) + 1;
      const headBranch = repo.branches.find((b) => b.name === head);
      const headSha = headBranch?.commit.sha ?? nextSha("e");
      const now = nextTimestamp();

      const created: GithubPullRequest = {
        id: allocId(),
        number: nextNumber,
        title,
        body,
        state: "open",
        draft: args.draft === true,
        merged: false,
        merge_commit_sha: null,
        base,
        head,
        head_sha: headSha,
        behindBy: 0,
        user: state.currentUser.login,
        maintainer_can_modify: args.maintainer_can_modify !== false,
        created_at: now,
        updated_at: now,
        diff: "",
        files: [],
        status: {
          state: "success",
          sha: headSha,
          statuses: [],
          check_runs: [],
        },
        comments: [],
        reviews: [],
        reviewComments: [],
        pendingReview: null,
        copilotReviewRequested: false,
      };
      repo.pullRequests.push(created);
      return summarizePr(created);
    },

    update_pull_request: (args) => {
      const repo = getRepo(args);
      const pullNumber = asNumber(args.pullNumber, "pullNumber");
      const pr = getPullRequest(repo, pullNumber);
      if (typeof args.title === "string") pr.title = args.title;
      if (typeof args.body === "string") pr.body = args.body;
      if (args.state === "open" || args.state === "closed") pr.state = args.state;
      if (typeof args.base === "string") pr.base = args.base;
      pr.updated_at = nextTimestamp();
      return summarizePr(pr);
    },

    merge_pull_request: (args) => {
      const repo = getRepo(args);
      const pullNumber = asNumber(args.pullNumber, "pullNumber");
      const pr = getPullRequest(repo, pullNumber);
      if (pr.merged) {
        throw new Error(`Pull request #${pullNumber} is already merged`);
      }
      if (pr.state !== "open") {
        throw new Error(`Pull request #${pullNumber} is not open`);
      }
      const expectedSha = asOptionalString(args.sha);
      if (expectedSha && expectedSha !== pr.head_sha) {
        throw new Error(`Head branch SHA mismatch for pull request #${pullNumber}`);
      }
      const mergeMethod = asOptionalString(args.merge_method) ?? "merge";
      const mergeSha = nextSha("m");
      pr.merged = true;
      pr.state = "closed";
      pr.merge_commit_sha = mergeSha;
      pr.updated_at = nextTimestamp();

      const baseBranch = repo.branches.find((b) => b.name === pr.base);
      if (baseBranch) {
        baseBranch.commit.sha = mergeSha;
      }
      repo.commits.unshift({
        sha: mergeSha,
        message: asOptionalString(args.commit_title) ?? `Merge pull request #${pullNumber} from ${pr.head}`,
        author: {
          name: state.currentUser.name,
          email: state.currentUser.email,
          login: state.currentUser.login,
          date: pr.updated_at,
        },
        committer: { name: state.currentUser.name, email: state.currentUser.email, date: pr.updated_at },
        parents: [{ sha: pr.head_sha }],
        stats: { total: pr.files.length, additions: pr.files.length, deletions: 0 },
        files: pr.files,
      });

      return {
        merged: true,
        sha: mergeSha,
        pullNumber,
        merge_method: mergeMethod,
        message: "Pull Request successfully merged",
      };
    },

    update_pull_request_branch: (args) => {
      const repo = getRepo(args);
      const pullNumber = asNumber(args.pullNumber, "pullNumber");
      const pr = getPullRequest(repo, pullNumber);
      if (pr.state !== "open") {
        throw new Error(`Cannot update branch for closed pull request #${pullNumber}`);
      }
      pr.behindBy = 0;
      pr.head_sha = nextSha("b");
      pr.status.sha = pr.head_sha;
      pr.updated_at = nextTimestamp();
      const headBranch = repo.branches.find((b) => b.name === pr.head);
      if (headBranch) {
        headBranch.commit.sha = pr.head_sha;
      }
      return {
        updated: true,
        pullNumber,
        message: "Updating pull request branch.",
      };
    },

    pull_request_review_write: (args) => {
      const repo = getRepo(args);
      const pullNumber = asNumber(args.pullNumber, "pullNumber");
      const method = asString(args.method, "method");
      const pr = getPullRequest(repo, pullNumber);

      if (method === "create") {
        const body = typeof args.body === "string" ? args.body : "";
        const event = asOptionalString(args.event) as GithubReview["event"] | undefined;
        if (event) {
          const submitted: GithubReview = {
            id: allocId(),
            pullNumber,
            user: state.currentUser.login,
            state: eventToReviewState(event),
            event,
            body,
            submitted_at: nextTimestamp(),
            comments: [],
          };
          pr.reviews.push(submitted);
          pr.updated_at = submitted.submitted_at!;
          return { ...submitted };
        }

        if (pr.pendingReview) {
          throw new Error(`A pending review already exists for pull request #${pullNumber} in ${repo.full_name}`);
        }
        const pending: GithubReview = {
          id: allocId(),
          pullNumber,
          user: state.currentUser.login,
          state: "PENDING",
          body,
          comments: [],
        };
        pr.pendingReview = pending;
        return { ...pending };
      }

      if (method === "submit_pending") {
        if (!pr.pendingReview) {
          throw new Error(`No pending review exists for pull request #${pullNumber} in ${repo.full_name}`);
        }
        const event = (asOptionalString(args.event) ?? "COMMENT") as NonNullable<GithubReview["event"]>;
        const finalized: GithubReview = {
          ...pr.pendingReview,
          state: eventToReviewState(event),
          event,
          body: typeof args.body === "string" ? args.body : pr.pendingReview.body,
          submitted_at: nextTimestamp(),
          comments: [...pr.pendingReview.comments],
        };
        pr.reviews.push(finalized);
        pr.reviewComments.push(...finalized.comments);
        pr.pendingReview = null;
        pr.updated_at = finalized.submitted_at!;
        return { ...finalized };
      }

      if (method === "delete_pending") {
        if (!pr.pendingReview) {
          throw new Error(`No pending review exists for pull request #${pullNumber} in ${repo.full_name}`);
        }
        const deletedId = pr.pendingReview.id;
        pr.pendingReview = null;
        return { deleted: true, id: deletedId, pullNumber };
      }

      throw new Error(`Unsupported pull_request_review_write method: ${method}`);
    },

    add_comment_to_pending_review: (args) => {
      const repo = getRepo(args);
      const pullNumber = asNumber(args.pullNumber, "pullNumber");
      const pr = getPullRequest(repo, pullNumber);
      if (!pr.pendingReview) {
        throw new Error(
          `No pending review exists for pull request #${pullNumber} in ${repo.full_name}. Create a pending review first.`,
        );
      }
      const body = asString(args.body, "body");
      const path = asString(args.path, "path");
      const line = asNumber(args.line, "line");
      const side = asString(args.side, "side");
      if (side !== "LEFT" && side !== "RIGHT") {
        throw new Error(`Invalid diff side: ${side}`);
      }

      const comment: GithubReviewComment = {
        id: allocId(),
        path,
        line,
        side,
        body,
        user: state.currentUser.login,
        created_at: nextTimestamp(),
      };
      pr.pendingReview.comments.push(comment);
      return { ...comment, review_id: pr.pendingReview.id, pullNumber };
    },

    request_copilot_review: (args) => {
      const repo = getRepo(args);
      const pullNumber = asNumber(args.pullNumber, "pullNumber");
      const pr = getPullRequest(repo, pullNumber);
      pr.copilotReviewRequested = true;
      pr.updated_at = nextTimestamp();
      return {
        requested: true,
        pullNumber,
        reviewer: "copilot-pull-request-reviewer",
        status: "requested",
      };
    },

    list_labels: (args) => {
      const repo = getRepo(args);
      return paginate(repo.labels, args.page, args.perPage);
    },

    get_label: (args) => {
      const repo = getRepo(args);
      const name = asString(args.name, "name");
      const label = repo.labels.find((l) => l.name.toLowerCase() === name.toLowerCase());
      if (!label) {
        throw new Error(`Label not found: ${name} in ${repo.full_name}`);
      }
      return { ...label };
    },

    list_workflows: (args) => {
      const repo = getRepo(args);
      const items = paginate(repo.workflows, args.page, args.perPage);
      return { total_count: repo.workflows.length, workflows: items };
    },

    list_workflow_runs: (args) => {
      const repo = getRepo(args);
      const workflowId = asString(args.workflow_id, "workflow_id");
      let runs = repo.workflowRuns.filter(
        (run) =>
          String(run.workflow_id) === workflowId ||
          run.workflow_path === workflowId ||
          run.workflow_path.endsWith(`/${workflowId}`),
      );
      const branch = asOptionalString(args.branch);
      if (branch) runs = runs.filter((r) => r.head_branch === branch);
      const event = asOptionalString(args.event);
      if (event) runs = runs.filter((r) => r.event === event);
      const status = asOptionalString(args.status);
      if (status) runs = runs.filter((r) => r.status === status || r.conclusion === status);

      const items = paginate(
        runs.map(({ jobs: _jobs, ...meta }) => meta),
        args.page,
        args.perPage,
      );
      return { total_count: runs.length, workflow_runs: items };
    },

    get_workflow_run: (args) => {
      const repo = getRepo(args);
      const runId = asNumber(args.run_id, "run_id");
      const run = repo.workflowRuns.find((r) => r.id === runId);
      if (!run) {
        throw new Error(`Workflow run ${runId} not found in ${repo.full_name}`);
      }
      const { jobs: _jobs, ...meta } = run;
      return meta;
    },

    list_workflow_jobs: (args) => {
      const repo = getRepo(args);
      const runId = asNumber(args.run_id, "run_id");
      const run = repo.workflowRuns.find((r) => r.id === runId);
      if (!run) {
        throw new Error(`Workflow run ${runId} not found in ${repo.full_name}`);
      }
      const filter = asOptionalString(args.filter) ?? "latest";
      let jobs = [...run.jobs];
      if (filter === "latest") {
        const maxAttempt = jobs.reduce((max, j) => Math.max(max, j.run_attempt), 1);
        jobs = jobs.filter((j) => j.run_attempt === maxAttempt);
      }
      const items = paginate(jobs, args.page, args.perPage);
      return { total_count: jobs.length, jobs: items };
    },
  };

  return handlers;
}
