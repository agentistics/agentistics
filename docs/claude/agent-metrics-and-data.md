# Agent metrics and the data flow

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: Touching `agent-metrics.ts`, subagent transcripts/join, skills/tasks metrics or `/api/data` flow.

## Agent metrics

Agent metrics are extracted from raw JSONL files by `server/agent-metrics.ts`. They are available in the `agentMetrics` field of each `SessionMeta`.

### The numbers are in the SUBAGENT'S OWN transcript, not in the parent's result

**Claude Code made the `Agent` tool asynchronous on 2026-08-14 and the parent's `toolUseResult`
stopped carrying any numbers.** It is now `{ agentId, description, isAsync, outputFile,
resolvedModel, status: 'async_launched' }` — no `usage`, no `totalTokens`, no `toolStats`, no
duration. Every `?? 0` in the old reader fired at once and each invocation was published **priced at
nothing**: measured on one machine, 391 of 391 invocations from 08-14 onward reported 0 tokens while
the panel kept drawing rows for all of them. That is the whole failure mode worth remembering — a
PARTIALLY working reader. `agentType` and `description` come from the parent's `tool_use` input, so
the rows kept their names and only the values were gone, and it went unnoticed for three weeks.

The numbers moved to `~/.claude/projects/<project>/<session-id>/subagents/agent-<agentId>.jsonl`
(+ an `agent-<agentId>.meta.json` naming the parent's `toolUseId`). `subagent-parse.ts` is **pure**
— it sums one such transcript — and `subagent-metrics.ts` does the I/O: find, recurse, memoize.

- **`outputFile` is NOT the file to read.** It is the agent's text answer in the run's `/tmp` scratch
  directory, cleared on reboot and already gone for every invocation measured here. The durable one
  is under `subagents/`.
- **Price each model at ITS OWN rate.** A subagent commonly runs `haiku` under an `opus` parent (four
  distinct models across 440 transcripts here), so one `modelId` for the whole invocation bills a
  cheap agent as an expensive one — which is exactly what the old reader did with the parent's model.
- **A nested subagent counts inside the invocation that spawned it.** Only a top-level `Agent`
  `tool_use` becomes an `AgentInvocation`, so a subtree left out is left out of the session's totals
  entirely. Cycle-safe by a visited set. **A child is found by EITHER route** (`planSubtrees`,
  `subagent-join.ts`): a `toolUseResult.agentId` in the parent's content, or the child's own
  `meta.parentAgentId` — a background fork no parent's content names is reachable only by the
  second, and was missed until 2026-09-26. A transcript belongs to at most ONE root (the first in the
  parent's invocation order that reaches it); before, each root walked with its own visited set.
- **One billed response counts once per SESSION, across files** — see the 2026-09-26 addendum under
  "One billed response is counted ONCE" (`claimSessionUsage`).
- **The DURATION is the root's own span** — a nested agent runs inside its parent, and adding the two
  counts the same wall time twice.
- **THE LIST OF INVOCATIONS IS THE DIRECTORY'S, NOT THE PARENT'S.** Keying on `Agent` tool_use +
  matching `tool_result` was a statement about the TOOL that launched an agent, not about whether one
  ran. Measured 2026-09-06 (408 conversations, 541 subagent transcripts) — three shapes fell through:
  a call the user INTERRUPTED (`toolUseResult` is the STRING `"Error: [Request interrupted by user
  for tool use]"`, so no `agentId`: the row existed and was permanently unmeasured); a **background
  agent** (the `Agent` tool_use is there and NO `tool_result` ever arrives — the launch sat in the
  pending map to the end of the file and was dropped); and a **background forked skill** (`/code-
  review` is a **`Skill`** tool_use whose result is `{status:'forked', background:true, agentId}` —
  the parent names the agent perfectly well, only the tool differs). Four top-level transcripts,
  1,6 MB, including a 24-million-token agent at US$ 15,76. `subagent-join.ts` pairs by the EXACT
  `agentId` first and only then by the meta's own `toolUseId` — a single pass would let the fallback
  consume a transcript some other invocation names outright — one transcript to at most one
  invocation, and a `toolUseId` naming TWO transcripts is ambiguous and pairs NEITHER (a half-read
  link is published as a measurement; an absence is rendered N/A). A NESTED transcript is excluded
  from the candidate pool OUTRIGHT rather than by relying on no invocation happening to match it: its
  meta carries a `toolUseId` too, and a second row would report the same tokens twice. A top-level
  transcript nobody claims adds NO row and is REPORTED (`AgentJoinPlan.unclaimed`) — today those are
  conversation FORKS (5 transcripts, 11,4 MB here), which belong to no `tool_use` anywhere.
- **The gate must not be `toolCounts['Agent']` either.** A conversation whose only agent was a
  background forked skill has no `Agent` in `toolCounts` at all, so `jsonl.ts` never called the
  reader and `uses_task_agent` was false. Both now also accept "some `toolUseResult` named an agent"
  (`sawAgentLaunch`).
- **`cachedEnrich` enriches OUTSIDE its memo.** That path serves the meta-sourced sessions — MOST
  Claude sessions — and was written before #373; it called `extractAgentMetrics` and never
  `enrichFromSubagentTranscripts`, so every invocation it published stayed unmeasured. Caching the
  enriched result would be the smaller diff and the wrong one: that memo is keyed on the PARENT's
  stamp and a subagent's file goes on changing while the conversation sits idle, so the numbers would
  freeze at the first read. `subagent-metrics.ts` keeps its own memo on each subagent file's own
  mtime and size, which is the only stamp that answers this question.
- **An invocation whose transcript is gone is `unmeasured: true`, never a zero.** Read that flag
  BEFORE any figure on the record: it carries zeros only because the type has no other value to
  carry. `SessionAgentMetrics` totals exclude them and `unmeasuredInvocations` counts them, so a
  surface can say the totals cover fewer rows than it is showing (`web/src/lib/agentMeasured.ts`).
  Same rule as `HARNESS_CAPABILITIES`, applied to one row instead of a whole harness.

| Field | Source |
|---|---|
| `agentType` | `toolUseResult.agentType`, else the `tool_use` input's `subagent_type` |
| `description` | `tool_use.input.description` |
| `agentId` | `toolUseResult.agentId` — names the subagent transcript; absent when the call was interrupted or never answered, and then the join recovers it from `agent-<id>.meta.json`'s `toolUseId` |
| `totalTokens` (all four counters) / `inputTokens` / `outputTokens` / `cacheReadTokens` / `cacheWriteTokens` | the subagent transcript's `message.usage`, per model; legacy: `toolUseResult.usage.*` |
| `totalDurationMs` | the subagent transcript's first→last timestamp; legacy: `toolUseResult.totalDurationMs` |
| `totalToolUseCount` / `toolStats` | the subagent transcript's `tool_use` items and `structuredPatch` hunks; legacy: `toolUseResult.toolStats` |
| `costUSD` | `calcCost()` per model of the subagent's own turns |
| `status` | `toolUseResult.status` (`failed` → `failed`, anything else → `completed`) |

### What is available for Skills, and what is not for Tasks

- **Skills ARE recorded** — as a `Skill` tool_use whose `input.skill` names the invoked skill
  (`superpowers:brainstorming`, `artifact-design`, …). Measured 2026-09-08 on one machine: 103
  invocations of 26 distinct skills across 57 sessions. This entry previously said the opposite —
  that only a `skill_listing` attachment appeared and invocations could be inferred indirectly — and
  that was true before the `Skill` tool existed. It is the reason no adapter counts them yet, not a
  statement that they cannot be counted.
- **Tasks** (`TaskCreate`/`TaskUpdate`) have subject/description/status but no token or duration data.

---

## Data flow

```
~/.claude/
  ├── stats-cache.json          → aggregated data (tokens/day, model, activity)
  ├── usage-data/session-meta/  → enriched sessions (preferred source)
  └── projects/**/*.jsonl       → raw files (fallback + agent metrics source)
         ↓
    packages/server/server/data.ts (buildApiResponse — main orchestrator)
    packages/server/server/agent-metrics.ts (extractAgentMetrics — parses Agent tool_use from JSONL)
         ↓
    /api/data → useData() → useDerivedStats() → React components
```
