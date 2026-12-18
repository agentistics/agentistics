/**
 * PLAN LIMITS — the browser's one copy of `GET /api/plan-limits`, shared by every surface that
 * draws it (the composer circle, the new-session cards, Nay's Limits tab), plus the words they all
 * use. The rules (forecast, renewal, most room) are core's `planLimits.ts`; this file only fetches,
 * follows the shared SSE stream (`event: plan-limits`, no poll of its own) and formats.
 */
import { useSyncExternalStore } from 'react'
import {
  currentUsedPct, forecastWindow, limitsStale, windowRenewed,
  type PlanForecast, type PlanLimitSource, type PlanLimitWindow, type PlanLimits, type PlanWindowKind,
} from '@agentistics/core'
import { SURFACE_HARNESS_ORDER } from '@agentistics/core' // @native-gated: only orders rows the store already returned
import { subscribeEvent } from './eventStream'
import { HARNESS_LABELS } from './harness'
import type { UsageBudgetRow } from './usagePlan'

/**
 * The key of `accountLabels`. An account id is only unique within its harness (agy and Claude both
 * have a `default`), so every write AND every lookup goes through this one function.
 */
export const accountLabelKey = (harness: string, account: string): string => `${harness}:${account}`

/**
 * PURE. The label a person gave an account, or the raw id only when nobody named it. Tries the
 * harness-scoped key first, then any harness's label for that id (a live agent's harness id can differ in
 * spelling from the registered one, and an account id is an opaque string nobody should read).
 */
export function accountDisplayName(labels: Record<string, string>, harness: string, account: string): string {
  const exact = labels[accountLabelKey(harness, account)]
  if (exact) return exact
  const suffix = `:${account}`
  for (const k of Object.keys(labels)) if (k.endsWith(suffix) && labels[k]) return labels[k]!
  return account
}

export type RegisteredPlan = { harness: PlanLimits['harness']; plan: string; account?: string; accountLabel?: string }
export interface PlanReadings {
  account: string
  harness: PlanLimits['harness']
  points: {
    at: number; weekPct: number | null; fiveHourPct: number | null; weekReset?: number; fiveReset?: number
    /** Per model group (scoped harnesses); `weekPct` above is the tightest one. */
    scopes?: Record<string, { weekPct: number; weekReset?: number }>
  }[]
}

export interface PlanLimitsSnapshot {
  /** `null` until the first answer — never an empty list standing in for "not asked yet". */
  limits: PlanLimits[] | null
  /** Plans registered in Settings → Billing whose harness has reported no window yet. */
  registered: RegisteredPlan[]
  /** Every owner's account, including rows hidden from agents. */
  budgets: UsageBudgetRow[]
  readings: PlanReadings[]
  /** `accountLabelKey(harness, account) → "<Harness> #n"` (or nickname), from the agent-visible and hidden budget rows. */
  accountLabels: Record<string, string>
  /** A clock that ticks once a minute while anything is subscribed, for "in X min" / "X min ago". */
  now: number
  /**
   * Why there is still no answer, when there is a reason (USO.CARREGANDO). `null` while the first
   * request is simply in flight, and once an answer landed.
   * - `slow`: a request failed or ran past `FETCH_TIMEOUT_MS`; the store keeps retrying.
   * - `unauthorized` (401) / `unavailable` (403/404): the server refused; retrying cannot change that,
   *   so the store STOPS and the screens say so instead of spinning.
   */
  failure: PlanLimitsFailure | null
}
export type PlanLimitsFailure = 'slow' | 'unauthorized' | 'unavailable'

let snap: PlanLimitsSnapshot = { limits: null, registered: [], budgets: [], readings: [], accountLabels: {}, now: Date.now(), failure: null }
const listeners = new Set<() => void>()
let stop: (() => void) | null = null

function emit(next: Partial<PlanLimitsSnapshot>): void {
  snap = { ...snap, ...next }
  for (const l of listeners) l()
}

/** Backoff for a first answer that has not arrived: 1 s, 2 s, 4 s … capped at 15 s. Stops on success or when nothing is subscribed. */
export const retryDelayMs = (attempt: number): number => Math.min(15_000, 1_000 * 2 ** attempt)
let retryTimer: ReturnType<typeof setTimeout> | null = null
let attempts = 0
/** One request may not hang the screen: past this it is abandoned and retried with the backoff. */
export const FETCH_TIMEOUT_MS = 10_000

/** PURE. What a non-OK answer means: a refusal that retrying cannot change, or a failure worth retrying. */
export function failureOfStatus(status: number): PlanLimitsFailure {
  return status === 401 ? 'unauthorized' : status === 403 || status === 404 ? 'unavailable' : 'slow'
}

/** A refusal is final until something reconnects (`connected`) or the page subscribes again. */
const terminal = (f: PlanLimitsFailure | null): boolean => f === 'unauthorized' || f === 'unavailable'

function clearRetry(): void {
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
}

function retryLater(): void {
  if (snap.limits !== null || retryTimer || listeners.size === 0 || terminal(snap.failure)) return
  retryTimer = setTimeout(() => { retryTimer = null; void refresh() }, retryDelayMs(attempts++))
}

/**
 * ONE request in flight. `start()` and the SSE `connected` event both asked on open, so the Usage page
 * downloaded the whole answer (readings included) twice. A `connected` ask joins the request already
 * running; a `plan-limits` push means the data moved AFTER it was sampled, so it queues exactly one
 * trailing request however many pushes arrive.
 */
let inflight: Promise<void> | null = null
let dirty = false
function refresh(join = false): Promise<void> {
  if (inflight) { if (!join) dirty = true; return inflight }
  const mine = fetchPlanLimits().finally(() => {
    // A reset (tests) may have dropped this request: it must not clear the one that replaced it.
    if (inflight !== mine) return
    inflight = null
    if (dirty) { dirty = false; void refresh() }
  })
  inflight = mine
  return inflight
}

async function fetchPlanLimits(): Promise<void> {
  try {
    const r = await fetch('/api/plan-limits', { cache: 'no-store', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!r.ok) {
      // Only before the first answer: a later failed refresh keeps what is on screen, as before.
      if (snap.limits === null) {
        const failure = failureOfStatus(r.status)
        if (terminal(failure)) clearRetry()
        emit({ failure })
      }
      retryLater()
      return
    }
    const body = await r.json() as { limits?: PlanLimits[]; registered?: RegisteredPlan[]; budgets?: UsageBudgetRow[]; hiddenFromAgents?: UsageBudgetRow[]; readings?: PlanReadings[] }
    const budgets = [...(body.budgets ?? []), ...(body.hiddenFromAgents ?? [])]
    const accountLabels: Record<string, string> = {}
    for (const r of body.registered ?? []) if (r.account && r.accountLabel) accountLabels[accountLabelKey(r.harness, r.account)] = r.accountLabel
    for (const b of budgets) if (b.account && b.accountLabel) accountLabels[accountLabelKey(b.harness, b.account)] = b.accountLabel
    emit({
      accountLabels,
      budgets,
      readings: body.readings ?? [],
      limits: Array.isArray(body.limits) ? body.limits : [],
      registered: Array.isArray(body.registered) ? body.registered : [],
      now: Date.now(),
      failure: null,
    })
    clearRetry()
    attempts = 0
  } catch {
    // A timeout, a dropped connection or an unreadable body: say "still trying" and retry. Keep what is on screen.
    if (snap.limits === null && !terminal(snap.failure)) emit({ failure: 'slow' })
    retryLater()
  }
}

function start(): () => void {
  void refresh(true)
  const offChange = subscribeEvent('plan-limits', () => { void refresh() })
  // A reconnect is a fresh chance: a refusal recorded before it (signed out, server restarted) is retried once.
  const offConnected = subscribeEvent('connected', () => { if (terminal(snap.failure)) emit({ failure: null }); void refresh(true) })
  const tick = setInterval(() => emit({ now: Date.now() }), 60_000)
  return () => {
    offChange(); offConnected(); clearInterval(tick); clearRetry()
    attempts = 0
    if (terminal(snap.failure)) snap = { ...snap, failure: null }
  }
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  if (listeners.size === 1) stop = start()
  return () => {
    listeners.delete(l)
    if (listeners.size === 0) { stop?.(); stop = null }
  }
}

/** The store, for code outside React (and its test). */
export const subscribePlanLimits = subscribe
export const planLimitsSnapshot = (): PlanLimitsSnapshot => snap

export function usePlanLimits(): PlanLimitsSnapshot {
  return useSyncExternalStore(subscribe, () => snap, () => snap)
}

/** Tests / fixtures: put a snapshot in place without the network. */
export function __setPlanLimitsForTest(limits: PlanLimits[] | null, now = Date.now(), registered: PlanLimitsSnapshot['registered'] = [], budgets: UsageBudgetRow[] = [], readings: PlanReadings[] = []): void {
  const accountLabels = Object.fromEntries([...registered, ...budgets].flatMap(r => r.account && r.accountLabel ? [[accountLabelKey(r.harness, r.account), r.accountLabel]] : []))
  emit({ limits, registered, budgets, readings, now, accountLabels, failure: null })
}

/** Tests: put a failure in place (the panel's and the rows' wording for it). */
export function __setPlanLimitsFailureForTest(failure: PlanLimitsFailure | null): void { emit({ failure }) }

/**
 * Tests: forget everything this module holds — the snapshot AND the request in flight. The store is module
 * state shared by every test file of one `bun test` process, and a file whose `fetch` mock never answers
 * (and ignores the abort signal) leaves `inflight` pending forever: every later subscriber then JOINS that
 * request and never asks its own mocked `fetch`, so it reads whatever the previous file left behind.
 */
export function __resetPlanLimitsForTest(): void {
  clearRetry()
  attempts = 0
  inflight = null
  dirty = false
  snap = { limits: null, registered: [], budgets: [], readings: [], accountLabels: {}, now: Date.now(), failure: null }
}

// ─── Words ────────────────────────────────────────────────────────────────────────────────────

type Lang = 'pt' | 'en'

/**
 * The name of a series/account on a chart or title: the harness name only when the account label does
 * not already carry it ("Antigravity #1" stands alone; "Work" becomes "Claude Code · Work").
 */
export function seriesName(harnessLabel: string, account: string): string {
  const a = account.trim()
  if (!a) return harnessLabel
  return a.toLowerCase().includes(harnessLabel.toLowerCase()) ? a : `${harnessLabel} · ${a}`
}

/** A model group's name: translated for the groups Antigravity reports, else the harness's own label. */
export function scopeName(scope: { id: string; label: string }, lang: Lang): string {
  if (scope.id === 'google') return lang === 'pt' ? 'Modelos Gemini' : 'Gemini models'
  if (scope.id === 'anthropic+openai') return lang === 'pt' ? 'Modelos Claude e GPT' : 'Claude and GPT models'
  return scope.label
}

/** The short form of a group's name for one-line meters: "Gemini", "Claude e GPT". */
export function scopeShortName(scope: { id: string; label: string }, lang: Lang): string {
  // @harness-label-intentional the Google model family of a quota scope, not the Gemini CLI assistant
  if (scope.id === 'google') return 'Gemini'
  if (scope.id === 'anthropic+openai') return lang === 'pt' ? 'Claude e GPT' : 'Claude and GPT'
  return scope.label.replace(/ models$/i, '')
}

export function windowLabel(kind: PlanWindowKind, lang: Lang, scope?: { id: string; label: string }): string {
  const base = kind === '5h'
    ? (lang === 'pt' ? 'Sessão 5 h' : '5-h session')
    : (lang === 'pt' ? 'Semana' : 'Week')
  return scope ? `${base} · ${scopeName(scope, lang)}` : base
}

export function windowShortLabel(kind: PlanWindowKind, lang: Lang, scope?: { id: string; label: string }): string {
  if (scope) return scopeShortName(scope, lang)
  return kind === '5h' ? '5 h' : (lang === 'pt' ? 'Semana' : 'Week')
}

export const SOURCE_LABEL: Record<PlanLimitSource, { pt: string; en: string }> = {
  'claude-stream': { pt: 'eventos do Claude Code', en: 'Claude Code events' },
  'claude-usage-api': { pt: 'uso da assinatura do Claude Code', en: 'Claude Code subscription usage' },
  'codex-rollout': { pt: 'registro da sessão do Codex', en: 'Codex session log' },
  'codex-app-server': { pt: 'protocolo do Codex', en: 'Codex protocol' },
  'antigravity-quota-api': { pt: 'cota do Antigravity', en: 'Antigravity quota' },
  'opencode-cost-estimate': { pt: 'custo das respostas do OpenCode (estimado)', en: 'OpenCode response costs (estimated)' },
}

/** "12 min", "3 h 05", "2 d 4 h". */
export function fmtSpan(ms: number, lang: Lang): string {
  const min = Math.max(0, Math.round(ms / 60_000))
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  if (h < 48) return min % 60 === 0 ? `${h} h` : `${h} h ${min % 60} min`
  return lang === 'pt' ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.floor(h / 24)} d ${h % 24} h`
}

/** "14:30" today, "sex 14:30" within a week, else a date. */
export function fmtWhen(ms: number, now: number, lang: Lang): string {
  const d = new Date(ms)
  const time = d.toLocaleTimeString(lang === 'pt' ? 'pt-BR' : 'en-US', { hour: '2-digit', minute: '2-digit' })
  if (new Date(now).toDateString() === d.toDateString()) return time
  const day = d.toLocaleDateString(lang === 'pt' ? 'pt-BR' : 'en-US', ms - now < 7 * 86_400_000 ? { weekday: 'short' } : { day: '2-digit', month: '2-digit' })
  return `${day.replace('.', '')} ${time}`
}

/**
 * The one-line reset under a ring of the usage popup: "zera 18:40" / "zera sex 09:00" (local time),
 * `null` when it is not known — a window already renewed has no reset the reading can state, and a
 * missing or non-finite `resetsAt` says nothing. Never a guessed time.
 */
export function ringResetPhrase(w: PlanLimitWindow, now: number, lang: Lang): string | null {
  if (windowRenewed(w, now) || !Number.isFinite(w.resetsAt) || w.resetsAt <= now) return null
  return `${lang === 'pt' ? 'zera' : 'resets'} ${fmtWhen(w.resetsAt, now, lang)}`
}

/** "renova 14:30 (em 2 h 10)" / "renovou" */
export function resetPhrase(w: PlanLimitWindow, now: number, lang: Lang): string {
  if (windowRenewed(w, now)) return lang === 'pt' ? 'renovado — sem leitura desde então' : 'renewed — no reading since'
  const pt = lang === 'pt'
  return pt
    ? `renova ${fmtWhen(w.resetsAt, now, lang)} (em ${fmtSpan(w.resetsAt - now, lang)})`
    : `resets ${fmtWhen(w.resetsAt, now, lang)} (in ${fmtSpan(w.resetsAt - now, lang)})`
}

export function forecastPhrase(f: PlanForecast, now: number, lang: Lang): string {
  const pt = lang === 'pt'
  switch (f.kind) {
    case 'renewed': return pt ? 'renovado' : 'renewed'
    case 'lasts': return pt ? 'dura até depois da renovação' : 'lasts past the renewal'
    case 'exhausted': return pt ? `esgotado até ${fmtWhen(f.until, now, lang)}` : `used up until ${fmtWhen(f.until, now, lang)}`
    case 'runs-out': return pt ? `acaba ~${fmtWhen(f.at, now, lang)}` : `runs out ~${fmtWhen(f.at, now, lang)}`
  }
}

/** "atualizado há 12 min" — said only when the record is stale (older than 10 min). */
export function stalePhrase(l: PlanLimits, now: number, lang: Lang): string | null {
  if (!limitsStale(l, now)) return null
  return lang === 'pt' ? `atualizado há ${fmtSpan(now - l.updatedAt, lang)}` : `updated ${fmtSpan(now - l.updatedAt, lang)} ago`
}

export function updatedPhrase(l: PlanLimits, now: number, lang: Lang): string {
  const ago = now - l.updatedAt
  if (ago < 60_000) return lang === 'pt' ? 'atualizado agora' : 'updated just now'
  return lang === 'pt' ? `atualizado há ${fmtSpan(ago, lang)}` : `updated ${fmtSpan(ago, lang)} ago`
}

/** One colour ramp for every limit surface: the notice thresholds (75 / 95). */
export function limitTone(pct: number): string {
  return pct >= 95 ? 'var(--accent-red)' : pct >= 75 ? 'var(--anthropic-orange)' : 'var(--accent-green)'
}

export type LimitLevel = 'ok' | 'attention' | 'critical'

/** The level a percentage reads as — the same 75 / 95 thresholds `limitTone` colours by. */
export function limitLevel(pct: number | null): LimitLevel {
  if (pct === null) return 'ok'
  return pct >= 95 ? 'critical' : pct >= 75 ? 'attention' : 'ok'
}

/** The level in WORDS, for aria-labels: the colour and the glyph never carry it alone. */
export function limitLevelWord(level: LimitLevel, lang: Lang, pct?: number | null): string {
  if (pct !== null && pct !== undefined && pct > 100) return lang === 'pt' ? 'Acima do limite' : 'Over limit'
  if (level === 'critical') return lang === 'pt' ? 'quase no fim' : 'almost exhausted'
  if (level === 'attention') return lang === 'pt' ? 'atenção' : 'attention'
  return lang === 'pt' ? 'com folga' : 'room to spare'
}

export interface SubscriptionRow {
  harness: PlanLimits['harness']; plan: string | undefined; limits: PlanLimits | null; account?: string
  /** The same telling account name used by the Usage overview, including a single account. */
  accountLabel?: string
}

/** "All subscriptions": every reading, plus every registered plan that has none yet (no ring, no zero). */
export function subscriptionRows(limits: PlanLimits[] | null, registered: RegisteredPlan[], labels: Record<string, string> = {}, accounts: readonly { harness: PlanLimits['harness']; id: string; label?: string }[] = []): SubscriptionRow[] {
  const found = new Set((limits ?? []).map(l => l.harness))
  const foundAccount = new Set((limits ?? []).map(l => `${l.harness}:${l.account}`))
  const rows: (SubscriptionRow & { account?: string })[] = [
    ...(limits ?? []).map(l => ({ harness: l.harness, plan: l.plan ?? l.sourcePlan, limits: l, account: l.account })),
    ...registered
      .filter(r => (r.account ? !foundAccount.has(`${r.harness}:${r.account}`) : !found.has(r.harness)))
      .map(r => ({ harness: r.harness, plan: r.plan as string | undefined, limits: null, accountLabel: r.accountLabel, ...(r.account ? { account: r.account } : {}) })),
  ]
  // Registry accounts with no plan reading and no registered plan: still listed (switch + agenda), so
  // an account switched off by its schedule is not reachable only from Usage → Accounts.
  const listed = new Set(rows.filter(r => r.account).map(r => `${r.harness}:${r.account}`))
  for (const a of accounts) {
    if (!a.id || listed.has(`${a.harness}:${a.id}`)) continue
    rows.push({ harness: a.harness, plan: undefined, limits: null, accountLabel: a.label, account: a.id })
  }
  const named = rows.map(r => {
    const { account } = r
    const label = (account ? labels[accountLabelKey(r.harness, account)] : undefined) ?? r.accountLabel
    // A label that is only the assistant's own name says nothing the row does not ("Codex CLI · Codex CLI").
    const telling = label && label !== HARNESS_LABELS[r.harness] ? label : undefined
    return telling ? { ...r, accountLabel: telling } : r
  })
  // By assistant (the order Now draws them in), then by name with "#2" after "#1" and before "#10".
  const rank = (h: string) => { const i = (SURFACE_HARNESS_ORDER as readonly string[]).indexOf(h); return i < 0 ? 99 : i } // @native-gated: ordering rows already returned by the store.
  return named.sort((a, b) => rank(a.harness) - rank(b.harness) || (a.accountLabel ?? '').localeCompare(b.accountLabel ?? '', undefined, { numeric: true }))
}

/** A subscription's name: the assistant, plus the account only when it adds something. A label that
 *  already starts with the assistant's name ("Codex CLI #2") stands alone instead of repeating it. */
export function subscriptionName(harness: PlanLimits['harness'], accountLabel?: string): string {
  const h = HARNESS_LABELS[harness] ?? harness
  if (!accountLabel || accountLabel === h) return h
  return accountLabel.startsWith(`${h} `) ? accountLabel : `${h} · ${accountLabel}`
}

/** The title of an account row: the NAME the owner gave it; with none, the assistant's own name. */
export function accountTitle(harness: PlanLimits['harness'], accountLabel?: string): string {
  return accountLabel && accountLabel !== (HARNESS_LABELS[harness] ?? harness) ? accountLabel : (HARNESS_LABELS[harness] ?? harness)
}

/** The line under the title: the plan with its product ("Claude Pro", "Codex · ChatGPT Plus"). */
export function planSubline(harness: PlanLimits['harness'], plan: string | undefined): string | undefined {
  if (!plan) return undefined
  const h = HARNESS_LABELS[harness] ?? harness
  const first = h.split(' ')[0] ?? h
  return plan.toLowerCase().includes(first.toLowerCase()) ? plan : `${h} · ${plan}`
}

export { currentUsedPct, forecastWindow }

// ─── The threshold notice (bell, toast and the Nay card share these words) ──────────────────

export interface LimitNoticeMeta {
  harness: string
  window: PlanWindowKind
  threshold: number
  pct: number
  resetsAt: number
  alt?: string
  /** The model group of a scoped window (Antigravity). */
  scope?: { id: string; label: string }
}

/** Read a notification's `meta` back into a notice, or null when it is not one. */
export function limitNoticeMeta(meta: Record<string, unknown> | undefined): LimitNoticeMeta | null {
  if (!meta || typeof meta.harness !== 'string' || (meta.window !== '5h' && meta.window !== 'week')) return null
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const threshold = n(meta.threshold), pct = n(meta.pct), resetsAt = n(meta.resetsAt)
  if (threshold === null || pct === null || resetsAt === null) return null
  const scope = typeof meta.scopeId === 'string' && meta.scopeId ? { id: meta.scopeId, label: typeof meta.scopeLabel === 'string' ? meta.scopeLabel : meta.scopeId } : undefined
  return { harness: meta.harness, window: meta.window, threshold, pct, resetsAt, ...(typeof meta.alt === 'string' ? { alt: meta.alt } : {}), ...(scope ? { scope } : {}) }
}

const harnessName = (h: string): string => (HARNESS_LABELS as Record<string, string>)[h] ?? h

export function limitNoticeText(m: LimitNoticeMeta, lang: Lang, now = Date.now()): { title: string; message: string } {
  const pt = lang === 'pt'
  const name = harnessName(m.harness)
  const used = m.window === '5h' ? (pt ? 'da sessão de 5 h' : 'of the 5-hour session') : (pt ? 'da semana' : 'of the week')
  const head = m.scope ? `${name} · ${scopeName(m.scope, lang)}` : name
  const when = `${fmtWhen(m.resetsAt, now, lang)} (${pt ? 'em' : 'in'} ${fmtSpan(m.resetsAt - now, lang)})`
  // One number (what is used) in the title; the body says only what the title does not.
  if (m.threshold >= 100) {
    const alt = m.alt ? (pt ? ` Dá para continuar no ${harnessName(m.alt)}, que tem folga.` : ` You can continue in ${harnessName(m.alt)}, which has room.`) : ''
    return pt
      ? { title: `${head}: 100% ${used} usada — esgotada`, message: `Renova ${when}.${alt}` }
      : { title: `${head}: 100% ${used} used — used up`, message: `Resets ${when}.${alt}` }
  }
  const pct = Math.round(m.pct)
  return pt
    ? { title: `${head}: ${pct}% ${used} usada`, message: `Renova ${when}.` }
    : { title: `${head}: ${pct}% ${used} used`, message: `Resets ${when}.` }
}

/** `plan.segment`: a sharp drop the probe could not explain — the account counts from zero again. */
export function segmentNoticeText(harness: string, lang: Lang): { title: string; message: string } {
  const name = harnessName(harness)
  return lang === 'pt'
    ? { title: `${name}: uso caiu de repente`, message: `O uso do ${name} caiu bruscamente — contando do zero para esta conta.` }
    : { title: `${name}: usage dropped sharply`, message: `${name}'s usage dropped sharply — counting from zero for this account.` }
}

// ─── The compact reading (new-session cards) and the one warning colour ─────────────────────

/** The forecast's ONLY colour: amber, and only when the window runs out before it renews. */
export const LIMIT_WARN = 'var(--accent-amber, #f59e0b)'

/** The forecast worth saying: only a window that runs out (or ran out) BEFORE it renews. */
export function warnForecast(w: PlanLimitWindow, now: number, observedAt = now): PlanForecast | null {
  const f = forecastWindow(w, now, observedAt)
  return f.kind === 'runs-out' || f.kind === 'exhausted' ? f : null
}

/** The short form for a one-line meter: the same "5 h" / "7 d". */
export function windowShort(kind: PlanWindowKind, lang: Lang, scope?: { id: string; label: string }): string {
  return windowShortLabel(kind, lang, scope)
}

/** When it renews, as short as it can be said: the clock for the 5-hour window (it renews within
 *  hours), and for the week "23:53" when that is today, else the weekday ("qui"). */
export function shortWhen(ms: number, now: number, lang: Lang, kind?: PlanWindowKind): string {
  const d = new Date(ms)
  if (kind === '5h' || new Date(now).toDateString() === d.toDateString()) {
    return d.toLocaleTimeString(lang === 'pt' ? 'pt-BR' : 'en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
  }
  return d.toLocaleDateString(lang === 'pt' ? 'pt-BR' : 'en-US', { weekday: 'short' }).replace('.', '')
}

/** The single most-pressing figure across every registered plan window (% used), or `null` when none reads. */
export function worstUsedPct(limits: readonly PlanLimits[] | null | undefined, now: number): number | null {
  let worst: number | null = null
  for (const l of limits ?? []) for (const w of l.windows) {
    const p = currentUsedPct(w, now)
    if (Number.isFinite(p) && (worst === null || p > worst)) worst = p
  }
  return worst
}
