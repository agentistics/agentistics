/**
 * PLAN LIMITS — how much of a subscription's rolling windows (5 hours, one week) is used, per
 * harness account. PURE: the server reads the harness's own records and hands the parsed lines in;
 * every surface (the composer circle, the new-session cards, Nay's Limits tab, the threshold
 * notices) reads the SAME record through the helpers below, so they can never disagree.
 *
 * Sources, both official and both free (no extra request that would spend quota):
 * - claude: the stream-json `rate_limit_event` every structured turn emits
 *   (`rate_limit_info.unifiedWindows.{five_hour,seven_day}`, `utilization` 0..1, `resetsAt` epoch s).
 * - claude (TUI sessions, which emit no stream-json): the subscription usage endpoint Claude Code's
 *   own `/usage` reads (`GET /api/oauth/usage`, `{five_hour,seven_day}.{utilization 0..100,
 *   resets_at ISO}`), asked with the local login the user already has — a read, it spends no quota.
 * - codex: the `rate_limits` block on every rollout `token_count` event
 *   (`primary`/`secondary`, `used_percent` 0..100, `window_minutes` 300 / 10080, `resets_at` epoch s).
 *
 * A harness with no record has NO entry — never a zero: nothing observed is not nothing used.
 */
import type { HarnessId } from './types'
import type { BillingSettings } from './billing'
import { accountTimeline, localDayFromMs } from './billing'
import { findPlan } from './plan-catalog'

export type PlanWindowKind = '5h' | 'week'

const DAY_MS = 24 * 60 * 60_000

export const PLAN_WINDOW_MS: Record<PlanWindowKind, number> = {
  '5h': 5 * 60 * 60_000,
  week: 7 * 24 * 60 * 60_000,
}

/** A group of models that shares one quota window (Antigravity: "Gemini models", "Claude and GPT models"). */
export interface PlanLimitScope {
  /** Stable id: the sorted lowercase providers joined by '+': 'google', 'anthropic+openai'. */
  id: string
  /** The harness's own English name for the group, shown when a surface has no translation for `id`. */
  label: string
  /** Model ids in the group, as the harness reports them, then their display names (resolves a requested model). */
  models: string[]
  /** Lowercase vendors in the group: 'google' | 'anthropic' | 'openai' | … (QA vendor exclusion). */
  providers: string[]
}

export interface PlanLimitWindow {
  kind: PlanWindowKind
  /** 0..100 (may exceed 100 when a harness reports overage). */
  usedPct: number
  /** Epoch ms at which the window renews. */
  resetsAt: number
  /** The reset was projected after renewal, rather than reported by the harness. */
  projected?: true
  /** The model group this window belongs to; absent for harnesses with one pool (claude, codex). */
  scope?: PlanLimitScope
}

/**
 * The identity of a window inside a record: the kind, plus the scope when there is one. An unscoped
 * window keeps the bare kind, so every key built from it before scopes existed is unchanged.
 */
export const windowKey = (w: { kind: PlanWindowKind; scope?: { id: string } }): string =>
  w.scope ? `${w.kind}:${w.scope.id}` : w.kind

export type PlanLimitSource =
  | 'claude-stream' | 'claude-usage-api' | 'codex-rollout' | 'codex-app-server' | 'antigravity-quota-api' | 'opencode-cost-estimate'

export interface PlanLimits {
  harness: HarnessId
  /** The account id (`acc_…`); `'default'` only for legacy meters recorded before accounts existed. */
  account: string
  /** The plan as registered in Settings → Billing (filled by `withPlanLabel`). */
  plan?: string
  /** A plan name the harness itself reported (codex `plan_type`), the fallback for `plan`. */
  sourcePlan?: string
  /** Owner-only: the login label the registry holds for the account. Never forwarded to agents. */
  label?: string
  windows: PlanLimitWindow[]
  /** No provider measurement; never route from local cost estimates. Also carries an observed refusal. */
  unmeasuredReason?: string
  /** Epoch ms of the record the windows were read from. */
  updatedAt: number
  source: PlanLimitSource
}

/** An account as the registry reports it, for visibility decisions. */
export interface VisibilityAccount {
  id: string
  /** Only needed to resolve legacy `'default'` rows, which name no registered account. */
  harness?: HarnessId
  available: boolean
  retired?: boolean
}

/**
 * Availability is decided per ACCOUNT id, never per harness: hiding one account of a harness
 * leaves its other accounts routable. A row whose account the registry does not know is kept only
 * when it is the legacy `'default'` meter AND its harness has no hidden current account.
 */
export function agentVisible<T extends { harness: HarnessId; account: string }>(
  rows: readonly T[],
  accounts: readonly VisibilityAccount[],
): T[] {
  const byId = new Map(accounts.map(a => [a.id, a]))
  return rows.filter(r => {
    const known = byId.get(r.account)
    if (known) return known.available && !known.retired
    if (r.account !== 'default') return false
    return !accounts.some(a => a.harness === r.harness && !a.available && !a.retired)
  })
}

export const PLAN_BUDGET_HOLD_5H_PCT = 85
export const PLAN_BUDGET_HOLD_WEEK_PCT = 95
export const PLAN_BUDGET_TIGHT_WEEK_PCT = 80

export type PlanBudgetStatus = 'ok' | 'tight' | 'hold'
/** The week budget of ONE model group of a scoped record. */
export interface ScopeBudget {
  scope: PlanLimitScope
  weekPct: number
  weekResetsAt: number
  daysToWeekReset: number
  dailyBudgetPct: number
  status: PlanBudgetStatus
  paceStatus?: PlanPaceStatus
  freeSlots?: number
  suggestedParallel?: number
}

export interface PlanBudget {
  /** Id of the scope the top-level fields describe; absent for unscoped records. */
  scope?: string
  /** One entry per model group, for scoped records. */
  scopes?: ScopeBudget[]
  spawnable?: boolean
  unavailableReason?: string
  harness: HarnessId
  plan: string
  fiveHourPct: number
  weekPct: number
  weekResetsAt: number
  weekResetProjected?: true
  daysToWeekReset: number
  dailyBudgetPct: number
  status: PlanBudgetStatus
  /** When the record was read; with `stale`, an old reading says so instead of passing for a fresh one. */
  updatedAt: number
  stale: boolean
}

export type PlanPaceStatus = 'under' | 'on' | 'over'
export interface PlanPace {
  paceStatus: PlanPaceStatus
  burnPctPerHour: number
  sustainablePctPerHour: number
  suggestedParallel: number
  note: string
  /** Slots remaining after the currently live sessions' measured burn. */
  freeSlots: number
  /** Whether freeSlots is based on a positive measured per-session burn. */
  freeSlotsMeasured: boolean
  /** The live sessions used to calculate the shared pool. */
  liveSessions: LivePlanSession[]
  /** When an over-pace plan can be considered again. */
  pauseUntil?: number
}

export interface LivePlanSession {
  id: string
  model: string
  burnPctPerHour: number
  /** Internal routing hint; API responses omit it. */
  harness?: HarnessId
  /** The account the session runs on; burn is shared among sessions of the same account. */
  account?: string
}

export interface PlanSlotInput {
  sustainablePctPerHour: number
  liveSessions: readonly LivePlanSession[]
  /** Typical burn for one additional session, when no live session is available. */
  typicalBurnPctPerHour?: number
  /** Number of sessions represented by the plan burn reading, when no live session is present. */
  measuredLiveCount?: number
  /** Cadence fallback when no per-session burn has been measured yet. */
  fallbackParallel?: number
  pauseUntil?: number
}

/** Calculate the one shared pool used by all harnesses and all owners. */
export function planSlots(input: PlanSlotInput): { freeSlots: number; freeSlotsMeasured: boolean; liveSessions: LivePlanSession[]; pauseUntil?: number } {
  const sessions = input.liveSessions.filter(s => finite(s.burnPctPerHour) && s.burnPctPerHour >= 0)
  const totalBurn = sessions.reduce((sum, s) => sum + s.burnPctPerHour, 0)
  const perSession = sessions.length
    ? sessions.reduce((sum, s) => sum + s.burnPctPerHour, 0) / sessions.length
    : (input.typicalBurnPctPerHour ?? input.sustainablePctPerHour) / Math.max(1, input.measuredLiveCount ?? 1)
  const freeSlotsMeasured = perSession > 0
  const capacity = (input.sustainablePctPerHour - totalBurn) / perSession
  const freeSlots = freeSlotsMeasured
    ? Math.max(0, Math.floor(capacity + Number.EPSILON * Math.max(1, Math.abs(capacity))))
    : Math.max(0, (input.fallbackParallel ?? 1) - sessions.length)
  return {
    freeSlots,
    freeSlotsMeasured,
    liveSessions: sessions.map(({ harness: _harness, ...s }) => ({ ...s })),
    ...(input.pauseUntil !== undefined ? { pauseUntil: input.pauseUntil } : {}),
  }
}

export type RouteKind = 'lead' | 'hard-bug' | 'design' | 'spec-impl' | 'mechanical' | 'qa' | 'probe'
export interface RouteRecommendation {
  harness: HarnessId | null
  model?: string
  /** Id of the model group the recommendation draws from (scoped harnesses only). */
  scope?: string
  reason: string
  /** The account of `harness` that takes the work (week resets first, then most room), when the rows named accounts. */
  account?: string
  /** Display label of `account` (nickname or "<Harness> #n"), never an email. */
  accountLabel?: string
  alternatives: HarnessId[]
  /** Every other routable `{harness, account}`, same-harness accounts included. */
  accountAlternatives: { harness: HarnessId; account: string }[]
  cadence: { parallel: number; note: string }
  /**
   * FLUXO.AVISOS 6: harnesses the router could NOT judge — no reading at all, or only a stale one (a meter nobody has read for
   * 10 min). They are never recommended and never listed as alternatives; they are named here so "not offered" cannot be mistaken
   * for "full". Absent when every harness the router knows has a fresh reading.
   */
  unknown?: { harness: HarnessId; why: 'stale' | 'no-reading' }[]
  /** `fresh` whenever a harness is recommended (only fresh readings are eligible); `none` when nothing fresh could be routed. */
  confidence: 'fresh' | 'none'
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null

/** Epoch seconds → ms; a value already in ms (> year 2200 in seconds) is kept. */
const toMs = (v: number): number => (v > 7_258_118_400 ? v : v * 1000)

/**
 * One stream-json line (already `JSON.parse`d) → a claude record, or `null` when it is not a
 * `rate_limit_event` or carries no usable window. `atMs` is when the line was written.
 */
export function parseClaudeRateLimitEvent(line: unknown, atMs: number): PlanLimits | null {
  const o = obj(line)
  if (!o || o.type !== 'rate_limit_event') return null
  const info = obj(o.rate_limit_info)
  const unified = obj(info?.unifiedWindows)
  if (!unified) return null
  const windows: PlanLimitWindow[] = []
  const pairs: [string, PlanWindowKind][] = [['five_hour', '5h'], ['seven_day', 'week']]
  for (const [key, kind] of pairs) {
    const w = obj(unified[key])
    if (!w || !finite(w.utilization) || !finite(w.resetsAt)) continue
    windows.push({ kind, usedPct: round1(w.utilization * 100), resetsAt: toMs(w.resetsAt) })
  }
  if (!windows.length || !finite(atMs)) return null
  return { harness: 'claude', account: 'default', windows, updatedAt: atMs, source: 'claude-stream' }
}

/**
 * The body of Claude Code's `GET /api/oauth/usage` (already `JSON.parse`d) → a claude record, or
 * `null` when neither window is usable. `utilization` is a PERCENTAGE here (0..100), unlike the
 * stream event's 0..1. A window the endpoint reports with `utilization: 0` and no `resets_at` has
 * not opened yet: it is a real 0, recorded as already renewed (`resetsAt = atMs`). A non-zero
 * utilization with no readable reset time is dropped — a percentage without its renewal would be
 * kept past the renewal it cannot name.
 */
export function parseClaudeUsageResponse(body: unknown, atMs: number): PlanLimits | null {
  const o = obj(body)
  if (!o || !finite(atMs)) return null
  const windows: PlanLimitWindow[] = []
  const pairs: [string, PlanWindowKind][] = [['five_hour', '5h'], ['seven_day', 'week']]
  for (const [key, kind] of pairs) {
    const w = obj(o[key])
    if (!w || !finite(w.utilization)) continue
    const reset = typeof w.resets_at === 'string' ? Date.parse(w.resets_at) : NaN
    if (Number.isFinite(reset)) windows.push({ kind, usedPct: round1(w.utilization), resetsAt: reset })
    else if (w.utilization === 0) windows.push({ kind, usedPct: 0, resetsAt: atMs })
  }
  if (!windows.length) return null
  return { harness: 'claude', account: 'default', windows, updatedAt: atMs, source: 'claude-usage-api' }
}

/**
 * One codex rollout line (already parsed) → a codex record, or `null`. Only a `token_count`
 * event's `rate_limits` counts; the window kind is read from `window_minutes`, never from the
 * primary/secondary position.
 */
export function parseCodexRateLimits(line: unknown): PlanLimits | null {
  const o = obj(line)
  const payload = obj(o?.payload)
  if (!o || payload?.type !== 'token_count') return null
  const rl = obj(payload.rate_limits)
  if (!rl) return null
  const at = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN
  if (!Number.isFinite(at)) return null
  const windows: PlanLimitWindow[] = []
  for (const key of ['primary', 'secondary']) {
    const w = obj(rl[key])
    if (!w || !finite(w.used_percent) || !finite(w.resets_at) || !finite(w.window_minutes)) continue
    const kind: PlanWindowKind | null =
      w.window_minutes === 300 ? '5h' : w.window_minutes === 10080 ? 'week' : null
    if (!kind) continue
    windows.push({ kind, usedPct: round1(w.used_percent), resetsAt: toMs(w.resets_at) })
  }
  if (!windows.length) return null
  windows.sort((a, b) => (a.kind === '5h' ? -1 : 1) - (b.kind === '5h' ? -1 : 1))
  const plan = typeof rl.plan_type === 'string' && rl.plan_type ? rl.plan_type : undefined
  return {
    harness: 'codex',
    account: 'default',
    ...(plan ? { sourcePlan: plan } : {}),
    windows,
    updatedAt: at,
    source: 'codex-rollout',
  }
}

const round1 = (n: number): number => Math.round(n * 10) / 10

const AGY_WEEK_MAX_MS = 7 * DAY_MS + 60 * 60_000
const AGY_SAME_RESET_MS = 5 * 60_000

const capitalise = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

function agyScope(providers: string[], models: string[]): PlanLimitScope {
  const sorted = [...providers].sort()
  const id = sorted.join('+')
  const label = id === 'google' ? 'Gemini models'
    : id === 'anthropic+openai' ? 'Claude and GPT models'
    : `${sorted.map(capitalise).join(' and ')} models`
  return { id, label, models, providers: sorted }
}

/**
 * The body of Antigravity's `fetchAvailableModels` (already `JSON.parse`d) → an antigravity record
 * with one WEEK window per model group, or `null` when no group is usable. Models are grouped by
 * their shared reset (±5 min) and each group is named by its set of providers; the group's usage is
 * the fullest of its models (conservative). A model with no `resetTime` (the internal chat/tab ids),
 * no known provider or no `remainingFraction` is ignored: nothing observed is not 0 % used.
 * A group renewing later than a week away is dropped rather than mislabelled as a week.
 * Windows come out tightest-first, so a reader that only looks at the first `week` is conservative.
 */
export function parseAntigravityModels(body: unknown, atMs: number): PlanLimits | null {
  const models = obj(obj(body)?.models)
  if (!models || !finite(atMs)) return null
  interface Seen { id: string; name: string; provider: string; used: number; reset: number }
  const seen: Seen[] = []
  for (const [id, raw] of Object.entries(models)) {
    const m = obj(raw)
    const quota = obj(m?.quotaInfo)
    if (!m || !quota) continue
    const provider = typeof m.modelProvider === 'string'
      ? m.modelProvider.replace(/^MODEL_PROVIDER_/i, '').toLowerCase() : ''
    if (!provider || provider === 'unspecified') continue
    const reset = typeof quota.resetTime === 'string' ? Date.parse(quota.resetTime) : NaN
    if (!Number.isFinite(reset)) continue
    // TODO(R1 / P6): proto3 JSON omits a zero `remainingFraction`, so an EXHAUSTED group may arrive with
    // a reset and no fraction. Until P6 confirms that against a real exhausted group, a reset with no
    // fraction is "not observed" (never 0 % used); if confirmed, treat it as 0 remaining here.
    if (!finite(quota.remainingFraction)) continue
    seen.push({
      id, provider, reset,
      name: typeof m.displayName === 'string' ? m.displayName : '',
      used: Math.max(0, (1 - quota.remainingFraction) * 100),
    })
  }
  seen.sort((a, b) => a.reset - b.reset)
  const clusters: Seen[][] = []
  for (const s of seen) {
    const c = clusters.at(-1)
    if (c && s.reset - c[0]!.reset <= AGY_SAME_RESET_MS) c.push(s)
    else clusters.push([s])
  }
  const byScope = new Map<string, PlanLimitWindow>()
  for (const c of clusters) {
    const resetsAt = c[0]!.reset
    if (resetsAt - atMs > AGY_WEEK_MAX_MS) continue
    const scope = agyScope(
      [...new Set(c.map(s => s.provider))],
      [...new Set([...c.map(s => s.id).sort(), ...c.map(s => s.name).filter(Boolean).sort()])],
    )
    const w: PlanLimitWindow = { kind: 'week', usedPct: round1(Math.max(...c.map(s => s.used))), resetsAt, scope }
    const dup = byScope.get(scope.id)
    if (!dup || w.usedPct > dup.usedPct) byScope.set(scope.id, w)
  }
  const windows = [...byScope.values()].sort((a, b) => b.usedPct - a.usedPct || a.resetsAt - b.resetsAt
    || (a.scope!.id < b.scope!.id ? -1 : 1))
  if (!windows.length) return null
  return { harness: 'antigravity', account: 'default', windows, updatedAt: atMs, source: 'antigravity-quota-api' }
}

/** The newer of two records for the same account (by `updatedAt`). */
export function newerLimits(a: PlanLimits | undefined, b: PlanLimits): PlanLimits {
  return a && a.updatedAt >= b.updatedAt ? a : b
}

/** The plan registered for `harness` on the day of `nowMs`, by its catalog label. */
export function registeredPlanLabel(
  billing: BillingSettings | undefined,
  harness: HarnessId,
  nowMs: number,
  accountId?: string,
): string | undefined {
  // Billing periods are calendar days the person typed, so "today" is the local one.
  const today = localDayFromMs(nowMs)
  const periods = accountTimeline(billing, harness, accountId)?.periods
  if (!today || !periods) return undefined
  const p = periods.find(x => x.from <= today && (!x.to || x.to >= today))
  if (!p || p.mode !== 'subscription') return undefined
  const fromCatalog = p.planId && p.planId !== 'other' ? findPlan(p.planId)?.label : undefined
  return p.label || fromCatalog || undefined
}

export function withPlanLabel(l: PlanLimits, billing: BillingSettings | undefined, nowMs: number): PlanLimits {
  const plan = registeredPlanLabel(billing, l.harness, nowMs, l.account)
  return plan ? { ...l, plan } : l
}

/** A window whose renewal time has passed has renewed: its stored percentage no longer applies. */
export function windowRenewed(w: PlanLimitWindow, nowMs: number): boolean {
  return nowMs >= w.resetsAt
}

/** Project a renewed window into its current period without changing the stored reading. */
export function effectiveWindow(w: PlanLimitWindow, nowMs: number): PlanLimitWindow {
  if (!windowRenewed(w, nowMs)) return w
  const length = PLAN_WINDOW_MS[w.kind]
  const periods = Math.floor((nowMs - w.resetsAt) / length) + 1
  return {
    kind: w.kind, usedPct: 0, resetsAt: w.resetsAt + periods * length, projected: true,
    ...(w.scope ? { scope: w.scope } : {}),
  }
}

/** The used percentage that applies NOW — `0` once the window renewed (a fact, not a guess). */
export function currentUsedPct(w: PlanLimitWindow, nowMs: number): number {
  return windowRenewed(w, nowMs) ? 0 : w.usedPct
}

/** A record is stale when it was read more than this long ago. */
export const PLAN_LIMITS_STALE_MS = 10 * 60_000

export function limitsStale(l: PlanLimits, nowMs: number): boolean {
  return nowMs - l.updatedAt > PLAN_LIMITS_STALE_MS
}

export type PlanForecast =
  | { kind: 'renewed' }
  | { kind: 'exhausted'; until: number }
  | { kind: 'lasts' }
  | { kind: 'runs-out'; at: number }

/**
 * At the AVERAGE pace of the window so far (used ÷ elapsed since the window opened), does the
 * window last until it renews, or when does it run out? The window opened at
 * `resetsAt - length`; a pace measured over less than a minute is clamped to one minute.
 * Anchor the projection to the observation timestamp; ticking the clock alone is not a new sample.
 */
export function forecastWindow(w: PlanLimitWindow, nowMs: number, observedAt = nowMs): PlanForecast {
  w = effectiveWindow(w, nowMs)
  if (w.projected) return { kind: 'renewed' }
  if (w.usedPct >= 100) return { kind: 'exhausted', until: w.resetsAt }
  if (w.usedPct <= 0) return { kind: 'lasts' }
  const opened = w.resetsAt - PLAN_WINDOW_MS[w.kind]
  const sampledAt = Math.min(nowMs, observedAt)
  const elapsed = Math.max(60_000, sampledAt - opened)
  const perMs = w.usedPct / elapsed
  const at = sampledAt + (100 - w.usedPct) / perMs
  return at >= w.resetsAt ? { kind: 'lasts' } : { kind: 'runs-out', at: Math.round(at) }
}

/** The fullest window that applies now (the one that binds first). */
export function bindingPct(l: PlanLimits, nowMs: number): number {
  return Math.max(0, ...l.windows.map(w => effectiveWindow(w, nowMs).usedPct))
}

const windowOf = (l: PlanLimits, kind: PlanWindowKind): PlanLimitWindow | undefined => l.windows.find(w => w.kind === kind)

/** Distinct scope ids of a record, in window order; empty for an unscoped record. */
export function scopeIds(l: PlanLimits): string[] {
  return [...new Set(l.windows.flatMap(w => (w.scope ? [w.scope.id] : [])))]
}

/** `l` seen through one scope: its unscoped windows plus that scope's windows. */
export function scopedView(l: PlanLimits, scopeId: string): PlanLimits {
  return { ...l, windows: l.windows.filter(w => !w.scope || w.scope.id === scopeId) }
}

/** The scope whose week window is fullest now (ties: earliest reset, then id). */
export function tightestScope(l: PlanLimits, nowMs: number): PlanLimitScope | undefined {
  return l.windows
    .filter(w => w.kind === 'week' && w.scope)
    .map(w => {
      const e = effectiveWindow(w, nowMs)
      return { scope: w.scope!, pct: currentUsedPct(e, nowMs), reset: e.resetsAt }
    })
    .sort((a, b) => b.pct - a.pct || a.reset - b.reset || (a.scope.id < b.scope.id ? -1 : a.scope.id > b.scope.id ? 1 : 0))[0]?.scope
}

/** The scope whose `models` holds `model` (case-insensitive); `undefined` when none does. */
export function scopeForModel(l: PlanLimits, model: string | undefined): PlanLimitScope | undefined {
  if (!model) return undefined
  const m = model.toLowerCase()
  return l.windows.find(w => w.scope?.models.some(x => x.toLowerCase() === m))?.scope
}

/** The record seen through the group a request resolves to (its model's, else the tightest). */
function resolveView(l: PlanLimits, nowMs: number, model?: string): { view: PlanLimits; scope?: string } {
  if (!l.windows.some(w => w.scope)) return { view: l }
  const scope = scopeForModel(l, model) ?? tightestScope(l, nowMs)
  return scope ? { view: scopedView(l, scope.id), scope: scope.id } : { view: l }
}

export function planBudget(l0: PlanLimits, nowMs: number, opts: { model?: string } = {}): PlanBudget {
  const { view: l, scope } = resolveView(l0, nowMs, opts.model)
  const fiveWindow = windowOf(l, '5h')
  const five = fiveWindow && effectiveWindow(fiveWindow, nowMs)
  const weekWindow = windowOf(l, 'week')
  const week = weekWindow && effectiveWindow(weekWindow, nowMs)
  const fiveHourPct = five ? currentUsedPct(five, nowMs) : 0
  const weekPct = week ? currentUsedPct(week, nowMs) : 0
  const weekResetsAt = week?.resetsAt ?? nowMs
  const daysToWeekReset = Math.max(0, (weekResetsAt - nowMs) / DAY_MS)
  const dailyBudgetPct = Math.max(0, 100 - weekPct) / Math.max(daysToWeekReset, 0.5)
  const forecast = week ? forecastWindow(week, nowMs, l.updatedAt) : { kind: 'lasts' as const }
  const status: PlanBudgetStatus = fiveHourPct >= PLAN_BUDGET_HOLD_5H_PCT || weekPct >= PLAN_BUDGET_HOLD_WEEK_PCT
    ? 'hold'
    : weekPct >= PLAN_BUDGET_TIGHT_WEEK_PCT || forecast.kind === 'runs-out'
      ? 'tight'
      : 'ok'
  return {
    harness: l.harness,
    plan: l.plan ?? l.sourcePlan ?? 'unregistered',
    fiveHourPct, weekPct, weekResetsAt, daysToWeekReset, dailyBudgetPct, status,
    updatedAt: l.updatedAt, stale: limitsStale(l, nowMs),
    ...(scope ? { scope } : {}),
    ...(week?.projected ? { weekResetProjected: true } : {}),
  }
}

/** Ceiling for the sustainable rate of a projected window: 100 % over the 0.5 h floor, less 1 %. */
export const PROJECTED_MAX_PCT_PER_HOUR = (100 / 0.5) * 0.99

export function planPace(
  l0: PlanLimits,
  nowMs: number,
  history: readonly PlanLimits[] = [],
  liveSessions: readonly LivePlanSession[] = [],
  /** Readings before this instant (a new account segment) are ignored. */
  segmentStart?: number,
  opts: { model?: string } = {},
): PlanPace {
  const { view: l, scope } = resolveView(l0, nowMs, opts.model)
  const weekWindow = windowOf(l, 'week')
  const week = weekWindow && effectiveWindow(weekWindow, nowMs)
  const weekPct = week ? currentUsedPct(week, nowMs) : 0
  const hoursToReset = week ? Math.max(0.5, (week.resetsAt - nowMs) / 3_600_000) : 0.5
  // A projected (unobserved) period never reports a rate above the plan's absolute criterion:
  // the 0.5 h floor above would otherwise make the last minutes of a projected week read 200 %/h.
  const rawSustainable = Math.max(0, (100 - weekPct) / hoursToReset)
  const sustainablePctPerHour = week?.projected
    ? Math.min(rawSustainable, PROJECTED_MAX_PCT_PER_HOUR)
    : rawSustainable
  const readings = [...history.filter(x => x.updatedAt !== l.updatedAt), l]
    .filter(x => x.harness === l.harness && x.account === l.account)
    .map(x => (scope ? scopedView(x, scope) : x))
    .filter(x => segmentStart === undefined || x.updatedAt >= segmentStart)
    .filter(x => x.updatedAt <= nowMs)
    .filter(x => !week || (x.updatedAt >= week.resetsAt - PLAN_WINDOW_MS.week
      && windowOf(x, 'week')?.resetsAt === week.resetsAt))
    .sort((a, b) => a.updatedAt - b.updatedAt)
  const first = readings.find(x => nowMs - x.updatedAt <= 6 * 3_600_000)
  const last = readings.at(-1)
  const firstWindow = first && windowOf(first, 'week')
  const lastWindow = last && windowOf(last, 'week')
  const firstWeek = firstWindow && effectiveWindow(firstWindow, nowMs)
  const lastWeek = lastWindow && effectiveWindow(lastWindow, nowMs)
  const elapsedHours = firstWeek && lastWeek && last!.updatedAt > first!.updatedAt
    ? Math.max(1 / 60, (last!.updatedAt - first!.updatedAt) / 3_600_000) : 0
  // With only one reading there is no measured burn yet; classify as on pace until the ring has
  // a second point, so an unobserved plan does not steal a route merely because its burn is unknown.
  const burnPctPerHour = elapsedHours > 0
    ? Math.max(0, (currentUsedPct(lastWeek!, nowMs) - currentUsedPct(firstWeek!, nowMs)) / elapsedHours)
    : sustainablePctPerHour
  const ratio = sustainablePctPerHour > 0 ? burnPctPerHour / sustainablePctPerHour : burnPctPerHour > 0 ? Infinity : 1
  // Subtracting decimal percentages can move an exact 0.8/1.2 boundary by a few ulps.
  const paceStatus: PlanPaceStatus = ratio > 1.2 + 1e-12 ? 'over' : ratio < 0.8 - 1e-12 ? 'under' : 'on'
  const fiveWindow = windowOf(l, '5h')
  const five = fiveWindow && effectiveWindow(fiveWindow, nowMs)
  const fivePct = five ? currentUsedPct(five, nowMs) : 0
  // A spent week outlasts a spent 5-hour window: wait for the week reset whenever the week is on hold.
  const pauseReset = week && weekPct >= PLAN_BUDGET_HOLD_WEEK_PCT
    ? week.resetsAt
    : fivePct >= PLAN_BUDGET_HOLD_5H_PCT
      ? five?.resetsAt
      : undefined
  const budgetHold = pauseReset !== undefined
  const projectedPauseHours = week && burnPctPerHour > 0
    ? Math.max(0, hoursToReset - (100 - weekPct) / burnPctPerHour)
    : 0
  const nextFiveHourReset = five?.resetsAt ?? week?.resetsAt ?? nowMs
  const pauseUntil = budgetHold
    ? pauseReset
    : paceStatus === 'over'
    ? (pauseReset ?? Math.min(nextFiveHourReset, nowMs + projectedPauseHours * 3_600_000))
    : undefined
  const suggestedParallel = budgetHold || paceStatus === 'over' ? 0 : Math.max(1, Math.min(8, paceStatus === 'under'
    ? Math.max(2, Math.ceil(sustainablePctPerHour / Math.max(burnPctPerHour, sustainablePctPerHour / 2)))
    : Math.ceil(Math.max(burnPctPerHour, sustainablePctPerHour) / Math.max(sustainablePctPerHour, 0.01))))
  const slots = planSlots({
    sustainablePctPerHour,
    liveSessions,
    // With no live measurements, the measured plan burn is the only honest estimate for one
    // additional session. This keeps the old route recommendation useful while live sessions
    // are being discovered.
    typicalBurnPctPerHour: burnPctPerHour,
    measuredLiveCount: liveSessions.length,
    fallbackParallel: suggestedParallel,
    ...(pauseUntil !== undefined ? { pauseUntil } : {}),
  })
  const note = paceStatus === 'under'
    ? `Under pace: keep up to ${suggestedParallel} parallel worker${suggestedParallel === 1 ? '' : 's'} so quota is used before reset.`
    : paceStatus === 'over'
      ? `Over pace: pause until ${pauseUntil ? new Date(pauseUntil).toISOString() : 'the next reset'}; reduce concurrency until burn is sustainable.`
      : 'On pace: keep the current cadence through the weekly reset.'
  return {
    paceStatus, burnPctPerHour, sustainablePctPerHour, suggestedParallel, note,
    ...slots,
    // The fallback sustainable rate is policy, not an observed per-session measurement.
    freeSlotsMeasured: slots.freeSlotsMeasured && (elapsedHours > 0 || liveSessions.some(s => s.burnPctPerHour > 0)),
    ...(budgetHold ? { freeSlots: 0, pauseUntil } : {}),
  }
}

const ROUTE_PREFERENCES: Record<RouteKind, readonly [HarnessId, string?][]> = {
  lead: [['claude', 'opus'], ['codex']],
  'hard-bug': [['claude', 'opus'], ['codex']],
  design: [['claude', 'opus'], ['codex']],
  'spec-impl': [['codex'], ['claude', 'sonnet'], ['gemini'], ['copilot']],
  mechanical: [['codex'], ['claude', 'sonnet'], ['gemini'], ['copilot']],
  qa: [['gemini'], ['copilot'], ['codex'], ['claude', 'sonnet']],
  probe: [['claude', 'haiku'], ['gemini']],
}
// Antigravity is appended LAST on the work it can take (owner may reorder); never on lead/hard-bug/design.
for (const k of ['spec-impl', 'mechanical', 'qa', 'probe'] as const) ROUTE_PREFERENCES[k] = [...ROUTE_PREFERENCES[k], ['antigravity']]

/** The vendor whose models a harness authors with; a QA of its work must come from another vendor. */
const HARNESS_VENDOR: Partial<Record<string, string>> = { claude: 'anthropic', codex: 'openai', gemini: 'google' }

/** A budget row, optionally attributed to one account of its harness. */
export type AccountBudget = PlanBudget & Partial<PlanPace> & {
  account?: string; accountLabel?: string; updatedAt?: number
  /** Set on a candidate expanded from one model group: a model of that group. */
  model?: string
  /** Set on a candidate expanded from one model group: that group's vendors. */
  scopeProviders?: string[]
  /** Set by `yieldStaleRows`: a stale reading of a plan another account of the harness reports fresh. */
  yieldsTo?: string
}

/**
 * A STALE row never drives routing or cadence while a FRESH row of the SAME LOGIN exists: its pace and
 * slots describe a meter nobody has read for a while (in the reported case, the last reading of one
 * login stored under a second account id), so they could only ever be wrong in the direction of
 * "start more work". Equivalence is the ACCOUNT's identity, decided by the caller (`sameAccount`: an
 * alias, or the registry's same-login rule) — never the harness and plan name, which two real
 * accounts on one plan share. Call it on the rows agents may see, so a hidden or retired account can
 * never suppress a visible one. The row stays on screen; its slots go to zero, its pace is ignored by
 * `harnessAggregate`/`routeRecommendation`, and `yieldsTo` names the fresh account.
 */
export function yieldStaleRows<T extends AccountBudget>(
  rows: readonly T[],
  sameAccount: (a: string, b: string) => boolean,
): T[] {
  return rows.map(r => {
    if (!r.stale || r.plan === 'unregistered') return r
    const fresh = rows.find(f => f !== r && !f.stale && f.harness === r.harness && f.account !== r.account
      && sameAccount(r.account ?? 'default', f.account ?? 'default'))
    if (!fresh) return r
    return { ...r, freeSlots: 0, suggestedParallel: 0, yieldsTo: fresh.account ?? 'default' }
  })
}

export interface HarnessAggregate {
  harness: HarnessId
  /** Σ free slots of the accounts that are not on hold. */
  freeSlots: number
  /** `hold` only when every account is on hold; otherwise the best status among the rest. */
  status: PlanBudgetStatus
  /** The best pace among accounts not on hold. */
  paceStatus?: PlanPaceStatus
  accounts: number
}

const STATUS_RANK: Record<PlanBudgetStatus, number> = { ok: 0, tight: 1, hold: 2 }
const PACE_RANK: Record<PlanPaceStatus, number> = { under: 0, on: 1, over: 2 }

/** Per harness, fold the visible accounts into one routing answer. */
export function harnessAggregate(rows: readonly AccountBudget[]): HarnessAggregate[] {
  const by = new Map<HarnessId, AccountBudget[]>()
  for (const r of rows) by.set(r.harness, [...(by.get(r.harness) ?? []), r])
  return [...by].map(([harness, list]) => {
    const live = list.filter(r => r.status !== 'hold' && !r.yieldsTo)
    const status: PlanBudgetStatus = live.length
      ? live.reduce<PlanBudgetStatus>((best, r) => (STATUS_RANK[r.status] < STATUS_RANK[best] ? r.status : best), 'hold')
      : 'hold'
    const paces = live.flatMap(r => (r.paceStatus ? [r.paceStatus] : []))
    const paceStatus = paces.length ? paces.reduce((best, p) => (PACE_RANK[p] < PACE_RANK[best] ? p : best)) : undefined
    return {
      harness, status, accounts: list.length,
      freeSlots: live.reduce((sum, r) => sum + (r.freeSlots ?? 0), 0),
      ...(paceStatus ? { paceStatus } : {}),
    }
  })
}

/**
 * A zero nobody measured: no per-session burn was observed, the cadence still allows workers, and only
 * the count of live sessions brought `freeSlots` down to 0. It means "unknown", never "no free slot".
 */
export function unmeasuredFreeSlots(r: Partial<AccountBudget>): boolean {
  return r.freeSlotsMeasured === false && (r.freeSlots ?? 0) === 0 && (r.suggestedParallel ?? 0) > 0
    && r.status !== 'hold' && r.spawnable !== false && !r.yieldsTo
}

/**
 * The free-slot totals every reader is served. The top-level `total` is the sum of the MEASURED values
 * of the accounts with headroom, and is ABSENT (with `measured: false`) when nothing was measured. The per-harness and
 * per-account maps leave out an unmeasured zero.
 */
export function freeSlotTotals(rows: readonly AccountBudget[]): {
  total?: number
  measured: boolean
  byHarness: Partial<Record<HarnessId, number>>
  byAccount: Record<string, number>
} {
  const byAccount: Record<string, number> = {}
  for (const r of rows) {
    if (r.account && !unmeasuredFreeSlots(r)) byAccount[r.account] = r.freeSlots ?? 0
  }
  const byHarness: Partial<Record<HarnessId, number>> = {}
  for (const a of harnessAggregate(rows)) {
    const unknown = a.freeSlots === 0 && rows.some(r => r.harness === a.harness && unmeasuredFreeSlots(r))
    if (!unknown) byHarness[a.harness] = a.freeSlots
  }
  // A paused or held account's zero is its own: it says nothing about the accounts that can take work.
  const known = rows.filter(r => r.freeSlotsMeasured === true && !r.yieldsTo && accountHasHeadroom(r))
  return {
    ...(known.length ? { total: known.reduce((sum, r) => sum + (r.freeSlots ?? 0), 0) } : {}),
    measured: known.length > 0,
    byHarness,
    byAccount,
  }
}

/**
 * Whether an account can be given work without waiting: not on hold, not over pace, its 5-hour window
 * and its week under the hold lines, and startable here. The ONE headroom rule: the recommendation,
 * the spawn router and the auto-switch all read it.
 */
export function accountHasHeadroom(
  b: Pick<AccountBudget, 'status' | 'paceStatus' | 'fiveHourPct' | 'weekPct' | 'spawnable'>,
): boolean {
  return b.status !== 'hold' && b.paceStatus !== 'over' && b.spawnable !== false
    && b.fiveHourPct < PLAN_BUDGET_HOLD_5H_PCT && b.weekPct < PLAN_BUDGET_HOLD_WEEK_PCT
}

/** The account to give work to among those with headroom: best headroom rank, then `pickAccount`. */
export function pickWithHeadroom<T extends AccountBudget>(candidates: readonly T[]): T | undefined {
  const ready = candidates.filter(accountHasHeadroom)
  const best = Math.min(...ready.map(headroomRank))
  return pickAccount(ready.filter(b => headroomRank(b) === best))
}

/** Headroom rank: under pace, then on pace, then a tight week. */
const headroomRank = (b: AccountBudget): number =>
  b.status === 'tight' ? (b.paceStatus === 'under' ? 2 : 3) : b.paceStatus === 'under' ? 0 : 1

/** The earliest moment any of these rows can be considered again. */
const earliestPause = (rows: readonly AccountBudget[]): number => Math.min(...rows.map(b => b.pauseUntil ?? b.weekResetsAt))

const roomOf = (b: AccountBudget): number => Math.max(b.fiveHourPct, b.weekPct)

/**
 * Which of one harness's eligible accounts takes the work (Q6, decided): the one whose WEEK resets
 * first — its remaining quota is lost soonest, so drain it first — then the one with the most room
 * (lowest binding %), then the newest reading. The ONE place this policy lives.
 */
export function pickAccount<T extends AccountBudget>(candidates: readonly T[]): T | undefined {
  return candidates
    .map((b, i) => ({ b, i }))
    .sort((x, y) => (x.b.daysToWeekReset > 0 ? x.b.weekResetsAt : Infinity) - (y.b.daysToWeekReset > 0 ? y.b.weekResetsAt : Infinity)
      || roomOf(x.b) - roomOf(y.b)
      || (y.b.updatedAt ?? 0) - (x.b.updatedAt ?? 0)
      || y.i - x.i)[0]?.b
}

export function routeRecommendation(
  /** The flat `{ ...planBudget, ...planPace }` row `/api/plan-limits` serves; pace fields are optional. */
  budgets: readonly AccountBudget[],
  kind: RouteKind,
  authorHarness?: string,
  /** `visibleHarnesses`: the harnesses the reader may be told about (the plan-limits body's own `harnesses` map, spawnable ones). */
  opts: { visibleHarnesses?: readonly HarnessId[] } = {},
): RouteRecommendation {
  // A row with model groups is several independent pools: one candidate per group, so a group on
  // hold no longer holds the other. Under `qa`, a group that includes the author's vendor is dropped.
  const authorVendor = kind === 'qa' && authorHarness ? HARNESS_VENDOR[authorHarness] : undefined
  budgets = budgets.flatMap((b): AccountBudget[] => {
    if (!b.scopes?.length) return [b]
    return b.scopes
      .filter(sb => !(authorVendor && sb.scope.providers.includes(authorVendor)))
      .map(({ scope, ...sb }) => {
        const { scopes: _scopes, ...row } = b
        return { ...row, ...sb, scope: scope.id, model: scope.models[0], scopeProviders: scope.providers }
      })
  })
  // Routing aggregates fold only registered accounts, so an unregistered meter can never make a
  // harness look available when every account that could take work is held.
  const aggregates = new Map(harnessAggregate(budgets.filter(b => b.plan !== 'unregistered' && !b.stale)).map(a => [a.harness, a]))
  const eligibleHarness = (agg: HarnessAggregate) =>
    eligibleAccounts(agg.harness).length > 0 && agg.status !== 'hold' && agg.harness !== (kind === 'qa' ? authorHarness : undefined)
  const eligibleAccounts = (h: HarnessId) =>
    // Tight is a budget warning, not a pause: only hold crosses the 5h/week stop thresholds.
    // FLUXO.AVISOS 6: a STALE reading is a meter nobody has read for a while — it can only be wrong in the direction of
    // "start more work", so it never takes a recommendation (it is named under `unknown` instead).
    budgets.filter(b => b.harness === h && b.spawnable !== false && b.plan !== 'unregistered' && !b.yieldsTo && b.status !== 'hold' && !b.stale)
  // Only harnesses the CALLER may see: a harness hidden from agents (a disabled account) is never named, not even as unknown.
  const knownHarnesses = [...new Set<HarnessId>([...(opts.visibleHarnesses ?? []), ...budgets.map(b => b.harness)])]
  const unknownList = knownHarnesses.flatMap((h): { harness: HarnessId; why: 'stale' | 'no-reading' }[] => {
    const rows = budgets.filter(b => b.harness === h && b.plan !== 'unregistered')
    return rows.some(b => !b.stale) ? [] : [{ harness: h, why: rows.length ? 'stale' : 'no-reading' }]
  })
  const unknown = unknownList.length ? { unknown: unknownList } : {}
  const harnesses = [...aggregates.values()].filter(eligibleHarness)
  const ordered = [...harnesses].sort((a, b) => {
    const ap = a.paceStatus === 'under' ? 0 : 1
    const bp = b.paceStatus === 'under' ? 0 : 1
    if (ap !== bp) return ap - bp
    const ai = ROUTE_PREFERENCES[kind].findIndex(([h]) => h === a.harness)
    const bi = ROUTE_PREFERENCES[kind].findIndex(([h]) => h === b.harness)
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi)
  })
  const preference = ROUTE_PREFERENCES[kind]
  // A pause of one account must not stop the others: a harness (and below, an account) that has to
  // wait is only picked when nothing else has headroom.
  const withHeadroom = ordered.filter(a => eligibleAccounts(a.harness).some(accountHasHeadroom))
  const pool = withHeadroom.length ? withHeadroom : ordered
  const pickAgg = pool.find(a => preference.some(([h]) => h === a.harness)) ?? pool[0]
  const noRoute = (): RouteRecommendation => {
    const base = { harness: null, alternatives: [], accountAlternatives: [], confidence: 'none' as const, ...unknown }
    if (budgets.length && budgets.every(b => b.spawnable === false)) {
      return { ...base, reason: 'No harness can start a new session.', cadence: { parallel: 0, note: 'Install or repair a harness before opening workers.' } }
    }
    if (budgets.length && budgets.every(b => b.status === 'hold')) {
      const earliest = earliestPause(budgets)
      return { ...base, reason: `all plans on hold until ${new Date(earliest).toISOString()}`, cadence: { parallel: 0, note: 'Wait for a plan to renew.' } }
    }
    const registered = budgets.filter(b => b.plan !== 'unregistered' && b.spawnable !== false && b.status !== 'hold')
    if (registered.length && registered.every(b => b.stale)) {
      return { ...base, reason: `No fresh plan_limits reading for ${kind}: ${[...new Set(registered.map(b => b.harness))].join(', ')} ${registered.length === 1 ? 'was' : 'were'} last read more than ${PLAN_LIMITS_STALE_MS / 60_000} minutes ago.`, cadence: { parallel: 0, note: 'Read the plan windows again before opening workers; a stale meter is never trusted.' } }
    }
    return { ...base, reason: `No eligible plan for ${kind}.`, cadence: { parallel: 0, note: 'Check plan registration, account availability, and author-harness exclusions.' } }
  }
  if (!pickAgg) return noRoute()
  const candidates = eligibleAccounts(pickAgg.harness)
  const ready = candidates.filter(accountHasHeadroom)
  // Most headroom first, then the order of `pickAccount`. With none ready in the pool (so none anywhere),
  // the account that can be tried soonest, whichever harness it is.
  const waiting = ready.length ? [] : ordered.flatMap(a => eligibleAccounts(a.harness))
  const pick = ready.length
    ? pickWithHeadroom(ready)
    : waiting.find(b => (b.pauseUntil ?? b.weekResetsAt) === earliestPause(waiting))
  if (!pick) return noRoute()
  const selected = preference.find(([h]) => h === pick.harness)
  const alternatives = ordered.filter(a => a.harness !== pick.harness).map(a => a.harness)
  const others = ordered.flatMap(a => eligibleAccounts(a.harness))
    .filter(b => !(b.harness === pick.harness && b.account === pick.account))
  const accountAlternatives = (ready.length ? others.filter(accountHasHeadroom) : others)
    .map(b => ({ harness: b.harness, account: b.account ?? 'default' }))
  const paceText = pick.note ? ` ${pick.note}` : ''
  const budgetText = pick.status === 'tight' ? ' Tight budget warning.' : ''
  // Each account with headroom adds its own: its measured free slots, or else its suggested cadence. A
  // paused account adds nothing, and one measured row never turns another's unmeasured 0 into the answer.
  const parallel = ready.reduce((sum, b) => sum + (b.freeSlotsMeasured ? b.freeSlots ?? 0 : b.suggestedParallel ?? 1), 0)
  const note = !ready.length
    // Held accounts count here too: one of them may renew before any over-pace pause ends.
    ? `Every account is over pace or on hold: pause until ${new Date(earliestPause(
        budgets.filter(b => b.plan !== 'unregistered' && b.spawnable !== false && !b.yieldsTo && !b.stale && !accountHasHeadroom(b)),
      )).toISOString()}.`
    : ready.length > 1
      ? `${ready.length} accounts have headroom: keep up to ${parallel} parallel worker${parallel === 1 ? '' : 's'} across them.`
      : pick.note ?? 'Keep one worker running.'
  return {
    harness: pick.harness,
    ...(pick.account ? { account: pick.account } : {}),
    ...(pick.accountLabel ? { accountLabel: pick.accountLabel } : {}),
    ...(pick.scope && pick.model ? { model: pick.model, scope: pick.scope } : selected?.[1] ? { model: selected[1] } : {}),
    reason: `${pick.harness} is the preferred eligible plan for ${kind}.${budgetText}${paceText}`,
    alternatives,
    accountAlternatives,
    cadence: { parallel, note },
    confidence: 'fresh',
    ...unknown,
  }
}

/** The harness with the most room left, or `null` when there is nothing to compare. */
export function mostRoom(all: readonly PlanLimits[], nowMs: number): HarnessId | null {
  let best: PlanLimits | null = null
  for (const l of all) {
    if (!l.windows.length) continue
    if (!best || bindingPct(l, nowMs) < bindingPct(best, nowMs)) best = l
  }
  return best && all.length > 1 ? best.harness : null
}

/** Another harness that can take work now (every window under 95%). */
export function alternativeWithRoom(
  all: readonly PlanLimits[],
  except: HarnessId,
  nowMs: number,
): HarnessId | null {
  const others = all.filter(l => l.harness !== except && l.windows.length && bindingPct(l, nowMs) < 95)
  others.sort((a, b) => bindingPct(a, nowMs) - bindingPct(b, nowMs))
  return others[0]?.harness ?? null
}

// ─── Threshold notices ────────────────────────────────────────────────────────────────────────

export const PLAN_THRESHOLDS = [75, 85, 95, 100] as const

/** Per `harness:account:windowKey` (the bare kind when unscoped): which period (its `resetsAt`) and the highest threshold told. */
export type PlanNoticeState = Record<string, { resetsAt: number; told: number }>

export interface PlanThresholdNotice {
  harness: HarnessId
  account: string
  kind: PlanWindowKind
  /** The model group, for a scoped window. */
  scope?: { id: string; label: string }
  threshold: number
  usedPct: number
  resetsAt: number
}

/** A `resetsAt` that moved forward by more than this is a new period (absorbs second-level jitter). */
const NEW_PERIOD_MS = 5 * 60_000

/**
 * The notices `l` raises against `state`, and the state after them. ONE notice per threshold per
 * window period: crossing several at once (70% → 96%) tells only the highest; a renewal (the
 * window's `resetsAt` moving forward) clears what was told.
 */
export function planThresholdNotices(
  state: PlanNoticeState,
  l: PlanLimits,
): { notices: PlanThresholdNotice[]; state: PlanNoticeState } {
  const next: PlanNoticeState = { ...state }
  const notices: PlanThresholdNotice[] = []
  for (const w of l.windows) {
    const key = `${l.harness}:${l.account}:${windowKey(w)}`
    const prev = next[key]
    const samePeriod = prev && w.resetsAt - prev.resetsAt <= NEW_PERIOD_MS
    if (prev && w.resetsAt < prev.resetsAt - NEW_PERIOD_MS) continue // an older record: ignore
    const told = samePeriod ? prev.told : 0
    const reached = PLAN_THRESHOLDS.filter(t => w.usedPct >= t).pop() ?? 0
    if (reached > told) {
      notices.push({
        harness: l.harness, account: l.account, kind: w.kind,
        ...(w.scope ? { scope: { id: w.scope.id, label: w.scope.label } } : {}),
        threshold: reached, usedPct: w.usedPct, resetsAt: w.resetsAt,
      })
    }
    next[key] = { resetsAt: samePeriod ? prev.resetsAt : w.resetsAt, told: Math.max(told, reached) }
  }
  return { notices, state: next }
}

/** Forget what was told for one account (a new segment starts counting from zero). */
export function resetNoticesFor(state: PlanNoticeState, harness: HarnessId, account: string): PlanNoticeState {
  const prefix = `${harness}:${account}:`
  return Object.fromEntries(Object.entries(state).filter(([k]) => !k.startsWith(prefix)))
}

/** `usedPct` must fall at least this far, with a moved reset and no renewal, to suspect a login switch. */
const DISCONTINUITY_DROP_PCT = 15
const DISCONTINUITY_RESET_MS = 60 * 60_000

/**
 * Spec §5 signal 2: against the last reading of the SAME window kind, `resetsAt` moved by more
 * than 1 h AND the old window had not yet renewed when the new reading was taken AND `usedPct`
 * dropped by ≥ 15 points. All three must hold, for at least one window kind.
 */
export function meterDiscontinuity(prev: PlanLimits, next: PlanLimits): boolean {
  return next.windows.some(n => {
    const p = prev.windows.find(w => windowKey(w) === windowKey(n))
    if (!p) return false
    return Math.abs(n.resetsAt - p.resetsAt) > DISCONTINUITY_RESET_MS
      && next.updatedAt < p.resetsAt
      && p.usedPct - n.usedPct >= DISCONTINUITY_DROP_PCT
  })
}
