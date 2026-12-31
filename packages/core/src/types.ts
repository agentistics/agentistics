import { HARNESS_CATALOG } from './harnessCatalog'
import { format, parseISO } from 'date-fns'
import { isLocalModelId, isUnpricedRouteId, LOCAL_MODEL_PRICE } from './local-models'
export interface DailyActivity {
  date: string
  messageCount: number
  sessionCount: number
  toolCallCount: number
}

export interface DailyModelTokens {
  date: string
  tokensByModel: Record<string, number>
}

export interface ModelUsage {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
  /**
   * The TTL split of `cacheCreationInputTokens` — Claude Code writes both on every usage line
   * (`message.usage.cache_creation.ephemeral_1h_input_tokens` / `ephemeral_5m_input_tokens`), and a
   * 1-hour-TTL write is billed at 2x base input while a 5-minute one is billed at 1.25x (see
   * `MODEL_PRICING`'s `cacheWrite1h`). Optional and BOTH-OR-NEITHER: a record with no breakdown
   * (an older transcript, a harness other than Claude, `emptyModelUsage()`) has neither field, and
   * `calcCost` then prices the whole of `cacheCreationInputTokens` at the 5-minute rate — the
   * conservative reading, never a guessed split. When present, `cacheCreation1hInputTokens +
   * cacheCreation5mInputTokens === cacheCreationInputTokens`.
   */
  cacheCreation1hInputTokens?: number
  cacheCreation5mInputTokens?: number
  webSearchRequests: number
  costUSD: number
  /** A declared cost, or an aggregate containing declared and table-priced costs. */
  costSource?: 'harness' | 'mixed'
  /** Unpriced part of an aggregate containing declared costs for this model. */
  unpricedTokens?: number
}

export interface LongestSession {
  sessionId: string
  duration: number
  messageCount: number
  timestamp: string
}

export interface StatsCache {
  version: number
  lastComputedDate: string
  dailyActivity: DailyActivity[]
  dailyModelTokens: DailyModelTokens[]
  modelUsage: Record<string, ModelUsage>
  totalSessions: number
  totalMessages: number
  longestSession: LongestSession
  firstSessionDate: string
  hourCounts: Record<string, number>
  totalSpeculationTimeSavedMs: number
}

export type HarnessId = 'claude' | 'codex' | 'gemini' | 'copilot' | 'antigravity' | 'kimi' | 'opencode' | 'hermes'

/** The NATIVE Agentistics harness: a harness on every surface, but with no adapter (no transcript, no spawn spec). */
export const NATIVE_HARNESS_ID = 'agentistics' as const
/** User-facing availability switch for the native harness; keep its engine and historical data intact. */
export const NATIVE_HARNESS_ENABLED = false
/** Combines the central switch with a runtime's own availability answer. */
export function nativeHarnessVisible(runtimeVisible: boolean): boolean {
  return NATIVE_HARNESS_ENABLED && runtimeVisible
}
/** Every harness a SURFACE may show: the adapters plus the native one. `HarnessId` stays the ADAPTER set. */
export type SurfaceHarnessId = HarnessId | typeof NATIVE_HARNESS_ID

/** Display names: read from the harness catalog (`harnessCatalog.ts`), the one place an assistant is named. */
export const HARNESS_LABELS: Record<SurfaceHarnessId, string> = {
  ...(Object.fromEntries((Object.keys(HARNESS_CATALOG) as HarnessId[]).map(id => [id, HARNESS_CATALOG[id].label])) as Record<HarnessId, string>),
  agentistics: 'Agentistics',
}

export interface HarnessCapabilities {
  tokens: boolean
  cost: boolean
  model: boolean
  tools: boolean
  agents: boolean
  gitLines: boolean
  /** Runs of the harness's multi-agent orchestration tool (Claude Code's Workflow tool).
   *  Gates the repo-detail "Dynamic Workflows" tab. */
  dynamicWorkflows: boolean
  /** The harness writes per-event timestamps (or its own measured turn durations), so
   *  `SessionMeta.active_minutes` can be computed — see `activeTime.ts` and
   *  docs/harness-contract.md. False means the UI shows only wall-clock elapsed time. */
  activeTime: boolean
  /**
   * The harness records how full the context window was on its LAST turn, so
   * `SessionMeta.context_tokens` can be filled — the measurement behind the context gauge.
   *
   * This is a narrower question than `tokens`, and the difference is the whole trap: a cumulative
   * total is not a context size. A long session with compaction sums to far more than was ever in
   * the window at once, so a harness that reports only running totals gets `false` here even
   * though `tokens` is `true`. What qualifies is a PER-TURN prompt size (or a gauge the harness
   * measures itself), which is why codex, gemini and kimi qualify on their per-turn records while copilot,
   * whose only token report is a cumulative one written at shutdown, does not.
   */
  contextWindow: boolean
  /**
   * The harness records when it compacted the conversation, so `compact_count` can be filled.
   * Claude Code writes a `compact_boundary` system line with a `compactMetadata` block; no other
   * harness has an equivalent marker, so the profile's compaction figures are absent there rather
   * than zero.
   */
  compaction: boolean
  /**
   * The harness records SKILL invocations by name, so `SessionMeta.skill_uses` can be filled.
   * Claude Code writes a `Skill` tool_use whose `input.skill` names the skill; no other harness
   * has the concept at all, so `skills` there is absent rather than an empty map — a `{}` would
   * enter the profile's denominator as "this session invoked none", which is a measurement nobody
   * took.
   */
  skills: boolean
  /**
   * The harness names an MCP tool as `mcp__<server>__<tool>`, so the SERVER can be read back off
   * `tool_counts` — which is what the profile's `mcpServers` metric counts.
   *
   * This is narrower than `tools`, which is `true` everywhere: recording the tool is not the same
   * as recording whose server it was. Antigravity writes `mcp_` with ONE underscore and
   * `call_mcp_tool`, and Copilot keeps MCP names in `mcp_tool_names` and never a server; codex and
   * gemini record no MCP tool at all (`uses_mcp` is hardcoded `false` in both parsers). Counting
   * `mcp__`-prefixed keys on any of them yields a confident `0` for a question that was never
   * asked.
   */
  mcpServers: boolean
}

/** Single source of truth for which metrics each harness can produce.
 *  Drives "N/A vs real 0" rendering and what the unified view aggregates. */
export const HARNESS_CAPABILITIES: Record<SurfaceHarnessId, HarnessCapabilities> = {
  // `activeTime` — where each harness's per-turn time comes from (docs/harness-contract.md):
  //   claude  → `system`/`turn_duration`.durationMs when present, timestamps otherwise
  //   codex   → `task_complete`.duration_ms (measured by Codex itself)
  //   copilot → `assistant.turn_start` → `assistant.turn_end` brackets
  //   gemini / antigravity / kimi → reconstructed from per-message timestamps (no measured field)
  claude:  { tokens: true,  cost: true,  model: true,  tools: true,  agents: true,  gitLines: true,  dynamicWorkflows: true,  activeTime: true,  contextWindow: true,  compaction: true,  skills: true,  mcpServers: true },
  codex:   { tokens: true,  cost: true,  model: true,  tools: true,  agents: false, gitLines: false, dynamicWorkflows: false, activeTime: true,  contextWindow: true,  compaction: false, skills: false, mcpServers: false },
  // Gemini's chat files carry `toolCalls: [{ name, args }]` per message, and a shell call puts its
  // command in `args.command` — so tools and commits are real. `gitLines` stays false: the calls
  // name the file they touched but carry no diff counters.
  // Per-response tokens.input records the full prompt (cache included), retained as current context.
  gemini:  { tokens: true,  cost: true,  model: true,  tools: true,  agents: false, gitLines: false, dynamicWorkflows: false, activeTime: true,  contextWindow: true, compaction: false, skills: false, mcpServers: false },
  // `tools` was false while `tool.execution_start` had been carrying the tool name and its
  // arguments all along — the flag was out of date, not the data missing. Verified against a real
  // events.jsonl before flipping it.
  copilot: { tokens: true,  cost: true,  model: true,  tools: true,  agents: false, gitLines: true,  dynamicWorkflows: false, activeTime: true,  contextWindow: false, compaction: false, skills: false, mcpServers: false },
  // Antigravity (agy): tokens + model come from the `gen_metadata` protobuf blobs in
  // ~/.gemini/antigravity-cli/conversations/<id>.db (decoded by adapters/antigravity-protobuf.ts)
  // and cost is derived from them via calcCost().
  // `gitLines` is FALSE on purpose. agy has no git integration, and the transcript only lets us
  // count ADDED lines (write_to_file's CodeContent / a replace's ReplacementContent). Removals
  // need the replaced blob (`TargetContent`), which agy does not write for its normal edit path —
  // measured on real data, lines_removed is structurally 0. Reporting a confident 0 removals is
  // exactly the misleading-zero this flag exists to prevent, so the UI shows N/A instead. The
  // per-session lines_added / lines_removed fields are still populated (and files_modified, which
  // this flag does NOT gate, stays real).
  antigravity: { tokens: true, cost: true, model: true, tools: true, agents: false, gitLines: false, dynamicWorkflows: false, activeTime: true, contextWindow: true, compaction: false, skills: false, mcpServers: false },
  // Kimi Code CLI. Tokens and model are real (usage.record events in each agent's wire.jsonl).
  // Kimi ROUTES to other providers and stamps the provider's own model on each usage record
  // (`google/gemini-3.5-flash-lite`), so in practice the model is one MODEL_PRICING already knows
  // and the cost is a real calculation. Kimi's own `kimi-*` models are not in the table yet: like
  // any unknown id on any harness they would take the shared fallback price, so add them here when
  // Moonshot publishes verified rates. `gitLines` is false because Kimi records the Edit/Write
  // strings but no diff counters.
  // `mcpServers` is TRUE here and nowhere but claude: kimi-parse records an MCP call under its own
  // `mcp__<server>__<tool>` name in `tool_counts` (verified on real data — `mcp__db__query`), which
  // is the one shape the server can be read back out of.
  // Kimi's wire carries `tool.call` with `args`, and its own tool schema declares Bash's
  // `command` — so tools and commits are both real, read from what it actually ran.
  kimi: { tokens: true, cost: true, model: true, tools: true, agents: false, gitLines: false, dynamicWorkflows: false, activeTime: true, contextWindow: true, compaction: false, skills: false, mcpServers: true },
  // OpenCode message usage feeds the SQLite adapter. Prices use the shared model table;
  // unknown routes stay unpriced. The last response's input side supplies the context gauge. Commits come from
  // the bash tool's command and lines/files from the edit/write inputs (edit deltas, not git diff); gitLines is true: the
  // canonical replay (engine 1.2.0) states them too.
  opencode: { tokens: true, cost: true, model: true, tools: true, agents: false, gitLines: true, dynamicWorkflows: false, activeTime: true, contextWindow: true, compaction: false, skills: false, mcpServers: false },
  // Hermes (Nous Research): `adapters/hermes.ts` reads `state.db` — the session row's cumulative token
  // counters, the model, Hermes' own stated cost (table price when it states none), tool calls and turn
  // times from `messages` (copied branch history skipped). contextWindow (the store has no window) and
  // gitLines (only write_file/patch inputs) stay off; no failure flag exists, so no tool error is counted.
  hermes: { tokens: true, cost: true, model: true, tools: true, agents: false, gitLines: false, dynamicWorkflows: false, activeTime: true, contextWindow: false, compaction: false, skills: false, mcpServers: false },
  // The NATIVE Agentistics harness (`agentistics`): its sessions are SYNTHESIZED from the journal's
  // projection facts (`server/native-sessions.ts`), not parsed from a transcript, so a metric is `true`
  // only where the facts carry it. Tokens, cost and model are real (every billed response is a
  // `model.completed`; a model with no price is `costUSD: null`, 'desconhecido', never a guess), tool
  // calls are counted by canonical name. Nothing else is claimed: no git line counters, no agents rollup,
  // no per-turn timestamps, no context gauge / compaction / skills / MCP-server read-back in a SessionMeta.
  agentistics: { tokens: true, cost: true, model: true, tools: true, agents: false, gitLines: false, dynamicWorkflows: false, activeTime: false, contextWindow: false, compaction: false, skills: false, mcpServers: false },
}

/** Display order for harness lists, and the single source of truth for "every harness".
 *
 *  Declared as a Record so the compiler REQUIRES an entry per HarnessId. The five places that used
 *  to hardcode `['claude', 'codex', ...]` were plain arrays, which TypeScript happily accepts with a
 *  member missing — adding a harness left it silently absent from the Compare page, the filter bar,
 *  the data-source list and, worse, the consolidate store, so its sessions were never persisted. */
const HARNESS_SORT: Record<HarnessId, number> = {
  claude: 0, codex: 1, gemini: 2, copilot: 3, antigravity: 4, kimi: 5, opencode: 6, hermes: 7,
}

/** The ADAPTER harnesses, in display order — what has a transcript, a spawn spec, a backup directory and
 *  a consolidate store. Loops over adapters (backup, journal import, consolidate, spawn) use THIS. */
export const HARNESS_ORDER: HarnessId[] = (Object.keys(HARNESS_SORT) as HarnessId[])
  .sort((a, b) => HARNESS_SORT[a] - HARNESS_SORT[b])

/** Every harness a SURFACE enumerates (filters, Compare, a harness page, the MCP enums): the adapters,
 *  then the native one. A surface that lists harnesses uses THIS, never `HARNESS_ORDER` — which is why
 *  `harnessRegistry.lint.test.ts` fails a surface that reaches for the adapter list. */
export const SURFACE_HARNESS_ORDER: SurfaceHarnessId[] = [...HARNESS_ORDER, NATIVE_HARNESS_ID]

/**
 * The surface registry as a person may SEE it. The native harness is EXPERIMENTAL (owner decision
 * 2026-10-03) and additionally controlled by `NATIVE_HARNESS_ENABLED`: while that switch is off, or
 * the runtime is unavailable, it is INVISIBLE on every surface. `nativeVisible` is the runtime gate's
 * answer, read by each surface from its own source of truth; a surface lists harnesses through THIS,
 * never `SURFACE_HARNESS_ORDER` bare — `harnessRegistry.lint.test.ts` refuses the bare form in web,
 * tui and mcp.
 */
export function surfaceHarnesses(nativeVisible: boolean): SurfaceHarnessId[] {
  return nativeHarnessVisible(nativeVisible)
    ? SURFACE_HARNESS_ORDER
    : SURFACE_HARNESS_ORDER.filter(h => h !== NATIVE_HARNESS_ID)
}

/**
 * The gate's answer read off `GET /api/engine`: an engine is present, provides the native runtime, AND
 * the server says the native runtime is enabled (`nativeExperimental`, `native-gate.ts`), and the
 * central user-facing switch is on. Anything else — a community build, a refused or malformed answer,
 * either gate off — is HIDDEN. Pure; the web, the MCP and the VS Code extension all read the same answer
 * through this.
 */
export function nativeVisibleFrom(status: unknown): boolean {
  if (!status || typeof status !== 'object') return false
  const s = status as { present?: unknown; nativeExperimental?: unknown; manifest?: { provides?: { nativeRuntime?: unknown } } }
  return nativeHarnessVisible(s.present === true && s.manifest?.provides?.nativeRuntime === true && s.nativeExperimental === true)
}

/**
 * Remove hidden native rows and indexes, retaining anonymous usage for totals. Pure and total;
 * applying it twice does not duplicate history. A visible runtime or an already-scrubbed answer
 * returns untouched.
 */
export type HistoricalUsage = Pick<SessionMeta, 'start_time' | 'end_time' | 'project_path' | 'git_remote' | 'model' | 'model_usage' | 'daily' | 'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens' | 'cache_creation_1h_input_tokens' | 'cache_creation_5m_input_tokens' | 'tokens_unavailable'>

/**
 * A historical fact in the shape the pure session readers take (cost, tokens, day, project, model),
 * with harness `''` so no harness rule ever claims it. For AMOUNTS only: never count it as a
 * session, list it or key a harness off it.
 */
export function anonymousUsageSession(fact: HistoricalUsage): SessionMeta {
  return { ...fact, harness: '' } as unknown as SessionMeta
}

export function withoutHiddenNative<T extends { sessions?: { harness?: SurfaceHarnessId; session_id?: string }[]; harnesses?: SurfaceHarnessId[]; historicalUsage?: HistoricalUsage[]; projects?: { sessions: { sessionId: string }[] }[]; allSessions?: { sessionId: string }[] }>(
  data: T,
  nativeVisible: boolean,
): T {
  if (nativeHarnessVisible(nativeVisible)) return data
  const hasSession = data.sessions?.some(s => s.harness === NATIVE_HARNESS_ID) ?? false
  const hasHarness = data.harnesses?.includes(NATIVE_HARNESS_ID) ?? false
  if (!hasSession && !hasHarness) return data
  const hiddenIds = new Set(data.sessions?.filter(s => s.harness === NATIVE_HARNESS_ID).map(s => s.session_id))
  return {
    ...data,
    ...(hasSession && data.projects ? { projects: data.projects.map(p => ({ ...p, sessions: p.sessions.filter(s => !hiddenIds.has(s.sessionId)) })) } : {}),
    ...(hasSession && data.allSessions ? { allSessions: data.allSessions.filter(s => !hiddenIds.has(s.sessionId)) } : {}),
    // Usage facts survive the removal of rows. Explicit allowlist: no harness, session identity,
    // prompt or label can escape into a list. Re-applying this scrub never duplicates the facts.
    ...(hasSession ? { historicalUsage: [...(data.historicalUsage ?? []), ...data.sessions!
      .filter(s => s.harness === NATIVE_HARNESS_ID)
      .map(s => {
        const usage: Record<string, unknown> = {}
        for (const k of ['start_time', 'end_time', 'project_path', 'git_remote', 'model', 'model_usage', 'daily', 'input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'cache_creation_1h_input_tokens', 'cache_creation_5m_input_tokens', 'tokens_unavailable'] as const) {
          if (k in s) usage[k] = (s as Record<string, unknown>)[k]
        }
        return usage as HistoricalUsage
      })] } : {}),
    ...(data.sessions ? { sessions: data.sessions.filter(s => s.harness !== NATIVE_HARNESS_ID) } : {}),
    ...(data.harnesses ? { harnesses: data.harnesses.filter(h => h !== NATIVE_HARNESS_ID) } : {}),
  }
}

/** Narrows a surface harness to an ADAPTER one — the only kind with a transcript, a spawn spec or a backup directory. */
export function isAdapterHarness(h: SurfaceHarnessId | null | undefined): h is HarnessId {
  return h !== null && h !== undefined && h !== NATIVE_HARNESS_ID
}

/** Whether this is the native Agentistics harness. */
export function isNativeHarness(h: SurfaceHarnessId | null | undefined): h is typeof NATIVE_HARNESS_ID {
  return h === NATIVE_HARNESS_ID
}

/** One day's share of a session. The four counters plus what a day series needs to be drawn. */
export interface SessionDayUsage {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  /**
   * Messages of BOTH roles on this day, counted exactly as the lifetime `user_message_count` +
   * `assistant_message_count` are (a person's turn, plus each assistant line) — so the days add up
   * to the lifetime figure. Tool results and harness-injected entries are NOT messages (until
   * 2026-11-27 they were, and the days summed to 153 % of lifetime; old stored records are
   * apportioned back on read, see `daily-messages-repair.ts`).
   */
  messages: number
  /**
   * WHEN, on this day: hour of the LOCAL clock -> how many of `message_hours`' entries fell in it.
   *
   * The same bucket rule and the same population as `message_hours` (every timestamped line, both
   * roles), which is what lets a sliced session's `message_hours` be REBUILT from these — see
   * `expandHours`. It is deliberately not derived from `messages`: that counter has its own
   * population, and a chart built from one field's total split by another field's shape is an
   * apportionment, not a measurement.
   *
   * It exists because `message_hours` carries no day, so under a date filter a conversation open
   * since Tuesday put every hour it had ever run in into today's chart — measured as bars across
   * all 24 hours for someone who had started at 8am.
   *
   * Optional: records written before the field existed have none, and absent means NOT RECORDED,
   * never "no activity".
   */
  hours?: Record<string, number>
}

export interface SessionMeta {
  session_id: string
  /**
   * The id the HARNESS ITSELF calls this conversation, when it is not `session_id`. Gemini only: the
   * store keys its chats by the synthetic `<project>/<file>` (the files predate any id of their own
   * and re-keying would duplicate every stored session), while the CLI takes and writes a UUID
   * (`--session-id`, `--resume <uuid>`) in the chat file's header. This is the bridge between the
   * two — a lookup ALIAS, never a second key: nothing may group or sum by it.
   */
  native_session_id?: string
  project_path: string
  /** The directory the session is in NOW, when it differs from `project_path` — a session that
   *  moved into a git worktree (or any subdirectory) keeps `project_path` at the directory it was
   *  opened in, so that it stays grouped under the same project. Live-session detection matches a
   *  running process by its cwd, and without this the moved session looks closed while it is open. */
  current_cwd?: string
  start_time: string
  end_time?: string
  /** WALL CLOCK: last event − first event. A session reopened over three weeks reports ~500h here,
   *  which is true and says nothing about how long it was worked on. Use `active_minutes` for that.
   *  `undefined` when no transcript was ever walked for this session (a 0-byte file, or one whose
   *  every line was blank/unparseable) — there is no first or last event to subtract, so `0` would
   *  be a measurement this session never produced. Present sessions still write a real `0` when the
   *  walk found two events a minute or less apart. */
  duration_minutes?: number
  /** Time the session was actually being worked on: Σ per-turn duration (human prompt → the
   *  harness's last event for that turn), preferring a duration the harness measured itself.
   *  Computed by `computeActiveTime()` in activeTime.ts — one rule for every harness.
   *  `undefined` when the transcript carries no usable timing (old sessions whose raw file was
   *  already deleted, or a harness with `activeTime: false`); the UI shows "—", never a guess. */
  active_minutes?: number
  user_message_count: number
  /**
   * Characters the PERSON wrote, summed — and the count of messages they came from.
   *
   * The SUM and not an average (averaging averages weighs a 1-prompt session like an 80-prompt
   * one), and its own denominator rather than `user_message_count`: see `promptChars.ts`, where the
   * measurement that forced that is written down. Both optional, because every record written
   * before this existed lacks them and an absent value is N/A rather than a session of empty
   * prompts.
   */
  user_chars?: number
  /** How many messages those characters came from. The denominator, written in the same statement. */
  user_char_messages?: number
  assistant_message_count: number
  /** The same, for what the ASSISTANT wrote. */
  assistant_chars?: number
  assistant_char_messages?: number
  tool_counts: Record<string, number>
  tool_output_tokens: Record<string, number>
  agent_file_reads: Record<string, number>
  languages: string[]
  git_commits: number
  git_pushes: number
  input_tokens: number
  output_tokens: number
  /** True when the harness's source carries NO usage figures at all (a run that failed before any
   *  model answered, a shutdown with empty `modelMetrics`). The counters above are then 0 only
   *  because the type requires a number: read them as "absent", not "zero". Never set when any
   *  usage was reported, even if that usage sums to 0. */
  tokens_unavailable?: true
  /** Only populated for `_source: 'jsonl' | 'subdir'` — parsed directly from JSONL usage. */
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  /**
   * The TTL split of `cache_creation_input_tokens` — see `ModelUsage.cacheCreation1hInputTokens`.
   * Claude Code only, and BOTH-OR-NEITHER: `jsonl.ts` writes these only when every counted usage
   * line's `cache_creation.ephemeral_*_input_tokens` reconciled exactly against
   * `cache_creation_input_tokens`; otherwise it writes neither, and pricing falls back to the
   * conservative 5-minute rate for the whole counter.
   */
  cache_creation_1h_input_tokens?: number
  cache_creation_5m_input_tokens?: number
  /** Copilot's cumulative account usage, reported by `session.usage_checkpoint`. */
  copilot_credits?: {
    nanoAiu: number
    premiumRequests: number
  }
  /**
   * How many tokens were in the context window on the session's LAST turn — the measurement behind
   * the context gauge. Gated by `HARNESS_CAPABILITIES.contextWindow`.
   *
   * A GAUGE, never a sum, and that distinction is the whole reason it is its own field rather than
   * something derived from the four counters above. Those are cumulative over the session; this is
   * the size of one prompt. On a long session they diverge by an order of magnitude, and using the
   * total would report a context far past full on a session that never filled it.
   */
  context_tokens?: number
  /**
   * WHAT THIS SESSION DID ON EACH DAY — the one thing a date filter cannot otherwise know.
   *
   * A session is a SPAN and its four counters are LIFETIME totals, so a date range could only ever
   * file the whole of it on one day. Filing it on the day it STARTED makes "today" nearly empty for
   * anyone whose session has been open since Tuesday; filing it on every day it TOUCHES multiplies
   * it by the number of those days — measured at 86x on a real machine before this field existed.
   * Neither is a rounding error, and no third answer is derivable from a lifetime total.
   *
   * So the parser keeps the split it is already walking past: every turn carries a `timestamp`, and
   * summing per day costs one map lookup on a loop that is already reading every line.
   *
   * The day key is `timestamp.slice(0, 10)` — UTC, matching `tagSessionDay` and `stats-cache.json`'s
   * own day series. Two day rules exist in this repo and this is the one the aggregates use; the
   * local-clock reading would put a 23:00 session on a different day from the bar it is plotted on.
   *
   * ABSENT on a session parsed before this existed, and on any harness whose adapter does not
   * produce it. A consumer that finds it missing must fall back to the whole-session rule rather
   * than treating the session as empty — the store is full of records written by older builds.
   */
  daily?: Record<string, SessionDayUsage>
  /**
   * The window that measurement should be read against, WHEN THE HARNESS ITSELF STATES IT.
   *
   * Codex writes `model_context_window` into every `token_count` event, and a harness naming the
   * window for the session it is running outranks any table lookup — it knows the deployment, the
   * tier and any per-session cap, none of which a model id can express. Absent for every other
   * harness, where `resolveContextWindow(model)` answers instead.
   */
  context_window?: number
  /**
   * WHAT COMPACTION COST THIS SESSION. Claude-only — gated by `HARNESS_CAPABILITIES.compaction`.
   *
   * **`0` IS A REAL ANSWER AND IS WRITTEN AS ONE.** `parseSessionJsonl` stamps `compact_count` and
   * `compact_ms` whenever it read THIS session's own transcript, so absent means "no transcript was
   * read for this session" and nothing else. That distinction is the whole denominator of
   * `session-profile.ts`: while the producer wrote the field only above zero, `n` could never
   * exceed `nonZero` and the median of a rare event was always at least 1.
   *
   * `compact_dropped_tokens` is the LAST cumulative reading, not a sum of them, and STAYS absent
   * when no record reported one — a `0` there would claim a session that compacted five times
   * dropped nothing. See `compactsFromClaudeJsonl`.
   */
  compact_count?: number
  /**
   * How many times the session RAN a test suite (a shell command whose verb is a test runner — `countTestCommands`).
   * Read by the Live to place a piece on its "running the tests" step. **Absent = this session's transcript was not
   * read for it** (a harness that does not count, or a record older than the field) — the Live then draws no test
   * step rather than a guess; `0` is a real answer ("read it, no tests"). Claude's transcript only, for now.
   */
  test_runs?: number
  compact_ms?: number
  compact_dropped_tokens?: number
  /** Skill invocations by name (`superpowers:brainstorming`), from the `Skill` tool_use.
   *  Gated by `HARNESS_CAPABILITIES.skills`. `{}` is a real answer ("this session invoked none")
   *  and is written whenever the session's own transcript was read; absent means it was not. */
  skill_uses?: Record<string, number>
  first_prompt: string
  /** Human-readable session title. Claude writes an `ai-title` (or legacy `summary`) line into
   *  the transcript; we surface it as the session's display name. Falls back to `first_prompt`
   *  in the UI when absent (older sessions, non-Claude harnesses). */
  title?: string
  /**
   * The name the USER gave this session in the session manager, and their own note.
   *
   * A third thing, deliberately separate from `title` (which the harness generates from the
   * transcript) and from `first_prompt`: it is the one label nothing upstream may overwrite, which
   * is the entire reason to be able to set it. Stamped from `~/.agentistics/managed-sessions.json`
   * and only ever when the link is UNAMBIGUOUS — see `linkManagedSessions`.
   */
  user_label?: string
  user_note?: string
  user_interruptions: number
  user_response_times: number[]
  tool_errors: number
  tool_error_categories: Record<string, number>
  uses_task_agent: boolean
  uses_mcp: boolean
  uses_web_search: boolean
  uses_web_fetch: boolean
  lines_added: number
  lines_removed: number
  files_modified: number
  message_hours: number[]
  user_message_timestamps: string[]
  model?: string
  /** Per-model token breakdown for sessions whose generations span MORE THAN ONE model, e.g. an
   *  Antigravity parent conversation with its `invoke_subagent` children folded in (the parent can
   *  run Opus while its subagents run Gemini Flash). When present it is the authoritative cost
   *  basis — its per-model sums always add up to `input_tokens` / `output_tokens` /
   *  `cache_read_input_tokens` / `cache_creation_input_tokens`, and `model` stays the session's own
   *  dominant model (a single label for a multi-model session is a display convenience only).
   *  Absent for single-model sessions: then `model` alone prices the session. */
  model_usage?: Record<string, ModelUsage>
  harness: SurfaceHarnessId
  /** Registry account id of the root this session was read from. Absent for the default root
   *  without a binding (PLAN.ACCOUNTS D2). */
  account?: string
  /** Normalized git remote of the session's repo (`host/org/repo`, no protocol) — the
   *  "group by repository" key. Set server-side from the local repo's `remote.origin.url`
   *  (or authoritatively from a repo-bound token on CI ingest). Empty/undefined when the
   *  project is not a git repo or has no origin remote. See `normalizeGitRemote`. */
  git_remote?: string
  /** Stable machine identity. Tags resolve a `machine` source against it; on a single machine every
   *  session carries the same one (`tags-handlers.ts` stamps it). */
  memberId?: string
  _source?: 'meta' | 'jsonl' | 'subdir'
  agentMetrics?: SessionAgentMetrics
  /** Number of MCP tool calls recorded in this session (Copilot adapter). */
  mcp_tool_call_count?: number
  /** Unique MCP tool names called in this session (Copilot adapter). */
  mcp_tool_names?: string[]
}

export interface AgentInvocation {
  toolUseId: string
  /**
   * The subagent's own transcript id, when the harness names one.
   *
   * Present since Claude Code made the `Agent` tool asynchronous (2026-08-14): the parent's result
   * carries no numbers any more, only this id, and the numbers live in
   * `<project>/<session-id>/subagents/agent-<agentId>.jsonl`. Absent on every record written before
   * that, and on any harness that names no such file.
   */
  agentId?: string
  agentType: string
  description: string
  status: 'completed' | 'failed'
  /**
   * `true` when the numbers below could NOT be established for this invocation.
   *
   * Read it BEFORE reading any figure here: an unmeasured invocation carries zeros because the type
   * has no other value to carry, and a zero rendered as a fact is the confident-0 this repository
   * forbids everywhere else. A surface must render N/A for these, exactly as it does for a metric a
   * harness cannot produce (`HARNESS_CAPABILITIES`). Absent means measured.
   */
  unmeasured?: true
  totalTokens: number
  totalDurationMs: number
  totalToolUseCount: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  toolStats: {
    readCount: number
    searchCount: number
    bashCount: number
    editFileCount: number
    linesAdded: number
    linesRemoved: number
    otherToolCount: number
  }
  costUSD: number
}

export interface SessionAgentMetrics {
  invocations: AgentInvocation[]
  totalInvocations: number
  /**
   * How many of them carry no established numbers — so a surface can say that the totals beside it
   * cover fewer invocations than it is showing, instead of implying the rest cost nothing.
   *
   * Optional because a record stored before this existed has no such count; absent is not zero.
   */
  unmeasuredInvocations?: number
  totalTokens: number
  totalDurationMs: number
  totalCostUSD: number
}

export interface WorkflowAgent {
  label: string
  phase: string
  /** The id its transcript is named after (`agent-<id>.jsonl`) — what a detail view asks for.
   *  Optional because a record written by an older version predates it. */
  agentId?: string
  /** Where `label`/`phase` came from. `record` is the run's own `workflowProgress` and is exact;
   *  `matched` is `workflow-match.ts` pairing by prompt; `none` means neither could say, and the
   *  label is the file name. A view may say which — a guessed label and a recorded one look
   *  identical on screen, and only one of them is worth trusting. */
  labelSource?: 'record' | 'matched' | 'none'
  /** Every tool call the agent made. Optional for the same backward-compatibility reason. */
  toolCalls?: number
  /** Its transcript ends on a tool call nobody answered — the agent is waiting on something. A
   *  fact about the FILE: only a caller that knows the RUN is live may read it as "running", since
   *  a killed run leaves the same dangling ask behind. */
  pending?: boolean
  model: string
  status: 'completed' | 'failed' | 'skipped'
  tokensIn: number
  tokensOut: number
  cacheRead: number
  cacheWrite: number
  costUSD: number
  toolStats?: {
    readCount: number; searchCount: number; bashCount: number
    editFileCount: number; linesAdded: number; linesRemoved: number; otherToolCount: number
  }
}

/** Every token a workflow run (or one of its agents) was billed for. Cache reads and writes are
 *  the bulk of a subagent's consumption — a "tokens" figure that leaves them out is not a rounder
 *  number, it is a different number, and it contradicts the cost shown next to it. */
export function workflowTokens(
  t: { tokensIn: number; tokensOut: number; cacheRead?: number; cacheWrite?: number },
): number {
  return t.tokensIn + t.tokensOut + (t.cacheRead ?? 0) + (t.cacheWrite ?? 0)
}

export interface WorkflowPhase {
  title: string
  agentCount: number
}

export interface WorkflowRun {
  runId: string
  name: string
  sessionId: string
  /** `running` and `abandoned` exist because absence of a completion report is not evidence of
   *  completion — see workflow-live.ts. A run in flight used to be published as `completed`. */
  status: 'completed' | 'failed' | 'partial' | 'running' | 'abandoned' | 'killed'
  startedAt: string        // ISO; '' if unknown
  durationMs: number
  phases: WorkflowPhase[]
  agents: WorkflowAgent[]
  /** `cacheRead`/`cacheWrite` are optional only because a record written by an older version (or an
   *  older consolidate store) predates them — read them through `workflowTokens()`, never bare, or
   *  the headline understates a cache-heavy run by orders of magnitude while the cost beside it
   *  (which always priced the cache) says otherwise. */
  totals: {
    agentCount: number; tokensIn: number; tokensOut: number; costUSD: number
    durationMs: number; toolUses: number; cacheRead?: number; cacheWrite?: number
  }
}

/**
 * One attachment agentop STORED for a session, and when.
 *
 * The record exists so a `[Image #4]` marker can find its file again: a harness that is mid-turn
 * queues an arriving message and substitutes markers for its images, so the PATH that normally
 * survives into the transcript is gone. The file is still on disk — this says which session it was
 * attached to. See `sessions/attachment-web.ts` (the record) and `lib/attachmentPreview.ts` (the
 * rule).
 *
 * IT IS AN UPLOAD, NOT A MESSAGE, and that distinction is the whole of `AttachmentMessage` below:
 * `atMs` is when the file was WRITTEN, which is when the person attached it and not when they
 * pressed enter. It stays for the records already on disk that predate the message log.
 */
export interface AttachmentSend {
  sessionId: string
  /** When agentop wrote the file — the moment it was attached, which can be minutes before it was
   *  sent, and a file removed from the composer before sending was written all the same. */
  atMs: number
  path: string
}

/**
 * The stored attachments ONE message carried, recorded at the moment it was delivered.
 *
 * THIS IS THE MEASUREMENT `AttachmentSend` COULD ONLY INFER. Pairing markers by upload time asks
 * "which files were written near this turn", which is not the question: the composer holds what you
 * attached until you press enter, an attachment can be removed before that, and a second message in
 * the same hour is another batch entirely. Measured on real data here — a message with FOUR markers
 * sitting in a window holding SEVEN uploads (three of them a previous message's, forty minutes
 * earlier), and another with five markers against seven uploads. Both counted as a disagreement and
 * both drew chips, which is honest and useless.
 *
 * So what a message carried is read off the very text agentop types into the pane, at the moment it
 * goes. No window arithmetic decides membership any more; the window only decides which messages a
 * turn could have been merged from.
 */
export interface AttachmentMessage {
  /**
   * The CONVERSATION this went to, never the managed session id.
   *
   * A reopen mints a new managed row for the same conversation while the harness's own image
   * numbering runs on, so a record keyed per spawn is split at exactly the moment the numbering is
   * not — the same identity rule the rest of this product draws.
   */
  conversationId: string
  /**
   * When the message was handed over — captured BEFORE it is typed, so the record can never be
   * stamped later than the turn the harness wrote for it.
   */
  atMs: number
  /** The stored attachments it carried, in the order the message names them. */
  paths: string[]
  /**
   * How many image paths the message carried in TOTAL.
   *
   * Equal to `paths.length` unless one of them was not a file this machine stored and can serve
   * back — a hand-typed path, say. A message that cannot be accounted for EXACTLY resolves nothing
   * rather than pairing the markers it can name against the wrong file, which is the same
   * all-or-nothing rule one level up.
   */
  images: number
}

export interface PriceEntry {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface RatesCache {
  fetchedAt: number
  brlRate: number
  /** `fixed` = the fixed reference rate (the live call failed): say "câmbio fixo de referência", not "cotação atual". */
  brlSource: 'live' | 'fixed'
}

export interface SessionIndex {
  sessionId: string
  fullPath: string
  fileMtime: number
  firstPrompt: string
  summary: string
  messageCount: number
  created: string
  modified: string
  gitBranch: string
  projectPath: string
  isSidechain: boolean
}

export interface ProjectGitStats {
  commits: number
  lines_added: number
  lines_removed: number
  files_modified: number
  since: string
}

export interface Project {
  path: string
  name: string
  sessions: SessionIndex[]
  git_stats?: ProjectGitStats
  /** Normalized git remote (`host/org/repo`, no protocol) of this project's repo, when known.
   *  Drives the group-by-repository dimension (Repositories page). See `normalizeGitRemote`. */
  gitRemote?: string
}

export interface HealthIssue {
  id: string
  severity: 'error' | 'warning' | 'info'
  title: string
  description: string
  guide?: string
  /** The same words in Portuguese, when the server wrote them; read through `localizeHealthIssue`. */
  pt?: { title: string; description: string; guide?: string }
  auto_fixed?: boolean
}

/**
 * A git worktree is not a project of its own — it is a checkout of one. Claude Code puts them under
 * `<project>/.claude/worktrees/<name>`, and the convention these repositories use for concurrent work
 * puts them under `<project>/.worktrees/<name>`. Either way every worktree showed up in the project
 * list as if it were a separate codebase, splitting one project's metrics across a handful of
 * near-identical paths and offering each of them as a taggable source.
 *
 * Returns the owning project's ROOT — the repository the worktree belongs to — or the input unchanged
 * when it is not a worktree. EVERY surface keys "project" on this (the projections, the web, the TUI,
 * the MCP), so a worktree's spend always rolls up to its repository (the leader's A4.4 decision 2).
 * The OUTERMOST marker wins, so a worktree nested in a worktree still lands on the project.
 *
 * It is LEXICAL on purpose: the projections are folds over journal events and must give the same
 * answer on every machine and every replay, so no git call decides it. The one case it cannot see is
 * a worktree created OUTSIDE its repository (`git worktree add ../elsewhere`): that stays its own row.
 *
 * The double-slash variant appears because the project directory name is decoded heuristically and a
 * leading dot can be lost along the way (`/proj//claude/worktrees/x`).
 */
export function canonicalProjectPath(path: string): string {
  if (!path) return path
  const m = /^(.*?)\/{1,2}(?:\.?claude\/worktrees|\.worktrees)\//.exec(path)
  return m && m[1] ? m[1] : path
}

/** Convert the common Windows/WSL spellings of a path to one comparison key. */
export function projectPathKey(path: string, collapseWorktree = true): string {
  if (!path) return ''
  let p = path.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  const unc = /^\/\/(?:wsl\.localhost|wsl\$)\/([^/]+)(\/.*)?$/i.exec(p)
  if (unc) {
    const rest = unc[2] ?? '/'
    // A WSL UNC path can point at a mounted Windows drive. Keep that path equal to
    // C:\.../\/mnt/c/... while retaining the distro for native Linux paths.
    p = /^\/mnt\/[a-z](?:\/|$)/i.test(rest)
      ? rest
      : `/wsl/${unc[1]!.toLowerCase()}${rest}`
  }
  const drive = /^([a-z]):(?:\/|$)/i.exec(p)
  if (drive) p = `/mnt/${drive[1]!.toLowerCase()}${p.slice(2)}`
  if (collapseWorktree) p = canonicalProjectPath(p)
  return p.replace(/\/+/g, '/').replace(/\/+$/, '') || '/'
}

/** Convert a recorded path to the syntax expected by the current process' filesystem. */
export function pathForHost(path: string, host: 'win32' | 'linux' | 'darwin' = 'linux'): string {
  if (!path) return path
  const slashPath = path.replace(/\\/g, '/')
  if (host === 'win32' && /^\/\/(?:wsl\.localhost|wsl\$)\//i.test(slashPath)) {
    const key = projectPathKey(path)
    const wsl = /^\/wsl\/([^/]+)(\/.*)?$/i.exec(key)
    if (wsl) return `\\\\wsl.localhost\\${wsl[1]}${(wsl[2] ?? '/').replace(/\//g, '\\')}`
    return path
  }
  // POSIX paths are readable by WSL's git when the host is Windows. Keep the
  // spelling so the caller can select `wsl git` instead of native git.
  if (host === 'win32' && slashPath.startsWith('/')) return slashPath
  const key = projectPathKey(path)
  if (host !== 'win32') return key
  const drive = /^\/mnt\/([a-z])(?:\/|$)/i.exec(key)
  if (drive) return `${drive[1]!.toUpperCase()}:${key.slice(6).replace(/\//g, '\\') || '\\'}`
  const wsl = /^\/wsl\/([^/]+)(\/.*)?$/i.exec(key)
  if (wsl) return `\\\\wsl.localhost\\${wsl[1]}${(wsl[2] ?? '/').replace(/\//g, '\\')}`
  return path.replace(/\//g, '\\')
}

/** An assistant process running right now with no session on disk to attribute it to. Not every
 *  assistant persists a conversation the moment it launches — agy writes nothing until a turn
 *  completes — so a freshly-opened one would otherwise be missing from "open now" entirely. */
export interface LiveProcess {
  harness: HarnessId
  /** Working directory the assistant was launched in. */
  cwd: string
  /** Process start time (epoch ms). */
  startedMs?: number
  /** Set when the process named a session id we have no record of. */
  sessionId?: string
}

export interface AppData {
  statsCache: StatsCache
  sessions: SessionMeta[]
  /** Anonymous historical usage, counted in totals only; never a session/harness list. */
  historicalUsage?: HistoricalUsage[]
  projects: Project[]
  allSessions: SessionIndex[]
  healthIssues?: HealthIssue[]
  homeDir?: string
  harnesses: SurfaceHarnessId[]
  workflows?: WorkflowRun[]
  /** session_ids open in a live `claude` process right now (computed per-request, not cached).
   *  Empty/absent when live detection is unavailable (e.g. non-Linux host). */
  liveSessionIds?: string[]
  /** Assistants running right now that have no persisted session yet (e.g. an agy that has not
   *  completed its first turn). Carries no metrics — there is nothing measured yet. */
  liveProcesses?: LiveProcess[]
  /** Why this machine cannot observe running assistants AT ALL. Set only when detection is
   *  structurally impossible here (not Linux, no /proc, a container that cannot see the host's
   *  processes, or one whose uid may not read their cwd). An empty list then means "we cannot
   *  know" rather than "nobody is working", and the UI must say which — the same
   *  N/A-versus-a-confident-0 rule `HARNESS_CAPABILITIES` applies to metrics. */
  liveUnavailable?: LiveUnavailableReason
  /** The server answered before its first full build finished (`/api/data?partial=1`): `quick` is
   *  the cheap subset (stats cache + stored sessions, no project scan, no git), `snapshot` the
   *  previous run's full data read back from disk. Render it, and keep asking until an answer
   *  arrives without this flag. Absent on every full answer. */
  partial?: boolean
  partialReason?: 'quick' | 'snapshot' | 'slim'
  /** A FULL `/api/data` read that waited the bound (5 s) for the build holding every change it could have seen and
   *  answered the previous build instead (`staleBuiltAt` = when that one finished). The build keeps running; the next
   *  read gets it. Absent on every answer that is current. */
  stale?: boolean
  staleBuiltAt?: string
  /** Project paths whose git facts were slower than the build's soft deadline; their numbers follow
   *  in a later build. Absent when every project answered in time. */
  deferredRepos?: string[]
}

/** Why live-session detection cannot work in this configuration. */
export type LiveUnavailableReason =
  /** Neither Linux (/proc) nor macOS (ps + lsof) — no process source is implemented for this
   *  platform at all (e.g. Windows; use WSL). */
  | 'unsupported-platform'
  /** Linux: /proc is absent or unreadable. */
  | 'no-proc'
  /** macOS: `ps` or `lsof` could not be run (missing from PATH, or exited non-zero). Extremely
   *  rare — both ship with the OS — but a reader that could not run its own tool must say so
   *  rather than report a confident empty list. */
  | 'no-ps'
  /** A container that cannot see the host's processes (no `pid: host`). */
  | 'container-isolated'
  /** The host's processes are visible but their cwd may not be read (uid mismatch). */
  | 'permission-denied'
  /** This exposure profile has revoked local host power (`CAPS.localProcesses`). */
  | 'capability-off'

/**
 * Drops any `dailyActivity`/`dailyModelTokens` entry whose `date` is missing or not a string.
 * `stats-cache.json` is written by Claude Code itself (or restored from an archive snapshot) —
 * an interrupted write or a stale schema can leave one entry without a usable date, and every
 * consumer downstream (`.sort((a,b) => a.date.localeCompare(b.date))`, `Map` keyed by `d.date`,
 * `parseISO(d.date)`) assumes a valid string. One bad entry must not be able to throw and take
 * the whole `/api/data` response — or the whole dashboard render — down with it. Mutates and
 * returns the same object; never throws.
 */
export function sanitizeStatsCache(sc: StatsCache): StatsCache {
  sc.dailyActivity = (sc.dailyActivity ?? []).filter(d => typeof d?.date === 'string' && d.date.length > 0)
  sc.dailyModelTokens = (sc.dailyModelTokens ?? []).filter(d => typeof d?.date === 'string' && d.date.length > 0)
  return sc
}

/** An empty statsCache with all zero/neutral fields. Pure. */
export function emptyStatsCache(): StatsCache {
  return {
    version: 1,
    lastComputedDate: '',
    dailyActivity: [],
    dailyModelTokens: [],
    modelUsage: {},
    totalSessions: 0,
    totalMessages: 0,
    longestSession: { sessionId: '', duration: 0, messageCount: 0, timestamp: '' },
    firstSessionDate: '',
    hourCounts: {},
    totalSpeculationTimeSavedMs: 0,
  }
}

/**
 * Merge (sum) several statsCaches into one. Pure.
 * - dailyActivity / dailyModelTokens / modelUsage / hourCounts: summed by key
 * - totals: summed; longestSession: max by duration
 * - firstSessionDate: earliest non-empty; lastComputedDate: latest
 */
export function mergeStatsCaches(caches: StatsCache[]): StatsCache {
  const out = emptyStatsCache()
  const daily = new Map<string, DailyActivity>()
  const dmt = new Map<string, Record<string, number>>()

  for (const c of caches) {
    if (!c) continue
    for (const d of c.dailyActivity ?? []) {
      const cur = daily.get(d.date) ?? { date: d.date, messageCount: 0, sessionCount: 0, toolCallCount: 0 }
      cur.messageCount += d.messageCount ?? 0
      cur.sessionCount += d.sessionCount ?? 0
      cur.toolCallCount += d.toolCallCount ?? 0
      daily.set(d.date, cur)
    }
    for (const d of c.dailyModelTokens ?? []) {
      const cur = dmt.get(d.date) ?? {}
      for (const [m, t] of Object.entries(d.tokensByModel ?? {})) cur[m] = (cur[m] ?? 0) + t
      dmt.set(d.date, cur)
    }
    for (const [m, u] of Object.entries(c.modelUsage ?? {})) {
      const cur = out.modelUsage[m] ?? { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: 0 }
      cur.inputTokens += u.inputTokens ?? 0
      cur.outputTokens += u.outputTokens ?? 0
      cur.cacheReadInputTokens += u.cacheReadInputTokens ?? 0
      cur.cacheCreationInputTokens += u.cacheCreationInputTokens ?? 0
      cur.webSearchRequests += u.webSearchRequests ?? 0
      cur.costUSD += u.costUSD ?? 0
      out.modelUsage[m] = cur
    }
    for (const [h, n] of Object.entries(c.hourCounts ?? {})) out.hourCounts[h] = (out.hourCounts[h] ?? 0) + n
    out.totalSessions += c.totalSessions ?? 0
    out.totalMessages += c.totalMessages ?? 0
    out.totalSpeculationTimeSavedMs += c.totalSpeculationTimeSavedMs ?? 0
    if ((c.longestSession?.duration ?? 0) > out.longestSession.duration) out.longestSession = c.longestSession
    if (c.firstSessionDate && (!out.firstSessionDate || c.firstSessionDate < out.firstSessionDate)) out.firstSessionDate = c.firstSessionDate
    if (c.lastComputedDate && c.lastComputedDate > out.lastComputedDate) out.lastComputedDate = c.lastComputedDate
    out.version = Math.max(out.version, c.version ?? 1)
  }

  out.dailyActivity = Array.from(daily.values()).sort((a, b) => a.date.localeCompare(b.date))
  out.dailyModelTokens = Array.from(dmt.entries()).map(([date, tokensByModel]) => ({ date, tokensByModel })).sort((a, b) => a.date.localeCompare(b.date))
  return out
}

/**
 * `today` is the CURRENT day, in progress, and it is its own preset rather than a custom range of
 * one day. Asked for: "ao lado do botão all deve ter um botão today pq o today do calendário pode
 * funcionar tipo, today até dia X. já o today do lado do all significa que só quero ver hoje."
 * They answer two different questions, so they are two different controls.
 */
export type DateRange = 'today' | '7d' | '30d' | '90d' | 'all'

export interface Filters {
  dateRange: DateRange
  customStart: string
  customEnd: string
  projects: string[]   // empty = all projects
  repos?: string[]     // empty/undefined = all repos; [''] targets the "no linked repo" bucket
  tags?: string[]      // empty/undefined = all; a tag narrows to its resolved sessions (tag ids)
  models: string[]     // empty = all models
  harness?: SurfaceHarnessId
  harnesses?: SurfaceHarnessId[]  // multi-select harness filter; empty/undefined = all harnesses
}

export type Lang = 'pt' | 'en'
export type Theme = 'dark' | 'light'

/**
 * Base rates, one number per model — `cacheWrite` is the 5-minute-TTL cache-write price (1.25x
 * base input, verified against the table this table's own header already cites). The 1-hour-TTL
 * rate is derived from these below rather than hand-typed per row; see `MODEL_PRICING`.
 */
const BASE_MODEL_PRICING: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  // Current models — verified against platform.claude.com/docs/en/about-claude/pricing 2026-07-27.
  'claude-fable-5':             { input: 10,   output: 50,   cacheRead: 1.00, cacheWrite: 12.50 },
  // Exact current ids: cache discounts differ from the older prefix rows (checked 2026-10-20).
  'claude-fable-5-1':           { input: 10,   output: 50,   cacheRead: 0.25, cacheWrite: 12.50 },
  'claude-mythos-5':            { input: 10,   output: 50,   cacheRead: 1.00, cacheWrite: 12.50 },
  'claude-opus-5':              { input: 5,    output: 25,   cacheRead: 0.50, cacheWrite: 6.25  },
  // Opus 5.5 is cheaper than Opus 5: verified against platform.claude.com/docs/en/about-claude/pricing,
  // read 2026-09-25 (cacheWrite is the 5-minute TTL). Without this row the prefix fallback matches
  // `claude-opus-5` and bills it at double.
  'claude-opus-5-5':            { input: 4,    output: 20,   cacheRead: 0.20, cacheWrite: 5     },
  'claude-opus-4-8':            { input: 5,    output: 25,   cacheRead: 0.50, cacheWrite: 6.25  },
  'claude-opus-4-7':            { input: 5,    output: 25,   cacheRead: 0.50, cacheWrite: 6.25  },
  // Sonnet 5: the introductory $2/$10 became the standard price. The increase to $3/$15 announced for
  // 2026-09-01 was cancelled (platform.claude.com/docs/en/about-claude/pricing, read 2026-09-25).
  'claude-sonnet-5':            { input: 2,    output: 10,   cacheRead: 0.20, cacheWrite: 2.50  },
  'claude-sonnet-5-5':          { input: 2,    output: 10,   cacheRead: 0.10, cacheWrite: 2.50  },
  'claude-opus-4-6':            { input: 5,    output: 25,   cacheRead: 0.50, cacheWrite: 6.25  },
  'claude-sonnet-4-6':          { input: 3,    output: 15,   cacheRead: 0.30, cacheWrite: 3.75  },
  // Standard short-context (up to 100k prompt) estimate; higher prompt tier is not modeled here.
  // platform.claude.com/docs/en/about-claude/pricing, verified 2026-10-20.
  'claude-haiku-5-5':          { input: 0.10, output: 0.50, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-haiku-4-5-20251001':  { input: 1,    output: 5,    cacheRead: 0.10, cacheWrite: 1.25  },
  // Legacy models
  'claude-opus-4-5-20251101':   { input: 5,    output: 25,   cacheRead: 0.50, cacheWrite: 6.25  },
  'claude-opus-4-1-20250805':   { input: 15,   output: 75,   cacheRead: 1.50, cacheWrite: 18.75 },
  'claude-opus-4-20250514':     { input: 15,   output: 75,   cacheRead: 1.50, cacheWrite: 18.75 },
  'claude-sonnet-4-5-20250929': { input: 3,    output: 15,   cacheRead: 0.30, cacheWrite: 3.75  },
  'claude-sonnet-4-20250514':   { input: 3,    output: 15,   cacheRead: 0.30, cacheWrite: 3.75  },
  'claude-haiku-3-5-20241022':  { input: 0.80, output: 4,    cacheRead: 0.08, cacheWrite: 1.00  },
  'claude-3-haiku-20240307':    { input: 0.25, output: 1.25, cacheRead: 0.03, cacheWrite: 0.30  },
  // Google (Gemini CLI, Antigravity CLI) — verified from ai.google.dev/gemini-api/docs/pricing
  // Gemini 3.8 introductory Standard rates through 2026-12-31, checked 2026-10-20.
  'gemini-3.8-flash':       { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0.75 },
  // (3.6/lite rows re-checked 2026-07-27; the rest 2026-06-22).
  // Gemini has no separate cache-write charge; cacheWrite is set to the input rate
  // and is unused in practice.
  // Key order is irrelevant: getModelPrice matches exactly first, then takes the LONGEST key that
  // is a prefix of the id (so `gemini-3.5-flash-lite-x` beats `gemini-3.5-flash` no matter where
  // the rows sit). Antigravity reports suffixed ids like `gemini-3.6-flash-tiered`, which the
  // prefix match resolves correctly.
  'gemini-3.6-flash':       { input: 1.5, output: 7.5, cacheRead: 0.15, cacheWrite: 1.5  },
  'gemini-3.5-flash-lite':  { input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0.3  },
  'gemini-3.5-flash':       { input: 1.5, output: 9,   cacheRead: 0.15, cacheWrite: 1.5  },
  'gemini-3.1-flash-lite':  { input: 0.25, output: 1.5, cacheRead: 0.025, cacheWrite: 0.25 },
  'gemini-3.1-pro':         { input: 2,   output: 12,  cacheRead: 0.20, cacheWrite: 2    },
  'gemini-3-flash-preview': { input: 0.5, output: 3,   cacheRead: 0.05, cacheWrite: 0.5  },
  'gemini-3-flash':         { input: 0.5, output: 3,   cacheRead: 0.05, cacheWrite: 0.5  },
  'gemini-2.5-flash':       { input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0.3  },
  // OpenAI (Codex CLI, Copilot CLI) — verified against developers.openai.com/api/docs/pricing.
  // 5.6 rows added and 5.5/5.4 rows re-checked 2026-07-27; the rest dated 2026-06-20.
  // `gpt-5` and `gpt-5-mini` are no longer on the page — they are kept as legacy rows for old
  // sessions. They are also why the 5.6 rows matter: without them `gpt-5.6-terra` prefix-matched
  // `gpt-5` and was priced at 1.25/10 instead of 2.5/15, halving every Codex session's cost.
  // OpenAI has no separate cache-write charge; cacheWrite is set to the input rate
  // and is unused in practice (the Codex parser always sets cache_creation tokens to 0).
  'gpt-5.6-sol':    { input: 5,    output: 30, cacheRead: 0.50,  cacheWrite: 5    },
  // Standard short-context rates, developers.openai.com/api/docs/pricing, checked 2026-10-20.
  'gpt-6.1-sol':    { input: 2,    output: 10, cacheRead: 0.10, cacheWrite: 2.5 },
  'gpt-6-astra':    { input: 10,   output: 50, cacheRead: 1,    cacheWrite: 12.5 },
  'gpt-6-luna':     { input: 0.1,  output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'gpt-5.6-terra':  { input: 2.5,  output: 15, cacheRead: 0.25,  cacheWrite: 2.5  },
  'gpt-5.6-luna':   { input: 1,    output: 6,  cacheRead: 0.10,  cacheWrite: 1    },
  'gpt-5.5':        { input: 5,    output: 30, cacheRead: 0.50,  cacheWrite: 5    },
  'gpt-5.4-mini':   { input: 0.75, output: 4.5, cacheRead: 0.075, cacheWrite: 0.75 },
  'gpt-5.4':        { input: 2.5,  output: 15, cacheRead: 0.25,  cacheWrite: 2.5  },
  'gpt-5-mini':     { input: 0.25, output: 2,  cacheRead: 0.025, cacheWrite: 0.25 },
  'gpt-5':          { input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 1.25 },
}

/** Public GitHub Copilot overage price used to estimate premium-request credits in task costs. */
export const COPILOT_PREMIUM_REQUEST_USD = 0.04

/**
 * `MODEL_PRICING`, with each row's 1-hour-TTL cache-write rate (`cacheWrite1h`) added.
 *
 * Anthropic's prompt-caching pricing: cache writes cost **1.25x base input for a 5-minute TTL,
 * 2x base input for a 1-hour TTL** (platform.claude.com/docs/en/about-claude/pricing → Prompt
 * caching; cross-checked against the `claude-api` skill's bundled `shared/prompt-caching.md` §
 * Economics, verified 2026-09-17). `BASE_MODEL_PRICING.cacheWrite` above already encodes the
 * 1.25x rate, so `cacheWrite1h` is `input * 2` here — derived in ONE place rather than hand-typed
 * per row, which is what let a stale product-wide assumption (every cache write billed at 1.25x)
 * go unnoticed: `ephemeral_1h_input_tokens` was 78,3 % of measured cache-write volume on this
 * machine and none of it was priced at its real rate. See `packages/server/server/jsonl.ts` for
 * where the two portions are read off the transcript, and `calcCost` for how each is priced.
 *
 * Gemini and OpenAI rows have no 1-hour cache tier and never populate the breakdown fields that
 * would select this rate (see the "unused in practice" notes above), so `cacheWrite1h` on those
 * rows is inert — deriving it uniformly is simpler than special-casing providers that never read
 * it, and it costs nothing to be wrong-but-unused there.
 */
export const MODEL_PRICING: Record<string, {
  input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number
}> = Object.fromEntries(
  Object.entries(BASE_MODEL_PRICING).map(([id, p]) => [id, { ...p, cacheWrite1h: p.input * 2 }]),
)

/**
 * Price for a model id. Resolution order — deliberate, and independent of key order:
 *  1. exact match;
 *  2. the LONGEST pricing key the id starts with — a provider suffix on a known model
 *     (`gemini-3.6-flash-tiered`, `claude-opus-4-6-thinking`) resolves to that model, and the most
 *     specific key always wins (`gemini-3.5-flash-lite-preview` → Lite, not plain Flash);
 *  3. the reverse case — a TRUNCATED id that is a prefix of a key (`claude-haiku-4-5` →
 *     `claude-haiku-4-5-20251001`). The match must land on a `-` boundary, and among the
 *     candidates the SHORTEST key wins, so a truncated family id can never be resolved to a
 *     cheaper `-lite`/variant price than the plain model it names (`gemini-3.5` →
 *     `gemini-3.5-flash`, never `gemini-3.5-flash-lite`);
 *  4. otherwise the Sonnet-class fallback.
 */
/** The machine-local `YYYY-MM-DD` activity day, from a `start_time` of unknown shape.
 *
 *  `SessionMeta.start_time` is a STRING by contract, but an adapter can get that wrong: Kimi wrote
 *  an epoch NUMBER, it reached the consolidate store as written, and the first consumer to call
 *  `.slice(0, 10)` on it threw — turning one malformed session into a 500 for the entire /api/data
 *  response, and a dashboard that would not load at all.
 *
 *  Fixing the adapter is the real fix (see `isoFromKimiTime`). This is the second line: a single bad
 *  row must never be able to blank the product for every other row. Returns '' when there is no day
 *  to be had, which every caller already treats as "skip this session". */
export function sessionDay(startTime: unknown): string {
  if (typeof startTime !== 'string' && !(typeof startTime === 'number'
    && Number.isFinite(startTime) && startTime > 0)) return ''
  const date = typeof startTime === 'string' ? parseISO(startTime) : new Date(startTime)
  return Number.isNaN(date.getTime()) ? '' : format(date, 'yyyy-MM-dd')
}

/** Coerce a session's timestamps to the STRING shape `SessionMeta` declares, in place.
 *
 *  `start_time` is a string by contract, but an adapter can get it wrong — Kimi wrote an epoch
 *  NUMBER — and once that reaches the consolidate store it is on disk, so fixing the adapter does
 *  not repair what was already written. Every later consumer then calls a string method on it
 *  (`.slice`, `.localeCompare`) and throws, which is how one malformed session produced a 500 for
 *  the entire /api/data response.
 *
 *  Normalising at the boundary — where sessions ENTER the pipeline — is what keeps that from being
 *  a hunt through every call site. Anything unusable becomes '', which the pipeline already treats
 *  as "no start time". */
export function normalizeSessionTimes<T extends { start_time?: unknown; end_time?: unknown }>(s: T): T {
  const iso = (v: unknown): string | undefined => {
    if (typeof v === 'string') return v
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
      const d = new Date(v)
      return Number.isNaN(d.getTime()) ? '' : d.toISOString()
    }
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString()
    return v === undefined ? undefined : ''
  }
  const start = iso(s.start_time)
  if (start !== undefined) (s as { start_time?: unknown }).start_time = start
  const end = iso(s.end_time)
  if (end !== undefined) (s as { end_time?: unknown }).end_time = end
  return s
}

export interface ModelPrice { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number }

/**
 * The price of a model the table does NOT know: this one frozen object, all zeros, recognised by identity.
 * It is a marker, not a price — {@link isUnpricedModel} / {@link modelCostUSD} are how a caller asks, and a
 * sum that ignores the question adds nothing instead of inventing a figure.
 */
export const UNPRICED_PRICE: Readonly<ModelPrice> = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 })

/**
 * The `MODEL_PRICING` row a model id is priced by — exact, then the longest prefix, then a truncated
 * id (the resolution `getModelPrice` documents) — or `null` when the table does not know it. Local
 * models are not table rows and read `null` here too (`isLocalModelId` says why they cost nothing).
 */
export function pricingKey(modelId: string): string | null {
  if (isUnpricedRouteId(modelId)) return null
  if (MODEL_PRICING[modelId]) return modelId
  const id = String(modelId ?? '')
  let forwardKey = ''
  let reverseKey = ''
  for (const key of Object.keys(MODEL_PRICING)) {
    if (id.startsWith(key) && !/^(?:\d|-\d{1,2}(?!\d))/.test(id.slice(key.length))) {
      // Most specific (longest) prefix wins. The prefix must end on a version boundary: `…-5-1` never
      // prices `…-5-10`, and `…-5` never prices `…-5-10` (another, unknown version); a date suffix
      // (`-20250929`) or a variant (`[1m]`, `-thinking`) still matches.
      if (key.length > forwardKey.length) forwardKey = key
    } else if (id && key.startsWith(id) && key[id.length] === '-') {
      // Truncated id: least specific (shortest) candidate wins — never a `-lite`/variant price.
      if (!reverseKey || key.length < reverseKey.length) reverseKey = key
    }
  }
  return forwardKey || reverseKey || null
}

/**
 * The price of a model. **Never a guess** (PRICE.UNKNOWN, owner rule): a model outside the table is UNPRICED
 * on every harness — {@link UNPRICED_PRICE} — its tokens are counted, its cost is `null` through
 * {@link modelCostUSD}, and a surface shows it as {@link UNPRICED_MODEL_LABEL}. (It used to fall back to a
 * Sonnet-class price, which invented spending for every new or third-party model.)
 */
export function getModelPrice(modelId: string): ModelPrice {
  // OpenCode names free-tier variants with -free; Big Pickle is also explicitly free. Keep the provider prefix:
  // a paid model with the same base name must never match. Source (2026-10-31):
  // https://github.com/anomalyco/opencode/blob/v1.17.9/packages/web/src/content/docs/zen.mdx
  if (modelId === 'opencode/big-pickle' || /^opencode\/[^/]+-free$/.test(modelId)) return LOCAL_MODEL_PRICE
  // Before every table lookup: the partial and canonical matches below would price its tag-less name.
  if (isUnpricedRouteId(modelId)) return UNPRICED_PRICE
  if (MODEL_PRICING[modelId]) return MODEL_PRICING[modelId]
  // A model served off the user's own machine costs nothing — a known fact, not a guess. Checked BEFORE
  // the table so no partial-prefix match can price it. See local-models.ts.
  if (isLocalModelId(modelId)) return LOCAL_MODEL_PRICE
  const hit = pricingKey(modelId)
  if (hit) return MODEL_PRICING[hit]!
  // A gateway/router route (company gateway, OpenRouter, LiteLLM, Bedrock…) names a model the table
  // knows under another spelling: `upx/fable-5.1`, `openrouter/anthropic/claude-opus-4.8`,
  // `us.anthropic.claude-sonnet-5:0`. Price it at the provider's public API rate for that model.
  const canonical = canonicalModelId(modelId)
  if (canonical && canonical !== modelId) {
    const viaGateway = MODEL_PRICING[canonical] ? canonical : pricingKey(canonical)
    if (viaGateway) return MODEL_PRICING[viaGateway]!
  }
  return UNPRICED_PRICE
}

/**
 * The table spelling of a model id seen through a gateway: drop the route prefix (everything up to
 * the last `/`, or a Bedrock-style `region.vendor.` prefix), drop `:variant`/`@date` suffixes,
 * lower-case, write version dots as dashes (`5.1` → `5-1`) and add `claude-` to a bare Claude
 * family name. Returns null when nothing is left.
 */
export function canonicalModelId(modelId: string): string | null {
  let id = String(modelId ?? '').trim().toLowerCase()
  if (!id) return null
  id = id.slice(id.lastIndexOf('/') + 1)
  // Bedrock-style `us.anthropic.claude-…`: the family starts right after a `.` segment separator. A
  // `claude-` glued to another word (`evilclaude-…`, `notclaude-…`) is a different model, never priced.
  const bedrock = /(?:^|\.)(claude-.*)$/.exec(id)
  if (bedrock) id = bedrock[1]!
  else if (id.includes('claude-')) return null
  id = id.replace(/[:@].*$/, '')
  id = id.replace(/(\d)\.(?=\d)/g, '$1-')
  if (/^(fable|opus|sonnet|haiku|mythos)-/.test(id)) id = `claude-${id}`
  return id || null
}

/**
 * Does the pricing table actually know this model (exactly, by prefix or as a truncated id), or is
 * it a local model that costs nothing? `false` means the model is UNPRICED.
 */
export function hasModelPrice(modelId: string): boolean {
  return getModelPrice(modelId) !== UNPRICED_PRICE
}

/** The complement, for readability at call sites. */
export const isUnpricedModel = (modelId: string): boolean => getModelPrice(modelId) === UNPRICED_PRICE

/** What a surface calls a model it has no price for (per-model rows). */
export const UNPRICED_MODEL_LABEL = { pt: 'desconhecido', en: 'unknown' } as const
/** Appended to a TOTAL that includes tokens of unpriced models: the figure is a floor, and says so. */
export const UNPRICED_TOTAL_MARKER = { pt: '+ uso sem preço', en: '+ unpriced usage' } as const

/** Empty per-model usage accumulator. */
export function emptyModelUsage(): ModelUsage {
  return {
    inputTokens: 0, outputTokens: 0,
    cacheReadInputTokens: 0, cacheCreationInputTokens: 0,
    webSearchRequests: 0, costUSD: 0,
  }
}

/**
 * Per-model token usage of ONE session, as `[modelId, usage]` pairs.
 *
 * Multi-model sessions (an Antigravity parent with its folded subagent children) carry the
 * authoritative breakdown in `model_usage`; everything else is a single entry keyed by `model`
 * (or `fallbackModel` when the session has none). Returns `[]` when the session cannot be priced
 * at all — the caller then falls back to a blended rate.
 */
export function sessionModelUsage(
  s: Pick<SessionMeta, 'model' | 'model_usage' | 'input_tokens' | 'output_tokens'
    | 'cache_read_input_tokens' | 'cache_creation_input_tokens'
    | 'cache_creation_1h_input_tokens' | 'cache_creation_5m_input_tokens'> & Pick<Partial<SessionMeta>, 'tokens_unavailable'>,
  fallbackModel?: string,
): [string, ModelUsage][] {
  // A provider can leave a stale model_usage object alongside an explicit absence marker. The
  // marker is authoritative: absent usage must never become a measured model or $0 cost.
  if (s.tokens_unavailable) return []
  const breakdown = s.model_usage
  if (breakdown && typeof breakdown === 'object') {
    const entries = Object.entries(breakdown).filter(([m, u]) => m && u)
    if (entries.length > 0) return entries as [string, ModelUsage][]
  }
  // The source stated NO usage (a Kimi run that failed before its first response): the zeros below
  // would be stored as a measured $0 under that model. Absent is not zero — no row, no price.
  const model = s.model || fallbackModel || ''
  if (!model) return []
  return [[model, {
    inputTokens: s.input_tokens ?? 0,
    outputTokens: s.output_tokens ?? 0,
    cacheReadInputTokens: s.cache_read_input_tokens ?? 0,
    cacheCreationInputTokens: s.cache_creation_input_tokens ?? 0,
    // BOTH-OR-NEITHER, passed through exactly as `jsonl.ts` wrote them — see
    // `ModelUsage.cacheCreation1hInputTokens`. Absent on any session `jsonl.ts` could not
    // reconcile, and on every non-Claude harness.
    cacheCreation1hInputTokens: s.cache_creation_1h_input_tokens,
    cacheCreation5mInputTokens: s.cache_creation_5m_input_tokens,
    webSearchRequests: 0,
    costUSD: 0,
  }]]
}

/** Cost of ONE session, priced per model (see {@link sessionModelUsage}).
 *  Returns null when the session has no model at all — the caller decides the blended fallback. */
export function sessionCostUSD(
  s: Parameters<typeof sessionModelUsage>[0],
  fallbackModel?: string,
): number | null {
  const entries = sessionModelUsage(s, fallbackModel)
  if (entries.length === 0) return null
  // Only models the table knows are priced. A session whose every model is unknown has NO cost (null) —
  // not a guess and not a confident zero; a mixed one is the sum of what could be priced (the caller
  // reports `unpricedTokens` so the total can say it is a floor).
  // A model name alone is not billed usage: table pricing applies only to tokens actually reported.
  // Declared harness costs remain authoritative, including an explicit zero.
  const priced = entries.filter(([model, u]) =>
    (u.costSource !== undefined || usageTokens(u) > 0)
    && (u.costSource !== undefined || !isUnpricedModel(model)))
  if (priced.length === 0) return null
  return priced.reduce((sum, [model, u]) => sum + (modelCostUSD(u, model) ?? 0), 0)
}

const usageTokens = (u: ModelUsage): number =>
  u.inputTokens + u.outputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens

/** Preserve declared spend before a caller adds a source's token counters to an accumulator. */
export function accumulateUsageCost(target: ModelUsage, source: ModelUsage, model: string): void {
  if (target.costSource === undefined && source.costSource === undefined) return
  const empty = usageTokens(target) === 0 && target.costUSD === 0
  const same = empty || target.costSource === source.costSource
  const missing = (u: ModelUsage) => u.costSource !== undefined ? u.unpricedTokens ?? 0 : isUnpricedModel(model) ? usageTokens(u) : 0
  target.unpricedTokens = missing(target) + missing(source)
  target.costUSD = calcCost(target, model) + calcCost(source, model)
  target.costSource = same ? source.costSource : 'mixed'
}

export const HARNESS_COST_LABEL = { en: 'declared by the harness', pt: 'declarado pelo harness' } as const
export const USAGE_NOT_REPORTED = { en: 'usage not reported', pt: 'uso não informado' } as const

/**
 * Tokens that belong to models with no price — what a total must admit it did not price. Takes a session
 * (priced per model like {@link sessionCostUSD}) or the `[modelId, usage]` pairs a caller already has.
 */
export function unpricedTokens(
  from: Parameters<typeof sessionModelUsage>[0] | ReadonlyArray<readonly [string, ModelUsage]>,
  fallbackModel?: string,
): number {
  if (Array.isArray(from)) {
    return (from as ReadonlyArray<readonly [string, ModelUsage]>).reduce((sum, [model, u]) => sum + (u.costSource !== undefined ? u.unpricedTokens ?? 0 : isUnpricedModel(model) ? usageTokens(u) : 0), 0)
  }
  const sess = from as Parameters<typeof sessionModelUsage>[0]
  const entries = sessionModelUsage(sess, fallbackModel)
  // A session that names no model has no price either: ALL its tokens are unpriced.
  if (entries.length === 0) {
    return (sess.input_tokens ?? 0) + (sess.output_tokens ?? 0) + (sess.cache_read_input_tokens ?? 0) + (sess.cache_creation_input_tokens ?? 0)
  }
  return entries.reduce((sum, [model, u]) => sum + (u.costSource !== undefined ? u.unpricedTokens ?? 0 : isUnpricedModel(model) ? usageTokens(u) : 0), 0)
}

/**
 * `usage.cacheCreationInputTokens` is billed at TWO different rates depending on the TTL the write
 * requested — see `ModelUsage.cacheCreation1hInputTokens`. When the record states the split
 * (BOTH-OR-NEITHER — checked with `&&`, not `||`), each portion is priced at its own rate; when it
 * does not, the whole counter is priced at the 5-minute rate, exactly as before this field existed —
 * the conservative reading, and the only one that is not a guess (see `MODEL_PRICING`'s
 * `cacheWrite1h` for the source of the 2x rate). A HALF-present breakdown (one field set, the other
 * `undefined`) is NOT "some breakdown" — treating it as one would price only the stated half and
 * silently drop whatever `cacheCreationInputTokens` carries beyond it, at no rate at all.
 */
/**
 * The cost of one model's usage, or `null` when the model is UNPRICED (PRICE.UNKNOWN). Use this wherever a
 * per-model figure is DISPLAYED or a null must survive (rollups); {@link calcCost} is for sums.
 */
export function modelCostUSD(usage: ModelUsage, modelId: string): number | null {
  if (usage.costSource !== undefined) return usage.costUSD
  if (isUnpricedModel(modelId)) return null
  return calcCost(usage, modelId)
}

/**
 * Whether a per-model row has a cost to SHOW. A declared cost wins over the table, so a model the table does
 * not know shows its declared figure; a declared 0 counts only when nothing of that row was left unpriced.
 */
export function hasModelCost(usage: ModelUsage, modelId: string): boolean {
  if (usage.costSource !== undefined) return usage.costUSD > 0 || !usage.unpricedTokens
  return !isUnpricedModel(modelId)
}

/** The four rates of a row, applied to a usage record (TTL split both-or-neither). The ONE place the arithmetic lives. */
export function rateCost(usage: ModelUsage, price: ModelPrice): number {
  const hasTtlBreakdown = usage.cacheCreation1hInputTokens !== undefined
    && usage.cacheCreation5mInputTokens !== undefined
  const cacheWriteCost = hasTtlBreakdown
    ? ((usage.cacheCreation1hInputTokens ?? 0) / 1_000_000) * price.cacheWrite1h
      + ((usage.cacheCreation5mInputTokens ?? 0) / 1_000_000) * price.cacheWrite
    : (usage.cacheCreationInputTokens / 1_000_000) * price.cacheWrite
  return (
    (usage.inputTokens / 1_000_000) * price.input +
    (usage.outputTokens / 1_000_000) * price.output +
    (usage.cacheReadInputTokens / 1_000_000) * price.cacheRead +
    cacheWriteCost
  )
}

/** Sum-friendly: an UNPRICED model contributes 0 (tokens are reported separately — see {@link unpricedTokens}). */
export function calcCost(usage: ModelUsage, modelId: string): number {
  if (usage.costSource !== undefined) return usage.costUSD
  return rateCost(usage, getModelPrice(modelId))
}

export function formatModel(modelId: string): string {
  const map: Record<string, string> = {
    'claude-opus-4-7': 'Opus 4.7',
    'claude-opus-4-6': 'Opus 4.6',
    'claude-opus-4-5-20251101': 'Opus 4.5',
    'claude-sonnet-4-6': 'Sonnet 4.6',
    'claude-sonnet-4-5-20250929': 'Sonnet 4.5',
    'claude-haiku-4-5-20251001': 'Haiku 4.5',
    'gpt-5.5': 'GPT-5.5',
    'gpt-5.4': 'GPT-5.4',
    'gpt-5.4-mini': 'GPT-5.4 mini',
    'gpt-5': 'GPT-5',
    'gpt-5-mini': 'GPT-5 mini',
    'gemini-3.6-flash': 'Gemini 3.6 Flash',
    'gemini-3.5-flash-lite': 'Gemini 3.5 Flash-Lite',
    'gemini-3.5-flash': 'Gemini 3.5 Flash',
    'gemini-3.1-flash-lite': 'Gemini 3.1 Flash-Lite',
    'gemini-3.1-pro': 'Gemini 3.1 Pro',
    'gemini-3-flash-preview': 'Gemini 3 Flash',
    'gemini-3-flash': 'Gemini 3 Flash',
    'gemini-2.5-flash': 'Gemini 2.5 Flash',
  }
  return map[modelId] ?? modelId
}

/**
 * Display form of a project path: the FULL path, always.
 *
 * It used to collapse the home directory to `~`, which reads fine on a single machine and is
 * actively misleading anywhere else: the same `~/app` can be different folders on different machines
 * and `~` is resolved against the viewer's home, not the machine the session came from.
 * The username is part of what identifies a path, so it is never hidden.
 */
export function formatProjectName(projectPath: string): string {
  if (!projectPath) return 'Unknown'
  return projectPath.replace(/\\/g, '/')
}

/**
 * Just the project's folder name — for places where the full path does not fit and would be
 * ellipsized into uselessness ("/home/mithrandir/agenti…"). The path itself belongs in the
 * tooltip, never dropped: two machines can each have a `web` folder.
 */
export function projectFolder(projectPath: string): string {
  const norm = formatProjectName(projectPath).replace(/\/+$/, '')
  if (norm === 'Unknown') return norm
  return norm.slice(norm.lastIndexOf('/') + 1) || norm
}

export function getModelColor(modelId: string): string {
  if (modelId.includes('opus')) return '#D97706'
  if (modelId.includes('sonnet')) return '#6366f1'
  if (modelId.includes('haiku')) return '#10b981'
  if (modelId.startsWith('gpt-')) return '#10a37f' // OpenAI green
  if (modelId.startsWith('gemini')) return '#4285f4' // Google blue
  return '#8b5cf6'
}

/**
 * Normalize a git remote URL into a stable, protocol-less grouping key of the form
 * `host/org/repo` (e.g. `github.com/org/repo`). Pure — the single source of truth for
 * how the "group by repository" dimension is keyed across the whole app.
 *
 * Collapses the many shapes a single repo's remote can take into one canonical value:
 *   - `https://github.com/org/repo.git`            → `github.com/org/repo`
 *   - `git@github.com:org/repo.git`                → `github.com/org/repo`   (scp-style)
 *   - `ssh://git@github.com:22/org/repo`           → `github.com/org/repo`
 *   - `https://x-access-token:ghs_…@github.com/o/r`→ `github.com/o/r`        (CI creds stripped)
 *
 * Rules: strip the scheme, embedded credentials, and any `:port`; lowercase the host (hosts
 * are case-insensitive) while preserving the path case; drop a trailing `.git` and slashes.
 * Returns `''` for anything without a host + path (local paths, `file://`, junk) so callers
 * can treat "no usable remote" uniformly.
 */
export function normalizeGitRemote(raw: string | undefined | null): string {
  if (!raw) return ''
  let s = String(raw).trim()
  if (!s) return ''

  // scp-style `user@host:org/repo` (no scheme) — the colon separates host from path.
  const scp = s.match(/^[^/@]+@([^/:]+):(.+)$/)
  if (scp && !s.includes('://')) {
    s = `${scp[1]}/${scp[2]}`
  } else {
    s = s.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '') // scheme://
    s = s.replace(/^[^/@]*@/, '')                       // user[:pass]@
  }

  // Drop a numeric :port immediately after the host.
  s = s.replace(/^([^/]+):(\d+)\//, '$1/')

  const slash = s.indexOf('/')
  if (slash <= 0) return '' // no host or no path → not a groupable remote
  const host = s.slice(0, slash).toLowerCase()
  const path = s.slice(slash + 1).replace(/\/+$/, '').replace(/\.git$/i, '')
  if (!host || !path) return ''
  return `${host}/${path}`
}

/** Short display label for a normalized remote: `org/repo` (drops the host). Pure. */
export function repoShortName(remote: string): string {
  if (!remote) return ''
  const parts = remote.split('/').filter(Boolean)
  return parts.length <= 1 ? remote : parts.slice(1).join('/')
}
