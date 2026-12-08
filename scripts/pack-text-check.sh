#!/usr/bin/env bash
# J.5 D3 — the pack TEXT check (window hashes of the agentistics packs) for this public repo. The canary grep is done
# by the callers; this script finds the checker the ENGINE ships and runs it:
#   1. $AGENTISTICS_ENGINE_DIR/engine/scripts/packs/check.ts, else <repo>/.engine/... (release.yml's checkout)
#   2. an `agentop` whose engine offers the `pack` verb (`agentop pack catalog` answers)
# Usage: scripts/pack-text-check.sh --staged | --stdin
# Exit 0 clean · 1 a pack trace (or the checker failed) · 3 the check is UNAVAILABLE in an official build.
# Unavailable on a community build (no engine anywhere): exit 0 with a NOTE on stderr — only canaries are checked
# there. An official build (an `agentop` carrying an engine, or AGENTISTICS_OFFICIAL=1) never skips in silence.
set -u
mode="${1:-}"
case "$mode" in --staged|--stdin) ;; *) echo "usage: scripts/pack-text-check.sh --staged | --stdin" >&2; exit 2 ;; esac
root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"

for dir in "${AGENTISTICS_ENGINE_DIR:-}" "$root/.engine"; do
  if [ -n "$dir" ] && [ -f "$dir/engine/scripts/packs/check.ts" ]; then
    bun "$dir/engine/scripts/packs/check.ts" "$mode"; rc=$?
    [ "$rc" -eq 0 ] && exit 0
    [ "$rc" -eq 1 ] && exit 1
    echo "refused: the engine's pack check failed (exit $rc) — the pack text check did not run" >&2; exit 1
  fi
done

official=0
[ "${AGENTISTICS_OFFICIAL:-}" = 1 ] && official=1
if command -v agentop >/dev/null 2>&1; then
  # `--engine`: offline and piped, `--version` alone prints only the version.
  AGENTISTICS_NO_UPDATE_CHECK=1 agentop --version --engine 2>/dev/null | grep -Eq '^engine [0-9]' && official=1
  if agentop pack catalog >/dev/null 2>&1; then
    agentop pack check "$mode"; rc=$?
    [ "$rc" -eq 0 ] && exit 0
    [ "$rc" -eq 1 ] && exit 1
    echo "refused: \`agentop pack check\` failed (exit $rc) — the pack text check did not run" >&2; exit 1
  fi
fi

if [ "$official" = 1 ]; then
  echo "refused: this is an official build but the pack TEXT check is unavailable (no engine checkout, and this agentop does not offer \`agentop pack\`). Update agentop or set AGENTISTICS_ENGINE_DIR to an engine checkout." >&2
  exit 3
fi
echo "note: pack TEXT check skipped — community build (no engine): only pack canaries are checked" >&2
exit 0
