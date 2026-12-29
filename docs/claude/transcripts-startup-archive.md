# Live transcript reads, fast startup and the archive mirror

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: Touching transcript-cursor/state, `/api/data?partial=1`, startup, snapshots, archive/consolidate modes.

## A LIVE transcript is read by what it has WRITTEN SINCE LAST TIME

`parse-cache.ts` spares a transcript that has not changed, keyed on (mtime, size). A LIVE one
changes on every turn, so it misses on every rebuild — and `parseSessionJsonl` / `cachedEnrich` then
read the whole file again from byte zero and re-`JSON.parse` every line they had already parsed.
`buildApiResponse` re-runs on a 30 s stale-while-revalidate tick for as long as anybody is watching
a dashboard, and the bill scales with (live sessions) × (transcript size). **This is what took this
machine down twice** — 16 transcripts written to inside 30 minutes totalling 99,4 MB, the three
largest at 26,4 / 21,4 / 12,4 MB, and `agentop server` holding 66–77 % of a core for five hours.

`transcript-cursor.ts` (**pure**) decides; `transcript-state.ts` reads and keeps the walk. The rules:

- **A PARTIAL LINE IS NEVER CONSUMED.** A read of a file another process is appending to lands
  wherever that process got to, so the last line is routinely half-written. `consumedEnd` stops at
  the last newline — the mirror of `windowLines()` in `transcript-window.ts`, which drops the
  partial line at the START of a tail window. It makes ONE exception, and it had to: a file that has
  STOPPED with no terminating newline has a complete last line, which the one-shot parser counts,
  and declining it loses a turn silently. A proper prefix of a JSON object is never itself a valid
  JSON object (the first point the braces balance IS the end), so "does the trailing region parse as
  an object" separates the two exactly. The repo's own `parse-cache-jsonl.test.ts` fixture ends
  without a newline and is what caught this.
- **AN OFFSET IS ONLY AS GOOD AS THE BYTES IT SITS BEHIND.** The size may only grow, and the
  ANCHOR — the 256 bytes immediately before the cursor — is re-read and compared on every resume, in
  the SAME `read()` that fetches the new bytes. A same-length rewrite is caught by the mtime, a
  longer rewrite by the anchor. Either way the file is read WHOLE once and the cursor re-established:
  a walk that cannot be resumed safely costs exactly one re-read, never a number assembled out of
  two files.
- **COMPACTION IS NOT A REWRITE, AND THAT WAS MEASURED.** Claude Code compacts by APPENDING a
  `compact_boundary` line and the summary, leaving the earlier history in place — verified on a real
  transcript, two boundaries at lines 2992 and 6141 of 6229 with all 2991 earlier lines still there.
  So no rule is needed FOR compaction; the rewrite rule above exists in case a harness ever compacts
  the other way, and catches it without knowing it happened.
- **EVERY ACCUMULATOR MOVES ONLY FORWARD**, which is what makes resuming sound: folding 1..n then
  n+1..m gives the same state as folding 1..m. `ClaudeParseState` (jsonl.ts), `ActiveTimeState`
  (core/activeTime.ts) and `AgentMetricsState` (agent-metrics.ts) are the three, each with
  `empty` / `fold` / `finish`, and each one-shot export is now a wrapper over its own fold — so the
  existing tests pin the behaviour rather than describing a second implementation of it.
- **AGENT ROWS ARE PRICED AT FINISH, NOT AT FOLD.** The model id they price against is the FIRST
  `claude-*` in the whole transcript, which a walk that is still reading has not necessarily seen.
  Pricing where the row is built would bill an early agent at whatever was known when the poll that
  found it landed — a cost that depends on when somebody opened the dashboard.
- **EVERY COLLECTION IS COPIED OUT OF `finishClaudeSession`.** When the parser held its accumulators
  as locals the caller owned them outright; they now belong to a walk the next poll appends to, so
  handing out the live array would give a caller a `message_hours` that grows under it and let
  anything that edits what it was given corrupt the numbers from then on.
- **The walk is kept per FILE, never per caller** — the facts a transcript carries do not depend on
  who asked, so `cachedParseSession` and `cachedEnrich` finish from the same fold. The memo is
  bounded twice (`STATE_TTL_MS`, `MAX_STATES`), and both bounds are cheap to be wrong about: a
  dropped walk costs one full re-read, which is what every read cost before this existed.
- **`cachedEnrich` was SIX passes over a second full copy of the file** and `parseSessionJsonl` four
  over its own; they are one now. `contextTokensAny` and `modelFirst200` exist because the two paths
  asked those two questions under DIFFERENT rules (the enrichment path capped its model scan at 200
  lines and applied no usage dedupe), and unifying them would silently re-price sessions. Two
  integers is what it costs to keep both callers answering exactly what they answered before.

**Measured on this machine, 8 of the largest live transcripts (232 MB), 20 polls each**, against a
differential over every one of the 484 real transcripts here (identical `SessionMeta` byte for byte,
whole-file vs. grown-in-18-uneven-slices, and identical `EnrichResult` over 489):

| | before | after | |
|---|---|---|---|
| `cachedEnrich` (most Claude sessions) | 31.476 ms | 1.468 ms | **21x** |
| `cachedParseSession`, the read+parse in it | 57.441 ms | 1.304 ms | **44x** |
| bytes read | 4.533 MB | 248 MB | **18x less** |

**STATED LIMIT, and it is now the dominant cost on the `cachedParseSession` path**: the rest of that
row (15.327 ms after) is `getSessionFileStats`. `git.ts` memoizes on (root, window, HEAD), and a
LIVE session's window ends at its last turn — so the key moves on every turn and the memo misses
every time, which is the same shape of bug in a different file. Untouched here on purpose.

## Fast startup — the app paints before the first build finishes

The web app used to wait for the server's WHOLE first `/api/data` build before painting anything:
30–78 s on real machines, on a fresh install and on every restart, and with one slow repository it
NEVER answered (measured: a 20 s `git log --numstat` per project and the old `/api/data` request was
dropped by the 60 s idle timeout at 120 s, 180 s, 240 s — "sometimes the app never opens"). Rules:

- **`/api/data?partial=1` answers within about a second** (`buildApiResponseForClient`, data.ts): the
  full build if it lands within 250 ms, else the previous run's snapshot (`data-snapshot.ts`), else
  the QUICK subset (stats cache + session metas + consolidate store; no transcript walk, no git, no
  other harness). Both carry `partial: true` + `partialReason`. **Without `?partial=1` the answer is
  the full build exactly as before** — the MCP, the VS Code extension and every internal caller
  (`buildApiResponse`) never see a partial payload, so a stale figure can never reach a caller that did not ask for a partial payload.
- **The snapshot is DROPPED, never adapted**, when its app version, home or format differs, and is
  Written at most every 5 min, atomically, mode 0600.
- **git runs under a SOFT deadline** (`soft-deadline.ts`, `gitBounded` in data.ts): past 2.5 s the
  build stops WAITING, not WORKING — the walk lands in git.ts's memo/disk cache, `deferredRepos` names
  the paths, and a rebuild is requested when the late ones settle. A hard timeout would discard the
  half-done walk and pay it again every build.
- **Transcript CPU work yields between records** (`cooperative-work.ts`, `foldClaudeParseYielding`):
  Claude's main fold, subagent summaries and Codex rollout reads use an 8 ms scheduling budget,
  with a `setImmediate` turn even for small files. The synchronous and yielding entry points drain
  the same generator, preserving counters and last-wins usage. One oversized record and the final
  reduction still run synchronously; validate health latency with real-size data after changes.
- **The boot build BROADCASTS its progress** (`startFirstBuild`). It used to run with a no-op progress
  function, so a `/api/data-stream` that subscribed to it saw empty bars for the whole build.
- **Client** (`useData` + `lib/startupLoad.ts`): every request the boot waits on has a deadline; a
  partial answer is painted and polled; the quick subset never REPLACES a full payload on screen
  (`acceptPayload`); a failure with data on screen keeps the data and says the server isn't
  answering; with nothing on screen it is `ServerProblem`, in plain words by kind (`unreachable` —
  502/503/504 included, they are a proxy that cannot reach the server — `timeout`, `server`,
  `incompatible`), retrying on its own except for 401/403. The boot screen watches itself
  (`useBootWatchdog`): "slow" while `/api/health` answers, "can't reach" when it doesn't.
- **The boot right after an in-app UPDATE is its own case** (`lib/finaleGate.ts`). The page reloads
  seconds after the new server first answers, i.e. inside its first build (~11 s, a probe can miss
  its deadline), and a real payload (9 MB) is too big for the localStorage cache, so it boots with
  nothing. For `POST_UPDATE_GRACE_MS` a missed probe or a 5xx/timeout/unreachable first load keeps
  the loader (with a line saying why) instead of "Não foi possível falar com o agentistics" / the
  "not answering" strip (`bootWatchdog`/`holdLoadError`); and while the finale is on screen the app
  beneath it computes nothing, renders nothing and fetches only the slim payload (`afterFinale`) —
  its first work there was the stutter at the end of every update.
- **Measure with `scripts/perf/startup.ts`** (`--empty`, `--slow-git <ms>`, `--budget`); CI enforces
  `startupFirstScreenMs` (2 s after health, cold and warm) and `startupFullDataMs`.

## Archive mirror (survives Claude's 30-day cleanup)

Claude Code deletes session transcripts (`~/.claude/projects/**/*.jsonl`) older than `cleanupPeriodDays` (default 30) on every startup, taking per-session detail + agent metrics + chat content with them (the `stats-cache.json` aggregates survive). Official docs: https://code.claude.com/docs/en/settings.

**Three modes**, persisted as `preferences.archiveMode` (`undefined` = not chosen → the consent gate blocks the app). `resolveArchiveMode()` / `getArchiveMode()` in `preferences.ts` migrate the legacy `archiveSessions` boolean (true→'full', false→'off'):
- **`consolidate`** *(recommended default)*: `data.ts` persists each computed `SessionMeta` (+agentMetrics) to `~/.agentistics/sessions/<id>.json` (~KB each, skip-if-identical), then on read **gap-fills** — sessions/projects no longer present live are revived from the store. No raw files duplicated. Trade-off: loses the raw chat text of deleted sessions and future recompute.
- **`full`** *(opt-in "archivist")*: additionally `archive.ts` mirrors raw transcripts into `~/.agentistics/archive/` (copy-if-newer; `archiveEnabled()` = mode==='full') and `data.ts` reads the union live+archive roots + `applyArchivedStats()` (per-date fill + per-field `max`, never additive). Heavy + grows unbounded; preserves everything incl. raw chat.
- **`off`**: nothing — uses `~/.claude` exclusively.

- **Consent gate**: `ArchiveConsentModal.tsx` blocks first load (links the official doc) — primary Yes(consolidate)/No(off) + an "Advanced" expander revealing full-copy. `App.tsx` early-returns the modal when `archiveChoice === null`; `chooseArchive(mode)` PUTs `archiveMode`. Env `AGENTISTICS_ARCHIVE=0` hard-disables everything; `AGENTISTICS_ARCHIVE_DIR` overrides the archive path.
- **No false metrics**: dedup by `session_id` (live always wins) + the `supplementStatsCache` guard (`day <= lastComputedDate` skip) mean revived old sessions show in lists/agent-metrics but never inflate aggregate totals. Boot + the PUT `/api/preferences` handler warm a build (persists the store).
