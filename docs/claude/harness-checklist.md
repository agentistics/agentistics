# Multi-harness tracking, the harness contract and the add-a-harness checklists

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: Adding or changing a harness, `HarnessId`, `HARNESS_*` tables, replay integrations, differentials.

## Multi-harness tracking

Agentistics tracks sessions from multiple AI coding assistants (harnesses), not just Claude Code.

### Harness model

- `SessionMeta.harness: HarnessId` tags every session with its origin (`'claude' | 'codex' | 'gemini' | 'copilot' | 'antigravity' | 'kimi'`). Missing/legacy sessions default to `'claude'`.
- `AppData.harnesses: HarnessId[]` lists which harnesses have data present, used by the frontend to decide whether to show the harness selector in the nav (shown only when >1 harness is active). Selecting "All" yields the unified view.
- Each harness is implemented as a `HarnessAdapter` module under `server/adapters/` — never a separate package. `getEnabledAdapters()` lazily resolves and memoizes available adapters; individual adapters can be disabled via `AGENTISTICS_HARNESS_<ID>=0`.

### The harness contract — read `docs/harness-contract.md`

`docs/harness-contract.md` defines what each metric MUST MEAN across every harness (time, cost,
tokens, capabilities, filters, timestamps, purity). The checklist below is the mechanical half —
which files to touch. Do both: a harness that compiles and reports a metric computed its own way
is a bug, not a variation.

### Adding a harness — the complete checklist

Every point below is load-bearing; skipping one has, historically, produced a harness that compiles
clean and is then silently missing from half the product.

1. **`HarnessId`** (`packages/core/src/types.ts`) — add the id. This is what makes the compiler find
   most of the rest for you.
2. **`HARNESS_CAPABILITIES`** — a `Record<HarnessId, …>`, so the build fails until you declare it.
   Be honest: a capability set to `true` that the harness cannot actually produce renders a
   confident `0`, which is worse than `N/A`.
3. **`HARNESS_SORT`** (same file) — the Record behind `HARNESS_ORDER`. **Never hardcode a harness
   list anywhere else.** Five places used to, as plain arrays, and TypeScript accepts an array
   literal with a member missing: a new harness vanished from the Compare page, the filter bar, the
   data-source list and the consolidate store while the build stayed green.
   **Two registries, on purpose**: `HARNESS_ORDER` / `HarnessId` is the ADAPTER set (transcript,
   spawn spec, backup directory, consolidate store); `SURFACE_HARNESS_ORDER` / `SurfaceHarnessId`
   adds the native `agentistics` harness (no adapter — its sessions are the engine's facts,
   `native-sessions.ts`) and is what every SCREEN enumerates. `harnessRegistry.lint.test.ts` fails a
   surface (web/tui/mcp) that reaches for the adapter list or keys a table by `HarnessId`, and any
   hardcoded array of harness ids; `@harness-adapters-only` + a reason is the escape hatch.
4. **Adapter** — `packages/server/server/adapters/<id>.ts` (I/O) plus `<id>-parse.ts` (pure), and
   register it in `adapters/types.ts`. Add a data-dir constant to `config.ts` following the existing
   env-override pattern.
5. **Pricing** — usually nothing to do. Report the **bare model id** (strip any `provider/` prefix,
   as `kimi-parse.ts` does) and the shared table prices it. Only if the harness introduces a new
   vendor, add it to `PROVIDERS` (`packages/core/src/providers.ts`, which documents this) and its
   models to `MODEL_PRICING` with **verified rates and a dated source comment**. Never guess a rate:
   a wrong price is worse than a missing one, and a missing one is visible — Settings → Pricing
   lists any model of yours that no source can price.
6. **Live sessions** (`live-sessions.ts`) — add the process name to `PROCESS_HARNESS`, **and, if
   the CLI is installed as a `#!/usr/bin/env node` shim, its package path to `SCRIPT_HARNESS`**:
   such a process's `comm` and exe basename are both `node`, so name matching alone never sees it.
   `codex` and `gemini` were invisible for exactly this reason — check `readlink -f $(command -v
   <cli>)` rather than assuming a native binary, and re-check it when upstream changes packaging.
   If the CLI keeps its session file open, add a pattern to `FD_SESSION_PATTERNS` for exact
   identity; if it resumes by id, add the flag to `ID_FLAGS` and the command to `RESUME_BY_HARNESS`
   (`web/src/lib/resumeCommand.ts`) — verified from the tool's own `--help`, never guessed.
7. **Frontend** — `HARNESS_LABELS`, `HARNESS_COLORS`, `HARNESS_PROVIDERS` and a full `HARNESS_INFO`
   entry (EN + PT) in `web/src/lib/harness.ts`.
8. **Timestamps** — bucket activity hours on the **local** clock (`getHours()`), like every other
   adapter. Reading a UTC timestamp as local put the peak-usage chart hours off for four harnesses.
9. **Time** — emit `TurnEvent[]` and call `activeMinutesOf()` (`packages/core/src/activeTime.ts`)
   for `SessionMeta.active_minutes`; never compute duration in the adapter. Prefer a duration the
   harness measured itself, reconstruct from timestamps otherwise, and set `activeTime: false` only
   when the transcript has no usable timing at all. See `docs/harness-contract.md` § 1 — in
   particular, do NOT add an idle-gap threshold.
10. **Docs** — this file, `docs/harness-contract.md`, plus any `docs/` page enumerating harnesses.

### The OTHER `Record<HarnessId, …>` tables — found by the A3.8 ease test, missing above

Steps 1–10 name `HARNESS_CAPABILITIES`, `HARNESS_SORT`, `HARNESS_LABELS`/`HARNESS_COLORS`/
`HARNESS_PROVIDERS`/`HARNESS_INFO` and the live-sessions tables — but the compiler forces FAR more
than that the moment a new id joins `HarnessId`, and none of the rest was written down. Measured by
adding `'opencode'` with no legacy adapter (CLAUDE.md step 4 skipped by scope) and running
`tsc --noEmit` over the whole repo: **25 compile errors, in 20 files, none of them named above.**
Every one wants `null` (or `[]`/`false`, its type's own "nothing here" value) for a harness the
session manager cannot spawn, attach to or read a transcript for — which was the initial OpenCode replay-only integration. OpenCode now has a local metrics adapter;
its current spawn/transcript support is declared by the individual registries below:

- `packages/core/src/harnessModels.ts` — `HARNESS_MODELS`
- `packages/server/server/backup/backup-plan.ts` — `HARNESS_SECRETS`, `RAW_DIR` (a REAL decision,
  not a `null`-shaped one: a harness whose own directory can carry a credential needs a considered
  exclusion rule, not a guessed one — see `HARNESS_SECRETS.opencode`'s own comment for a worked
  example: a SQLite store that mixes conversation history with dormant OAuth-token tables in one
  file, which this exclusion model cannot split, so the whole file is excluded)
- `packages/server/server/live-sessions.ts` — `VERSIONED_INSTALL`, `NOT_A_SESSION`
- `packages/server/server/sessions/approval-spec.ts` — `APPROVAL_SPECS`
- `packages/server/server/sessions/attention-rules.ts` — `ATTENTION_RULES`
- `packages/server/server/sessions/harness-defaults.ts` — a `switch (harness)`, not a `Record`; add
  a `case` (a function-lacks-ending-return-statement error, not a `TS2741`)
- `packages/server/server/sessions/harness-session-file.ts` — `HARNESS_SESSION_SOURCES`,
  `HARNESS_PROCESS_TRANSCRIPTS`
- `packages/server/server/sessions/harness-transcript.ts` — `HARNESS_TRANSCRIPTS` (a `null` here
  must be refused IN WORDS by its caller, naming the harness — see that file's own rule)
- `packages/server/server/sessions/limit.ts` — its per-harness rate-limit-banner table
- `packages/server/server/sessions/mode-spec.ts` — `MODE_SPECS` (or equivalent name)
- `packages/server/server/sessions/rename-spec.ts` — `RENAME_SPECS`
- `packages/server/server/sessions/skill-source.ts` — `HARNESS_SKILLS`
- `packages/server/server/sessions/spawn-spec.ts` — `SPAWN_SPECS`
- `packages/server/server/sessions/transcript-search.ts` — `TRANSCRIPT_SOURCES`, plus a
  `switch (harness)` in `conversationIdFrom` (same function-lacks-ending-return shape)
- `packages/tui/src/theme.ts` — `HARNESS_COLOR`, `HARNESS_LABEL` (mirrors the web ones from step 7)
- `packages/web/src/lib/mentionSpec.ts` — its per-harness `@`-mention spec table
- `packages/web/src/lib/sessionTranscript.ts` — `READABLE`

Plus `packages/server/server/journal/import.ts`'s `ENTITY_IDS` (step 19 below).

**A hardcoded array in a TEST defeats its own "adding one breaks the build here" comment.** Several
tests assert "every harness is covered" against a plain `['claude', 'codex', …]` literal rather than
`HARNESS_ORDER` — which means adding a harness does NOT break them; they just quietly stop checking
the new one. Found (and fixed for opencode) in `harnessModels.test.ts`, `transcript-search.test.ts`,
`harness-skills.test.ts`, `harness-transcript.test.ts` and `packages/mcp/agentistics-mcp.test.ts`.
Prefer iterating `HARNESS_ORDER` itself in a NEW such test; a literal array is a bug waiting for the
next harness, and fixing each one by hand (as this pass did) is the tax for having written it that
way the first six times.

**A hardcoded harness list can hide inside PRODUCTION code too, not only a five-place array
literal.** `projections/session-meta.ts`'s own `HARNESS_IDS` — the exact thing step 3 warns
against — was a plain six-item array literal (`['claude', 'codex', 'gemini', 'copilot',
'antigravity', 'kimi']`) gating whether `meta.harness` gets set at all. It silently excluded
opencode (and would have excluded any future harness) until this pass replaced it with
`HARNESS_ORDER`. Grep for `['claude'` / `["claude"` across the repo when adding a harness — `tsc`
cannot find this class of bug, only a human reading for it can.

### Adding a harness to the replay (P2) — the other half of the checklist

The ten steps above build the legacy `SessionMeta` path. A harness also needs a **replay
integration** — the same facts, emitted as canonical events — before its parity differential can
run. This half was learned from wave 1 (A3): six harnesses, one differential each.

11. **The integration** — `packages/server/server/integrations/<id>/`: an IO `index.ts`
    (`discover`/`replay`), a PURE fold, and a `replay-core.ts` carrying the adapter's own version
    string plus a dated changelog of what each version added (see `integrations/antigravity/
    replay-core.ts` for the shape). Register it in `integrations/types.ts`'s `INTEGRATIONS[<id>]`
    (`version`, `replay`) — `types.test.ts` asserts every harness in `HARNESS_ORDER` replays.
12. **The event rules** — every id comes from `deriveEventId` (identity, never random); a
    per-record `sourceRef` must END in a numeric ordinal (`:<line or index>` —
    `projections/session-meta.ts`'s `keyOf` reads `/:(\d+)$/` for first/last-wins ordering, or it
    silently degrades to timestamp-only order); `session.started.projectPath` / `run.started.cwd`
    are emitted UNCONDITIONALLY, even `''`, because legacy `project_path` is always a string; a
    usage counter the source did not report is ABSENT, never a 0 (D21); no conversation text of any
    kind travels (D5); `confidence` is exactly `exact | estimated | inferred` (D17 dropped
    `derived`).
13. **Turn events** — emit `turn.started`/`turn.ended` per person's turn (D22), then add the
    harness + its adapter version to `projections/session-meta.ts`'s `TURNS_SINCE` /
    `TURN_END_SINCE` (and `COMPACTION_SINCE` if it compacts) — absent from those tables, every turn
    field the replay emits reads as "not recorded by this adapter version" regardless of what the
    events actually carry.
14. **`HARNESS_TOOL_RULES`** (`projections/session-meta.ts`, per harness) — `names`/`counts`
    (raw or canonical), `mcp`/`webSearch`/`webFetch`/`taskAgent` predicates, `errorsBy`
    (`'tool'|'errorClass'`), `modelFailuresAreErrors`, `toolFailuresAreErrors`. Absent means the
    Claude-shaped default. Read the legacy parser's own `uses_*` and `tool_errors` derivation
    BEFORE assuming the default fits it — one harness agreed with it only by coincidence.
15. **Capability states** — narrow a legacy `true` to `partial` in `packages/core/src/canonical/
    capabilities.ts`'s `CAPABILITY_REFINEMENTS` wherever the replay is honestly narrower than the
    metric's name; a legacy `false` may become `partial` only as a deliberately named, pinned
    upgrade (`UPGRADED_FALSES` in `capabilities.test.ts`), never a silent one. `LEGACY_FALSE_NOTES`
    must still explain every `false` that is not upgraded. `HARNESS_CAPABILITIES` — what today's
    surfaces read — is never changed by adding a replay.
16. **The registry slot** — `integrations/types.ts`'s `INTEGRATIONS[<id>]` (see 11 above). A
    harness with no replay yet must say `replayAbsent: '<one sentence>'` rather than compile with
    neither `replay` nor `replayAbsent` — so "not built yet" and "forgotten" cannot look alike.
17. **The differential** — a new `projections/differential-<id>.ts`, reusing `differential.ts`'s
    `compareTokens`/`compareTime`/`compareTools`/`compareSession`/`summarize`/`renderReport`
    wholesale (its `row`/`np` helpers are not exported — do not reach for them). Add only a
    `reclassify<Id>Rows` pass for the harness's own explained rows plus a
    `run<Id>Differential({<dataDir>})`. Reclassify a row `not-projectable` only when the projection
    itself declares the gap (a caveat naming the field, or a static per-harness declaration written
    down); otherwise it stays a `bug`. The legacy side of the differential must reproduce the
    ADAPTER's own IO pipeline for an arbitrary root, and be cross-checked against the real adapter
    at least once. A `daily` field with no legacy equivalent is `explained`, never assumed, only
    once the projected days are proven to sum exactly to the projected totals.
    **WITH NO ADAPTER AT ALL** (opencode, A3.8): there is no "legacy side" to read, so both sides are
    built inside the differential module itself — an independent recount, written from scratch
    against the raw store, sharing no function with the replay's own fold (never the fold's helper
    functions, and never the same loop, even if the arithmetic is conceptually the same); see
    `projections/differential-opencode.ts`'s header. Cross-checking "against the real adapter" has
    no meaning here; cross-check the recount against the REAL STORE instead, under a lock, and keep
    the property tests (chunk independence, idempotent ids) on the fold regardless.
18. **Fixtures** — golden fixtures are redacted by script (structural keys kept; text ->
    `<redacted>`; paths -> placeholders; UUIDs remapped to fixed ids, consistently across every
    filename and body). A SQLite-backed harness commits the numeric fields as JSON and builds the
    DB at test time (see `integrations/antigravity/fixture-db.ts`), never a binary blob, and opens
    it read-only (`immutable=1`) with a test asserting no `-wal`/`-shm` file appears.
19. **Historical import** (`agentop journal import`, `journal/import.ts`) — registering the replay in
    `INTEGRATIONS` is what makes the import replay the harness's artifacts. Two more things decide its
    CONSOLIDATE-STORE half (the coarse run + totals set for conversations whose artifacts are gone):
    `replay-core.ts` must export `sessionIdOf` / `runIdOf` / `mainAgentIdOf`, entered in `ENTITY_IDS`
    (a `Record<HarnessId>`, so the build asks — without it the harness's orphans are skipped as
    `no-entity-ids`); and `discover().sessionId` must EQUAL the store's `session_id`, or every stored
    session reads as an orphan and is imported coarsely on top of its own replay. Optionally add a
    `stat`-only stamp to `IMPORT_STAMPS` so a re-run skips unchanged sources (without one it re-reads
    and the journal dedupes). A `partial` tokens capability makes the import read a stored `0` as
    absent (D21), so declare step 15 honestly first.
