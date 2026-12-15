/** Settings → Billing: headless link/code login; account binding remains the source of truth. */
import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { HarnessId } from '@agentistics/core'
import { HARNESS_LABELS } from '../../lib/harness'
import { useIsMobile } from '../../hooks/useIsMobile'
import { HarnessMark } from '../../components/sessions/HarnessMark'
import { MetricNote } from '../../components/MetricNote'
import { dialogButtonStyle } from './primitives'
import { AccountLoginModal, PendingLoginCard } from './AccountLoginModal'
import { accountSignInStore } from '../../lib/accountSignIn'
import { Link, useInRouterContext } from 'react-router-dom'
import { ADD_COPY, INSTALL_SETTINGS_PATH, MANUAL_SIGN_IN, addAccountView, notInstalledHere, withoutSecondAccount, NO_SECOND_ACCOUNT, offeredHarnesses, signInOutcome, addErrorText, alreadyGone, failureText, anyResolved, attemptIsOver, pendingRoots, refusalCode, type Lang, type LoginInfoView, type RootRowView } from './addAccountLogic'

interface ActiveLogin { harness: HarnessId; pendingId?: string; login?: LoginInfoView; bound?: RootRowView; errorCode?: string }
/** In-app navigation to Settings → AI assistants; a plain link where no router is mounted (isolated renders). */
function InstallSettingsLink({ children }: { children: React.ReactNode }) {
  const style: React.CSSProperties = { color: 'var(--anthropic-orange)', fontWeight: 600 }
  return useInRouterContext()
    ? <Link to={INSTALL_SETTINGS_PATH} style={style}>{children}</Link>
    : <a href={INSTALL_SETTINGS_PATH} style={style}>{children}</a>
}

export default function AddAccount({ lang, harnesses, catalog = [], onBound, onSignInUnavailable }: {
  lang: Lang; harnesses: readonly HarnessId[]; onBound: () => void
  /** The install catalog the page already read (`/api/chat-harnesses?all=1`). */
  catalog?: readonly { id: string; installed: boolean; installUnverified?: true }[]
  /** An "Entrar" this dialog cannot serve (multiple accounts off, or the assistant keeps one login). */
  onSignInUnavailable?: (harness: string, message: string) => void
}) {
  const pt = lang === 'pt', t = ADD_COPY(pt), mobile = useIsMobile()
  const [flagOn, setFlagOn] = useState<boolean | null>(null), [roots, setRoots] = useState<RootRowView[]>([])
  const [active, setActive] = useState<ActiveLogin | null>(null), [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null), [errorCode, setErrorCode] = useState<string | undefined>(), [submitted, setSubmitted] = useState(false)
  const [cancelError, setCancelError] = useState<string | null>(null), [expired, setExpired] = useState(false)
  const [cancelling, setCancelling] = useState<ReadonlySet<string>>(new Set())
  // CLIs the server found installed now (null until the first answer); with `harnesses` they form the offer.
  const [installed, setInstalled] = useState<HarnessId[] | null>(null)
  const [notice, setNotice] = useState<{ harness: HarnessId; reason: 'flag-off' | 'no-recipe' | 'not-found'; message: string } | null>(null)
  const rootsRef = useRef<RootRowView[]>([]), generation = useRef(0), activeRef = useRef<ActiveLogin | null>(null)
  const creating = useRef<AbortController | null>(null), sending = useRef(false)
  const updateActive = (value: ActiveLogin | null) => { activeRef.current = value; setActive(value) }
  const remove = useCallback(async (id: string) => {
    const res = await fetch(`/api/accounts/roots/${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (res.ok) return
    const body = await res.json().catch(() => null)
    // Already dropped by the server (timed out, failed, or a second click): nothing left to cancel.
    if (res.status === 404 && alreadyGone(body)) return
    throw body
  }, [])

  useEffect(() => {
    let disposed = false
    void fetch('/api/experimental').then(r => r.ok ? r.json() : null).then(b => {
      if (!disposed) setFlagOn(b?.features?.find((f: { id: string; on: boolean }) => f.id === 'multi-account')?.on === true)
    }).catch(() => { if (!disposed) setFlagOn(false) })
    return () => { disposed = true }
  }, [])
  // Leaving Settings is Cancel too. An in-flight create is cleaned up when its reply arrives.
  useEffect(() => () => {
    generation.current++; creating.current?.abort()
    const current = activeRef.current
    if (current?.pendingId && !current.bound) void remove(current.pendingId).catch(() => {})
  }, [remove])

  const refresh = useCallback(async () => {
    const version = generation.current
    try {
      const res = await fetch('/api/accounts/roots')
      if (!res.ok) { setInstalled(prev => prev ?? []); return }
      const answer = await res.json()
      const next: RootRowView[] = answer.roots ?? []
      if (Array.isArray(answer.installed)) setInstalled(answer.installed)
      else setInstalled(prev => prev ?? [])
      if (generation.current !== version) return
      if (anyResolved(rootsRef.current, next)) onBound()
      rootsRef.current = next; setRoots(next)
      const current = activeRef.current
      if (!current?.pendingId || sending.current) return
      const row = next.find(r => r.pendingId === current.pendingId)
      if (row?.status === 'bound') {
        const value = { ...current, bound: row, errorCode: undefined }; activeRef.current = value; setActive(value); setError(null); setErrorCode(undefined)
      } else if (row?.status === 'failed') {
        const unreadable = row.error === 'login_unreadable'
        setExpired(!unreadable); setErrorCode(row.error); setError(failureText(row, pt))
      } else if (!row || row.stale) { setExpired(true); setErrorCode('login_timeout'); setError(addErrorText({ error: 'login_timeout' }, pt)) }
      else if (row.login) {
        if (row.login.error === 'invalid_code') { setSubmitted(false); setErrorCode('invalid_code'); setError(addErrorText({ error: 'invalid_code' }, pt)) }
        const value = { ...current, login: row.login, errorCode: row.login.error }; activeRef.current = value; setActive(value)
      }
    } catch { /* Retry on the next poll; a network failure is not proof of a failed login. */ }
  }, [onBound, pt])
  useEffect(() => { if (flagOn) void refresh() }, [flagOn, refresh])
  const waiting = pendingRoots(roots)
  useEffect(() => {
    if (!flagOn || (!waiting.length && !active?.pendingId)) return
    const timer = setInterval(() => { void refresh() }, 2000)
    return () => clearInterval(timer)
  }, [flagOn, waiting.length, active?.pendingId, refresh])

  const begin = async (harness: HarnessId) => {
    const version = ++generation.current
    const controller = new AbortController(); creating.current = controller
    updateActive({ harness }); setBusy(true); setError(null); setErrorCode(undefined); setSubmitted(false); setExpired(false); setCancelError(null)
    try {
      const res = await fetch('/api/accounts/roots', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ harness }), signal: controller.signal })
      const body = await res.json().catch(() => null)
      if (generation.current !== version) {
        if (res.ok && body?.pendingId) await remove(body.pendingId)
        return
      }
      if (!res.ok) { setErrorCode(refusalCode(body)); setError(addErrorText(body, pt)); return }
      updateActive({ harness, pendingId: body.pendingId, login: { kind: body.kind, url: body.url, code: body.code, expiresAt: body.expiresAt } })
      await refresh()
    } catch { if (generation.current === version) setError(addErrorText(null, pt)) }
    finally { if (generation.current === version) setBusy(false) }
  }
  const close = async () => {
    const current = activeRef.current
    if (!current) return
    // Invalidate polling and creation callbacks before awaiting process/root cleanup.
    generation.current++; creating.current?.abort(); creating.current = null; sending.current = false
    updateActive(null); setError(null); setErrorCode(undefined); setBusy(false); setSubmitted(false); setExpired(false)
    if (current.pendingId && !current.bound) {
      try { await remove(current.pendingId); setCancelError(null) }
      catch (body) { setCancelError(addErrorText(body, pt)) }
    }
    await refresh()
  }

  const submit = async (code: string) => {
    const current = activeRef.current
    if (!current?.pendingId || busy) return
    const version = ++generation.current; sending.current = true
    setBusy(true); setError(null); setSubmitted(true)
    try {
      const res = await fetch(`/api/accounts/roots/${encodeURIComponent(current.pendingId)}/code`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) })
      if (generation.current !== version) return
      sending.current = false
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        setSubmitted(false); setErrorCode(refusalCode(body)); setError(addErrorText(body, pt)); if (attemptIsOver(refusalCode(body))) setExpired(true)
      }
      else await refresh()
    } catch { if (generation.current === version) { setSubmitted(false); setError(addErrorText(null, pt)) } }
    finally { if (generation.current === version) { sending.current = false; setBusy(false) } }
  }
  const verify = async () => {
    const current = activeRef.current
    if (!current?.pendingId || busy) return
    const version = ++generation.current; setBusy(true); setError(null)
    try {
      const res = await fetch(`/api/accounts/roots/${encodeURIComponent(current.pendingId)}/verify`, { method: 'POST' })
      if (generation.current !== version) return
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        setErrorCode(refusalCode(body)); setError(failureText({ error: refusalCode(body), detail: body?.detail }, pt)); if (refusalCode(body) === 'login_timeout') setExpired(true)
      } else await refresh()
    } catch { if (generation.current === version) setError(addErrorText(null, pt)) }
    finally { if (generation.current === version) setBusy(false) }
  }
  const cancelPending = async (row: RootRowView) => {
    const id = row.pendingId
    if (!id || cancelling.has(id)) return
    setCancelling(prev => new Set(prev).add(id))
    try { await remove(id); setCancelError(null); await refresh() }
    catch (body) { setCancelError(addErrorText(body, pt)) }
    finally { setCancelling(prev => { const next = new Set(prev); next.delete(id); return next }) }
  }
  /** Drop the dead attempt (if any) and start a NEW sign-in for the same assistant. */
  const retry = async (harness: HarnessId, pendingId?: string) => {
    const current = activeRef.current
    const old = pendingId ?? (current && !current.bound ? current.pendingId : undefined)
    generation.current++; updateActive(null)
    if (old) await remove(old).catch(() => {})
    await begin(harness)
  }
  const resume = (row: RootRowView) => {
    generation.current++; updateActive({ harness: row.harness, pendingId: row.pendingId, login: row.login, errorCode: row.error })
    setError(null); setErrorCode(undefined); setBusy(false); setSubmitted(false); setExpired(false)
  }
  // "Entrar" anywhere in the app lands here: open this same dialog, never a session.
  const signInRequest = useSyncExternalStore(accountSignInStore.subscribe, accountSignInStore.get, accountSignInStore.get)
  /** A fresh look at which CLIs are installed (no cache on the server side either). */
  const rescan = useCallback(async (): Promise<HarnessId[]> => {
    try {
      const res = await fetch('/api/accounts/roots')
      const answer = res.ok ? await res.json() : null
      const list: HarnessId[] = Array.isArray(answer?.installed) ? answer.installed : []
      setInstalled(list)
      return list
    } catch { return [] }
  }, [])
  const noticeText = (h: HarnessId, reason: 'flag-off' | 'no-recipe' | 'not-found') =>
    reason === 'flag-off' ? t.signInNeedsFlag
      : reason === 'no-recipe' ? (MANUAL_SIGN_IN[h]?.[pt ? 'pt' : 'en'] ?? t.noSecond([HARNESS_LABELS[h] ?? h]))
      : t.notFound(HARNESS_LABELS[h] ?? h)
  const requestSignIn = async (h: HarnessId, known: HarnessId[] | null) => {
    let outcome = signInOutcome(flagOn === true, h, known ?? [])
    // Not offered yet: the CLI may have been installed a moment ago, so look again before saying no.
    if (outcome.kind === 'notice' && outcome.reason === 'not-found') outcome = signInOutcome(true, h, await rescan())
    if (outcome.kind === 'begin') { setNotice(null); if (!activeRef.current) void begin(h); return }
    const message = noticeText(h, outcome.reason)
    setNotice({ harness: h, reason: outcome.reason, message })
    onSignInUnavailable?.(h, message)
  }
  useEffect(() => {
    if (!signInRequest || flagOn === null) return
    accountSignInStore.take(signInRequest.nonce)
    void requestSignIn(signInRequest.harness as HarnessId, installed)
  }, [signInRequest, flagOn, harnesses])
  if (flagOn === null) return null
  const missing = notInstalledHere(catalog)
  // The catalog calling one missing wins over an older roots answer: no login button for it.
  const offered = offeredHarnesses(harnesses, installed ?? []).filter(h => NO_SECOND_ACCOUNT.has(h) || !missing.includes(h))
  const view = addAccountView(flagOn, offered)
  const noticeEl = notice && <div role="alert" data-sign-in-notice={notice.harness} style={{ margin: '0 0 10px', fontSize: 13, color: 'var(--accent-red)' }}>
    {notice.message}
    {notice.reason === 'not-found' && <button data-agx-write type="button" style={{ ...dialogButtonStyle('secondary', mobile), marginLeft: 10 }} onClick={() => { void requestSignIn(notice.harness, null) }}>{t.rescan}</button>}
  </div>
  if (view.kind === 'off') return <><MetricNote>{t.flagOff}</MetricNote>{noticeEl}</>
  const label = (h: HarnessId) => HARNESS_LABELS[h] ?? h
  const button = dialogButtonStyle('secondary', mobile)
  const noSecond = withoutSecondAccount([...view.unsupported, ...missing])
  return <div data-add-account style={{ marginTop: 14 }}>
    {waiting.map(row => <PendingLoginCard key={row.pendingId} row={row} lang={lang} mobile={mobile} own={active?.pendingId === row.pendingId}
      busy={!!row.pendingId && cancelling.has(row.pendingId)} onResume={() => resume(row)} onRetry={() => { void retry(row.harness, row.pendingId) }}
      onCancel={() => { void cancelPending(row) }} />)}
    {noticeEl}
    {cancelError && <p role="alert" style={{ fontSize: 13, color: 'var(--accent-red)', margin: '0 0 10px' }}>{cancelError}</p>}
    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>{t.add}</div>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {view.addable.map(h => <button data-agx-write key={h} type="button" style={button} aria-label={t.addTo(label(h))} onClick={() => { void begin(h) }}><HarnessMark harness={h} size={16} />{label(h)}</button>)}
    </div>
    {missing.length > 0 && <MetricNote><span data-not-installed>{t.notInstalled(missing.map(label))} <InstallSettingsLink>{t.installSettings}</InstallSettingsLink>.</span></MetricNote>}
    {noSecond.length > 0 && <MetricNote><span data-no-second>{t.noSecond(noSecond.map(label))}</span></MetricNote>}
    {active && <AccountLoginModal key={`${active.harness}:${active.pendingId ?? 'starting'}`} harness={active.harness} lang={lang} login={active.login} bound={active.bound}
      busy={busy} submitted={submitted} error={error} expired={expired} onSubmit={code => { void submit(code) }} onCancel={() => { void close() }}
      onRetry={() => { void retry(active.harness) }} onVerify={() => { void verify() }} errorCode={errorCode ?? active.errorCode} />}
  </div>
}
