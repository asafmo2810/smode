import type { Tool } from "@modelcontextprotocol/sdk/types.js";

type Property = Record<string, unknown>;
const text = (description: string): Property => ({ type: "string", description });
const integer = (description: string): Property => ({ type: "integer", description });
const flag = (description: string): Property => ({ type: "boolean", description });
const choice = (description: string, ...values: string[]): Property => ({ ...text(description), enum: values });
const array = (description: string, items: Property): Property => ({ type: "array", description, items });

function tool(name: string, description: string, properties: Record<string, Property> = {}, required: string[] = []): Tool {
  return { name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } };
}

const project = { project_id: text("Supabase project reference") };
const supabase = (name: string, description: string, properties: Record<string, Property> = {}, required: string[] = []) =>
  tool(name, description, { ...project, ...properties }, ["project_id", ...required]);
const organization = { organization_id: text("Organization identifier") };
const branch = { branch_id: text("Development branch identifier") };
const functionName = { function_slug: text("Edge Function slug") };

const page = { pageId: integer("ID of the open browser page") };
const element = { uid: text("Element identifier from the latest accessibility snapshot") };
const chrome = (name: string, description: string, properties: Record<string, Property> = {}, required: string[] = []) =>
  tool(name, description, { ...page, ...properties }, ["pageId", ...required]);
const url = { url: text("URL to open in the browser") };
const pagination = { page: integer("Page number, starting at 1"), perPage: integer("Maximum results per page") };

const repo = { owner: text("Repository owner or organization"), repo: text("Repository name") };
const github = (name: string, description: string, properties: Record<string, Property> = {}, required: string[] = []) =>
  tool(name, description, { ...repo, ...properties }, ["owner", "repo", ...required]);
const search = (name: string, description: string) =>
  tool(name, description, { query: text("GitHub search query with optional qualifiers"), ...pagination }, ["query"]);
const issue = { issue_number: integer("Issue number within the repository") };
const pull = { pullNumber: integer("Pull request number within the repository") };
const title = { title: text("Title shown on GitHub") };
const body = { body: text("Markdown description or comment") };
const ref = { ref: text("Git reference, such as refs/heads/main") };
const sha = { sha: text("Commit SHA") };

const pack = {
  compress: flag("Keep key declarations and omit implementation detail"),
  includePatterns: text("Comma-separated glob patterns to include"),
  ignorePatterns: text("Comma-separated glob patterns to exclude"),
};
const output = { outputId: text("Identifier of a previous Repomix output") };
const path = { path: text("Path to read from the local workspace") };
const query = { query: text("Question or task to match against the library documentation") };

// Fixed representative schemas. The published presets and versions of these servers expose different catalogs.
export const REAL_WORLD_STACK = {
  supabase: [
    tool("list_projects", "List projects the current Supabase account can access."),
    supabase("get_project", "Retrieve a project's region, status, and database metadata."),
    tool("list_organizations", "List organizations the current account belongs to."),
    tool("get_organization", "Retrieve an organization's name and billing configuration.", organization, ["organization_id"]),
    tool("get_cost", "Estimate the cost of provisioning a project or branch.", { ...organization, type: choice("Resource to price", "project", "branch") }, ["organization_id", "type"]),
    tool("confirm_cost", "Record approval of an estimate before provisioning a resource.", { ...organization, type: choice("Resource to provision", "project", "branch"), recurrence: choice("Billing interval", "hourly", "monthly"), amount: { type: "number" } }, ["organization_id", "type", "amount"]),
    tool("create_project", "Provision a project in the organization's chosen region.", { ...organization, name: text("Project display name"), region: text("Region code"), confirm_cost_id: text("Approved estimate identifier") }, ["organization_id", "name", "confirm_cost_id"]),
    supabase("pause_project", "Pause a project's compute resources."),
    supabase("restore_project", "Restart a previously paused project."),
    supabase("list_tables", "List tables and columns across the selected Postgres schemas.", { schemas: array("Schemas to include", text("Schema name")) }),
    supabase("list_extensions", "List Postgres extensions available to the project."),
    supabase("list_migrations", "List recorded database migration names and versions."),
    supabase("apply_migration", "Apply a named schema migration and record it in migration history.", { name: text("Migration name"), query: text("SQL statements for the migration") }, ["name", "query"]),
    supabase("execute_sql", "Run a SQL query and return the selected rows or command result.", { query: text("SQL statement to execute") }, ["query"]),
    supabase("get_logs", "Retrieve recent logs from a selected Supabase service.", { service: choice("Service to inspect", "api", "postgres", "auth", "storage", "edge-function", "realtime") }, ["service"]),
    supabase("get_advisors", "List project recommendations from the selected advisor.", { type: choice("Advisor category", "security", "performance") }, ["type"]),
    supabase("get_project_url", "Get the project's API URL."),
    supabase("get_publishable_keys", "List public integration keys for the project."),
    supabase("generate_typescript_types", "Generate TypeScript definitions from the Postgres schema."),
    supabase("list_edge_functions", "List deployed Edge Functions and their versions."),
    supabase("get_edge_function", "Get the source and metadata for a deployed function.", functionName, ["function_slug"]),
    supabase("deploy_edge_function", "Deploy a function with its source files and optional import map.", {
      name: text("Function name"),
      entrypoint_path: text("Path to the function entry point"),
      import_map_path: text("Path to the import map"),
      verify_jwt: flag("Require JWT verification on incoming requests"),
      files: array("Source files to deploy", { type: "object", properties: { name: text("Relative file path"), content: text("File contents") }, required: ["name", "content"] }),
    }, ["name", "files"]),
    supabase("create_branch", "Create a database development branch for the project.", { name: text("Branch name"), confirm_cost_id: text("Approved estimate identifier") }, ["name", "confirm_cost_id"]),
    supabase("list_branches", "List database development branches and their statuses."),
    tool("delete_branch", "Delete a database development branch.", branch, ["branch_id"]),
    tool("merge_branch", "Merge a development branch into its parent project.", branch, ["branch_id"]),
    tool("reset_branch", "Reset a development branch to an earlier migration.", { ...branch, migration_version: text("Migration to reset to") }, ["branch_id"]),
  ],
  chrome_devtools: [
    chrome("click", "Click an element identified by a page snapshot.", { ...element, dblClick: flag("Perform a double click") }, ["uid"]),
    chrome("drag", "Drag an element onto another element on the page.", { from_uid: text("Source element identifier"), to_uid: text("Destination element identifier") }, ["from_uid", "to_uid"]),
    chrome("fill", "Set the value of a form field.", { ...element, value: text("Text to enter or option to select") }, ["uid", "value"]),
    chrome("fill_form", "Fill several form fields in one browser operation.", { elements: array("Fields to fill", { type: "object", properties: { ...element, value: text("New field value") }, required: ["uid", "value"] }) }, ["elements"]),
    chrome("handle_dialog", "Accept or dismiss a JavaScript dialog.", { action: choice("Dialog action", "accept", "dismiss"), promptText: text("Optional response to a prompt dialog") }, ["action"]),
    chrome("hover", "Move the pointer over an element.", element, ["uid"]),
    chrome("press_key", "Send a keyboard shortcut or key press to the page.", { key: text("Key or chord, for example Control+Enter") }, ["key"]),
    chrome("type_text", "Type into the element that currently has keyboard focus.", { text: text("Text to type") }, ["text"]),
    chrome("close_page", "Close an open browser page."),
    tool("list_pages", "List open browser pages and their IDs."),
    chrome("navigate_page", "Navigate, reload, or move through the browser history.", { ...url, type: choice("Navigation mode", "url", "back", "forward", "reload"), ignoreCache: flag("Bypass cached resources"), timeout: integer("Navigation timeout in milliseconds") }),
    tool("new_page", "Open a URL in a new browser tab.", { ...url, background: flag("Open the tab in the background") }, ["url"]),
    chrome("select_page", "Bring a browser page to the foreground."),
    chrome("wait_for", "Wait until one of the requested strings is visible on the page.", { text: array("Text to wait for", text("Visible text")), timeout: integer("Maximum wait in milliseconds") }, ["text"]),
    chrome("emulate", "Override network, CPU, and device characteristics for the page.", { networkConditions: choice("Connection profile", "Offline", "Slow 3G", "Fast 4G"), cpuThrottlingRate: integer("CPU slowdown factor"), geolocation: { type: "object", properties: { latitude: { type: "number" }, longitude: { type: "number" } }, required: ["latitude", "longitude"] } }),
    chrome("resize_page", "Set the browser viewport dimensions in pixels.", { width: integer("Viewport width"), height: integer("Viewport height") }, ["width", "height"]),
    chrome("performance_analyze_insight", "Read an insight from an earlier browser trace.", { insightSetId: text("Trace insight set identifier"), insightName: text("Name of the performance insight") }, ["insightSetId", "insightName"]),
    chrome("performance_start_trace", "Start recording browser performance events.", { reload: flag("Reload before recording"), autoStop: flag("Stop the recording automatically"), filePath: text("Optional destination for the trace") }),
    chrome("performance_stop_trace", "Stop the trace and return performance measurements."),
    chrome("get_network_request", "Read the request and response for a captured network entry.", { reqid: integer("Request identifier from the network list") }),
    chrome("list_network_requests", "List recent network requests, optionally filtered by resource type.", { pageIdx: integer("Zero-based page index"), pageSize: integer("Entries per page"), resourceTypes: array("Filter resource types", choice("Browser resource type", "document", "stylesheet", "image", "script", "xhr", "fetch")) }),
    chrome("evaluate_script", "Evaluate a function in the current page and return its serialized result.", { function: text("JavaScript function declaration or arrow expression"), args: array("Page element arguments", { type: "object", properties: element, required: ["uid"] }) }, ["function"]),
    chrome("get_console_message", "Retrieve a console entry by its message ID.", { msgid: integer("Console message identifier") }, ["msgid"]),
    chrome("list_console_messages", "List browser console messages with optional level filtering.", { pageIdx: integer("Zero-based page index"), pageSize: integer("Messages per page"), types: array("Message levels", choice("Console level", "log", "info", "warn", "error")) }),
    chrome("take_screenshot", "Capture the viewport, the entire page, or a selected element.", { ...element, fullPage: flag("Capture the full page"), format: choice("Image format", "png", "jpeg", "webp"), quality: integer("Image quality from 0 to 100"), filePath: text("Optional destination path") }),
    chrome("take_snapshot", "Read a structured accessibility tree for the current page.", { verbose: flag("Include more fields from each accessibility node"), filePath: text("Optional destination for the snapshot") }),
  ],
  github: [
    tool("get_me", "Show the GitHub user associated with the current credentials."),
    search("search_repositories", "Find repositories by name, topic, language, or other search qualifiers."),
    search("search_code", "Find matching source files across accessible repositories."),
    search("search_users", "Find GitHub accounts matching the supplied query."),
    github("get_file_contents", "Read a file or directory at a specific Git reference.", { ...ref, ...sha, path: text("Repository-relative path") }, ["path"]),
    github("create_or_update_file", "Commit file contents to the specified branch.", { path: text("Repository-relative file path"), content: text("Base64-encoded file contents"), message: text("Commit message"), branch: text("Target branch"), ...sha }, ["path", "content", "message", "branch"]),
    github("delete_file", "Commit the removal of a file.", { path: text("Repository-relative file path"), message: text("Commit message"), branch: text("Target branch") }, ["path", "message", "branch"]),
    github("push_files", "Commit a batch of source files to a branch.", { branch: text("Target branch"), message: text("Commit message"), files: array("Files to commit", { type: "object", properties: { path: text("Repository-relative file path"), content: text("New file contents") }, required: ["path", "content"] }) }, ["branch", "message", "files"]),
    tool("create_repository", "Create a new repository with optional initialization.", { name: text("New repository name"), organization: text("Organization to create it under"), description: text("Repository description"), private: flag("Restrict repository visibility"), autoInit: flag("Initialize with a README") }, ["name"]),
    github("fork_repository", "Fork a repository to the current user or a chosen organization.", { organization: text("Organization to receive the fork") }),
    github("list_branches", "List the branches in a repository.", pagination),
    github("create_branch", "Create a branch from the default branch or a supplied source branch.", { branch: text("New branch name"), from_branch: text("Source branch name") }, ["branch"]),
    github("list_commits", "List commits on a branch or authored by a user.", { ...sha, ...pagination, author: text("Filter by GitHub username or email") }),
    github("get_commit", "Read the metadata and changed files for a commit.", { ...sha, include_diff: flag("Return the file patches") }, ["sha"]),
    github("list_tags", "List repository tags and their commit references.", pagination),
    github("get_tag", "Read the commit reference of a tag.", { tag: text("Tag name") }, ["tag"]),
    github("list_releases", "List repository releases and their associated tags.", pagination),
    github("get_latest_release", "Get the most recent published repository release."),
    github("get_release_by_tag", "Read release notes and assets for a specified tag.", { tag: text("Release tag name") }, ["tag"]),
    search("search_issues", "Search issues across accessible repositories."),
    github("list_issues", "List repository issues filtered by status, labels, or update time.", { ...pagination, state: choice("Filter issue state", "OPEN", "CLOSED"), labels: array("Filter by label", text("Label name")), since: text("ISO timestamp"), after: text("Pagination cursor") }),
    github("issue_read", "Get issue details or one of its related collections.", { ...issue, ...pagination, method: choice("Issue data to read", "get", "get_comments", "get_labels", "get_sub_issues") }, ["issue_number", "method"]),
    github("issue_write", "Create an issue or update an existing issue.", { ...issue, ...title, ...body, method: choice("Issue operation", "create", "update"), state: choice("New issue state", "open", "closed"), assignees: array("Users to assign", text("GitHub username")), labels: array("Labels to apply", text("Label name")) }, ["method"]),
    github("add_issue_comment", "Add a Markdown comment to an issue or pull request.", { ...issue, ...body }, ["issue_number", "body"]),
    github("list_issue_types", "List the issue types configured for a repository's organization."),
    github("sub_issue_write", "Add, remove, or reprioritize a child issue.", { ...issue, method: choice("Sub-issue operation", "add", "remove", "reprioritize"), sub_issue_id: integer("Child issue ID"), replace_parent: flag("Allow replacing an existing parent") }, ["method", "issue_number", "sub_issue_id"]),
    search("search_pull_requests", "Search pull requests with GitHub query qualifiers."),
    github("list_pull_requests", "List pull requests by branch, status, and sort order.", { ...pagination, state: choice("Pull request state", "open", "closed", "all"), base: text("Target branch filter"), head: text("Source branch filter"), sort: choice("Sort field", "created", "updated", "popularity", "long-running") }),
    github("pull_request_read", "Return pull request details, reviews, or changed files.", { ...pull, ...pagination, method: choice("Pull request data to read", "get", "get_diff", "get_status", "get_files", "get_review_comments", "get_reviews", "get_comments") }, ["pullNumber", "method"]),
    github("create_pull_request", "Open a pull request from one branch into another.", { ...title, ...body, head: text("Source branch"), base: text("Target branch"), draft: flag("Open as a draft"), maintainer_can_modify: flag("Allow maintainers to edit the source branch") }, ["title", "head", "base"]),
    github("update_pull_request", "Edit the title, body, state, or branch of a pull request.", { ...pull, ...title, ...body, state: choice("New pull request state", "open", "closed"), base: text("Target branch") }, ["pullNumber"]),
    github("merge_pull_request", "Merge a pull request with the selected strategy.", { ...pull, merge_method: choice("Merge strategy", "merge", "squash", "rebase"), commit_title: text("Merge commit title"), commit_message: text("Merge commit body"), ...sha }, ["pullNumber"]),
    github("update_pull_request_branch", "Bring a pull request branch up to date with its base.", pull, ["pullNumber"]),
    github("pull_request_review_write", "Create, submit, or delete a pull request review.", { ...pull, ...body, method: choice("Review operation", "create", "submit_pending", "delete_pending"), event: choice("Review verdict", "APPROVE", "REQUEST_CHANGES", "COMMENT") }, ["pullNumber", "method"]),
    github("add_comment_to_pending_review", "Attach a comment to a line in a pending review.", { ...pull, ...body, path: text("Changed file path"), line: integer("Line number in the diff"), side: choice("Diff side", "LEFT", "RIGHT") }, ["pullNumber", "body", "path", "line", "side"]),
    github("request_copilot_review", "Request an automated Copilot pull request review.", pull, ["pullNumber"]),
    github("list_labels", "List the available repository labels.", pagination),
    github("get_label", "Read a label's color and description.", { name: text("Label name") }, ["name"]),
    github("list_workflows", "List GitHub Actions workflow definitions in the repository.", pagination),
    github("list_workflow_runs", "List recent runs of a workflow by branch, event, or status.", { ...pagination, workflow_id: text("Workflow ID or filename"), branch: text("Branch filter"), event: text("Trigger event filter"), status: text("Run status or conclusion") }, ["workflow_id"]),
    github("get_workflow_run", "Read the state and timing of a workflow run.", { run_id: integer("GitHub Actions run ID") }, ["run_id"]),
    github("list_workflow_jobs", "List jobs belonging to a specific workflow run.", { ...pagination, run_id: integer("GitHub Actions run ID"), filter: choice("Job attempts to show", "latest", "all") }, ["run_id"]),
  ],
  repomix: [
    tool("pack_codebase", "Package a local code directory into an indexed text report.", { ...pack, directory: text("Directory to package") }, ["directory"]),
    tool("pack_remote_repository", "Package files from a remote repository with optional filters.", { ...pack, remote: text("Repository URL or owner/name") }, ["remote"]),
    tool("read_repomix_output", "Read a line range from an existing packed report.", { ...output, startLine: integer("First line to read"), endLine: integer("Last line to read") }, ["outputId"]),
    tool("grep_repomix_output", "Search an existing packed report for a regular expression.", { ...output, pattern: text("JavaScript regular expression"), contextLines: integer("Lines of adjacent context"), beforeLines: integer("Context before each match"), afterLines: integer("Context after each match"), ignoreCase: flag("Match without case sensitivity") }, ["outputId", "pattern"]),
    tool("file_system_read_file", "Read a file and count the tokens in its content.", path, ["path"]),
    tool("file_system_read_directory", "List files and subdirectories at the given path.", path, ["path"]),
  ],
  context7: [
    tool("resolve-library-id", "Find documentation libraries matching a library name and a user's question.", { libraryName: text("Library name to resolve"), ...query }, ["libraryName", "query"]),
    tool("query-docs", "Retrieve relevant documentation sections and examples for a resolved library.", { libraryId: text("Resolved library ID such as /org/project"), ...query }, ["libraryId", "query"]),
  ],
} satisfies Record<string, Tool[]>;

export type StackServer = keyof typeof REAL_WORLD_STACK;
