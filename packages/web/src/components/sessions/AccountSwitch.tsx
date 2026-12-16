/**
 * CONTA.TROCA — continue a session on another account: of its own harness (the same conversation
 * continues) or of another harness (a new conversation there, briefed with a summary — v2).
 *
 * Two entries, ONE dialog: the notice above the composer when the conversation's last turn was
 * refused by the account's usage limit, and "Switch account" in the session's own menu, any time.
 * Both show the SAME picker (CONTA.LIMITES): every account as a "Plan usage" row with its rings, also
 * reachable inline from the session panel's "Usage limits" card. Built from the app's own pieces:
 * `ConfirmModal`, `Checkbox`, `DialogActions`/`dialogButtonStyle` (settings primitives), the plan
 * list's `PlanUsageRowCells`, and the handoff band's notice styling (`handoffWarning.css`).
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { KeyRound, Users, X } from 'lucide-react'
import type { PlanLimits } from '@agentistics/core'
import { Checkbox, ConfirmModal, DialogActions, dialogButtonStyle } from '../../pages/settings/primitives'
import { PLAN_ROW_GRID, PlanUsageRowCells } from '../PlanLimitMeter'
import { usePlanLimits } from '../../lib/planLimits'
import { accountDisplayName, defaultPick, pickerRows } from '../../lib/accountPicker'
import { useIsMobile } from '../../hooks/useIsMobile'
import { AgentisticsLoader } from '../AgentisticsLoader'
import {
  canSwitch, fetchSwitchInfo, harnessName, noticeTitle, postSwitch, resetPhrase, showLimitNotice, showLimitOnly, type SwitchInfo,
} from '../../lib/accountSwitch'
import { pushNotification } from '../../lib/notifications'
import { reopenSession } from '../../lib/reopeningStore'
import { useFleet } from '../../lib/fleet'
import { AUTH_COPY, authBar } from '../../lib/accountRelogin'
import { ReloginModal } from '../../pages/settings/ReloginModal'
import type { HarnessId } from '@agentistics/core'
import './handoffWarning.css'

/** The dialog's width: the app's mid-size dialog (login / handoff use 520–640), one column. */
export const SWITCH_DIALOG_WIDTH = 560

/** How often an open session asks whether its last turn hit a limit. A transcript tail read. */
const POLL_MS = 15_000

/** The switch info for one session, re-read while it is on screen and the tab is visible. */
export function useSwitchInfo(id: string | undefined, lang: string, enabled = true): [SwitchInfo | null, () => void] {
  const [info, setInfo] = useState<SwitchInfo | null>(null)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick(t => t + 1), [])
  useEffect(() => {
    setInfo(null)
    if (!id || !enabled) return
    let alive = true
    let t: ReturnType<typeof setInterval> | undefined
    const read = () => {
      if (document.visibilityState === 'hidden') return
      void fetchSwitchInfo(id, lang).then(i => {
        if (!alive) return
        setInfo(i)
        // Multiple accounts off, or a harness that cannot switch: nothing to watch for on this row.
        if (i && !i.supported && !i.limitWatch && t) { clearInterval(t); t = undefined }
      })
    }
    read()
    t = setInterval(read, POLL_MS)
    return () => { alive = false; if (t) clearInterval(t) }
  }, [id, lang, enabled, tick])
  return [info, reload]
}

/**
 * The switch's whole state — the pick, the re-send flag, the call — shared by the dialog (menu +
 * limit notice) and the inline picker in the session panel's "Usage limits" card, so the two can
 * never disagree about what a confirm does.
 */
function useSwitchFlow({ open, sessionId, info, lang, fromLimit, onDone }: {
  open: boolean; sessionId: string; info: SwitchInfo; lang: string; fromLimit: boolean
  onDone: (newId: string | undefined) => void
}) {
  const pt = lang === 'pt'
  const plan = usePlanLimits()
  const [busy, setBusy] = useState(false)
  const liveRows = pickerRows(info, plan.limits, plan.now, pt ? 'pt' : 'en', plan.accountLabels)
  const livePending = fromLimit ? info.limit?.pendingPreview : undefined
  /*
   * WHILE THE SWITCH RUNS the list and the question stay as they were when it was confirmed. The
   * switch reopens the session on the other account, so the next info poll already reports the TARGET
   * as the current account and no other option: the picker collapsed to one "Agora" row and the
   * message fell back to "pick an account" under a progress line saying the switch was under way.
   */
  const frozen = useRef({ rows: liveRows, pending: livePending })
  if (!busy) frozen.current = { rows: liveRows, pending: livePending }
  const rows = busy ? frozen.current.rows : liveRows
  const pending = busy ? frozen.current.pending : livePending
  const [pick, setPick] = useState('')
  const [resend, setResend] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Set when the switch failed twice: the session WAS ended, and this is the row Reopen brings back.
  const [endedId, setEndedId] = useState<string | null>(null)
  const { act } = useFleet(pt ? 'pt' : 'en', false)
  // Reset on OPEN and when the set of pickable rows really changes — never on a poll that returns the
  // same list as a new array, or the person's pick snaps back to the default while they are choosing.
  const pickable = rows.filter(r => r.kind === 'option').map(r => r.key)
  const optionsKey = pickable.join(',')
  useEffect(() => {
    if (!open) return
    setResend(true); setError(null); setEndedId(null); setBusy(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  useEffect(() => {
    if (!open) return
    setPick(p => (p && pickable.includes(p) ? p : defaultPick(rows)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, optionsKey])
  // An ended session has nothing left to switch: Reopen is the only way forward.
  const chosen = endedId ? undefined : rows.find(r => r.key === pick && r.kind === 'option')
  const handoff = !!chosen?.handoff
  const message = !chosen
    ? (pt ? 'Escolha uma conta disponível na lista.' : 'Pick an available account from the list.')
    : handoff
      ? (pt
        ? `Outro assistente começa uma conversa NOVA em ${harnessName(chosen.harness)}, na mesma pasta, tarefa e papel, com um resumo desta (objetivo, estado, últimos turnos, arquivos tocados). Esta sessão só é encerrada depois que a nova estiver rodando.`
        : `Another assistant starts a NEW conversation on ${harnessName(chosen.harness)}, in the same folder, task and role, briefed with a summary of this one (goal, state, last turns, files touched). This session is ended only once the new one is running.`)
      : (pt
        ? `A sessão é encerrada e a mesma conversa continua na conta ${accountDisplayName(chosen.harness, chosen.id, chosen.label, {})}. A conversa é copiada, não movida: o histórico na conta atual continua lá.`
        : `The session is ended and the same conversation continues on ${accountDisplayName(chosen.harness, chosen.id, chosen.label, {})}. The conversation is copied, not moved: the history on the current account stays there.`)
  async function confirm() {
    if (!chosen) return
    setBusy(true); setError(null); setEndedId(null)
    const out = await postSwitch(sessionId, chosen.id, !!pending && resend, lang, handoff ? chosen.harness : undefined)
    setBusy(false)
    if (!out.ok) {
      // The session was given back on its previous account under a NEW row: follow it, and say why.
      if (out.id && out.id !== sessionId) {
        pushNotification({ type: 'warning', title: pt ? 'Conta não trocada' : 'Account not switched', message: out.message })
        onDone(out.id)
        return
      }
      setError(out.message)
      if (out.ended && out.endedId) setEndedId(out.endedId)
      return
    }
    pushNotification({ type: 'success', title: handoff ? (pt ? 'Continuado em outro assistente' : 'Continued on another assistant') : (pt ? 'Conta trocada' : 'Account switched'), message: out.message })
    onDone(out.id)
  }
  // The SAME reopen the ended-row menu runs (`reopenSession`): it mints the new row and we follow it.
  async function reopen() {
    if (!endedId) return
    setBusy(true)
    const out = await reopenSession(endedId, act)
    setBusy(false)
    if (!out.ok) { setError(out.message); return }
    setEndedId(null)
    onDone(out.id)
  }
  const confirmLabel = busy
    ? (handoff ? (pt ? 'Iniciando…' : 'Starting…') : (pt ? 'Trocando…' : 'Switching…'))
    : (handoff ? (pt ? `Continuar em ${harnessName(chosen?.harness)}` : `Continue on ${harnessName(chosen?.harness)}`) : (pt ? 'Confirmar troca' : 'Confirm switch'))
  return { rows, plan, pick, setPick, chosen, handoff, message, pending, resend, setResend, busy, error, endedId, reopen, confirm, confirmLabel }
}

type SwitchFlow = ReturnType<typeof useSwitchFlow>

/**
 * The picker: every account as a "Plan usage" row (same cells, `PlanUsageRowCells`), the current one
 * marked and not pickable, the ones that cannot be picked dimmed with the reason in words.
 */
export function AccountPicker({ flow, lang }: { flow: SwitchFlow; lang: string }) {
  const pt = lang === 'pt'
  const l = pt ? 'pt' : 'en'
  const chip = (text: string, tone: string) => (
    <span style={{ flexShrink: 0, fontSize: 10.5, fontWeight: 700, padding: '1px 6px', borderRadius: 999, color: tone, border: `1px solid ${tone}`, whiteSpace: 'nowrap' }}>{text}</span>
  )
  return (
    <div role="radiogroup" aria-label={pt ? 'Contas' : 'Accounts'} data-account-picker style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {flow.rows.map(r => {
        // The ACCOUNT is the name (the mark already says which assistant); the line under it says
        // the assistant and the plan, so a 335 px panel never cuts the one thing that tells rows apart.
        const name = accountDisplayName(r.harness, r.id, r.label, {})
        const sub = r.plan ?? (pt ? 'plano não registrado' : 'plan not registered')
        const cells = (
          <PlanUsageRowCells
            harness={r.harness as PlanLimits['harness']} name={name} plan={sub} limits={r.limits} now={flow.plan.now} lang={l} wrap
            {...(r.reason ? { note: r.reason } : {})}
            {...(r.kind === 'current' ? { tag: chip(pt ? 'Agora' : 'Current', 'var(--text-secondary)') }
              : r.recommended && r.kind === 'option' ? { tag: chip(pt ? 'com folga' : 'has room', 'var(--accent-green)') } : {})}
          />
        )
        const box: CSSProperties = { ...PLAN_ROW_GRID, padding: '8px 10px', borderRadius: 10, minHeight: 44, boxSizing: 'border-box', width: '100%', border: '1px solid var(--border)', textAlign: 'left', fontFamily: 'inherit', color: 'inherit' }
        if (r.kind !== 'option') {
          return (
            <div key={r.key} data-account-row={r.key} data-account-row-kind={r.kind} aria-disabled
              {...(r.kind === 'current' ? { 'data-account-switch-current': '' } : {})}
              style={{ ...box, background: 'transparent', opacity: r.kind === 'current' ? 0.85 : 0.55 }}>
              {cells}
            </div>
          )
        }
        const on = flow.pick === r.key
        return (
          <button key={r.key} type="button" role="radio" aria-checked={on} data-account-row={r.key} data-account-row-kind="option"
            disabled={flow.busy} onClick={() => flow.setPick(r.key)}
            style={{ ...box, cursor: flow.busy ? 'default' : 'pointer', background: on ? 'var(--anthropic-orange-dim)' : 'var(--ag-tint-2)', borderColor: on ? 'var(--anthropic-orange)' : 'var(--border)' }}>
            {cells}
          </button>
        )
      })}
    </div>
  )
}

/** What sits under the picker on both surfaces: the re-send choice and the server's refusal. */
function SwitchExtras({ flow, lang }: { flow: SwitchFlow; lang: string }) {
  const pt = lang === 'pt'
  const isMobile = useIsMobile()
  return <>
    {flow.pending && (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
        <Checkbox write checked={flow.resend} onChange={flow.setResend} label={pt ? 'Reenviar a última mensagem na nova conta' : 'Re-send the last message on the new account'} />
        {flow.resend && (
          <blockquote style={{ alignSelf: 'stretch', margin: 0, padding: '6px 10px', borderLeft: '3px solid var(--border)', color: 'var(--text-secondary)', fontSize: 12, overflowWrap: 'anywhere' }}>
            {flow.pending}
          </blockquote>
        )}
      </div>
    )}
    {flow.busy && (
      <div role="status" data-account-switch-progress style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
        <AgentisticsLoader size={18} />
        <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          {flow.handoff
            ? (pt ? 'Iniciando a nova sessão… esta continua rodando até a nova estar de pé.' : 'Starting the new session… this one keeps running until the new one is up.')
            : (pt ? 'Trocando de conta… a sessão é reaberta na outra conta; pode levar alguns segundos.' : 'Switching account… the session is reopening on the other account; this can take a few seconds.')}
        </span>
      </div>
    )}
    {flow.error && <p role="alert" style={{ margin: 0, fontSize: 12, color: 'var(--accent-red)', overflowWrap: 'anywhere' }}>{flow.error}</p>}
    {flow.endedId && (
      <button data-agx-write type="button" data-account-switch-reopen disabled={flow.busy} onClick={() => { void flow.reopen() }}
        style={{ ...dialogButtonStyle('primary', isMobile, flow.busy), width: '100%', gap: 8 }}>
        {flow.busy ? (pt ? 'Reabrindo…' : 'Reopening…') : (pt ? 'Reabrir' : 'Reopen')}
      </button>
    )}
  </>
}

export function AccountSwitchDialog({ open, sessionId, info, lang, fromLimit, onClose, onSwitched }: {
  open: boolean
  sessionId: string
  info: SwitchInfo
  lang: string
  /** Opened from the limit notice: offers to re-send the refused message. */
  fromLimit: boolean
  onClose: () => void
  /** The NEW session id: the switch retires this row and mints its continuation. */
  onSwitched: (newId: string) => void
}) {
  const pt = lang === 'pt'
  const flow = useSwitchFlow({ open, sessionId, info, lang, fromLimit, onDone: id => { onClose(); if (id) onSwitched(id) } })
  return (
    <ConfirmModal
      open={open}
      tone="default"
      icon={<Users size={18} />}
      title={pt ? 'Continuar em outra conta' : 'Continue on another account'}
      message={flow.message}
      confirmLabel={flow.confirmLabel}
      cancelLabel={pt ? 'Cancelar' : 'Cancel'}
      onConfirm={() => { void flow.confirm() }}
      onCancel={onClose}
      busy={flow.busy || !flow.chosen}
      lockCancel={flow.busy}
      mobileSheet
      maxWidth={SWITCH_DIALOG_WIDTH}
      // One column at every width: the list sits under the question and the two buttons close the
      // dialog at its right edge. The split (list as a right column) left the buttons stranded in
      // the left half with the right half empty whenever the list was short.
      splitFrom={Number.MAX_SAFE_INTEGER}
      aside={<AccountPicker flow={flow} lang={lang} />}
      focusPanel
      // Opened from inside the session pane, which sits under the sidebar: lift it to the page,
      // above the sidebar (200) and below the Nay dock (410), which stays on top of everything.
      layer={300}
    >
      <div data-account-switch style={{ display: 'flex', flexDirection: 'column', gap: 10, flexShrink: 0 }}>
        <SwitchExtras flow={flow} lang={lang} />
      </div>
    </ConfirmModal>
  )
}

/**
 * CONTA.LIMITES — the session panel's "Usage limits" card. Shows `children` (the plan-usage list)
 * plus a "Switch account in this session" button; the button turns the list into the picker, with
 * "Confirm switch" / "Cancel" under it. Absent button when there is nowhere to go.
 */
export function AccountSwitchInline({ sessionId, lang, onSwitched, children }: {
  sessionId: string; lang: string; onSwitched: (newId: string) => void; children: ReactNode
}) {
  const pt = lang === 'pt'
  const isMobile = useIsMobile()
  const [picking, setPicking] = useState(false)
  const [info] = useSwitchInfo(sessionId, lang)
  useEffect(() => { setPicking(false) }, [sessionId])
  if (!picking || !info) {
    return <>
      {children}
      {canSwitch(info) && (
        <button data-agx-write type="button" data-account-switch-open onClick={() => setPicking(true)}
          style={{ ...dialogButtonStyle('secondary', isMobile), width: '100%', marginTop: 8, gap: 8 }}>
          <Users size={15} />{pt ? 'Trocar de conta nesta sessão' : 'Switch account in this session'}
        </button>
      )}
    </>
  }
  return <InlinePicker sessionId={sessionId} info={info} lang={lang} onCancel={() => setPicking(false)} onSwitched={id => { setPicking(false); if (id) onSwitched(id) }} />
}

function InlinePicker({ sessionId, info, lang, onCancel, onSwitched }: { sessionId: string; info: SwitchInfo; lang: string; onCancel: () => void; onSwitched: (id: string | undefined) => void }) {
  const pt = lang === 'pt'
  const isMobile = useIsMobile()
  const flow = useSwitchFlow({ open: true, sessionId, info, lang, fromLimit: !!info.limit, onDone: onSwitched })
  return (
    <div data-account-switch data-account-switch-inline style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <p style={{ margin: 0, fontSize: 12.5, fontWeight: 600 }}>{pt ? 'Escolha a conta para esta sessão' : 'Choose the account for this session'}</p>
      <AccountPicker flow={flow} lang={lang} />
      <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>{flow.message}</p>
      <SwitchExtras flow={flow} lang={lang} />
      <DialogActions>
        <button type="button" onClick={onCancel} disabled={flow.busy} style={dialogButtonStyle('secondary', isMobile, flow.busy)}>{pt ? 'Cancelar' : 'Cancel'}</button>
        <button data-agx-write type="button" data-account-switch-confirm onClick={() => { void flow.confirm() }} disabled={flow.busy || !flow.chosen}
          style={dialogButtonStyle('primary', isMobile, flow.busy || !flow.chosen)}>{flow.confirmLabel}</button>
      </DialogActions>
    </div>
  )
}

/** The notice above the composer. Absent unless the last turn hit a limit AND another account can take it. */
export function AccountLimitBand({ sessionId, lang, onSwitched }: { sessionId: string; lang: string; onSwitched: (newId: string) => void }) {
  const pt = lang === 'pt'
  const [info] = useSwitchInfo(sessionId, lang)
  const [open, setOpen] = useState(false)
  // A dismissal holds for THIS limit only: the next one (a new reset time) shows again. It is kept
  // per session in localStorage so a reload or re-entering the session does not bring it back.
  const key = info?.limit ? `${info.limit.resetsAt ?? ''}:${info.limit.at ?? ''}:${info.limit.pendingPreview ?? ''}` : ''
  const storeKey = `agentistics.accountLimitDismissed.${sessionId}`
  const [dismissed, setDismissedState] = useState<string | null>(() => {
    try { return localStorage.getItem(storeKey) } catch { return null }
  })
  const setDismissed = (k: string) => {
    setDismissedState(k)
    try { localStorage.setItem(storeKey, k) } catch { /* private mode: the dismissal lasts this view only */ }
  }
  const only = showLimitOnly(info)
  const visible = (showLimitNotice(info) || only) && dismissed !== key
  return (
    <>
      <div className={`handoff-band-wrap ${visible ? 'visible' : ''}`} inert={!visible} aria-hidden={!visible} data-account-limit-band>
        <div className="handoff-band-clip">
          <div className="handoff-band" role="status" style={{ '--handoff-tone': 'var(--anthropic-orange)' } as CSSProperties}>
            <div className="handoff-band-copy">
              <strong>{only ? (pt ? 'Limite de uso atingido' : 'Usage limit reached') : info ? noticeTitle(info, pt) : ''}</strong>
              <span>{only
                ? (info?.limit?.message ?? '')
                : [info?.current?.label, resetPhrase(info?.limit?.resetsAt, pt)].filter(Boolean).join(' · ') || (pt ? 'Escolha a conta e o assistente para continuar.' : 'Choose the account and assistant to carry on.')}</span>
            </div>
            <div className="handoff-actions">
              {!only && <button data-agx-write type="button" className="primary" onClick={() => setOpen(true)}>{pt ? 'Continuar na outra conta' : 'Continue on the other account'}</button>}
              <button type="button" className="icon" aria-label={pt ? 'Dispensar' : 'Dismiss'} onClick={() => setDismissed(key)}><X size={16} /></button>
            </div>
          </div>
        </div>
      </div>
      {info && <AccountSwitchDialog open={open} sessionId={sessionId} info={info} lang={lang} fromLimit onClose={() => setOpen(false)} onSwitched={onSwitched} />}
    </>
  )
}

/**
 * HOTFIX.LOGIN-EXPIRADO — the bar above the composer when the session's account cannot work: its
 * harness refused the login, or the account is signed out. It has NO dismiss: it goes away only when
 * the account works again (then it offers to re-send the refused message) or the session moves to
 * another account. "Sign in again" is the Add-account steps for the SAME account (never a terminal);
 * "Switch account" is the existing switch dialog.
 */
export function AccountLoginBand({ sessionId, lang, onSwitched }: { sessionId: string; lang: string; onSwitched: (newId: string) => void }) {
  const pt = lang === 'pt'
  const t = AUTH_COPY(pt)
  const [info, reload] = useSwitchInfo(sessionId, lang)
  const [relogin, setRelogin] = useState<{ accountId: string; who: string; pending?: string } | null>(null)
  const [switching, setSwitching] = useState(false)
  const [renewed, setRenewed] = useState<{ accountId: string; pending?: string } | null>(null)
  const [resending, setResending] = useState(false)
  const [resendError, setResendError] = useState(false)
  const { act } = useFleet(pt ? 'pt' : 'en', false)
  useEffect(() => { setRenewed(null); setRelogin(null); setSwitching(false) }, [sessionId])
  const bar = authBar({ auth: info?.auth, currentAccountId: info?.current?.id, renewed })
  const visible = bar.kind !== 'none'
  const harness = (info?.current?.harness ?? 'claude') as HarnessId
  const who = (bar.kind === 'blocked' ? bar.auth.label : undefined) ?? info?.current?.label ?? (pt ? 'desta sessão' : 'of this session')
  async function resend(text: string) {
    setResending(true); setResendError(false)
    const out = await act({ id: sessionId, action: 'prompt', text })
    setResending(false)
    if (!out.ok) { setResendError(true); return }
    setRenewed(null)
  }
  return (
    <>
      <div className={`handoff-band-wrap ${visible ? 'visible' : ''}`} inert={!visible} aria-hidden={!visible} data-account-login-band={bar.kind}>
        <div className="handoff-band-clip">
          <div className="handoff-band" role={bar.kind === 'blocked' ? 'alert' : 'status'}
            style={{ '--handoff-tone': bar.kind === 'renewed' ? 'var(--accent-green)' : 'var(--accent-red)' } as CSSProperties}>
            <div className="handoff-band-copy">
              {bar.kind === 'blocked' && <>
                <strong><KeyRound size={14} aria-hidden style={{ verticalAlign: '-2px', marginRight: 6 }} />{bar.auth.state === 'expired' ? t.expired(who) : t.signedOut(who)}</strong>
                <span>{bar.auth.relogin ? t.why : t.whyNoRelogin}</span>
              </>}
              {bar.kind === 'renewed' && <>
                <strong>{t.renewed}</strong>
                <span>{resendError ? t.resendFailed : t.resendQ}</span>
              </>}
            </div>
            <div className="handoff-actions">
              {bar.kind === 'blocked' && <>
                {bar.auth.relogin && <button data-agx-write type="button" className="primary" data-account-relogin onClick={() => setRelogin({ accountId: bar.auth.accountId, who, ...(bar.auth.pending ? { pending: bar.auth.pending } : {}) })}>{t.relogin}</button>}
                {canSwitch(info ?? null) && <button data-agx-write type="button" data-account-login-switch onClick={() => setSwitching(true)}>{t.switch}</button>}
              </>}
              {bar.kind === 'renewed' && <>
                <button data-agx-write type="button" className="primary" data-account-resend disabled={resending} onClick={() => { void resend(bar.pending) }}>{resending ? t.resending : t.resend}</button>
                <button type="button" onClick={() => setRenewed(null)}>{t.notNow}</button>
              </>}
            </div>
          </div>
        </div>
      </div>
      {relogin && (
        <ReloginModal accountId={relogin.accountId} harness={harness} who={relogin.who} lang={pt ? 'pt' : 'en'}
          onClose={() => { setRelogin(null); reload() }}
          onDone={r => { if (r.same) setRenewed({ accountId: relogin.accountId, ...(relogin.pending ? { pending: relogin.pending } : {}) }); reload() }} />
      )}
      {info && <AccountSwitchDialog open={switching} sessionId={sessionId} info={info} lang={lang} fromLimit={false} onClose={() => setSwitching(false)} onSwitched={onSwitched} />}
    </>
  )
}
