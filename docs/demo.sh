#!/usr/bin/env bash
# Sourced by demo.tape in its disposable terminal. All output uses demo fixtures.

unset PROMPT_COMMAND
PS1='\[\033[1;36m\]demo\[\033[0m\] $ '

demo_scene() {
  printf '\033[H\033[2J'
  printf '\033[1;36m%s\033[0m\n' 'smode — Code-Mode MCP Wrapper'
  printf 'Fixture replay  /  %s\n\n' "$1"
}

demo_benchmark() {
  printf '%s\n' 'Direct MCP → smode   ·   6/6 tasks correct'
  printf '\n%-14s %s\n' 'Est. context' '~113.8k → ~8.4k tokens (-92.6%)'
  printf '%-14s %s\n\n' 'Elapsed' '144.9s → 55.9s (2.6x faster)'
}

npx() {
  case "$*" in
    'smode scan')
      cat <<'SCAN'
Discovered MCP configurations:

  Claude Code     .mcp.json            github, docs
  Codex           .codex/config.toml   issues, runbooks
  VS Code         .vscode/mcp.json     metrics

  Fixture catalog: 5 servers · 120 upstream tools

SCAN
      ;;
    'smode enable --dry-run')
      cat <<'DRY_RUN'
Dry run — proposed changes
  registry:      .smode/registry.json
  backup target: .smode/backups/
  - github, docs, issues, runbooks, metrics
  + smode gateway → search, execute
  Preview only. No files written.

DRY_RUN
      ;;
    'smode enable')
      cat <<'ENABLE'
smode enabled:
  5 servers wrapped across 3 project configs
  2 tools per gateway: search + execute
  Config backups saved to .smode/backups/

ENABLE
      ;;
    'smode disable')
      cat <<'DISABLE'
smode disabled & original MCPs restored:
  Claude Code     github, docs
  Codex           issues, runbooks
  VS Code         metrics

  5 server entries restored across 3 project configs.

DISABLE
      ;;
    *)
      printf 'No recorded demo output for npx %s\n' "$*" >&2
      return 1
      ;;
  esac
}
