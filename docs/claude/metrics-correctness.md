# Metric correctness — billed responses, N/A vs 0, context gauge, aggregation

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: Touching usage counting, `usage-dedupe`, rounds, `HARNESS_CAPABILITIES`, the context gauge or stats-cache aggregation.

### One billed response is counted ONCE, and a round is a PERSON's turn

Three defects found on 2026-09-08 by recounting real transcripts by hand and comparing — not by
reading the code, which looked right in all three places. Each is now a named rule with a test.

- **`usage-dedupe.ts`: Claude Code writes an assistant turn as SEVERAL lines** when its content has
  several blocks (text, then a `tool_use`), and every line repeats the SAME `message.usage`.
  `jsonl.ts` and `subagent-parse.ts` both summed per LINE. Measured: session 4c3a96ac had 148 usage
  lines over **79 distinct `message.id`s**, every repeat byte-identical, and the stored figure
  matched the per-line sum EXACTLY (17.845.286 against a true 10.381.785). Three sessions, 60-90 %
  over; three subagent transcripts, 77-83 % over. **The key is `message.id`** — Anthropic's id for
  one API response, and one response is one billing event. LAST wins per id (identical in every
  sample; if a partial is ever written before the final one, the last is the complete one), and a
  record with NO id is always counted: what cannot be shown to be a duplicate is not one. Same trap
  as Kimi's `usage.record`/`step.end` and agy's request/execution — **when a transcript states one
  fact in two places, decide which one you count.**
- **`isHumanUserEntry` now refuses `isMeta` and `isCompactSummary`.** Those are entries the HARNESS
  wrote under the user's role — the `<local-command-caveat>` block and the "this session is being
  continued…" compaction summary. It counted them as rounds AND as turn boundaries, so a session
  that ran 22 local commands reported **65 rounds for 43 messages**, and active time moved by −41 %
  to +11 % once the boundaries were the person's turns only. `sessionLabel` already stripped these
  wrappers out of `first_prompt`, so the product held two readings of one entry. NOTE the knock-on:
  `!isHumanUserEntry(e)` no longer implies "has a content ARRAY", and the tool-error loop's
  `contentArr!` threw on the first local command until it was guarded.
- **`sessionCostUSD` priced every session at the FALLBACK rate.** It called `calcCost(u, '')` while
  its own docstring said the fallback was only for a session with no model. Measured over 596
  Claude sessions: **$19.685 against a true $30.306, 54 % under**. Opus read low, haiku read high.
  It survived because it under-reported money — the reassuring direction — and because the token
  over-count above pushed the other way, so the product of two defects looked plausible.

**2026-09-26 — four more, proven by the P1 parity differential**
(`docs/superpowers/research/2026-09-25-p1-parity-differential.md`: legacy `SessionMeta` against an
independent replay of the same bytes, compared with `===`). Owner decision: fix all four. After them
the differential reads EQUAL on every row of these classes (476 sessions, 0 explained, 0 bug).

- **`countUsage` was FIRST-wins, against its own doc.** A repeat was skipped rather than replacing
  its predecessor, and a subagent's first line for an id can carry a PARTIAL usage (output 5, then
  276). 460 invocation rows / 41 sessions. `resolveUsage` now reports a repeat with its predecessor,
  and the resumable fold RETRACTS that contribution from every sink (the four counters, the TTL
  split, the day bucket) before adding the new one. A response stays on the day of its FIRST
  record: it is stamped with the first record's time and the last record's usage, as the replay
  does, so a response straddling UTC midnight does not move days.
- **A synthetic `isApiErrorMessage` line is not a billed response.** Its usage is all zeros, but
  counting it marked the cache-write TTL split as OBSERVED, so a session whose only usage line was
  one reported `0`/`0` instead of absent (4 sessions). Both walks skip it.
- **An empty transcript is not a measured zero.** A 0-byte file (or one with no parseable line)
  wrote `duration_minutes: 0` and `compact_count/compact_ms: 0` (1 session). Those fields are now
  absent unless a line was walked (`ClaudeParseState.sawAnyEntry`); `duration_minutes` is optional.
- **Once per SESSION, not once per file.** A fork (`meta.isFork`) opens with the parent's launching
  response under its original `message.id`, and forks replay each other's ids, so one response was
  counted in the main transcript and again in the invocation (18 rows / 10 sessions; one root
  156.120.428 tokens against 106.446.703). `claimSessionUsage` (`subagent-parse.ts`): an id the
  main transcript carries belongs to no invocation, and otherwise the SHALLOWEST file carrying it
  owns it, with ties going to the smaller `agentId`. That makes it a function of the files, never of
  `readdir` order. Nested files are also found through their own `meta.parentAgentId`
  (`planSubtrees`), which is how an unnamed background fork stops being missed. The main
  transcript's ids reach the pass from the walk's own `countedUsage`, and on a `cachedEnrich` memo
  hit through `EnrichResult.mainUsageIds`.

**The store must be REBUILT for a correction to reach a screen**: `~/.agentistics/sessions/**` holds
the computed `SessionMeta`, so a parser fix changes nothing until the next `buildApiResponse` writes
it back.

### N/A vs real 0 — `HARNESS_CAPABILITIES`

`HARNESS_CAPABILITIES` in `@agentistics/core` (`packages/core/src/types.ts`) is the single source of truth for which metrics each harness can produce. When a capability flag is `false`, the frontend renders "N/A" via the `NAtag` component + `capable(harness, metric)` helper (re-exported from `lib/harness.ts`), rather than showing a misleading 0. Current limitations: Codex and Gemini do not produce agent metrics or git line counts. **Antigravity produces `tokens`/`cost`/`model`** (decoded from the `gen_metadata` protobuf in `~/.gemini/antigravity-cli/conversations/<id>.db`, cost via the standard pricing table) and `gitLines` (edit deltas computed from the transcript's edit payloads, not `git diff`). Its boolean `agents` is still `false` for today's surfaces — none of them read the canonical model — but that is no longer the honest ceiling: since A3 (P2), `CAPABILITY_REFINEMENTS.antigravity.agents` states the CANONICAL capability as `partial`, because the replay makes an `invoke_subagent` child a child `Agent` under the parent's run (see "Antigravity (agy)" below) with its own tokens, cost and tools, linked to its launch only by `INVOKE_SUBAGENT` content and carrying no duration or agent type. `dynamicWorkflows` (runs of the multi-agent orchestration Workflow tool) is `true` only for `claude` — it gates the repo-detail "Dynamic Workflows" tab.

**Three flags gate the behaviour baseline** (`packages/core/src/session-profile.ts`), and each is
narrower than it first looks:
- **`compaction`** — the harness records when it compacted the conversation, so `compact_count`
  can be filled. Claude Code writes a `compact_boundary` system line with a `compactMetadata`
  block; no other harness has an equivalent marker, so `true` for `claude` alone.
- **`skills`** — the harness records SKILL invocations by name (Claude's `Skill` tool_use, whose
  `input.skill` names it). `true` for `claude` alone; nowhere else has the concept.
- **`mcpServers`** — the harness names an MCP tool `mcp__<server>__<tool>`, so the SERVER can be
  read back off `tool_counts`. **Narrower than `tools`, which is `true` everywhere**: recording the
  tool is not recording whose server it was. `true` for `claude` and `kimi` (measured:
  `mcp__db__query` in kimi's own `tool_counts`); Antigravity writes `mcp_` with ONE underscore and
  `call_mcp_tool`, Copilot keeps MCP names in a separate `mcp_tool_names` and never a server, and
  codex and gemini record no MCP tool at all.

**A capability gates the DENOMINATOR, not only a rendering.** `session-profile.ts`'s `n` counts the
sessions that COULD have answered a metric, so a reader that returns a number for a harness that
cannot produce one puts that harness into the sample. `mcpServers` did exactly that before the flag
existed — `Object.keys(tool_counts).filter(mcp__).length` always yields a number — and the row read
`MCP servers: 0 (n=479)`: a confident claim about a population most of which was never asked.

### The context gauge — a LEVEL, and a window that is never guessed

The bar on a session row says how full that conversation's context window was on its **last turn**.
It has two halves and the second is the one that can lie.

**The measurement** is `SessionMeta.context_tokens`, gated by `HARNESS_CAPABILITIES.contextWindow`.
It is a **gauge, never a sum** — reassigned per turn, not accumulated — and that is why it is its own
field rather than something derived from the four token counters. Measured on a real session here:
cumulative input 44.3M against a context of 455k, so a gauge built from the totals would have read
~4400%. Per harness: **claude** — the last `message.usage`'s input side (`input` + `cache_creation` +
`cache_read`; verified 2 + 693 + 454.714 = 455.409 against a hand count of the same bytes);
**codex** — `last_token_usage.input_tokens`, which already includes the cached portion, NOT the
cumulative `total_token_usage`; **kimi** — the input side of one per-turn `usage.record`, from the
**main** agent only and chosen by timestamp (a subagent runs its own, emptier window, and file read
order must not decide the answer); **antigravity** — protobuf field `1.9.10.1`, off the last row,
with the window agy declares beside it in `1.9.10.4`. **gemini** and **copilot** are `false`:
gemini's chat files carry no token data at all, and copilot reports tokens only cumulatively at
shutdown.

**The window** is `resolveContextWindow` (`packages/core/src/contextWindows.ts`) — the
`MODEL_PRICING` provenance rule applied to a different number. `ContextWindow` requires
`verifiedAt` + `source`, so a window cannot exist without provenance, and **a model that is not in
the table draws no bar**. That is deliberate: an absent gauge is visible, a wrong percentage is not,
and the same 212.959 tokens is 106% of a 200k window and 21% of a 1M one. Two consequences:
- **A harness that states its own window outranks the table.** Codex writes `model_context_window`
  into every `token_count` event → `SessionMeta.context_window`, and **Antigravity states it too**,
  in protobuf field `1.9.10.4` beside its gauge. It knows the deployment and any per-session cap; a
  model id cannot express either — measured on one machine, agy ran `gemini-3.6-flash` under a
  128.000 window on some conversations and 256.000 on others, which no table keyed by model id
  could ever have told apart.
- **OpenAI and Google models are absent** (checked 2026-08-14: neither publishes a citable input
  token limit). So Kimi's routed models measure a context and still draw no bar. Add them the day
  the figures can be cited, never before. Antigravity is the case that shows the table is not the
  only way out: it draws a bar with no row here at all, because the harness declares the window
  itself.

**Known limitation, stated rather than papered over:** Claude Code can run `claude-opus-5` under a
200k session cap (its `opus[1m]` picker) and the transcript records only `claude-opus-5` — no
suffix, no window field. The table therefore reports the MODEL's documented maximum, so a session
deliberately running the smaller cap reads low.

**Rendering.** `contextFraction` is `null` whenever either half is missing or unusable, and null is
the only thing that decides whether a bar is drawn — never a `0%`. The **fraction is unclamped**
because a session really can exceed the table's window, so the **bar saturates** (or it would draw
outside its cell and shear every row under it) while the **label keeps saying `106%`**. Both round
DOWN, so neither can read full with room left. The cell outlives `metrics` under width pressure:
usage is what a session has spent, the gauge is what it has left.

### Aggregation — stats-cache.json is Claude-only

`stats-cache.json`, `dailyModelTokens`, and `modelUsage` inside it are populated exclusively by Claude Code and must never be used to aggregate non-Claude data. In `useDerivedStats`, a non-Claude harness is aggregated purely from per-session data. The unified view = Claude statsCache totals + per-session sums of non-Claude sessions. Non-Claude sessions are merged in `data.ts` **after** `supplementStatsCache` runs so Claude totals are never corrupted.

### Codex envelope format

Codex JSONL files wrap events in `event_msg` / `response_item` envelopes; the semantic event type lives at `payload.type`. Token usage is at `payload.info.total_token_usage` (cumulative — last seen wins). Codex `input_tokens` includes the cached portion, so the parser stores non-cached input (`totalInput - cached`) in `input_tokens` and the cached portion in `cache_read_input_tokens` separately.
