/**
 * SessionActions — the verbs for one session, in the panel's header.
 *
 * IT DECIDES NOTHING. Every verb, its label, whether it is enabled and why not all arrive already
 * decided on the fleet row, resolved by the same `sessionActions` the terminal cockpit resolves
 * every keypress against. A browser-side re-derivation would be a second set of rules, and it goes
 * wrong in the expensive direction — offering `approve` on a numbered dialog belonging to a harness
 * with no verified way to pick, where the keystroke takes whichever row happens to be highlighted.
 *
 * A DISABLED VERB IS SHOWN, NOT REMOVED. That is the cockpit's call and the reasoning carries: with
 * a fleet agentop did not start, a menu that drops from eight verbs to three reads as a broken
 * feature, and absence says nothing about WHY. So it is dimmed, unclickable, and carries the row's
 * own sentence when the row has one.
 *
 * `kill` ASKS FIRST. It is the one verb here that destroys work, and the confirmation is inline
 * rather than a modal so the row it acts on stays on screen while the question is being answered.
 */

import { ConfirmModal } from '../../pages/settings/primitives'
import { offerHeldKill } from '../../lib/heldKill'
import { useEscapeOwner } from '../../lib/overlayStack'
import { Fragment, useEffect, useRef, useState } from 'react'
import { MoreHorizontal, X } from 'lucide-react'
import { AccountSwitchDialog, useSwitchInfo } from './AccountSwitch'
import { canSwitch } from '../../lib/accountSwitch'
import { SessionFiling } from '../tasks/SessionFiling'
import { StopSessionConfirm } from '../tasks/StopSessionConfirm'
import { boardCopy } from '../tasks/copy'
import { cloudLaunched } from '../../lib/cloudLaunch'
import { CLOUD_HARNESSES } from '../../lib/cloudRunner'
import { crt } from '../../lib/cloudRunnerText'
import { SendToCloud } from '../cloudRunner/SendToCloud'
import type { FleetActionId, FleetRow, FleetVerb } from '../../lib/fleet'
import { withReopening } from '../../lib/reopeningStore'
import { pushNotification } from '../../lib/notifications'
import { terminalNeedsConfirm, terminalToast } from '../../lib/terminalSwitch'
import { resumeCommandFor } from '../../lib/resumeCommand'
import type { SurfaceHarnessId } from '@agentistics/core'
import { randomId } from '../../lib/uid'

export interface SessionActionsProps {
  row: FleetRow
  lang: 'pt' | 'en'
  act: (req: { id: string; action: FleetActionId; text?: string; choice?: number; force?: boolean })
    => Promise<{ ok: boolean; message: string; id?: string; memoryBudget?: true; held?: true; queuedId?: string }>
  /** Called after a verb that removes the row, so the panel can step away from it. */
  onGone?: () => void
  /**
   * An action created a session and this is where it is. Absent on a surface with nowhere to go —
   * the action still runs, it simply does not navigate.
   */
  onOpened?: (id: string) => void
  /**
   * SURFACE CONTROLS THAT SHARE THIS MENU, drawn above the row's own verbs.
   *
   * On a phone the session bar had six controls and no room left for the TITLE — the one thing on
   * it that says which session you are looking at. Reported as exactly that. They come in here
   * rather than into a second popover beside this one, because two menus on a 390px bar is the
   * accumulation being complained about, rearranged.
   *
   * They are the CALLER's: this component knows the row's verbs and nothing about filters, panels
   * or metrics. Each carries its own `onSelect`, and the menu closes after it.
   */
  extra?: {
    id: string
    write?: boolean
    label: string
    icon?: React.ReactNode
    /** A count or a figure the row would otherwise have shown on the bar (`1`, `59%`). */
    badge?: string
    /** Marks the one that is currently showing, so the menu says where you are. */
    on?: boolean
    onSelect: (trigger?: HTMLElement | null) => void
  }[]
  /**
   * A CONTROL, not a row — drawn above `extra` and above the verbs.
   *
   * Some of what came off the bar is not a list item. The view switch is a SEGMENTED CONTROL: its
   * two halves are alternatives to each other, and that is the whole of what it says. Listed as two
   * rows they read as two independent things you could pick, which is not the same statement — so
   * it comes in as itself and this menu only places it.
   *
   * It is a function of `close` because the caller owns what its control does, and a menu that
   * stays open after you have used it is a menu you then have to dismiss.
   */
  extraTop?: (close: () => void) => React.ReactNode
  /**
   * DRAWN IN PLACE instead of behind the ⋯ button: no trigger, no popover, no click-away — the
   * menu's body as a block of the caller's layout. The phone's session panel (a `Drawer`) is
   * already the menu, so a second popover inside it would be a menu inside a menu. Everything the
   * popover does — the verbs, their refusals, the confirmations, the notice — is the same code.
   */
  inline?: boolean
  /** Hand a held "End anyway?" question to the page-level host even while this menu is mounted (a drawer is still mounted while it slides shut, and a dialog inside it goes with it). */
  heldToHost?: boolean
}

/** The verbs that take a line of text before they can run. */
/**
 * Verbs that ask for a line of text before they run.
 *
 * `task` is NOT one of them any more. It used to open a bare field, which meant filing a session
 * under existing work required remembering the name and typing it identically — and a name typed
 * one character differently is a second task with the metrics split between them. It now opens the
 * same `TaskPicker` the board and the aside use: search, pick, or create.
 */
const TEXT_VERBS = new Set<string>(['rename', 'note'])

/** Shown in the menu, in this order. `prompt` and `approve` have their own places in the chat. */
// `openTask` and `finishTask` are GONE from this menu and from the fleet's verbs: they asked about
// a delivery at a moment nobody was thinking about one. The question moved to the stop confirmation
// — see `StopSessionConfirm` — which is when somebody actually knows the answer.
// `archive` / `delete` arrive only on a NATIVE row (the server offers them nowhere else), after `kill`
// because both need the session ended first.
// `terminal` (F2.0b) is offered by the server only on a row running over its harness's protocol.
const MENU_ORDER: string[] = ['rename', 'note', 'task', 'resume', 'terminal', 'structured', 'fork', 'kill', 'forget', 'archive', 'delete']

export function SessionActions({
  row, lang, act, onGone, onOpened, extra = [], extraTop, inline = false, heldToHost = false,
}: SessionActionsProps) {
  /** Open when the `task` verb was picked — see `TEXT_VERBS`. */
  const [linking, setLinking] = useState(false)
  const pt = lang === 'pt'
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [asking, setAsking] = useState<FleetVerb | null>(null)
  const [draft, setDraft] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [confirmingForget, setConfirmingForget] = useState(false)
  /** `delete` is PERMANENT, so it asks once more, in words, before it runs. */
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  /** `terminal` on a row that is mid-turn ends that turn, so it asks first (a idle one just switches). */
  const [confirmingTerminal, setConfirmingTerminal] = useState(false)
  /** `structured` ends the live terminal session before resuming the conversation in the chat, so it asks first. */
  const [confirmingStructured, setConfirmingStructured] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  /** The memory gate refused a fork: "Iniciar mesmo assim" is offered (behind a confirmation), and the queue entry it filed is cancelled first. */
  const [forkRefused, setForkRefused] = useState<{ queuedId?: string } | null>(null)
  const [confirmingFork, setConfirmingFork] = useState(false)
  /** `kill` refused because the session is in use right now: the sentence the second, explicit confirm asks over (it re-sends with `force`). */
  const [killHeld, setKillHeld] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  // CONTA.TROCA: asked only while the menu is open, so a list of rows costs nothing.
  const [switching, setSwitching] = useState(false)
  const [sending, setSending] = useState(false)
  const [switchInfo] = useSwitchInfo(open || inline || switching ? row.id : undefined, lang)

  // A different row is a different set of answers: an in-flight rename must not carry across.
  useEffect(() => {
    setOpen(false); setAsking(null); setDraft(''); setConfirming(false); setConfirmingDelete(false); setConfirmingForget(false); setConfirmingTerminal(false); setConfirmingStructured(false); setNotice(null); setForkRefused(null); setConfirmingFork(false); setKillHeld(null)
  }, [row.id])

  useEffect(() => { if (asking) inputRef.current?.focus() }, [asking])

  const verbs = MENU_ORDER
    .map(a => row.verbs.find(v => v.action === a))
    .filter((v): v is FleetVerb => v !== undefined)

  // A menu inside the phone drawer is unmounted while its kill is in flight; it then hands a refusal to the page-level host.
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  async function run(action: FleetActionId, text?: string, force = false) {
    setBusy(true)
    if (action === 'fork') setForkRefused(null)
    // ENDING shows its own state on the session view (`SessionEnding`), so the question and the menu
    // step aside at once instead of sitting over it — on a phone that is the drawer covering it.
    if (action === 'kill') { setConfirming(false); setOpen(false) }
    const call = () => act({ id: row.id, action, ...(text !== undefined ? { text } : {}), ...(force ? { force: true } : {}) })
    const out = await (action === 'resume' || action === 'structured' ? withReopening([row.id], call) : call())
    setBusy(false)
    setNotice(out.message)
    // The switch to a terminal says what happened in the app's own toast — success AND refusal (a
    // harness that cannot resume by id answers with a sentence naming itself), because on success the
    // menu closes and an inline notice would go with it.
    if (action === 'terminal') pushNotification(terminalToast(out, lang))
    // Each refused attempt needs feedback, even when its text matches a previously seen bell row.
    // In use: no error toast — the SECOND question (a confirm dialog) says it, and `force` ends it on purpose.
    if (action === 'kill' && !out.ok && out.held === true) { if (mounted.current && !heldToHost) setKillHeld(out.message); else if (!offerHeldKill({ id: row.id, message: out.message })) { setNotice(out.message); setKillHeld(null) }; return }
    if (action === 'kill' && !out.ok) pushNotification({ type: 'error', title: pt ? 'Encerrar sessão' : 'End session', message: out.message, meta: { notificationKey: `session-kill-refused:${row.id}:${randomId()}` } })
    if (action === 'fork' && !out.ok && out.memoryBudget === true) setForkRefused({ ...(out.queuedId ? { queuedId: out.queuedId } : {}) })
    if (!out.ok) { setConfirmingTerminal(false); setConfirmingStructured(false); return }
    setAsking(null); setDraft(''); setConfirming(false); setConfirmingDelete(false); setConfirmingForget(false); setConfirmingTerminal(false); setConfirmingStructured(false); setOpen(false)
    // An archived or deleted session leaves the list exactly as an ended one does.
    if (action === 'kill' || action === 'forget' || action === 'archive' || action === 'delete') onGone?.()
    // A REOPEN LANDS SOMEWHERE. It mints a NEW row and retires the one it was asked about, so
    // staying put leaves the reader on a dead session with a success message over it — reported as
    // "the reopen did nothing". The server hands back the new id precisely so this can follow it.
    if ((action === 'resume' || action === 'fork' || action === 'structured') && out.id) onOpened?.(out.id)
  }

  function pick(v: FleetVerb) {
    if (!v.enabled) return
    setNotice(null)
    // Filing under a task is a CHOICE from what exists, not a line of text — see `TEXT_VERBS`.
    if (v.action === 'task') { setOpen(false); setLinking(true); return }
    if (TEXT_VERBS.has(v.action)) {
      // Seeded with what the row already has, so renaming is an edit rather than a retype.
      setDraft(v.action === 'rename' ? row.title : (row.note ?? ''))
      setAsking(v)
      return
    }
    if (v.action === 'kill') { setConfirming(true); return }
    if (v.action === 'forget') { setConfirmingForget(true); return }
    if (v.action === 'delete') { setConfirmingDelete(true); return }
    if (v.action === 'terminal' && terminalNeedsConfirm(row.state)) { setConfirmingTerminal(true); return }
    if (v.action === 'structured') { setConfirmingStructured(true); return }
    void run(v.action as FleetActionId)
  }

  /** The confirmed override: drop the queue entry the refused fork filed (if any), then the same fork with `force: true`. */
  async function forkAnyway() {
    setConfirmingFork(false)
    const queuedId = forkRefused?.queuedId
    if (queuedId) {
      const res = await fetch(`/api/resources/queue/${encodeURIComponent(queuedId)}`, { method: 'DELETE' }).catch(() => null)
      // Already gone (it started, or was cancelled elsewhere): nothing queued is left to duplicate.
      if (res && !res.ok && res.status !== 404) {
        setNotice(pt ? 'Não foi possível tirar a ramificação da fila; nada foi iniciado.' : 'Could not take the fork off the queue; nothing was started.')
        return
      }
    }
    setForkRefused(null)
    await run('fork', undefined, true)
  }

  const shown = inline || open
  const ended = row.state === 'closed' || row.state === 'exited' || row.state === 'lost'
  const resumeId = row.conversationId ?? (row.id.startsWith('closed:') ? row.id.slice('closed:'.length) : undefined)
  const resumeCmd = ended && row.harness !== 'agentistics' && resumeId
    ? resumeCommandFor(row.harness as SurfaceHarnessId, resumeId, row.cwd)
    : null
  // CONTA.TROCA: offered whenever another account (of this or any other harness) can take it — just above `kill`,
  // with the other verbs that act on the session itself.
  const switchItem = canSwitch(switchInfo) ? (
                  <button data-agx-write
                    type="button"
                    data-account-switch-item
                    onClick={() => { setOpen(false); setSwitching(true) }}
                    style={{
                      display: 'flex', alignItems: 'center', width: '100%', textAlign: 'left', padding: '8px 10px', borderRadius: 8,
                      ...(inline ? { minHeight: 44 } : {}),
                      border: 'none', background: 'transparent', color: 'var(--text-primary)', cursor: 'pointer',
                      fontFamily: 'inherit', fontSize: inline ? 14 : 12.5,
                    }}
                    onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-elevated)' }}
                    onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
                  >
                    {pt ? 'Trocar conta' : 'Switch account'}
                  </button>
  ) : null
  // RN.12: a local Claude or Gemini session can be handed to the Cloud. Nothing at all before the launch.
  const sendItem = cloudLaunched() && (CLOUD_HARNESSES as readonly string[]).includes(row.harness) && !row.id.startsWith('closed:') ? (
    <button data-agx-write type="button" data-send-to-cloud-item onClick={() => { setOpen(false); setSending(true) }}
      style={{
        display: 'flex', alignItems: 'center', width: '100%', textAlign: 'left', padding: '8px 10px', borderRadius: 8,
        ...(inline ? { minHeight: 44 } : {}),
        border: 'none', background: 'transparent', color: 'var(--text-primary)', cursor: 'pointer',
        fontFamily: 'inherit', fontSize: inline ? 14 : 12.5,
      }}>
      {crt('sendTitle', lang)}
    </button>
  ) : null
  useEscapeOwner(asking !== null, () => { setAsking(null); setDraft('') })
  return (
    <div style={inline ? { display: 'flex', flexDirection: 'column' } : { position: 'relative', flexShrink: 0 }}>
      {!inline && <button
        ref={triggerRef}
        onClick={() => setOpen(v => !v)}
        aria-label={pt ? 'Ações da sessão' : 'Session actions'}
        title={pt ? 'Ações da sessão' : 'Session actions'}
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: 32, height: 32, borderRadius: 9, cursor: 'pointer', flexShrink: 0,
          border: '1px solid var(--border-subtle)', background: 'transparent',
          color: 'var(--text-secondary)',
        }}
      >
        <MoreHorizontal size={16} />
      </button>}

      {linking && (
        <SessionFiling
          session={{
            id: row.id, title: row.title,
            ...(row.harness ? { harness: row.harness } : {}),
            ...(row.task ? { task: row.task } : {}),
          }}
          lang={lang}
          onChanged={() => setNotice(boardCopy(lang).filed)}
          onClose={() => setLinking(false)}
        />
      )}

      {switchInfo && (
        <AccountSwitchDialog open={switching} sessionId={row.id} info={switchInfo} lang={lang} fromLimit={!!switchInfo.limit}
          onClose={() => setSwitching(false)} onSwitched={id => onOpened?.(id)} />
      )}

      {sending && <SendToCloud lang={lang} sessionId={row.id} onClose={() => setSending(false)} />}

      {shown && (
        <>
          {/* Click-away. A popover that closes only on its own trigger is one people close by
              navigating away from the page. */}
          {!inline && <div onClick={() => { setOpen(false); setAsking(null); setConfirming(false) }}
               style={{ position: 'fixed', inset: 0, zIndex: 20 }} />}
          {/* `role="menu"` + `data-portalled-menu` put the popover under the shared glass rule (index.css). */}
          <div {...(inline ? {} : { role: 'menu', 'data-portalled-menu': '' })} style={inline ? { display: 'flex', flexDirection: 'column' } : {
            position: 'absolute', top: '100%', right: 0, zIndex: 21, marginTop: 6,
            minWidth: 240, maxWidth: 320,
            background: 'var(--bg-surface)', border: '1px solid var(--border)',
            borderRadius: 12, padding: 5, boxShadow: 'var(--ag-shadow-menu)',
          }}>
            {/* THE SURFACE'S OWN CONTROLS, first: they are what the bar gave up to make room for the
                title, and burying them under the row's verbs would make the trade a bad one. A rule
                separates them because they act on THIS SCREEN while the verbs act on the SESSION. */}
            {!asking && !confirming && !confirmingDelete && !confirmingTerminal && !confirmingStructured && extraTop && (
              <div style={{ padding: '2px 2px 6px' }}>{extraTop(() => setOpen(false))}</div>
            )}

            {!asking && !confirming && !confirmingDelete && !confirmingTerminal && !confirmingStructured && extra.length > 0 && (
              <div style={{
                display: 'flex', flexDirection: 'column',
                marginBottom: 4, paddingBottom: 4, borderBottom: '1px solid var(--border-subtle)',
              }}>
                {extra.map(x => (
                  <button
                    key={x.id}
                    data-agx-write={x.write || x.id === 'away' ? true : undefined}
                    onClick={e => { setOpen(false); x.onSelect(triggerRef.current ?? e.currentTarget) }}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 9, width: '100%', textAlign: 'left',
                      // 44px: this menu is opened with a thumb, and the rule this repo holds every
                      // other mobile target to.
                      minHeight: 44, padding: '6px 10px', borderRadius: 8,
                      border: 'none', background: 'transparent',
                      color: x.on ? 'var(--anthropic-orange)' : 'var(--text-primary)',
                      cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5,
                      fontWeight: x.on ? 650 : 400,
                    }}
                    onMouseEnter={e => { e.currentTarget.style.background = 'var(--bg-elevated)' }}
                    onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
                  >
                    {x.icon && <span style={{ display: 'flex', flexShrink: 0 }}>{x.icon}</span>}
                    <span style={{ minWidth: 0, flex: 1 }}>{x.label}</span>
                    {/* The figure the bar used to print. It is why some of these are worth opening
                        at all — a metrics row saying nothing is one nobody presses. */}
                    {x.badge && (
                      <span style={{
                        flexShrink: 0, fontSize: 11, fontWeight: 600,
                        color: x.on ? 'var(--anthropic-orange)' : 'var(--text-tertiary)',
                      }}>{x.badge}</span>
                    )}
                  </button>
                ))}
              </div>
            )}

            {asking ? (
              <form
                onSubmit={e => { e.preventDefault(); void run(asking.action as FleetActionId, draft.trim()) }}
                style={{ padding: 6, display: 'flex', flexDirection: 'column', gap: 8 }}
              >
                <label style={{
                  fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase',
                  letterSpacing: '0.05em', color: 'var(--text-tertiary)',
                }}>
                  {asking.label}
                </label>
                <input
                  ref={inputRef}
                  value={draft}
                  onChange={e => setDraft(e.target.value)}
                  style={{
                    width: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: 8,
                    border: '1px solid var(--border-subtle)', background: 'var(--bg-elevated)',
                    color: 'var(--text-primary)', fontFamily: 'inherit', fontSize: 13, outline: 'none',
                  }}
                />
                <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                  <button type="button" onClick={() => { setAsking(null); setDraft('') }} style={ghostBtn}>
                    {pt ? 'Cancelar' : 'Cancel'}
                  </button>
                  <button data-agx-write type="submit" disabled={busy} style={primaryBtn}>
                    {pt ? 'Salvar' : 'Save'}
                  </button>
                </div>
              </form>
            ) : confirmingDelete ? (
              <div role="alertdialog" aria-label={pt ? 'Apagar sessão' : 'Delete session'} style={{ padding: '6px 6px 4px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={{ fontSize: 12.5, lineHeight: 1.45, color: 'var(--text-primary)' }}>
                  {pt
                    ? `Apagar "${row.title}"? A conversa some de vez — isto não pode ser desfeito. Arquivar a guarda fora da lista.`
                    : `Delete "${row.title}"? The conversation is gone for good — this cannot be undone. Archiving keeps it out of the list instead.`}
                </span>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                  <button type="button" style={ghostBtn} disabled={busy} onClick={() => setConfirmingDelete(false)}>
                    {pt ? 'Cancelar' : 'Cancel'}
                  </button>
                  <button data-agx-write type="button" style={{ ...primaryBtn, background: 'var(--accent-red)' }} disabled={busy} onClick={() => { void run('delete') }}>
                    {pt ? 'Apagar' : 'Delete'}
                  </button>
                </div>
              </div>
            ) : confirmingStructured ? (
              <div role="alertdialog" aria-label={pt ? 'Voltar ao chat' : 'Back to chat'} style={{ padding: '6px 6px 4px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={{ fontSize: 12.5, lineHeight: 1.45, color: 'var(--text-primary)' }}>
                  {pt
                    ? 'A sessão no terminal é encerrada e a conversa continua aqui no chat.'
                    : 'The terminal session ends and the conversation continues here in the chat.'}
                </span>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                  <button type="button" style={ghostBtn} disabled={busy} onClick={() => setConfirmingStructured(false)}>
                    {pt ? 'Cancelar' : 'Cancel'}
                  </button>
                  <button data-agx-write type="button" style={primaryBtn} disabled={busy} onClick={() => { void run('structured') }}>
                    {pt ? 'Voltar ao chat' : 'Back to chat'}
                  </button>
                </div>
              </div>
            ) : confirmingTerminal ? (
              <div role="alertdialog" aria-label={pt ? 'Abrir no terminal' : 'Open in terminal'} style={{ padding: '6px 6px 4px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={{ fontSize: 12.5, lineHeight: 1.45, color: 'var(--text-primary)' }}>
                  {pt
                    ? `"${row.title}" está no meio de uma resposta. Abrir no terminal encerra essa resposta e retoma a mesma conversa num terminal. Continuar?`
                    : `"${row.title}" is in the middle of a reply. Opening it in a terminal ends that reply and resumes the same conversation in a terminal. Continue?`}
                </span>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                  <button type="button" style={ghostBtn} disabled={busy} onClick={() => setConfirmingTerminal(false)}>
                    {pt ? 'Cancelar' : 'Cancel'}
                  </button>
                  <button data-agx-write type="button" style={primaryBtn} disabled={busy} onClick={() => { void run('terminal') }}>
                    {pt ? 'Abrir no terminal' : 'Open in terminal'}
                  </button>
                </div>
              </div>
            ) : confirming ? (
              <StopSessionConfirm
                title={row.title}
                sessionId={row.id}
                {...(row.task ? { task: row.task } : {})}
                lang={lang}
                busy={busy}
                onStop={() => run('kill')}
                onCancel={() => setConfirming(false)}
                onNotice={setNotice}
                styles={{ danger: { ...primaryBtn, background: 'var(--accent-red)' }, plain: ghostBtn }}
              />
            ) : (
              <>
                {verbs.map(v => (
                  <Fragment key={v.action}>
                  {v.action === 'kill' && switchItem}
                  {v.action === 'kill' && sendItem}
                  <button data-agx-write
                    onClick={() => pick(v)}
                    disabled={!v.enabled}
                    title={v.reason}
                    style={{
                      display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2,
                      width: '100%', textAlign: 'left', padding: '8px 10px', borderRadius: 8,
                      // In place, on a phone's panel: the 44px row every other entry there has.
                      ...(inline ? { minHeight: 44, justifyContent: 'center' } : {}),
                      border: 'none', background: 'transparent',
                      color: v.enabled
                        ? (v.action === 'kill' || v.action === 'delete' ? 'var(--accent-red)' : 'var(--text-primary)')
                        : 'var(--text-tertiary)',
                      cursor: v.enabled ? 'pointer' : 'default',
                      opacity: v.enabled ? 1 : 0.6,
                      fontFamily: 'inherit', fontSize: inline ? 14 : 12.5,
                    }}
                    onMouseEnter={e => { if (v.enabled) e.currentTarget.style.background = 'var(--bg-elevated)' }}
                    onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      {v.label}
                    </span>
                    {/* The row's OWN sentence for why it cannot take this verb. A control that
                        refuses silently is indistinguishable from one that is broken. */}
                    {!v.enabled && v.reason && (
                      <span style={{ fontSize: 10.5, lineHeight: 1.4, color: 'var(--text-tertiary)' }}>
                        {v.reason}
                      </span>
                    )}
                  </button>
                  </Fragment>
                ))}
                {!verbs.some(v => v.action === 'kill') && switchItem}
                {!verbs.some(v => v.action === 'kill') && sendItem}
                {/* Attaching hands over a real terminal, which a browser tab does not have. The
                    command is offered instead of a button that cannot work. A native session has
                    no terminal at all (`attachCommand` is empty), so the block is left out. */}
                {row.attachCommand && <div style={{
                  margin: '5px 5px 3px', paddingTop: 8, borderTop: '1px solid var(--border-subtle)',
                  display: 'flex', flexDirection: 'column', gap: 4,
                }}>
                  <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                    {pt ? 'Entrar por um terminal:' : 'Enter from a terminal:'}
                  </span>
                  <code
                    onClick={() => { void navigator.clipboard?.writeText(row.attachCommand) }}
                    title={pt ? 'Copiar' : 'Copy'}
                    style={{
                      display: 'block', padding: '6px 8px', borderRadius: 7, cursor: 'pointer',
                      background: 'var(--bg-base)', border: '1px solid var(--border-subtle)',
                      fontFamily: "'JetBrains Mono', 'Fira Code', Menlo, Consolas, monospace",
                      fontSize: 10.5, color: 'var(--text-secondary)',
                      overflowX: 'auto', whiteSpace: 'pre',
                    }}
                  >
                    {row.attachCommand}
                  </code>
                </div>}
                {/* An ended conversation can also be picked up straight in the harness's own CLI. Never offered on a
                    running row: a second process on the same conversation would be a twin. */}
                {resumeCmd && <div style={{
                  margin: '5px 5px 3px', display: 'flex', flexDirection: 'column', gap: 4,
                }}>
                  <span style={{ fontSize: 10, color: 'var(--text-tertiary)' }}>
                    {pt ? 'Retomar direto na ferramenta:' : 'Resume in the tool itself:'}
                  </span>
                  <code
                    data-resume-command
                    onClick={() => { void navigator.clipboard?.writeText(resumeCmd) }}
                    title={pt ? 'Copiar' : 'Copy'}
                    style={{
                      display: 'block', padding: '6px 8px', borderRadius: 7, cursor: 'pointer',
                      background: 'var(--bg-base)', border: '1px solid var(--border-subtle)',
                      fontFamily: "'JetBrains Mono', 'Fira Code', Menlo, Consolas, monospace",
                      fontSize: 10.5, color: 'var(--text-secondary)',
                      overflowX: 'auto', whiteSpace: 'pre',
                    }}
                  >
                    {resumeCmd}
                  </code>
                </div>}
              </>
            )}

            {notice && (
              <p role="status" style={{
                margin: '6px 6px 4px', fontSize: forkRefused ? 12 : 11, lineHeight: 1.45,
                color: forkRefused ? 'var(--text-primary)' : 'var(--text-tertiary)',
              }}>
                {notice}
              </p>
            )}
            {forkRefused && !busy && (
              <button data-agx-write
                type="button"
                data-fork-anyway
                onClick={() => setConfirmingFork(true)}
                style={{
                  margin: '2px 6px 6px', padding: '7px 12px', borderRadius: 9, cursor: 'pointer',
                  minHeight: inline ? 44 : undefined,
                  border: '1px solid var(--accent-red)', background: 'transparent',
                  color: 'var(--accent-red)', fontFamily: 'inherit', fontSize: 12.5,
                }}
              >
                {pt ? 'Iniciar mesmo assim' : 'Start anyway'}
              </button>
            )}
          </div>
        </>
      )}
      {killHeld !== null && <ConfirmModal
        open
        title={pt ? 'Encerrar mesmo assim?' : 'End anyway?'}
        message={killHeld}
        confirmLabel={pt ? 'Encerrar mesmo assim' : 'End anyway'}
        cancelLabel={pt ? 'Cancelar' : 'Cancel'}
        busy={busy}
        focusCancel
        onConfirm={() => { setKillHeld(null); void run('kill', undefined, true) }}
        onCancel={() => setKillHeld(null)}
      />}
      {confirmingFork && <ConfirmModal
        open
        title={pt ? 'Iniciar mesmo assim?' : 'Start anyway?'}
        message={forkRefused?.queuedId
          ? (pt
            ? 'Esta máquina está com pouca memória e a ramificação está na fila. Iniciar agora tira ela da fila e ignora a verificação de memória — a máquina pode ficar lenta ou fechar outros programas.'
            : 'This machine is low on memory and the fork is queued. Starting now takes it off the queue and overrides the memory check — the machine may slow down or close other programs.')
          : (pt
            ? 'Esta máquina está com pouca memória. Iniciar agora ignora a verificação de memória — a máquina pode ficar lenta ou fechar outros programas.'
            : 'This machine is low on memory. Starting now overrides the memory check — the machine may slow down or close other programs.')}
        confirmLabel={pt ? 'Iniciar mesmo assim' : 'Start anyway'}
        cancelLabel={pt ? 'Cancelar' : 'Cancel'}
        busy={busy}
        focusCancel
        onConfirm={() => { void forkAnyway() }}
        onCancel={() => setConfirmingFork(false)}
      />}
      {confirmingForget && <ConfirmModal
        open
        title={pt ? 'Remover da lista?' : 'Remove from list?'}
        message={pt ? 'A conversa será preservada. Se o processo estiver rodando, ele continuará.' : 'The conversation is preserved. A running process will keep running.'}
        confirmLabel={pt ? 'Remover da lista' : 'Remove from list'}
        cancelLabel={pt ? 'Cancelar' : 'Cancel'}
        busy={busy}
        onConfirm={() => { void run('forget') }}
        onCancel={() => setConfirmingForget(false)}
      />}
    </div>
  )
}

const ghostBtn: React.CSSProperties = {
  padding: '6px 11px', borderRadius: 8, cursor: 'pointer',
  border: '1px solid var(--border-subtle)', background: 'transparent',
  color: 'var(--text-secondary)', fontFamily: 'inherit', fontSize: 12,
}

const primaryBtn: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 5,
  padding: '6px 12px', borderRadius: 8, cursor: 'pointer', border: 'none',
  background: 'var(--anthropic-orange)', color: '#fff',
  fontFamily: 'inherit', fontSize: 12, fontWeight: 650,
}
