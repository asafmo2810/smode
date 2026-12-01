export type HardCaseCategory = "near_miss" | "idiomatic" | "multi_tool" | "negation_and_scope";

export interface HardSearchEvalCase {
  id: string;
  category: HardCaseCategory;
  query: string;
  expectedTools: string[];
  antiTools?: string[];
}

export const HARD_SEARCH_EVAL_CASES: HardSearchEvalCase[] = [
  // =========================================================================
  // 1. near_miss (8 cases): subtle disambiguation between lookalike tools
  // =========================================================================
  {
    id: "nm_archived_vs_current_invoices",
    category: "near_miss",
    query: "pull the closed FY2024 billing statements for customer usr_004 for our annual tax audit",
    expectedTools: ["list_archived_invoices"],
    antiTools: ["list_invoices", "get_invoice_pdf"],
  },
  {
    id: "nm_postmortems_vs_incidents",
    category: "near_miss",
    query: "read the root-cause writeups the payments squad published after past outages",
    expectedTools: ["list_incident_postmortems"],
    antiTools: ["list_incidents", "get_incident_timeline"],
  },
  {
    id: "nm_timeline_vs_incidents",
    category: "near_miss",
    query: "step-by-step minute-by-minute event log for outage inc_502",
    expectedTools: ["get_incident_timeline"],
    antiTools: ["list_incidents", "list_incident_postmortems"],
  },
  {
    id: "nm_review_comments_vs_prs",
    category: "near_miss",
    query: "fetch the inline feedback notes reviewers left on PR #101 in core-api",
    expectedTools: ["list_code_review_comments"],
    antiTools: ["list_pull_requests", "list_repo_commits"],
  },
  {
    id: "nm_branches_vs_commits",
    category: "near_miss",
    query: "check which branches in core-api have force-push and merge protection enabled",
    expectedTools: ["get_repo_branches"],
    antiTools: ["list_repo_commits", "list_pull_requests"],
  },
  {
    id: "nm_billing_credits_vs_invoices",
    category: "near_miss",
    query: "see how much promo discount or courtesy credit was applied to usr_010's account",
    expectedTools: ["list_billing_credits"],
    antiTools: ["list_invoices", "get_billing_subscription"],
  },
  {
    id: "nm_login_history_vs_audit_logs",
    category: "near_miss",
    query: "when did usr_007 last sign in via Okta SSO and start a new browser session",
    expectedTools: ["get_user_login_history"],
    antiTools: ["search_user_audit_logs", "get_user"],
  },
  {
    id: "nm_permissions_vs_team_memberships",
    category: "near_miss",
    query: "audit whether usr_012 holds elevated delete privileges or only read-only access",
    expectedTools: ["get_user_permissions"],
    antiTools: ["list_team_memberships", "get_user", "list_users"],
  },

  // =========================================================================
  // 2. idiomatic (7 cases): colloquial phrasing with minimal tool-name overlap
  // =========================================================================
  {
    id: "idio_oncall_wakes_up",
    category: "idiomatic",
    query: "who wakes up at 3am if payments catches fire",
    expectedTools: ["list_oncall_rotations"],
  },
  {
    id: "idio_accounting_receipt",
    category: "idiomatic",
    query: "grab a downloadable copy of charge inv_1012 so finance can file it",
    expectedTools: ["get_invoice_pdf"],
  },
  {
    id: "idio_uptime_promise",
    category: "idiomatic",
    query: "are we burning through our 99.9% uptime promise on payments-api",
    expectedTools: ["get_service_slo_report"],
  },
  {
    id: "idio_card_on_file",
    category: "idiomatic",
    query: "see which bank account or card usr_009 uses for autopay",
    expectedTools: ["get_billing_payment_methods"],
  },
  {
    id: "idio_fix_playbook",
    category: "idiomatic",
    query: "what's the emergency checklist to stabilize billing-worker when its queue backs up",
    expectedTools: ["get_service_runbook"],
  },
  {
    id: "idio_snoozed_paging",
    category: "idiomatic",
    query: "did someone hush the paging noise for cdn-edge during tonight's deploy window",
    expectedTools: ["list_alert_silences"],
  },
  {
    id: "idio_whodunit_activity",
    category: "idiomatic",
    query: "trace who changed settings or exported data in the security org this week",
    expectedTools: ["search_user_audit_logs"],
  },

  // =========================================================================
  // 3. multi_tool (6 cases): cross-domain tasks needing 2-3 tools together
  // =========================================================================
  {
    id: "mt_overdue_enterprise_accounts",
    category: "multi_tool",
    query: "find enterprise customers with overdue bills and verify what seat plan they are subscribed to",
    expectedTools: ["list_users", "list_invoices", "get_billing_subscription"],
  },
  {
    id: "mt_critical_alert_oncall_runbook",
    category: "multi_tool",
    query: "for any critical infrastructure alarm currently firing, pull the recovery steps and check who is holding the pager for that squad",
    expectedTools: ["list_system_alerts", "get_service_runbook", "list_oncall_rotations"],
  },
  {
    id: "mt_open_incident_owner_and_timeline",
    category: "multi_tool",
    query: "look up the open service outages, identify the full contact profile of each assigned owner, and pull their chronological event logs",
    expectedTools: ["list_incidents", "get_user", "get_incident_timeline"],
  },
  {
    id: "mt_pr_authors_and_review_threads",
    category: "multi_tool",
    query: "match open pull requests in core-api to the internal employee directory by GitHub handle and fetch any inline reviewer feedback on them",
    expectedTools: ["list_pull_requests", "list_users", "list_code_review_comments"],
  },
  {
    id: "mt_user_offboarding_check",
    category: "multi_tool",
    query: "before offboarding usr_007, check their active RBAC roles, recent SSO sign-in timestamps, and any remaining promotional credits on their billing account",
    expectedTools: ["get_user_permissions", "get_user_login_history", "list_billing_credits"],
  },
  {
    id: "mt_repo_commits_and_slo",
    category: "multi_tool",
    query: "for the payments-api service and billing repo, compare current monthly availability burn against recent commits pushed to main",
    expectedTools: ["get_service_slo_report", "list_repo_commits"],
  },

  // =========================================================================
  // 4. negation_and_scope (4 cases): explicit exclusions / wrong-concept traps
  // =========================================================================
  {
    id: "neg_current_unpaid_not_archived",
    category: "negation_and_scope",
    query: "show current unpaid charges for usr_002 — not closed 2024 historical archives or promotional discounts",
    expectedTools: ["list_invoices"],
    antiTools: ["list_archived_invoices", "list_billing_credits"],
  },
  {
    id: "neg_open_prs_not_review_comments",
    category: "negation_and_scope",
    query: "list open pull requests in core-api, just the PR summaries and authors, not inline code review comment threads or branch protection rules",
    expectedTools: ["list_pull_requests"],
    antiTools: ["list_code_review_comments", "get_repo_branches", "list_repo_commits"],
  },
  {
    id: "neg_firing_alerts_not_silences",
    category: "negation_and_scope",
    query: "which production alerts are actively firing right now, excluding snoozed maintenance windows and historical outage postmortems",
    expectedTools: ["list_system_alerts"],
    antiTools: ["list_alert_silences", "list_incident_postmortems"],
  },
  {
    id: "neg_squad_roster_not_audit_logs",
    category: "negation_and_scope",
    query: "give me the engineering squad headcount and roster links for infra, rather than individual user profiles, activity audit logs, or RBAC permissions",
    expectedTools: ["list_team_memberships"],
    antiTools: ["list_users", "search_user_audit_logs", "get_user_permissions"],
  },
];
