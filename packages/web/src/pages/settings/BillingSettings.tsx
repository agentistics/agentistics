/**
 * Usage → Accounts (moved from Settings → Billing, whose route now redirects here): ONE list of
 * accounts (who, plan, usage, agents) and ONE editor.
 *
 * Every account — or, for an assistant that cannot say who is signed in, the assistant itself — is
 * one row, and that row's button opens the only editor on the page: nickname, plan, price, dates and
 * the earlier plans. Each meter, login and plan name is drawn once. The row edits the timeline it
 * actually prices on (its own, or the assistant default it inherits — `rowScope`), so what the row
 * says and what the editor changes can never be two different plans.
 */
import { resetUsageWarmup, takeWarmAccounts, takeWarmAccountsBody } from '../../lib/usageWarmup'
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Navigate, useLocation, useOutletContext } from 'react-router-dom'
import { signedOutHiddenStore } from '../../lib/appFlags'
import { accountSignInStore } from '../../lib/accountSignIn'
import { Pencil, Trash2, AlertTriangle, Sparkles, KeyRound } from 'lucide-react'
import {
  findPlan,
  sortPeriods,
  validateTimeline,
  localDayFromMs,
  type BillingDetection,
  type BillingPeriod,
  type BillingCurrency,
  type BillingSettings as BillingSettingsShape,
  type HarnessId,
  type PlanCatalogEntry,
  // @harness-adapters-only: plans are a subscription to a vendor's CLI, a per-adapter fact
  HARNESS_ORDER,
  isAdapterHarness,
} from '@agentistics/core'
import type { AppContext } from '../../lib/app-context'
import { HARNESS_LABELS } from '../../lib/harness'
import { useIsMobile } from '../../hooks/useIsMobile'
import { Drawer } from '../../components/Drawer'
import { DrawerFold } from '../../components/DrawerFold'
import { DatePicker } from '../../components/DatePicker'
import { HarnessMark } from '../../components/sessions/HarnessMark'
import { Checkbox, ConfirmModal, FieldInput, SectionHeader, Select, TabSelect, Toggle, dialogButtonStyle } from './primitives'
import {
  applyPlan,
  catalogPlanName,
  splitTimeline,
  modeLabel,
  currencySymbol,
  formatAmountDisplay,
  formatPrice,
  parseAmountInput,
  describeError,
  draftFromPeriod,
  draftWantsPrice,
  emptyDraft,
  periodFromDraft,
  periodName,
  validateDraft,
  type PeriodDraft,
} from './billingForm'
import { billingNotices, useNoticeSaveState } from '../../lib/billingNotices'
import { BillingAccountList, loginOff, quietRelogin, type BillingRowView } from './AccountRow'
import { ReloginModal } from './ReloginModal'
import { AgentScheduleEditor } from '../../components/AgentScheduleEditor'
import { AUTH_COPY } from '../../lib/accountRelogin'
import {
  accountsNeedingPlan, billingRows, closeBefore, defaultStart, limitsForRow, planOptionsFor, detectedPlanId, planDraftWrites, saveErrorPlace, saveThenClose, scopePeriods, toggleAvailability,
  orphanTimelines, unknownPeriod, upcomingPeriod, withScopePeriods, withoutOrphan, type BillingAccount, type BillingRow, type OrphanTimeline, type SaveError,
} from './accountBilling'
import { createAccountMutator } from './accountMutations'
import { useOpencodeAccounts } from '../../hooks/useOpencodeAccounts'
import { useProviderBalanceAnswer } from '../../hooks/useProviderBalances'
import { opencodeProviderRows } from './opencodeProviderRows'
import AddAccount from './AddAccount'
import { AccountsHarnesses } from './AccountsHarnesses'
import type { HarnessChatStatus } from '../../hooks/useChatHarnesses'
import OpenCodeProviders from './OpenCodeProviders'
import HarnessProvidersSection from './harnessProviders/HarnessProvidersSection'
import { addErrorText } from './addAccountLogic'
import { accountLabelKey, fmtWhen, usePlanLimits } from '../../lib/planLimits'
import { hasMeasuredPace } from '../../lib/usagePlan'
import { PlanLimitBars } from '../../components/PlanLimitMeter'
import { AgentUseSwitches } from '../../components/AgentUseSwitches'
import { agentUseChanges, agentUsePatch, draftOf, sameDraft, unsavedCountText, type AgentUseDraft } from '../../lib/agentUseDraft'

/** The wire shape of `GET /api/billing/plan-prices`. Declared here rather than imported: the web
 *  bundle must never reach into `packages/server`. */
interface ScrapedPlanPrice {
  planId: string
  amount: number
  currency: BillingCurrency
  source: string
}

const newPeriodId = (): string =>
  `bp_${Math.random().toString(16).slice(2, 8)}${Date.now().toString(16).slice(-6)}`

/** `yyyy-MM-dd` for the date picker's max — nobody is billed for the future. */
const today = (): string => localDayFromMs(Date.now()) ?? ''

const priceText = (p: BillingPeriod, pt: boolean): string | null =>
  p.price ? `${formatPrice(p.price.amount, p.price.currency)}${pt ? '/mês' : '/mo'}` : null

/** The old Settings → Billing route: everything it held now lives in Usage → Accounts. */
export default function BillingSettings() {
  return <Navigate to={{ pathname: '/usage', hash: '#contas' }} replace />
}

/** The anchor `/usage#contas` (and every old "adjust limits" / "manage plans" link) lands on. */
export const ACCOUNTS_ANCHOR = 'contas'

/** What `GET /api/accounts` answers. */
interface AccountsBody { accounts?: BillingAccount[]; notInstalled?: string[]; unverified?: string[] }

export function BillingAccountsPanel({ catalog, onCatalogChanged }: { catalog?: readonly HarnessChatStatus[]; /** Given, the "Harnesses" section (install / uninstall) is drawn beside "Add account". */ onCatalogChanged?: () => void } = {}) {
  const ctx = useOutletContext<AppContext>()
  const pt = ctx.lang === 'pt'
  const isMobile = useIsMobile()
  const { hash, key: locationKey } = useLocation()
  const anchorRef = useRef<HTMLDivElement>(null)
  const hiddenList = useSyncExternalStore(signedOutHiddenStore.subscribe, signedOutHiddenStore.get)
  const hiddenSignedOut = useMemo(() => new Set(hiddenList), [hiddenList])
  const [signInError, setSignInError] = useState<{ harness: string; message: string } | null>(null)
  // "Entrar" opens the same "Add account" dialog below — the one in-app login. Never a session.
  const signIn = (harness: string) => { setSignInError(null); accountSignInStore.request(harness) }
  const hideSignedOut = (harness: string) => {
    if (!hiddenList.includes(harness)) signedOutHiddenStore.set([...hiddenList, harness])
  }

  const { limits: planLimits, now: limitsNow, accountLabels, budgets } = usePlanLimits()
  // An answer the Usage entry's intent already brought in is drawn in the FIRST commit (no second pass for the rings).
  const seeded = useRef<AccountsBody | null | undefined>(undefined)
  if (seeded.current === undefined) seeded.current = (takeWarmAccountsBody() as AccountsBody | null | undefined) ?? null
  const [accounts, setAccounts] = useState<BillingAccount[]>(seeded.current?.accounts ?? [])
  // Assistants with no CLI on this machine: their accounts are kept, but not shown as live ones.
  const [notInstalled, setNotInstalled] = useState<readonly string[]>(seeded.current?.notInstalled ?? [])
  // Assistants the server could not check for: listed, with a note saying so.
  const [unverified, setUnverified] = useState<readonly string[]>(seeded.current?.unverified ?? [])
  // The list arrived (a failed fetch never counts): only then may stale `failed` answers be pruned.
  const [accountsLoaded, setAccountsLoaded] = useState(!!seeded.current?.accounts)
  // The first answer arrived, ok or not: the list has its final height, so `#contas` may be scrolled to.
  const [accountsSettled, setAccountsSettled] = useState(!!seeded.current?.accounts)
  // The answer never came or was not ok: say so instead of listing a generic row per assistant.
  const [accountsFailed, setAccountsFailed] = useState(false)
  const [pendingIds, setPending] = useState<Set<string>>(new Set())
  const [failedIds, setFailed] = useState<Set<string>>(new Set())
  const mutator = useRef(createAccountMutator<BillingAccount>((id, body) =>
    fetch(`/api/accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }))).current
  const [relogin, setRelogin] = useState<{ id: string; harness: HarnessId; who: string } | null>(null)
  const [accountsReload, setAccountsReload] = useState(0)
  const reloadAccounts = useCallback(() => { resetUsageWarmup(); setAccountsReload(n => n + 1) }, [])
  const [clearingAuth, setClearingAuth] = useState(false), [clearAuthFailed, setClearAuthFailed] = useState(false)
  /** Takes what beats the login out of THIS account's folder; the user's main settings are not touched. */
  const clearAuthOverride = async (accountId: string) => {
    setClearingAuth(true); setClearAuthFailed(false)
    try {
      const res = await fetch(`/api/accounts/roots/${encodeURIComponent(accountId)}/clear-auth`, { method: 'POST' })
      if (!res.ok) setClearAuthFailed(true)
      else reloadAccounts()
    } catch { setClearAuthFailed(true) }
    finally { setClearingAuth(false) }
  }
  useEffect(() => {
    if (accountsReload === 0 && seeded.current?.accounts) return
    let cancelled = false
    // First read: take the answer the Usage entry's intent (or the page's first render) already asked for.
    const warm = accountsReload === 0 ? takeWarmAccounts() : null
    ;(warm ?? fetch('/api/accounts', { signal: AbortSignal.timeout(15_000) }))
      .then(r => (r.ok ? r.json() : null))
      .then((b: AccountsBody | null) => {
        if (cancelled) return
        setAccounts(b?.accounts ?? [])
        setNotInstalled(b?.notInstalled ?? [])
        setUnverified(b?.unverified ?? [])
        if (b) setAccountsLoaded(true)
        setAccountsFailed(!b)
      })
      .catch(() => { if (!cancelled) setAccountsFailed(true) })
      .finally(() => { if (!cancelled) setAccountsSettled(true) })
    return () => { cancelled = true }
  }, [accountsReload])

  // `/usage#contas` (and every redirect to it) lands on the list. The list is under the charts and
  // both load late, so scroll once the accounts answered, then follow the anchor briefly while the
  // charts above settle — and stop the moment the reader scrolls, types or touches anything.
  useEffect(() => {
    if (hash !== `#${ACCOUNTS_ANCHOR}` || !accountsSettled) return
    const el = anchorRef.current
    if (!el) return
    let stopped = false
    const go = () => { if (!stopped) el.scrollIntoView?.({ block: 'start' }) }
    const raf = requestAnimationFrame(go)
    const timers = [400, 1200].map(ms => setTimeout(go, ms))
    const stop = () => { stopped = true }
    const events = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const
    for (const e of events) window.addEventListener(e, stop, { passive: true, capture: true })
    return () => {
      stopped = true
      cancelAnimationFrame(raf)
      timers.forEach(clearTimeout)
      for (const e of events) window.removeEventListener(e, stop, { capture: true })
    }
  }, [hash, locationKey, accountsSettled])

  // Plans are an ADAPTER fact (a subscription to a vendor's CLI): the native harness has none. An
  // assistant is listed when it has sessions here or a signed-in account.
  const harnesses: HarnessId[] = useMemo(() => {
    const present = new Set<HarnessId>([...(ctx.data.harnesses ?? []).filter(isAdapterHarness), ...accounts.map(a => a.harness)])
    if (present.size === 0) present.add('claude')
    return HARNESS_ORDER.filter(h => present.has(h)) // @harness-adapters-only: plans are a per-adapter fact
  }, [ctx.data.harnesses, accounts])

  const installedHarnesses = useMemo(() => harnesses.filter(h => !notInstalled.includes(h)), [harnesses, notInstalled])
  const needPlan = useMemo(() => accountsNeedingPlan(accounts, ctx.billing, installedHarnesses), [accounts, ctx.billing, installedHarnesses])
  const noticeState = useNoticeSaveState()
  useEffect(() => {
    if (accountsLoaded) billingNotices.prune(new Set(needPlan.map(a => accountLabelKey(a.harness, a.id))))
  }, [accountsLoaded, needPlan])

  const [detections, setDetections] = useState<BillingDetection[]>([])
  /** The plan the editor would be prefilled with, named — so a row says "detected, confirm", never a bare "No plan". */
  const detectedName = useCallback((r: BillingRow): string | null => {
    const entry = r.signedOut ? undefined : findPlan(detectedPlanId(r.harness, r.account, detections))
    return entry ? catalogPlanName(entry, pt ? 'pt' : 'en') : null
  }, [detections, pt])

  // Until /api/accounts answered there is no account to list: billingRows would fall back to ONE generic
  // row per assistant, which reads as the real accounts and is not. Nothing is listed until they arrive.
  const allRows: BillingRowView[] = useMemo(() => !accountsSettled ? [] : billingRows(accounts, ctx.billing, harnesses, h => HARNESS_LABELS[h] ?? h, pt, accountLabels).map(r => {
    const periods = scopePeriods(ctx.billing, r.scope)
    const cur = splitTimeline(sortPeriods(periods), today()).current
    const next = cur ? null : upcomingPeriod(periods, today())
    return {
      ...r,
      plan: cur ? { name: periodName(cur, ctx.lang) || modeLabel(cur.mode, pt ? 'pt' : 'en'), price: priceText(cur, pt), mode: cur.mode } : null,
      starts: next ? fmtDay(next.from) : null,
      detected: cur || next ? null : detectedName(r),
      problem: validateTimeline({ periods }).size > 0,
      limits: limitsForRow(planLimits, r),
    }
  }), [accountsSettled, accounts, ctx.billing, harnesses, pt, planLimits, accountLabels, detectedName])

  const rows = useMemo(() => allRows.filter(r => !notInstalled.includes(r.harness))
    .map(r => unverified.includes(r.harness) ? { ...r, installUnverified: true } : r), [allRows, notInstalled, unverified])
  // Every row, the hidden ones included: an uninstalled assistant's plan is not a stray one to delete.
  const orphans = useMemo(() => orphanTimelines(ctx.billing, allRows), [ctx.billing, allRows])

  // Each provider configured for OpenCode is an account here too.
  const opencodeListed = accountsSettled && installedHarnesses.includes('opencode')
  const opencodeConnected = useOpencodeAccounts(opencodeListed, accountsReload)
  const opencodeBalances = useProviderBalanceAnswer(opencodeListed, accountsReload)
  const providerRows = useMemo(
    () => opencodeListed ? opencodeProviderRows(opencodeConnected ?? [], opencodeBalances, pt, rows.some(r => r.harness === 'opencode' && !r.signedOut))
      .map(r => unverified.includes('opencode') ? { ...r, installUnverified: true as const } : r) : [],
    [opencodeListed, opencodeConnected, opencodeBalances, pt, rows, unverified],
  )
  /** An orphan in words: whose it was, and the plan it holds (in force, else the latest). */
  const orphanText = (o: OrphanTimeline): string => {
    const sorted = sortPeriods(o.periods)
    const p = splitTimeline(sorted, today()).current ?? sorted[sorted.length - 1]
    const plan = p ? periodName(p, ctx.lang) || modeLabel(p.mode, pt ? 'pt' : 'en') : ''
    const who = o.harness ? (HARNESS_LABELS[o.harness] ?? o.harness) : (pt ? 'Conta' : 'Account')
    const which = o.kind === 'default' ? (pt ? 'padrão' : 'default') : (pt ? 'conta removida' : 'removed account')
    return `${who} (${which})${plan ? ` · ${plan}` : ''}`
  }

  const toggleAccount = async (a: BillingAccount) => {
    if (mutator.has(a.id)) return
    const k = accountLabelKey(a.harness, a.id)
    setPending(h => new Set(h).add(k))
    const res = await toggleAvailability(mutator, a)
    setPending(h => { const n = new Set(h); n.delete(k); return n })
    if (res.status === 'ok') {
      setAccounts(h => h.map(x => x.id === a.id && x.harness === a.harness ? { ...x, ...res.account, agentUse: res.account.agentUse } : x))
      setFailed(h => { const n = new Set(h); n.delete(k); return n })
    } else if (res.status === 'failed') setFailed(h => new Set(h).add(k))
  }

  // ── the one editor ──────────────────────────────────────────────────────────────────────────
  const [editKey, setEditKey] = useState<string | null>(null)
  const row = editKey ? rows.find(r => r.key === editKey) ?? null : null
  const periods = useMemo(() => (row ? sortPeriods(scopePeriods(ctx.billing, row.scope)) : []), [row, ctx.billing])
  const { current, history } = useMemo(() => splitTimeline(periods, today()), [periods])
  const timelineErrors = useMemo(() => validateTimeline({ periods }), [periods])

  const [draft, setDraft] = useState<PeriodDraft | null>(null)
  // What the drawer opened WITH, so "unsaved changes" means changes — not merely "a drawer is open".
  const [origin, setOrigin] = useState('')
  const [nick, setNick] = useState('')
  const [showErrors, setShowErrors] = useState(false)
  const [saveError, setSaveError] = useState<SaveError | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<BillingPeriod | null>(null)
  const [confirmOrphan, setConfirmOrphan] = useState<OrphanTimeline | null>(null)
  const [confirmRemoveAccount, setConfirmRemoveAccount] = useState<BillingAccount | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [planPrices, setPlanPrices] = useState<ScrapedPlanPrice[]>([])
  /**
   * "I changed plan", folded into the plan picker: choosing ANOTHER plan while the one in force is
   * open starts a new period today and, on save, closes the old one the day before (or replaces
   * it if it also started today), leaving neither a gap nor an overlap.
   */
  const [changingFrom, setChangingFrom] = useState<BillingPeriod | null>(null)
  const [seededFrom, setSeededFrom] = useState<string | null>(null)

  // Live vendor prices: best-effort; nothing simply means the built-in catalog stands.
  useEffect(() => {
    let cancelled = false
    fetch('/api/billing/plan-prices')
      .then(r => (r.ok ? r.json() : null))
      .then((body: { prices?: ScrapedPlanPrice[] } | null) => { if (!cancelled) setPlanPrices(body?.prices ?? []) })
      .catch(() => { /* the catalog is the floor */ })
    return () => { cancelled = true }
  }, [])
  // Detection only pre-selects a plan in the editor. A failure is silent: everything works by hand.
  useEffect(() => {
    let cancelled = false
    fetch('/api/billing/detect')
      .then(r => (r.ok ? r.json() : null))
      .then((body: { detections?: BillingDetection[] } | null) => { if (!cancelled) setDetections(body?.detections ?? []) })
      .catch(() => { /* by hand */ })
    return () => { cancelled = true }
  }, [])

  const livePrice = useCallback((planId: string) => planPrices.find(p => p.planId === planId) ?? null, [planPrices])
  /** A catalog entry with today's vendor price in place of the compiled-in one, when one was read. */
  const withLive = useCallback((entry: PlanCatalogEntry): PlanCatalogEntry => {
    const live = livePrice(entry.id)
    return live ? { ...entry, monthly: { amount: live.amount, currency: live.currency, verifiedAt: today(), source: live.source } } : entry
  }, [livePrice])

  const openDraft = (next: PeriodDraft, nickname: string) => {
    setDraft(next)
    setNick(nickname)
    setOrigin(JSON.stringify([next, nickname]))
    setShowErrors(false)
    setSaveError(null)
    setChangingFrom(null)
  }
  const openRow = (r: BillingRowView) => {
    const own = sortPeriods(scopePeriods(ctx.billing, r.scope))
    const cur = splitTimeline(own, today()).current
    setEditKey(r.key)
    setSeededFrom(null)
    if (cur) { openDraft(draftFromPeriod(cur), r.account?.nickname ?? ''); return }
    // A plan that starts later is still the plan: open IT (where it can be edited or removed), not a blank one.
    const next = upcomingPeriod(own, today())
    if (next) { openDraft(draftFromPeriod(next), r.account?.nickname ?? ''); return }
    // Nothing in force: pre-select what the assistant reported, else what detection found.
    const detection = detections.find(d => d.harness === r.harness && d.source !== 'none' && d.mode !== 'unknown')
    const planId = detectedPlanId(r.harness, r.account, detections)
    const entry = planId ? findPlan(planId) : undefined
    const start = { ...emptyDraft(), from: defaultStart(own, today()), ongoing: true }
    openDraft(entry ? applyPlan(start, withLive(entry)) : start, r.account?.nickname ?? '')
    if (entry && !r.account?.plan && detection) setSeededFrom(pt ? detection.evidencePt : detection.evidenceEn)
  }
  const [folds, setFolds] = useState({ limits: false, plan: false, nickname: false })
  const toggleFold = (k: 'limits' | 'plan' | 'nickname') => setFolds(f => ({ ...f, [k]: !f[k] }))
  const close = () => { setEditKey(null); setDraft(null); setChangingFrom(null); setAgentEdit(null); setFolds({ limits: false, plan: false, nickname: false }) }
  // The drawer's ONE agent-use draft (the two switches + the schedule). It is saved by the drawer's
  // single Save, together with the plan and the nickname — never on its own, never on a click.
  const [agentEdit, setAgentEdit] = useState<{ key: string; draft: AgentUseDraft } | null>(null)
  const agentSaved = useMemo(() => (row?.account?.id ? draftOf(row.account) : null), [row?.account])
  const agentDraft: AgentUseDraft | null = agentSaved && agentEdit?.key === editKey ? agentEdit.draft : agentSaved
  const agentDirty = agentSaved !== null && agentDraft !== null && !sameDraft(agentSaved, agentDraft)
  const setAgentDraft = (next: AgentUseDraft) => { if (editKey) setAgentEdit({ key: editKey, draft: next }) }
  const planNickDirty = draft !== null && JSON.stringify([draft, nick]) !== origin
  const dirty = planNickDirty || agentDirty
  /** WHAT is unsaved, in words, for the "Sair sem salvar?" dialog. */
  const unsavedChanges = (): string[] => {
    const out: string[] = []
    const a = row?.account
    if (a && nick.trim() !== (a.nickname ?? '')) out.push(`${pt ? 'Apelido' : 'Nickname'}: ${a.nickname || (pt ? '(nenhum)' : '(none)')} → ${nick.trim() || (pt ? '(nenhum)' : '(none)')}`)
    const before = (JSON.parse(origin || '[null]') as [PeriodDraft | null])[0]
    if (draft && planDraftWrites(draft, before)) out.push(pt ? 'Plano: dados alterados' : 'Plan: details changed')
    if (agentSaved && agentDraft) out.push(...agentUseChanges(agentSaved, agentDraft, pt ? 'pt' : 'en'))
    return out
  }

  const pickPlan = (planId: string) => {
    const entry = findPlan(planId)
    if (!entry || !draft) return
    if (current && draft.id === current.id && planId !== current.planId) {
      setChangingFrom(current)
      setDraft(applyPlan({ ...emptyDraft(), from: today(), ongoing: true }, withLive(entry)))
      return
    }
    if (changingFrom && planId === changingFrom.planId) {
      setChangingFrom(null)
      setDraft(draftFromPeriod(changingFrom))
      return
    }
    // A price the previous pick filled in is not one the user typed: the new pick replaces it.
    const prev = draft.planId ? findPlan(draft.planId) : undefined
    const prevAmount = prev ? (livePrice(prev.id)?.amount ?? prev.monthly?.amount) : undefined
    const base = prevAmount !== undefined && draft.amount === String(prevAmount) ? { ...draft, amount: '' } : draft
    setDraft(applyPlan(base, withLive(entry)))
  }

  /** The timeline the draft joins: with a plan change, the plan in force already closed at the seam. */
  const others = useMemo(() => (changingFrom && draft ? closeBefore(periods, changingFrom.id, draft.from) : periods), [periods, changingFrom, draft])
  const draftErrors = useMemo(() => (draft ? validateDraft(draft, others, newPeriodId) : []), [draft, others])
  const errorFor = (codes: string[]): string | null => {
    if (!showErrors) return null
    const hit = draftErrors.find(e => codes.includes(e.code))
    if (!hit) return null
    const other = hit.code === 'overlap' ? others.find(p => p.id === (hit as { withId: string }).withId) : undefined
    return describeError(hit, pt ? 'pt' : 'en', other ? periodName(other, ctx.lang) : undefined)
  }

  /** Every plan write: the row's own scope, tracked while its account still needs a plan. */
  const writePeriods = useCallback(async (next: BillingPeriod[]): Promise<boolean> => {
    if (!row) return false
    const scope = row.scope
    const change = (cur: BillingSettingsShape): BillingSettingsShape => withScopePeriods(cur, scope, next)
    setSaveError(null)
    const tracked = row.account !== null && needPlan.some(a => a.id === row.account!.id && a.harness === row.harness) ? row.key : null
    let ok: boolean
    if (tracked) {
      billingNotices.mark(tracked, 'saving')
      ok = await ctx.saveBilling(change).then(() => true, () => false)
      if (ok) billingNotices.clear(tracked); else billingNotices.mark(tracked, 'failed')
    } else ok = await ctx.saveBilling(change).then(() => true, () => false)
    if (!ok) setSaveError({ msg: pt ? 'Não foi possível salvar. Tente de novo.' : 'Could not save. Try again.', id: tracked })
    return ok
  }, [row, needPlan, ctx, pt])

  /** The nickname and the agent-use draft go in ONE request: the drawer has one Save, so one write. */
  const saveNickname = async (): Promise<boolean> => {
    const a = row?.account
    if (!a) return true
    const nickChanged = nick.trim() !== (a.nickname ?? '')
    const agent = agentSaved && agentDraft ? agentUsePatch(agentSaved, agentDraft) : null
    if (!nickChanged && !agent) return true
    const res = await mutator.patch(a.id, { ...(nickChanged ? { nickname: nick.trim() } : {}), ...(agent ?? {}) })
    if (res.status !== 'ok') {
      setSaveError({ msg: pt ? 'Não foi possível salvar. Tente de novo.' : 'Could not save. Try again.', id: null })
      return false
    }
    setAccounts(h => h.map(x => x.id === a.id ? { ...x, ...res.account, agentSchedule: res.account.agentSchedule, agentUse: res.account.agentUse } : x))
    setAgentEdit(null)
    return true
  }

  const save = async () => {
    if (!draft || !row) return
    const planChanged = planDraftWrites(draft, (JSON.parse(origin || '[null]') as [PeriodDraft | null])[0])
    // The button is never disabled: pressing it reveals what is missing instead.
    if (planChanged && draftErrors.length > 0) { setShowErrors(true); return }
    if (!(await saveNickname())) return
    if (!planChanged) { close(); return }
    const period = periodFromDraft(draft, newPeriodId)
    const rest = others.filter(p => p.id !== period.id)
    await saveThenClose(() => writePeriods([...rest, period]), close)
  }
  /** "Not sure yet": the account prices as `unknown` (N/A, never 0) until a plan is registered. */
  const notSure = async () => {
    if (!row?.account) return
    await saveThenClose(() => writePeriods([unknownPeriod(today(), newPeriodId)]), close)
  }

  const catalogOptions = useMemo(() => (row ? planOptionsFor(row.harness, current?.planId) : []).map(entry => {
    const price = livePrice(entry.id) ?? entry.monthly
    return {
      value: entry.id, label: catalogPlanName(entry, pt ? 'pt' : 'en'),
      hint: price ? `${formatPrice(price.amount, price.currency)}/${pt ? 'mês' : 'mo'}` : (pt ? 'sem valor publicado' : 'no published price'),
    }
  }), [row, pt, livePrice, current?.planId])
  const selectedEntry = draft?.planId ? findPlan(draft.planId) : undefined
  const errPlace = saveErrorPlace(saveError, noticeState, draft !== null)
  const editingPast = draft !== null && draft.id !== '' && draft.id !== current?.id
  const editedPeriod = draft && draft.id !== '' ? periods.find(p => p.id === draft.id) ?? null : null
  const planFoldHint = selectedEntry ? catalogPlanName(selectedEntry, pt ? 'pt' : 'en') : (draft?.label || undefined)
  const L = { fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 } as const

  // The one useful part of the old "Plan" page, kept per account: the sustainable parallel count.
  const pace = row ? budgets.find(b => b.harness === row.harness && (b.account ?? 'default') === (row.account?.id || 'default')) ?? null : null

  return (
    <div id={ACCOUNTS_ANCHOR} ref={anchorRef} data-usage-accounts style={{ scrollMarginTop: 72 }}>
      <SectionHeader label={pt ? 'Contas' : 'Accounts'} />
      {!accountsSettled && <div data-accounts-loading role="status" style={{ padding: '14px 2px', fontSize: 12.5, color: 'var(--text-tertiary)' }}>{pt ? 'Carregando contas…' : 'Loading accounts…'}</div>}
      {accountsSettled && accountsFailed && (
        <div data-accounts-error role="alert" style={{ padding: '14px 2px', fontSize: 12.5, color: 'var(--accent-red)', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span>{pt ? 'Não foi possível carregar as contas.' : 'Could not load the accounts.'}</span>
          <button type="button" data-accounts-retry onClick={() => { setAccountsSettled(false); reloadAccounts() }}
            style={{ minHeight: 32, padding: '4px 12px', fontSize: 12.5, cursor: 'pointer' }}>{pt ? 'Tentar de novo' : 'Try again'}</button>
        </div>
      )}
      {accountsSettled && !accountsFailed && <BillingAccountList lang={ctx.lang} rows={rows} now={limitsNow} pendingIds={pendingIds} failedIds={failedIds} limitsReady={planLimits !== null}
        selectedKey={editKey} onToggle={a => { void toggleAccount(a) }} onEdit={openRow}
        onSignIn={signIn} signingIn={null} signInError={signInError} providers={providerRows}
        hiddenSignedOut={hiddenSignedOut} onHideSignedOut={hideSignedOut}
        onRelogin={r => { if (r.account) setRelogin({ id: r.account.id, harness: r.harness, who: r.title }) }} />}
      {relogin && (
        <ReloginModal accountId={relogin.id} harness={relogin.harness} who={relogin.who} lang={pt ? 'pt' : 'en'}
          onClose={() => { setRelogin(null); reloadAccounts() }} onDone={() => reloadAccounts()} />
      )}
      <AddAccount lang={ctx.lang} harnesses={harnesses} catalog={catalog} onBound={reloadAccounts} />
      {onCatalogChanged && catalog && <AccountsHarnesses lang={ctx.lang} catalog={catalog} onChanged={onCatalogChanged} />}
      <HarnessProvidersSection lang={ctx.lang} fallback={<OpenCodeProviders lang={ctx.lang} show={harnesses.includes('opencode')} onChanged={reloadAccounts} />} />
      {removeError && <div role="alert" style={{ margin: '0 0 10px', fontSize: 12, color: 'var(--accent-red)' }}>{removeError}</div>}

      {/* Accounts that load late must not list every account timeline as stray for a moment. */}
      {accountsSettled && !accountsFailed && orphans.length > 0 && (
        <div data-orphan-plans style={{ marginTop: 6, marginBottom: 14 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 4 }}>
            {pt ? 'Planos de contas que não aparecem mais' : 'Plans of accounts no longer listed'}
          </div>
          <p style={{ margin: '0 0 8px', fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: 1.5 }}>
            {pt
              ? 'Ficaram guardados de uma conta que saiu da lista (removida, desconectada ou que o assistente não identifica mais). Nenhuma linha acima os edita; remova o que não vale mais.'
              : 'Kept from an account that left the list (removed, signed out, or no longer identified by the assistant). No row above edits them; remove what no longer applies.'}
          </p>
          <div role="list" style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', overflow: 'hidden' }}>
            {orphans.map((o, i) => (
              <div role="listitem" key={o.key} data-orphan-plan={o.key} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px 8px 14px', borderTop: i ? '1px solid var(--border)' : undefined, minHeight: isMobile ? 44 : undefined }}>
                {o.harness && <HarnessMark harness={o.harness} size={18} />}
                <span style={{ minWidth: 0, flex: 1, fontSize: 12, color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>{orphanText(o)}</span>
                <button data-agx-write type="button" onClick={() => setConfirmOrphan(o)} style={{ ...iconBtn, color: 'var(--accent-red)' }}
                  title={pt ? 'Remover' : 'Remove'} aria-label={`${pt ? 'Remover' : 'Remove'} · ${orphanText(o)}`}><Trash2 size={14} /></button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div data-usage-billing style={{ marginTop: 24 }}>
        {/* An explanation, not a place: there is no Billing tab any more, so the heading says what it explains. */}
        <SectionHeader label={pt ? 'Planos e custo' : 'Plans and cost'} />
        <p style={{ fontSize: 12.5, color: 'var(--text-tertiary)', lineHeight: 1.55, margin: '0 0 14px' }}>
          {pt
            ? 'Todo custo no app é uma estimativa a preço de API até você cadastrar o plano de cada conta (no lápis da linha) — aí ele passa a refletir o que você realmente paga. Os agentes só usam as contas com “Agentes” ligado. Tudo fica nesta máquina.'
            : 'Every cost in the app is an API-price estimate until you register each account’s plan (the row’s pencil) — then it reflects what you actually pay. Agents only use accounts with “Agents” on. It all stays on this machine.'}
        </p>
      </div>

      {errPlace === 'page' && saveError && (
        <div role="alert" style={{ marginTop: 10, fontSize: 12, color: 'var(--accent-red)' }}>{saveError.msg}</div>
      )}

      <Drawer open={draft !== null && row !== null} variant="account" title={row?.title ?? ''} onClose={close} lang={pt ? 'pt' : 'en'} dirty={dirty}
        leave={dirty ? { who: row?.title ?? '', changes: unsavedChanges(), onSave: () => { void save() } } : undefined}
        footer={
          <div data-drawer-footer style={{ display: 'flex', gap: 8, width: '100%', flexDirection: 'row', alignItems: 'center' }}>
            {dirty && !isMobile && <span data-drawer-unsaved style={{ flex: 1, fontSize: 12, color: 'var(--anthropic-orange-light)' }}>{unsavedCountText(unsavedChanges().length, pt ? 'pt' : 'en')}</span>}
            <button type="button" data-drawer-discard style={{ ...dialogButtonStyle('secondary', isMobile), flex: 1 }} onClick={close}>
              {pt ? 'Descartar' : 'Discard'}
            </button>
            <button data-agx-write type="button" style={{ ...dialogButtonStyle('primary', isMobile), flex: 1 }} onClick={() => { void save() }}>{pt ? 'Salvar' : 'Save'}</button>
          </div>
        }>
        {draft && row && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16, minWidth: 0 }}>
              <HarnessMark harness={row.harness} size={22} />
              <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{row.sub || row.title}</span>
            </div>
            {!current && row.account && (
              <button data-agx-write type="button" data-not-sure onClick={() => { void notSure() }} style={{ border: 0, background: 'transparent', padding: 0, margin: '0 0 12px', font: 'inherit', fontSize: 12.5, color: 'var(--anthropic-orange)', cursor: 'pointer', textDecoration: 'underline' }}>
                {pt ? 'Não sei agora' : 'Not sure yet'}
              </button>
            )}
            {errPlace === 'drawer' && saveError && <div role="alert" style={{ marginBottom: 10, fontSize: 12, color: 'var(--accent-red)' }}>{saveError.msg}</div>}
            {row.account && loginOff(row) && (() => {
              const a = AUTH_COPY(pt)
              const acct = row.account
              return (
                <div role="alert" data-account-drawer-login={acct.login} style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 16, padding: '12px 14px', borderRadius: 'var(--radius-lg)', border: '1px solid color-mix(in srgb, var(--accent-red) 45%, var(--border))', background: 'color-mix(in srgb, var(--accent-red) 8%, var(--bg-card))' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13.5, fontWeight: 700, color: 'var(--accent-red)' }}>
                    <KeyRound size={15} aria-hidden />{acct.login === 'expired' ? a.expired(row.title) : a.signedOut(row.title)}
                  </div>
                  <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
                    {acct.relogin ? (acct.login === 'expired' ? a.drawerExpired : a.drawerSignedOut) : a.drawerNoRelogin}
                  </p>
                  {acct.relogin && (
                    <button data-agx-write type="button" data-account-drawer-relogin onClick={() => setRelogin({ id: acct.id, harness: row.harness, who: row.title })}
                      style={{ ...dialogButtonStyle('primary', isMobile), alignSelf: isMobile ? 'stretch' : 'flex-start', gap: 8 }}>
                      <KeyRound size={15} aria-hidden />{a.relogin}
                    </button>
                  )}
                </div>
              )
            })()}
            {row.account?.authOverride && (() => {
              const a = AUTH_COPY(pt)
              const acct = row.account
              const over = acct.authOverride!
              return (
                <div role="alert" data-account-drawer-auth-override style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 16, padding: '12px 14px', borderRadius: 'var(--radius-lg)', border: '1px solid color-mix(in srgb, var(--accent-red) 45%, var(--border))', background: 'color-mix(in srgb, var(--accent-red) 8%, var(--bg-card))' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13.5, fontWeight: 700, color: 'var(--accent-red)' }}>
                    <KeyRound size={15} aria-hidden />{a.overridden(row.title)}
                  </div>
                  {over.root.length > 0 && <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>{a.overriddenRoot(over.root.join(', '))}</p>}
                  {over.server.length > 0 && <p data-account-auth-server style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>{a.overriddenServer(over.server.join(', '))}</p>}
                  {over.root.length > 0 && (
                    <button data-agx-write type="button" data-account-clear-auth disabled={clearingAuth} onClick={() => { void clearAuthOverride(acct.id) }}
                      style={{ ...dialogButtonStyle('primary', isMobile, clearingAuth), alignSelf: isMobile ? 'stretch' : 'flex-start' }}>
                      {a.clearOverride}
                    </button>
                  )}
                  {clearAuthFailed && <p style={{ margin: 0, fontSize: 12.5, color: 'var(--accent-red)' }}>{a.clearFailed}</p>}
                </div>
              )
            })()}
            {row.account && quietRelogin(row) && (
              <div style={{ marginBottom: 12 }}>
                <button data-agx-write type="button" data-account-drawer-relogin-quiet onClick={() => setRelogin({ id: row.account!.id, harness: row.harness, who: row.title })}
                  style={{ ...dialogButtonStyle('secondary', isMobile), alignSelf: 'flex-start', gap: 8 }}>
                  <KeyRound size={15} aria-hidden />{AUTH_COPY(pt).relogin}
                </button>
              </div>
            )}
            {row.account && row.account.id && agentDraft && (
              <div data-account-agents style={{ marginBottom: 14, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                <span style={L}>{pt ? 'Uso por agentes' : 'Agent use'}</span>
                <AgentUseSwitches enabled={agentDraft.enabled} override={agentDraft.override} view={row.account.agentUse}
                  onEnabled={enabled => setAgentDraft({ ...agentDraft, enabled })} onOverride={override => setAgentDraft({ ...agentDraft, override })}
                  lang={pt ? 'pt' : 'en'} isMobile={isMobile} who={row.title} />
                <span style={{ ...L, marginTop: 18 }}>{pt ? 'Quando os agentes podem usar' : 'When agents may use it'}</span>
                <div data-account-schedule style={{ minWidth: 0 }}>
                  <AgentScheduleEditor draft={agentDraft.schedule} onChange={schedule => setAgentDraft({ ...agentDraft, schedule })} who={row.title}
                    view={row.account.agentUse} lang={ctx.lang} isMobile={isMobile} muted={!agentDraft.enabled || agentDraft.override} overridden={agentDraft.enabled && agentDraft.override} />
                </div>
              </div>
            )}
            {timelineErrors.size > 0 && (
              <div role="alert" style={{ display: 'flex', gap: 9, alignItems: 'flex-start', marginBottom: 14, padding: '10px 12px', borderRadius: 'var(--radius-lg)', border: '1px solid var(--accent-red)' }}>
                <AlertTriangle size={15} style={{ color: 'var(--accent-red)', flexShrink: 0, marginTop: 1 }} />
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                  {pt
                    ? 'Há períodos com problema abaixo. Enquanto não forem corrigidos, o custo do plano desta conta não pode ser calculado — dois planos no mesmo dia cobrariam esse dia duas vezes.'
                    : 'Some periods below have problems. Until they are fixed this account’s plan cost cannot be computed — two plans on the same day would charge that day twice.'}
                </div>
              </div>
            )}
            <div data-account-folds style={{ marginTop: 6, marginBottom: 14 }}>
              <DrawerFold id="limits" label={pt ? 'Limites de gasto' : 'Spend limits'} hint={pt ? 'opcional' : 'optional'}
                open={folds.limits} onToggle={() => toggleFold('limits')}>
            {row.limits && <div data-account-limits style={{ marginBottom: 12 }}><PlanLimitBars limits={row.limits} now={limitsNow} lang={ctx.lang} /></div>}
            {pace && hasMeasuredPace(pace) && (
              <p data-account-pace style={{ margin: '0 0 14px', fontSize: 12, color: 'var(--text-secondary)' }}>
                {pt
                  ? `Paralelo recomendado: ${pace.suggestedParallel} · em execução: ${pace.liveSessions.length}`
                  : `Recommended parallel: ${pace.suggestedParallel} · running: ${pace.liveSessions.length}`}
                {pace.pauseUntil !== undefined && pace.pauseUntil > limitsNow && ` · ${pt ? 'pausar até' : 'pause until'} ${fmtWhen(pace.pauseUntil, limitsNow, ctx.lang)}`}
              </p>
            )}
                {!(row.limits || (pace && hasMeasuredPace(pace))) && (
                  <p data-account-limits-empty style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--text-tertiary)', lineHeight: 1.5 }}>
                    {pt ? 'Sem leitura de limites desta conta ainda. A cota por dia fica no editor de dias acima (“Gastar no máximo”).' : 'No limit reading for this account yet. The per-day cap lives in the day editor above (“Spend at most”).'}
                  </p>
                )}
              </DrawerFold>
              <DrawerFold id="plan" label={pt ? 'Plano' : 'Plan'} hint={planFoldHint}
                open={folds.plan} onToggle={() => toggleFold('plan')} forceOpen={showErrors && draftErrors.length > 0}>
            {editingPast && (
              <div style={{ fontSize: 12, color: 'var(--text-tertiary)', margin: '0 0 10px' }}>
                {editedPeriod && editedPeriod.from > today()
                  ? (pt ? `Este plano começa em ${fmtDay(editedPeriod.from)}.` : `This plan starts ${fmtDay(editedPeriod.from)}.`)
                  : (pt ? 'Editando um plano anterior.' : 'Editing an earlier plan.')}{' '}
                <button type="button" style={linkBtn} onClick={() => current ? openDraft(draftFromPeriod(current), nick) : openRow(row)}>
                  {pt ? 'voltar ao plano atual' : 'back to the current plan'}
                </button>
              </div>
            )}
            <div style={{ marginBottom: 14 }}>
              <div style={L}>{pt ? 'Plano' : 'Plan'}</div>
              <Select write value={draft.planId} onChange={pickPlan} options={catalogOptions} placeholder={pt ? 'Escolha um plano' : 'Choose a plan'}
                searchable searchPlaceholder={pt ? 'Buscar plano…' : 'Search plans…'} />
              <FieldError text={errorFor(['missing_plan'])} />
              {seededFrom && (
                <div style={{ display: 'flex', gap: 6, fontSize: 11, color: 'var(--text-tertiary)', marginTop: 6, lineHeight: 1.5 }}>
                  <Sparkles size={12} style={{ flexShrink: 0, marginTop: 2 }} />{seededFrom}
                </div>
              )}
              {changingFrom && (
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 6, lineHeight: 1.5 }}>
                  {draft.from === changingFrom.from
                    ? (pt ? 'Troca de plano: substitui o plano de hoje.' : 'Plan change: replaces today’s plan.')
                    : (pt
                        ? `Troca de plano: ${periodName(changingFrom, 'pt') || modeLabel(changingFrom.mode, 'pt')} termina na véspera da data de início abaixo.`
                        : `Plan change: ${periodName(changingFrom, 'en') || modeLabel(changingFrom.mode, 'en')} ends the day before the start date below.`)}
                </div>
              )}
              {/* Provenance, always: a prefilled amount with no stated origin reads as invented. */}
              {selectedEntry && livePrice(selectedEntry.id) && (
                <div style={{ fontSize: 11, color: 'var(--accent-green, #22c55e)', marginTop: 6, lineHeight: 1.5 }}>
                  {pt
                    ? `Valor lido hoje de ${livePrice(selectedEntry.id)!.source}. Confirme na sua fatura — cobrança anual, plano antigo ou imposto podem mudar o número.`
                    : `Read today from ${livePrice(selectedEntry.id)!.source}. Confirm against your invoice — annual billing, a grandfathered plan or tax can change it.`}
                </div>
              )}
              {selectedEntry && !livePrice(selectedEntry.id) && selectedEntry.monthly && (
                <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 6, lineHeight: 1.5 }}>
                  {pt
                    ? `Preço de tabela de ${fmtDay(selectedEntry.monthly.verifiedAt)}.`
                    : `List price as of ${fmtDay(selectedEntry.monthly.verifiedAt)}.`}
                </div>
              )}
            </div>

            {draft.planId === 'other' && (
              <>
                <FieldInput label={pt ? 'Nome do plano' : 'Plan name'} value={draft.label}
                  onChange={v => setDraft(d => (d ? { ...d, label: v } : d))} placeholder={pt ? 'Ex.: gateway da empresa' : 'e.g. company gateway'} />
                <FieldError text={errorFor(['missing_label'])} />
              </>
            )}

            {draft.planId !== '' && draftWantsPrice(draft) && (
              <>
                <MoneyField label={pt ? 'Valor por mês' : 'Amount per month'}
                  sub={pt ? 'O que aparece na sua fatura.' : 'What your invoice says.'}
                  amount={draft.amount} currency={draft.currency} monthSuffix={pt ? '/mês' : '/mo'}
                  onAmountChange={v => setDraft(d => (d ? { ...d, amount: v } : d))}
                  onCurrencyChange={c => setDraft(d => (d ? { ...d, currency: c } : d))} />
                <FieldError text={errorFor(['missing_price', 'non_positive_price', 'price_on_non_subscription'])} />
              </>
            )}

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
              <DateField label={pt ? 'Começou em' : 'Started on'} value={draft.from} lang={pt ? 'pt' : 'en'}
                onChange={v => setDraft(d => (d ? { ...d, from: v } : d))} />
              {!draft.ongoing && (
                <DateField label={pt ? 'Terminou em' : 'Ended on'} value={draft.to} lang={pt ? 'pt' : 'en'}
                  onChange={v => setDraft(d => (d ? { ...d, to: v } : d))} />
              )}
            </div>
            <FieldError text={errorFor(['missing_from', 'bad_day', 'inverted_range'])} />
            <div style={{ marginBottom: 12 }}>
              <Checkbox write checked={draft.ongoing} onChange={v => setDraft(d => (d ? { ...d, ongoing: v } : d))}
                label={pt ? 'Ainda pago este plano' : 'I still pay for this plan'} />
            </div>
            <FieldError text={errorFor(['overlap'])} />

            {/* Every STORED period can be removed from where it is open — the one in force, one that starts
                later, an earlier one, a "not sure yet" one. Only a draft that was never saved has nothing to remove. */}
            {editedPeriod && (
              <button data-agx-write type="button" style={{ ...linkBtn, color: 'var(--accent-red)' }} onClick={() => setConfirmDelete(editedPeriod)}>
                {pt ? 'Remover este plano' : 'Remove this plan'}
              </button>
            )}

            {history.length > 0 && (
              <div style={{ marginTop: 16, border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', overflow: 'hidden' }}>
                <div style={{ padding: '9px 14px', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', background: 'var(--bg-elevated)' }}>
                  {pt ? `Planos anteriores (${history.length})` : `Earlier plans (${history.length})`}
                </div>
                {history.map(p => (
                  <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px 8px 14px', borderTop: '1px solid var(--border)', background: draft.id === p.id ? 'var(--bg-elevated)' : undefined }}>
                    {/* On a phone the dates take their own line: name, price, range and two icons do not fit one. */}
                    <div style={{ minWidth: 0, flex: 1, fontSize: 12, color: 'var(--text-tertiary)' }}>
                      <span style={{ display: isMobile ? 'block' : 'inline', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        <b style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{periodName(p, ctx.lang) || modeLabel(p.mode, pt ? 'pt' : 'en')}</b>
                        {p.price && ` · ${formatPrice(p.price.amount, p.price.currency)}`}
                      </span>
                      <span style={{ display: isMobile ? 'block' : 'inline', whiteSpace: 'nowrap', marginTop: isMobile ? 2 : 0 }}>
                        {isMobile ? '' : ' · '}{fmtDay(p.from)} → {p.to ? fmtDay(p.to) : (pt ? 'em curso' : 'ongoing')}
                      </span>
                    </div>
                    <button data-agx-write type="button" onClick={() => openDraft(draftFromPeriod(p), nick)} style={iconBtn} title={pt ? 'Editar' : 'Edit'} aria-label={pt ? 'Editar' : 'Edit'}><Pencil size={14} /></button>
                    <button data-agx-write type="button" onClick={() => setConfirmDelete(p)} style={{ ...iconBtn, color: 'var(--accent-red)' }} title={pt ? 'Remover' : 'Remove'} aria-label={pt ? 'Remover' : 'Remove'}><Trash2 size={14} /></button>
                  </div>
                ))}
              </div>
            )}
              </DrawerFold>
              {row.account && (
                <DrawerFold id="nickname" label={pt ? 'Apelido' : 'Nickname'} hint={nick.trim() || undefined}
                  open={folds.nickname} onToggle={() => toggleFold('nickname')}>
                  <FieldInput label={pt ? 'Apelido' : 'Nickname'} value={nick} onChange={setNick} maxLength={40} placeholder={pt ? 'Ex.: Pessoal' : 'e.g. Personal'}
                    sub={pt ? 'É só este nome que os agentes veem — nunca o e-mail.' : 'Agents only ever see this name — never the e-mail.'} />
                </DrawerFold>
              )}
            </div>

            {row.account?.root ? (
              <div data-account-remove style={{ marginTop: 14, fontSize: 12, color: 'var(--text-tertiary)', lineHeight: 1.5 }}>
                <button data-agx-write type="button" style={{ ...linkBtn, color: 'var(--accent-red)' }} onClick={() => setConfirmRemoveAccount(row.account)}>
                  {pt ? 'Remover esta conta' : 'Remove this account'}
                </button>
              </div>
            ) : (
              <p data-account-default style={{ margin: '14px 0 0', fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: 1.5 }}>
                {pt
                  ? 'Esta é a conta padrão do assistente neste computador (o login dele na sua pasta pessoal): ela sempre aparece aqui. O plano dela pode ser removido; para trocar de conta, saia dela no próprio assistente.'
                  : 'This is the assistant’s default account on this computer (its login in your home folder): it is always listed. Its plan can be removed; to change accounts, sign out in the assistant itself.'}
              </p>
            )}

          </div>
        )}
      </Drawer>

      <ConfirmModal
        open={confirmDelete !== null}
        title={pt ? 'Remover plano' : 'Remove plan'}
        message={pt
          ? `Remover "${confirmDelete ? periodName(confirmDelete, 'pt') || modeLabel(confirmDelete.mode, 'pt') : ''}"? Os dias que ele cobria deixam de contar para o custo do plano.`
          : `Remove “${confirmDelete ? periodName(confirmDelete, 'en') || modeLabel(confirmDelete.mode, 'en') : ''}”? The days it covered will stop counting towards the plan cost.`}
        confirmLabel={pt ? 'Remover' : 'Remove'}
        cancelLabel={pt ? 'Cancelar' : 'Cancel'}
        onConfirm={async () => {
          const gone = confirmDelete
          setConfirmDelete(null)
          if (!gone) return
          const ok = await writePeriods(periods.filter(p => p.id !== gone.id))
          if (ok && draft?.id === gone.id) close()
        }}
        onCancel={() => setConfirmDelete(null)}
      />

      <ConfirmModal
        open={confirmOrphan !== null}
        title={pt ? 'Remover plano' : 'Remove plan'}
        message={pt
          ? `Remover ${confirmOrphan ? orphanText(confirmOrphan) : ''}? Ele não pertence a nenhuma conta listada.`
          : `Remove ${confirmOrphan ? orphanText(confirmOrphan) : ''}? It belongs to no listed account.`}
        confirmLabel={pt ? 'Remover' : 'Remove'}
        cancelLabel={pt ? 'Cancelar' : 'Cancel'}
        onConfirm={async () => {
          const gone = confirmOrphan
          setConfirmOrphan(null)
          if (!gone) return
          setRemoveError(null)
          await ctx.saveBilling(cur => withoutOrphan(cur, gone)).catch(() => {
            setRemoveError(pt ? 'Não foi possível remover o plano. Tente de novo.' : 'Could not remove the plan. Try again.')
          })
        }}
        onCancel={() => setConfirmOrphan(null)}
      />

      <ConfirmModal
        open={confirmRemoveAccount !== null}
        title={pt ? 'Remover conta' : 'Remove account'}
        message={pt
          ? `Remover “${row?.title ?? ''}” da lista? O login guardado neste computador fica na pasta dele; o plano, se houver, aparece em “Planos de contas que não aparecem mais” para você remover.`
          : `Remove “${row?.title ?? ''}” from the list? The login stays in its folder on this computer; its plan, if any, moves to “Plans of accounts no longer listed” for you to remove.`}
        confirmLabel={pt ? 'Remover' : 'Remove'}
        cancelLabel={pt ? 'Cancelar' : 'Cancel'}
        onConfirm={async () => {
          const gone = confirmRemoveAccount
          setConfirmRemoveAccount(null)
          if (!gone) return
          setRemoveError(null)
          const res = await fetch(`/api/accounts/roots/${encodeURIComponent(gone.id)}`, { method: 'DELETE' }).catch(() => null)
          if (!res?.ok) {
            setRemoveError(addErrorText(res ? await res.json().catch(() => null) : null, pt))
            return
          }
          close()
          reloadAccounts()
        }}
        onCancel={() => setConfirmRemoveAccount(null)}
      />
    </div>
  )
}

/** `yyyy-MM-dd` → `dd/MM/yyyy`, the same reading the date picker shows. */
const fmtDay = (d: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : d)

/**
 * Errors render inline under their field, never as a toast: on a phone this form is a full-screen
 * drawer, and a toast over it is read once and cannot be re-read.
 */
function FieldError({ text }: { text: string | null }) {
  if (!text) return null
  return (
    <div style={{ fontSize: 11.5, color: 'var(--accent-red)', margin: '-6px 0 12px', lineHeight: 1.45 }}>
      {text}
    </div>
  )
}

/**
 * The amount field: currency symbol inside the box, live grouping, currency picker attached — so
 * "am I typing dollars or reais" is answerable without looking away from what you type. The stored
 * value stays canonical (dot decimal, no grouping); only the display is formatted.
 */
function MoneyField({ label, sub, amount, currency, monthSuffix, onAmountChange, onCurrencyChange }: {
  label: string
  sub?: string
  amount: string
  currency: BillingCurrency
  /** "/mo" or "/mês" — follows the language, not the currency. */
  monthSuffix: string
  onAmountChange: (v: string) => void
  onCurrencyChange: (c: BillingCurrency) => void
}) {
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 2 }}>{label}</div>
      {sub && <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 5, lineHeight: 1.45 }}>{sub}</div>}
      {/* Wraps rather than clips: at 390px inside the drawer the currency picker would fall off the edge. */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'stretch', flexWrap: 'wrap' }}>
        <div style={{
          flex: '1 1 180px', display: 'flex', alignItems: 'center', gap: 6,
          border: '1px solid var(--border)', borderRadius: 'var(--radius-md)',
          background: 'var(--bg-input)', padding: '0 11px',
        }}>
          <span style={{ color: 'var(--text-tertiary)', fontWeight: 600, flexShrink: 0 }}>{currencySymbol(currency)}</span>
          <input
            inputMode="decimal"
            value={formatAmountDisplay(amount, currency)}
            onChange={e => onAmountChange(parseAmountInput(e.target.value))}
            placeholder={currency === 'BRL' ? '540,00' : '100.00'}
            // No inline fontSize — the global >=16px guard in index.css stops iOS Safari zooming.
            style={{ flex: 1, minWidth: 0, padding: '9px 0', border: 'none', outline: 'none', background: 'transparent', color: 'var(--text-primary)', fontFamily: 'inherit' }}
          />
          <span style={{ fontSize: 11, color: 'var(--text-tertiary)', flexShrink: 0 }}>{monthSuffix}</span>
        </div>
        <div style={{ flexShrink: 0 }}>
          <TabSelect write options={[{ value: 'USD', label: 'USD' }, { value: 'BRL', label: 'BRL' }]} value={currency}
            onChange={v => onCurrencyChange(v as BillingCurrency)} />
        </div>
      </div>
    </div>
  )
}

/** The app's own calendar (`DatePicker`, dd/mm/aaaa) in a field-shaped frame. No future days. */
function DateField({ label, value, lang, onChange }: { label: string; value: string; lang: 'pt' | 'en'; onChange: (v: string) => void }) {
  return (
    <span data-billing-date style={{ display: 'inline-flex', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', background: 'var(--bg-input)', padding: '3px 4px' }}>
      <DatePicker value={value} onChange={onChange} label={label} placeholder={lang === 'pt' ? 'dd/mm/aaaa' : 'dd/mm/yyyy'} max={today()} lang={lang}
        labelStyle={{ textTransform: 'none', letterSpacing: 0, fontSize: 12, fontWeight: 600, opacity: 1 }} />
    </span>
  )
}

/** The quiet secondary action: a link, not a second button competing with Save. */
const linkBtn: React.CSSProperties = {
  display: 'inline', padding: 0, border: 'none', background: 'none',
  color: 'var(--text-tertiary)', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit',
  textDecoration: 'underline',
}

const iconBtn: React.CSSProperties = {
  background: 'none', border: 'none', cursor: 'pointer', padding: 6,
  color: 'var(--text-tertiary)', display: 'inline-flex', alignItems: 'center',
}
