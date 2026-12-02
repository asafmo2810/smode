# `smode` Local Search Backend Comparison (suite=standard)

- **Generated:** 2026-12-01T19:57:01.540Z
- **Catalog Size:** 100 tools (8 core + 16 near-miss distractors + 76 orthogonal)
- **Eval Queries:** 12

## Summary Comparison

| Backend | Status | Load Time | RSS Delta | Avg / P95 Query | MRR | Recall@1 | Recall@3 | Recall@5 | All-Expected@5 | Near-Miss Confusion@1 |
| :--- | :---: | ---: | ---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `bm25` | ✅ | 0 ms | 0.0 MB | 1.5 / 12.2 ms | 0.861 | 75.0% | 100.0% | 100.0% | 83.3% | 0.0% |
| `bm25-fallback` | ✅ | 0 ms | 0.0 MB | 2.5 / 7.9 ms | 0.903 | 83.3% | 100.0% | 100.0% | 83.3% | 0.0% |
| `embedding` | ✅ | 206 ms | 87.4 MB | 7.6 / 9.1 ms | 0.903 | 83.3% | 100.0% | 100.0% | 83.3% | 0.0% |
| `hybrid` | ✅ | 194 ms | 22.6 MB | 10.4 / 20.3 ms | 0.889 | 83.3% | 100.0% | 100.0% | 83.3% | 0.0% |

## Category Breakdown

| Category | Count | `bm25` R@1 / All@5 / MRR | `bm25-fallback` R@1 / All@5 / MRR | `embedding` R@1 / All@5 / MRR | `hybrid` R@1 / All@5 / MRR |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `A_task` | 5 | 40% / 60% / 0.67 | 60% / 60% / 0.77 | 60% / 60% / 0.77 | 60% / 60% / 0.73 |
| `B_unseen` | 7 | 100% / 100% / 1.00 | 100% / 100% / 1.00 | 100% / 100% / 1.00 | 100% / 100% / 1.00 |

## Per-Query Breakdown

| Category | Query | Expected | `bm25` Top-1 (All@5) | `bm25-fallback` Top-1 (All@5) | `embedding` Top-1 (All@5) | `hybrid` Top-1 (All@5) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `A_task` | membership tier and seat allowance for an account | `list_users, get_billing_subscription` | ✅ `get_billing_subscription` [ALL✅] | ✅ `get_billing_subscription` [ALL✅] | ✅ `get_billing_subscription` [ALL✅] | ✅ `get_billing_subscription` [ALL✅] |
| `A_task` | big unpaid bills past due strictly above 500 dollars | `list_invoices` | 🟡@3 `get_invoice_pdf` | ✅ `list_invoices` | ✅ `list_invoices` | ✅ `list_invoices` |
| `A_task` | currently ongoing outages grouped by responsible person squad | `list_incidents, get_user` | 🟡@3 `list_team_memberships` [PARTIAL] | 🟡@3 `list_incident_postmortems` [PARTIAL] | 🟡@3 `list_incident_postmortems` [PARTIAL] | 🟡@3 `list_incident_postmortems` [PARTIAL] |
| `A_task` | top tier customers with unresolved code changes waiting for review | `list_pull_requests, list_users` | 🟡@3 `list_code_review_comments` [PARTIAL] | 🟡@3 `list_code_review_comments` [PARTIAL] | 🟡@3 `list_code_review_comments` [PARTIAL] | 🟡@3 `list_code_review_comments` [PARTIAL] |
| `A_task` | severe alarms firing and remediation playbook for affected component | `list_system_alerts, get_service_runbook` | ✅ `list_system_alerts` [ALL✅] | ✅ `list_system_alerts` [ALL✅] | ✅ `list_system_alerts` [ALL✅] | ✅ `list_system_alerts` [ALL✅] |
| `B_unseen` | who has admin rights and access roles on this account | `get_user_permissions` | ✅ `get_user_permissions` | ✅ `get_user_permissions` | ✅ `get_user_permissions` | ✅ `get_user_permissions` |
| `B_unseen` | download a printable receipt document | `get_invoice_pdf` | ✅ `get_invoice_pdf` | ✅ `get_invoice_pdf` | ✅ `get_invoice_pdf` | ✅ `get_invoice_pdf` |
| `B_unseen` | who is carrying the pager tonight on primary duty | `list_oncall_rotations` | ✅ `list_oncall_rotations` | ✅ `list_oncall_rotations` | ✅ `list_oncall_rotations` | ✅ `list_oncall_rotations` |
| `B_unseen` | is our uptime reliability error budget burning too fast | `get_service_slo_report` | ✅ `get_service_slo_report` | ✅ `get_service_slo_report` | ✅ `get_service_slo_report` | ✅ `get_service_slo_report` |
| `B_unseen` | check if monitoring notifications are muted during maintenance | `list_alert_silences` | ✅ `list_alert_silences` | ✅ `list_alert_silences` | ✅ `list_alert_silences` | ✅ `list_alert_silences` |
| `B_unseen` | inspect recent git history pushed to main | `list_repo_commits` | ✅ `list_repo_commits` | ✅ `list_repo_commits` | ✅ `list_repo_commits` | ✅ `list_repo_commits` |
| `B_unseen` | which credit card or bank method is saved on file | `get_billing_payment_methods` | ✅ `get_billing_payment_methods` | ✅ `get_billing_payment_methods` | ✅ `get_billing_payment_methods` | ✅ `get_billing_payment_methods` |
