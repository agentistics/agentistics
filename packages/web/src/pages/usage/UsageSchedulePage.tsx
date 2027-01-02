/**
 * Usage → Account schedule (USO.TRES-PAGINAS): pick ONE account, then set when agents may use it. The
 * controls are the ones the account drawer held (`AgentUseSwitches` + `AgentScheduleEditor`), over one
 * draft saved by one Save in one `PATCH /api/accounts/:id`. Leaving (or picking another account) with
 * unsaved changes asks first.
 */
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Link, UNSAFE_LocationContext, UNSAFE_NavigationContext, useOutletContext, useSearchParams } from 'react-router-dom'
import { HARNESS_ORDER, isAdapterHarness, type HarnessId } from '@agentistics/core'
import type { AppContext } from '../../lib/app-context'
import { HARNESS_LABELS } from '../../lib/harness'
import { useIsMobile } from '../../hooks/useIsMobile'
import { usePlanLimits } from '../../lib/planLimits'
import { PageHeader } from '../../components/nav/PageHeader'
import { HarnessMark } from '../../components/sessions/HarnessMark'
import { AgentUseSwitches } from '../../components/AgentUseSwitches'
import { AgentScheduleEditor } from '../../components/AgentScheduleEditor'
import { LeaveChangesDialog } from '../../components/LeaveChangesDialog'
import { Select, SectionHeader, dialogButtonStyle } from '../settings/primitives'
import { billingRows, type BillingAccount } from '../settings/accountBilling'
import { createAccountMutator } from '../settings/accountMutations'
import type { AccountsBody } from '../settings/BillingSettings'
import { agentUseChanges, agentUsePatch, draftOf, sameDraft, unsavedCountText, type AgentUseDraft } from '../../lib/agentUseDraft'
import { guardNavigator, historyIndexOf, pathnameOf, type GuardableNavigator } from '../../lib/unsavedLeave'
import { armHistoryPopGuard } from '../../lib/historyPopGuard'
import { accountsPath, schedulePath } from '../../lib/usagePaths'
import type { Lang } from './usageView'

export default function UsageSchedulePage() {
  const ctx = useOutletContext<AppContext>()
  return <UsageScheduleContent lang={ctx.lang} billing={ctx.billing} harnesses={ctx.data.harnesses} />
}

export function UsageScheduleContent({ lang, billing, harnesses }: { lang: Lang; billing: AppContext['billing']; harnesses?: AppContext['data']['harnesses'] }) {
  const pt = lang === 'pt'
  const isMobile = useIsMobile()
  const { accountLabels } = usePlanLimits()
  const [body, setBody] = useState<AccountsBody | null>(null)
  const [failed, setFailed] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let cancelled = false
    setFailed(false)
    fetch('/api/accounts', { signal: AbortSignal.timeout(15_000) })
      .then(r => (r.ok ? r.json() : null))
      .then((b: AccountsBody | null) => { if (cancelled) return; if (b) setBody(b); else setFailed(true) })
      .catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [reload])

  // One entry per account an assistant on this machine can be told when to use: the same names as the list.
  const rows = useMemo(() => {
    const accounts: BillingAccount[] = body?.accounts ?? []
    const present = new Set<HarnessId>([...(harnesses ?? []).filter(isAdapterHarness), ...accounts.map(a => a.harness)])
    return billingRows(accounts, billing, HARNESS_ORDER.filter(h => present.has(h)), h => HARNESS_LABELS[h] ?? h, pt, accountLabels) // @harness-adapters-only: accounts are a per-adapter fact
      .filter(r => r.account?.id && !r.signedOut && !body?.notInstalled?.includes(r.harness))
  }, [body, billing, harnesses, pt, accountLabels])

  const [params, setParams] = useSearchParams()
  const wanted = params.get('account')
  const idOf = (r: (typeof rows)[number]) => `${r.harness}:${r.account!.id}`
  const row = rows.find(r => idOf(r) === wanted) ?? rows[0] ?? null
  const selected = row ? idOf(row) : ''

  const [edit, setEdit] = useState<{ key: string; draft: AgentUseDraft } | null>(null)
  const saved = useMemo(() => (row?.account ? draftOf(row.account) : null), [row?.account])
  const draft = saved && edit?.key === selected ? edit.draft : saved
  const dirty = saved !== null && draft !== null && !sameDraft(saved, draft)
  const changes = () => (saved && draft ? agentUseChanges(saved, draft, lang) : [])
  const setDraft = (next: AgentUseDraft) => { setError(false); setEdit({ key: selected, draft: next }) }

  const [error, setError] = useState(false)
  const mutator = useRef(createAccountMutator<BillingAccount>((id, patch) =>
    fetch(`/api/accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
    }))).current
  const save = async (): Promise<boolean> => {
    const a = row?.account
    const patch = saved && draft ? agentUsePatch(saved, draft) : null
    if (!a || !patch) return true
    const res = await mutator.patch(a.id, patch)
    if (res.status !== 'ok') { setError(true); return false }
    setBody(b => b && { ...b, accounts: b.accounts?.map(x => x.id === a.id && x.harness === a.harness ? { ...x, ...res.account, agentSchedule: res.account.agentSchedule, agentUse: res.account.agentUse } : x) })
    setEdit(null)
    setError(false)
    return true
  }

  // Unsaved changes are asked about before they are dropped: another page, another account, a reload.
  const [pending, setPending] = useState<(() => void) | null>(null)
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const navigator = useContext(UNSAFE_NavigationContext)?.navigator as unknown as GuardableNavigator | undefined
  useEffect(() => {
    if (!navigator || typeof navigator.push !== 'function') return
    return guardNavigator(navigator,
      to => pathnameOf(to, schedulePath) !== schedulePath,
      run => { if (!dirtyRef.current) return false; setPending(() => run); return true })
  }, [navigator])
  // Back / Forward (the phone's back gesture) never reach `push`: they are held at `popstate`.
  const location = useContext(UNSAFE_LocationContext)?.location
  const shownIndex = useRef<number | null>(null)
  useEffect(() => { shownIndex.current = historyIndexOf(window.history.state) }, [location?.key])
  useEffect(() => armHistoryPopGuard({
    lastIndex: () => shownIndex.current,
    hold: pathname => pathname !== schedulePath,
    onHold: run => { if (!dirtyRef.current) return false; setPending(() => run); return true },
  }), [])
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  const pick = (id: string) => {
    if (id === selected) return
    const go = () => { setEdit(null); setError(false); setParams({ account: id }, { replace: true }) }
    if (dirty) setPending(() => go)
    else go()
  }
  const proceed = () => { const run = pending; setPending(null); setEdit(null); run?.() }

  const quiet = { padding: '14px 2px', fontSize: 12.5, color: 'var(--text-tertiary)' } as const
  const count = changes().length

  return <div style={{ minWidth: 0, maxWidth: 760 }}>
    <PageHeader lang={lang} areaId="usage" pageId="schedule" isMobile={isMobile} />
    {!body && !failed && <div data-schedule-loading role="status" style={quiet}>{pt ? 'Carregando contas…' : 'Loading accounts…'}</div>}
    {failed && !body && (
      <div data-schedule-error role="alert" style={{ ...quiet, color: 'var(--accent-red)', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>{pt ? 'Não foi possível carregar as contas.' : 'Could not load the accounts.'}</span>
        <button type="button" onClick={() => setReload(n => n + 1)} style={{ minHeight: 32, padding: '4px 12px', fontSize: 12.5, cursor: 'pointer' }}>{pt ? 'Tentar de novo' : 'Try again'}</button>
      </div>
    )}
    {body && rows.length === 0 && (
      <div data-schedule-empty style={{ border: '1px dashed var(--border)', borderRadius: 'var(--radius-lg)', padding: '18px 16px', fontSize: 13, color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'flex-start' }}>
        <span>{pt ? 'Nenhuma conta para agendar ainda. Adicione uma conta primeiro.' : 'No account to schedule yet. Add an account first.'}</span>
        <Link to={accountsPath} style={{ ...dialogButtonStyle('secondary', isMobile), textDecoration: 'none' }}>{pt ? 'Ir para Contas e assistentes' : 'Go to Accounts & assistants'}</Link>
      </div>
    )}
    {row && draft && <>
      <SectionHeader label={pt ? 'Conta' : 'Account'} />
      <div data-schedule-account style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20, minWidth: 0 }}>
        <HarnessMark harness={row.harness} size={22} />
        <div style={{ flex: 1, minWidth: 0, maxWidth: 420 }}>
          <Select value={selected} onChange={pick} options={rows.map(r => ({ value: idOf(r), label: `${r.title} · ${HARNESS_LABELS[r.harness] ?? r.harness}` }))} />
        </div>
      </div>
      <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5 }}>{pt ? 'Uso por agentes' : 'Agent use'}</span>
      <AgentUseSwitches enabled={draft.enabled} override={draft.override} view={row.account!.agentUse}
        onEnabled={enabled => setDraft({ ...draft, enabled })} onOverride={override => setDraft({ ...draft, override })}
        lang={lang} isMobile={isMobile} who={row.title} />
      <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', margin: '18px 0 5px' }}>{pt ? 'Quando os agentes podem usar' : 'When agents may use it'}</span>
      <div data-account-schedule style={{ minWidth: 0 }}>
        <AgentScheduleEditor key={selected} draft={draft.schedule} onChange={schedule => setDraft({ ...draft, schedule })} who={row.title}
          view={row.account!.agentUse} lang={lang} isMobile={isMobile} muted={!draft.enabled || draft.override} overridden={draft.enabled && draft.override} />
      </div>
      {error && <div role="alert" style={{ marginTop: 10, fontSize: 12, color: 'var(--accent-red)' }}>{pt ? 'Não foi possível salvar. Tente de novo.' : 'Could not save. Try again.'}</div>}
      <div data-schedule-footer style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: 16, marginBottom: 20 }}>
        {dirty && <span data-schedule-unsaved style={{ flex: '1 1 160px', fontSize: 12, color: 'var(--anthropic-orange-light)' }}>{unsavedCountText(count, lang)}</span>}
        <button type="button" data-schedule-discard disabled={!dirty} style={{ ...dialogButtonStyle('secondary', isMobile, !dirty), flex: isMobile ? 1 : undefined }} onClick={() => { setEdit(null); setError(false) }}>{pt ? 'Descartar' : 'Discard'}</button>
        <button data-agx-write type="button" data-schedule-save disabled={!dirty} style={{ ...dialogButtonStyle('primary', isMobile, !dirty), flex: isMobile ? 1 : undefined }} onClick={() => { void save() }}>{pt ? 'Salvar' : 'Save'}</button>
      </div>
      <LeaveChangesDialog open={pending !== null} lang={lang} who={row.title} changes={changes()}
        onKeep={() => setPending(null)} onDiscard={proceed}
        onSave={() => { void save().then(ok => { if (ok) proceed(); else setPending(null) }) }} />
    </>}
  </div>
}
