# Per-harness specifics — Antigravity, Kimi, Gemini, Compare, consolidate store

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: Working on a specific adapter (agy, kimi, gemini, codex) or the consolidate store / Compare page.

### Antigravity (agy) — shares ~/.gemini, but is a separate harness

Managed Antigravity links: see `docs/antigravity-link.md`. Always use the per-id `--log-file`
under `AGENTISTICS_DATA_DIR/agy-logs`; read it without `/proc`, including after exit. F0.3's
`HARNESS_PROCESS_TRANSCRIPTS.antigravity` also decodes the UUID of an open conversation DB/brain
path before falling back to legacy log content. Never infer a link from a directory listing or cwd.
Keep `onlyRoute: true`, the relink of process-derived links, and `--conversation` on reopen.


Antigravity lives at `~/.gemini/antigravity-cli` (inside the Gemini CLI home) while the Gemini
adapter reads only `~/.gemini/tmp` — the two never overlap or double-count. Per-conversation
transcripts are step-based JSONL at
`brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl` (`transcript.jsonl` is the
truncated fallback); the project path (`workspace`) and the raw prompts live in a single GLOBAL
`history.jsonl`. Parser rules: `CONVERSATION_HISTORY` steps are replays and are skipped, steps are
deduped by `step_index`, `type: 'slash_command'` / `/foo` prompts never become `first_prompt`, and
a conversation with no genuine user turn is dropped (same principle as the Gemini stub filter).

**Tokens / model / cost are REAL for agy.** They come from `conversations/<conversation-id>.db`
(SQLite), table `gen_metadata`, column `data` — a protobuf blob per LLM call, decoded by the pure,
dependency-free `adapters/antigravity-protobuf.ts`. Verified wire layout:
`1.4.1` the CONSTANT system-instruction size, `1.4.2` input, `1.4.3` output, `1.4.5` cache read,
`1.4.9` thinking, `1.4.10` completion, `1.9.10.1` context-size gauge, `1.9.10.4` the declared
context window, `1.19` technical model id, `1.21` display name. Rules:
- **`1.4.3` already includes `1.4.9`** — never add thinking on top of output.
- **`1.9.10.1` is a gauge, never a sum** — it is the context size at that call.
- **`1.4.1` is a CONSTANT and belongs in no sum.** This mapping was wrong for a release and the
  bug was invisible from inside: the first reader took `1.4.1` as input, `1.4.2` as cache and
  `1.4.5` as the gauge, and every number it produced looked plausible. It was off by **4,8x in
  tokens and 6,3x in cost** (52,6 mi / R$111 against a billed ~250 mi / R$703). What exposed it was
  a comparison with the provider's own console — and what would have caught it earlier is in the
  data itself: **`1.4.1` was the same 1072 on all 2.966 rows** (`min === max`), and a per-call
  counter cannot be constant. When adopting a field from an undocumented binary format, check that
  the values VARY the way the thing they claim to count varies, and reconcile the total against a
  bill before trusting it. The mapping above is pinned by tests and by the arithmetic recorded in
  `antigravity-protobuf.ts`'s header (input/cache/output and the 80,6 % cache share all land within
  a few percent of the console's figures for the same project; no other assignment is close).
- agy records **no cache-write** counter, so `cache_creation_input_tokens` stays 0.
- `model` is the dominant `1.19` across the conversation's rows (e.g. `gemini-3.6-flash`; agy can
  also drive Claude models, e.g. `claude-opus-4-6-thinking`). **Cost is `calcCost()` only** —
  `MODEL_PRICING` must resolve the id or the Sonnet fallback would report wrong money.
- The DB is opened **read-only** via `bun:sqlite` in the (impure) adapter; `antigravity-parse.ts`
  stays pure and receives the decoded totals. Missing / locked / corrupt DB → zero tokens, never a
  throw.

**Subagent children are detected intrinsically, never from `history.jsonl`.** `history.jsonl` is a
CLI prompt history that rotates and can be cleared, so it is only a hint (first prompt + workspace)
— it must never be the reason a conversation with a real transcript is dropped. A conversation is
excluded from the top-level session list only when it appears in `buildAntigravityChildSet()`,
built from (a) the parent's own `INVOKE_SUBAGENT` step, whose content lists each child's
`conversationId`, and (b) `conversation_summaries.db` rows with `parent_conversation_id` /
`nesting_depth > 0` when that table has rows (it is frequently empty).

**Legacy DOES roll the child up — this paragraph used to say the opposite.** `mergeAntigravityChild`
/ `rollUpAntigravitySessions` (`adapters/antigravity-parse.ts`) fold a detected child's tokens, tool
calls, lines, files and time window into the parent `SessionMeta`; nothing about agy's legacy path
keeps the child as a separate row. The canonical replay (`integrations/antigravity/`, adapter
`1.0.0`) makes a different, and better, choice: the child becomes a **child `Agent` under the
parent's run**, read from its own transcript and its own `gen_metadata` rows exactly once, so
neither side double-counts (see `replay-core.ts`'s header). Proven per session, not asserted: A3.5's
differential (`projections/differential-antigravity.ts`, the `childRollup` / `childAgentNew`
explanations) reproduces legacy's OWN unmerged parse of the parent alone from the replay's main
agent, and legacy's own parse of the child alone from the replay's child agent — measured on a real
parent/child pair on this machine (`a92a18d1` -> `02a1ff3a`). This is a genuine capability
improvement, not a parity gap: see "N/A vs real 0" below, `antigravity.agents` is `partial`, not
`false`.

**Errors and edits.** Every agy step carries `status: "DONE"` even when it failed, so the dedicated
`type: "ERROR_MESSAGE"` step (with `error` / `error_code`) is the primary error signal; the
ERROR_MESSAGE / non-zero `exit_code` / `status ERROR|FAILED` checks are **mutually exclusive** so one
failed step can never increment `tool_errors` twice. `files_modified` is the count of DISTINCT
`TargetFile` paths from the write tools (`write_to_file`, `replace_file_content`,
`multi_replace_file_content`, …) plus the `file://` path named by a `CODE_ACTION` step, and
`lines_added` / `lines_removed` are newline counts of `CodeContent` / `ReplacementContent` vs
`TargetContent` (hence `gitLines: true` — these are edit deltas, not `git diff`; agy stores no git
metadata).

**Structured mode (F3.2).** A web-born agy session runs `agy -p --input-format stream-json
--output-format stream-json` (engine driver `agy-stream-json`, `docs/f2-structured-backend.md`): the
conversation id, live text and turn ends come from the stream; print mode has NO permission or question
events (a tool needing approval is soft-denied and shown as refused), no interrupt (a cancel ends the child
and the next prompt resumes with `--conversation`), and no system-prompt channel (the opening context is a
hidden first message). The agentistics MCP is registered globally with `agy mcp add` (`agy-mcp.ts`). The
"No chat driver" note below describes the older `chat-drivers/` path, which this does not touch.

**No chat driver.** `chat-drivers/` spawns a CLI in non-interactive *streaming* mode and needs a
machine-readable event stream (`-o stream-json`), a session id and MCP registration. `agy` offers
`--print` but no structured output format, no session-id emission and no documented MCP config, so a
driver cannot be written that is trivially correct — reading `transcript_full.jsonl` after the fact
is a different (and racy) contract. Deliberately not added.

### Kimi Code (agy's neighbour in spirit, not on disk)

Kimi Code CLI lives at `~/.kimi-code`. Each session is a directory
`sessions/<workspaceId>/session_<uuid>/` holding `state.json` (title, `workDir`, `createdAt`,
`updatedAt`, the agent tree) and one `agents/<agentId>/wire.jsonl` event stream per agent — every
agent of a session folds into that one session, so sub-agent work is never dropped.

**Double-counting trap:** token counts appear TWICE in the wire — once as a top-level
`usage.record` and again inside the nested `context.append_loop_event → step.end`, byte-for-byte
identical (verified pairwise on real data). Only `usage.record` is counted. Records are per-turn
increments, not a running total (unlike Codex, where the last one wins).

Kimi ROUTES to other providers and stamps that provider's model on every usage record
(`google/gemini-3.5-flash-lite`), so `cost` is `true` and is a real calculation through the shared
pricing table — the adapter strips the provider prefix so the table can key on it. Kimi's own
`kimi-*` ids are not in `MODEL_PRICING` yet and would take the shared fallback rate like any unknown
id; add them when verified rates are published.

### Gemini caveat — bootstrap stubs, and the journal shape that hid three months of sessions

Gemini CLI writes `~/.gemini/tmp/<project>/chats/*.jsonl` files but many are bootstrap-only stubs with no real conversation content. The Gemini parser (`adapters/gemini-parse.ts`) filters these out — only chats containing a genuine user message or model response are counted.

**A TURN IS APPENDED AS ITS OWN LINE, and reading only the snapshot dropped almost every session.**
The journal is: a HEADER (`{sessionId, projectHash, startTime, lastUpdated, kind}`), then a SEED —
`{"$set":{"messages":[…]}}`, written once near the top and **empty for a fresh session** — then each
turn as its own top-level record `{id, timestamp, type, content, model?}`, with
`{"$set":{"lastUpdated":…}}` patches after every one. `parseJsonl` collected messages **only** from
`$set.messages`, so a fresh session yielded zero, `hasGenuineContent` stayed false, and the whole
session was discarded as a bootstrap stub. Measured 2026-09-08: of 34 chat files, 7 carried
`$set.messages` and **27 did not**; the adapter's newest session was from **2026-04-10**, so months
of gemini work were missing from every surface in the product — the dashboard, Compare, the costs,
the session list — not only from the chat view. Both sources are now read through one `id`-keyed
gate, because a resumed session's seed repeats turns that then arrive again as their own lines and
counting them twice would inflate every message count. `buildJsonlSessionMeta` also filled
`first_prompt`, which it had hardcoded to `''`: `sessionLabel()` falls back to it and gemini writes
no title, so every gemini session was listed with a blank name.

**Gemini HAS a chat reader** (`sessions/gemini-chat.ts`, pure). It was `null` in
`HARNESS_TRANSCRIPTS` for a long time and the reason was a LINK fact, not a format one — a reader is
only ever offered a `conversationId`, and gemini then had no `assignId` and no id-taking `resume`
(it has both since F0.2: `--session-id <uuid>` / `--resume <uuid>`). Two ids reach `resolve`: the
**synthetic** id the store is keyed on (`${dirName}/${fileBase}`, which `planFirstSightingClaims`
claims and which is the chat file's own path) and the header **uuid** agentop assigned. The first is
treated as untrusted input — exactly two segments, no traversal, or it answers `null`; the second is
found by the file name's `-<uuid8>` suffix and CONFIRMED by the header, memoized with the shared
miss-TTL rule. A reopened conversation spans several files (see the paragraph on the two ids), so
`resolve` returns the newest and `read` concatenates the family. `info` and `error` records
are the harness talking about itself and are dropped rather than given a speaker, and the
`<session_context>` block gemini writes under the USER role is injected context, not something the
person said.

**Tokens are NOT yet read for gemini, and that is now a decision rather than an absence.** The
appended `gemini` records carry `tokens{input,output,cached,…}` and `model` — visible in the same
files this parser now reads — so `HARNESS_CAPABILITIES.tokens`/`cost` COULD be flipped. They have
not been, because turning them on changes money on every cost surface in the product and needs its
own verification against a bill, exactly as `antigravity-protobuf.ts`'s header records for agy. Do
it deliberately, with the reconciliation written down; do not flip it as a side effect. Gemini's local files do not carry token/cost data; real Gemini token metrics would require OTel integration (Phase 3).

### Compare page — `computeHarnessSummaries`

`computeHarnessSummaries(data)` is an exported pure function in `hooks/useData.ts` that computes per-harness totals and comparatives (usage-by-hour, busiest day-of-week, activity-over-time, peak token day, peak session cost). Claude totals come from `statsCache` (full history); non-Claude totals are computed from per-session sums — so Compare page Claude numbers always match the main dashboard.

### Consolidate store namespacing

The consolidate store is namespaced by harness: `~/.agentistics/sessions/<harness>/<id>.json`. Legacy flat files at the root are read and treated as `claude`.

### Future phases

- **Phase 3** (planned): Gemini OTel integration for real token/cost data.

See `docs/superpowers/specs/2026-06-19-multi-harness-tracking-design.md` for the full design.

---
