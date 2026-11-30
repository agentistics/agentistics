#!/usr/bin/env bash
# Lists every remote branch of the PUBLIC repo that carries engine code. No checkout, and it
# never fetches any other remote. Usage: scripts/check-public-branches.sh [remote=origin]
# Exit 1 if any branch leaks.
#   - Every branch: any engine-layout path (engine/src, runtime/src, engine/test, public.pin).
#   - A branch that CONTAINS the ES.4 deletion (8e013e71, #874): also any path matching a glob of
#     .github/frozen-engine-paths.txt (read from that file — there is no second copy). Older
#     branches predate ES.4 and legitimately still hold those copies, so they are exempt.
set -u
remote="${1:-origin}"
ES4=8e013e71
root="$(git rev-parse --show-toplevel)"
layout='^(engine/src/|runtime/src/|engine/test/|public\.pin$)'
# glob -> ERE: ** crosses dirs, * stays in a segment, other regex chars are literal.
frozen=$(sed 's/#.*//; s/[[:space:]]*$//; /^$/d' "$root/.github/frozen-engine-paths.txt" \
  | sed -e 's/[.+?^${}()|[\]/\\&/g' -e 's/\*\*/\x01/g' -e 's/\*/[^\/]*/g' -e 's/\x01/.*/g' -e 's/^/^/' -e 's/$/$/' \
  | paste -sd'|')
bad=0; n=0
# J.5 D3: is the pack TEXT check available? Official build without it: refuse now, never skip in silence.
packs_check=1
packs_probe=$(printf '' | "$root/scripts/pack-text-check.sh" --stdin 2>&1 >/dev/null); prc=$?
if [ "$prc" -eq 3 ]; then echo "$packs_probe" >&2; exit 1; fi
if [ "$prc" -ne 0 ]; then echo "$packs_probe" >&2; echo "refused: the pack text check failed on empty input (exit $prc)" >&2; exit 1; fi
case "$packs_probe" in *"check skipped"*) packs_check=0; echo "$packs_probe" >&2 ;; esac
while read -r ref; do
  n=$((n + 1))
  paths=$(git ls-tree -r --name-only "$ref" 2>/dev/null)
  hits=$(echo "$paths" | grep -E "$layout" | head -3)
  if git merge-base --is-ancestor "$ES4" "$ref" 2>/dev/null; then
    hits="$hits"$'\n'"$(echo "$paths" | grep -E "$frozen" | head -3)"
  fi
  # J.5 D3: a pack canary anywhere in the branch's tree, and (official build: engine checkout or agentop) pack text in what the branch adds.
  canary=$(git grep -lE 'agentistics-pack [a-z0-9-]{2,40}@[0-9a-f]{7,40} s:[0-9a-z]{8} h:[0-9a-f]{12}' "$ref" 2>/dev/null | head -3)
  [ -n "$canary" ] && hits="$hits"$'\n'"pack-canary: $canary"
  if [ "$packs_check" = 1 ] && ! git log -p --no-merges "${remote}/main..${ref}" 2>/dev/null | "$root/scripts/pack-text-check.sh" --stdin >/dev/null 2>&1; then
    hits="$hits"$'\n'"pack-text"
  fi
  hits=$(echo "$hits" | sed '/^$/d')
  if [ -n "$hits" ]; then
    bad=$((bad + 1)); echo "LEAK ${ref}: $(echo "$hits" | tr '\n' ' ')"
  fi
done < <(git for-each-ref --format='%(refname:short)' "refs/remotes/${remote}/" | grep -v "^${remote}/HEAD$")
echo "checked ${n} branches of ${remote}; ${bad} leaking"
[ "$bad" -eq 0 ]
