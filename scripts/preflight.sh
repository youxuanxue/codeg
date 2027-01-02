#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-all}"
PREFLIGHT_BASE="${PREFLIGHT_BASE:-origin/main}"
REPO_ROOT="$(git rev-parse --show-toplevel)"

resolve_governance_preflight() {
  local local_gov="$REPO_ROOT/.cc-switch/governance/templates/preflight.sh"
  if [ -f "$local_gov" ]; then
    printf '%s\n' "$local_gov"
    return 0
  fi

  local common_dir
  common_dir="$(git -C "$REPO_ROOT" rev-parse --git-common-dir)"
  local common_root
  common_root="$(cd "$REPO_ROOT" && cd "$common_dir/.." && pwd)"
  local common_gov="$common_root/.cc-switch/governance/templates/preflight.sh"
  if [ -f "$common_gov" ]; then
    printf '%s\n' "$common_gov"
    return 0
  fi

  printf '%s\n' "preflight: missing .cc-switch/governance/templates/preflight.sh (checked $local_gov and $common_gov)" >&2
  return 1
}

run_governance() {
  local gov_preflight
  gov_preflight="$(resolve_governance_preflight)"
  PREFLIGHT_REPO_ROOT="$REPO_ROOT" PREFLIGHT_BASE="$PREFLIGHT_BASE" bash "$gov_preflight"

  (
    cd "$REPO_ROOT/src-tauri"
    bash "$REPO_ROOT/src-tauri/scripts/check-crate-boundaries.sh"
    python3 "$REPO_ROOT/src-tauri/scripts/check_tracing_targets.py"
  )
}

run_frontend() {
  (
    cd "$REPO_ROOT"
    pnpm lint .
    pnpm browser:agent:check
    pnpm browser:agent:types
    pnpm relay:shell:check
    pnpm relay:shell:types
    pnpm test
    pnpm build
  )
}

run_backend() {
  local -a app_pkgs=(
    -p codeg
    -p codeg-core
    -p codeg-acp
    -p codeg-work
    -p codeg-harness
    -p codeg-personal-agent
  )

  (
    cd "$REPO_ROOT/src-tauri"
    export INSTA_UPDATE=no
    export RUST_MIN_STACK="${RUST_MIN_STACK:-8388608}"

    cargo test "${app_pkgs[@]}" --features codeg/test-utils
    cargo clippy "${app_pkgs[@]}" --all-targets --features codeg/test-utils -- -D warnings

    cargo test "${app_pkgs[@]}" --no-default-features --features codeg/server-bin --lib --bins
    cargo clippy "${app_pkgs[@]}" --no-default-features --features codeg/server-bin --lib --bins -- -D warnings
  )
}

case "$MODE" in
  all)
    run_governance
    run_frontend
    run_backend
    ;;
  governance)
    run_governance
    ;;
  frontend)
    run_frontend
    ;;
  backend)
    run_backend
    ;;
  *)
    printf '%s\n' "Usage: bash scripts/preflight.sh [all|governance|frontend|backend]" >&2
    exit 2
    ;;
esac

printf 'codeg preflight (%s): PASS\n' "$MODE"
