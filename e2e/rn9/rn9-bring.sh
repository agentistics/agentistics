#!/usr/bin/env bash
# TEST ONLY · RN.9 E2E-2 (take a Cloud session to this computer) with THIS app, against the Cloud's local E2E.
# Runs inside the Cloud's script, inside a throwaway run (see the Cloud's docs/specs/runner/rn9-e2e.md):
#
#   env AGENTISTICS_HEAVY_JOB=1 agentop run --rm --ro-bind <cloud-checkout> -- \
#     <cloud-checkout>/scripts/e2e-rn9.sh --e2e 2 -- bash <this repo>/e2e/rn9/rn9-bring.sh
#
# Needs `bun install` here and in <cloud-checkout>/services/cloud.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
: "${E2E_APP_HOME:?run through the Cloud scripts/e2e-rn9.sh --e2e 2}" "${E2E_CLOUD_URL:?}" "${E2E_STATE:?}" "${E2E_SESSION_ID:?}"
E2E_CLOUD_DIR="$(sed -n '2s/^cd \([^ ]*\) .*/\1/p' "$(command -v e2e-cloud)")"
[ -d "$E2E_CLOUD_DIR/src" ] || { echo "rn9-bring: the Cloud checkout was not found" >&2; exit 2; }
export E2E_CLOUD_DIR
# The app's git gets a minimal environment (GIT_CONFIG_* is not in it), so the stand-in for github.com is a file.
printf '[url "%s"]\n\tinsteadOf = %s\n' "${GIT_CONFIG_KEY_0#url.}" "$GIT_CONFIG_VALUE_0" | sed 's/\.insteadOf"\]/"]/' >"$E2E_APP_HOME/.gitconfig"

export HOME="$E2E_APP_HOME" AGENTISTICS_DIR="$E2E_APP_HOME/.agentistics" AGENTISTICS_HOME="$E2E_APP_HOME"
export AGENTISTICS_SERVER_FOREGROUND=1
unset AGENTOP_MANAGED_ID
# No real assistant: the stand-in records where it was started and waits.
mkdir -p "$E2E_APP_HOME/bin"
export E2E_OPENED="$E2E_APP_HOME/opened.log"
: >"$E2E_OPENED"
printf '#!/usr/bin/env bash\ncase " $* " in *" --version "*) echo "2.1.0 (Claude Code)"; exit 0;; *" --help "*) exit 0;; esac\necho "$PWD" >>%q\nsleep 600\n' "$E2E_OPENED" >"$E2E_APP_HOME/bin/claude"
chmod +x "$E2E_APP_HOME/bin/claude"
export PATH="$E2E_APP_HOME/bin:$PATH"

free_port() {
  bun -e 'for (;;) { const s = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }); const p = s.port; s.stop(); if (p !== 47291 && p !== 47292) { console.log(p); break } }'
}
PORT="$(free_port)"
WEB_PORT="$(free_port)"
export PORT WEB_PORT
export E2E_APP_URL="http://localhost:$PORT" E2E_SERVER_LOG="$E2E_APP_HOME/server.log" E2E_PERSON_GESTURE="$E2E_APP_HOME/person-gesture"

cd "$ROOT"
bun packages/server/scripts/ensure-type-stub.ts >/dev/null
AGENTISTICS_ENGINE_SLOT=null bun packages/server/scripts/engine-slot.ts --if-missing
server_pid="" login_pid=""
cleanup() {
  for p in "$login_pid" "$server_pid"; do [ -n "$p" ] && { kill "$p" 2>/dev/null || true; }; done
  for p in "$login_pid" "$server_pid"; do [ -n "$p" ] && { wait "$p" 2>/dev/null || true; }; done
  return 0
}
trap cleanup EXIT

# Its own process group: a server that is stopped may signal its group, which would be the Cloud script's.
(exec setsid bun --preload "$ROOT/e2e/rn9/rn9-launch-preload.ts" packages/server/server/index.ts >"$E2E_SERVER_LOG" 2>&1) &
server_pid=$!
ready=""
for _ in $(seq 1 300); do
  curl -fs -o /dev/null "$E2E_APP_URL/api/cloud/status" 2>/dev/null && { ready=1; break; }
  kill -0 "$server_pid" 2>/dev/null || break
  sleep 0.2
done
[ -n "$ready" ] || { tail -30 "$E2E_SERVER_LOG" >&2; echo "rn9-bring: the app server did not start" >&2; exit 1; }
echo "app server on $E2E_APP_URL (pid $server_pid, engine slot: $(grep -o "engineSlot = '[a-z]*'" packages/server/server/engine-slot.generated.ts))"

bun e2e/rn9/rn9-vault-init.ts
login_log="$E2E_APP_HOME/login.log"
(exec bun packages/server/bin/cli.ts cloud login --device --name e2e-app >"$login_log" 2>&1) &
login_pid=$!
code=""
for _ in $(seq 1 150); do
  code="$(grep -oE '\b[A-Z0-9]{4}-[A-Z0-9]{4}\b' "$login_log" | head -1 || true)"
  [ -n "$code" ] && break
  kill -0 "$login_pid" 2>/dev/null || break
  sleep 0.2
done
[ -n "$code" ] || { cat "$login_log" >&2; echo "rn9-bring: no pairing code" >&2; exit 1; }
e2e-cloud approve "$code"
wait "$login_pid" || { cat "$login_log" >&2; echo "rn9-bring: pairing failed" >&2; exit 1; }
login_pid=""
echo "app paired as e2e-app"

bun e2e/rn9/rn9-bring-check.ts
