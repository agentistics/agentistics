/**
 * HomeAsk — "what do you need?": THE SESSION COMPOSER (`SessionChat` with a `front`, never a second
 * input), and under it everything what is written could do, best guess first (`homeOptions`). Enter runs
 * the highlighted row, the arrows move it, a click runs any row. It owns no action: each one is the
 * caller's, and a failure keeps the words, the files and the audio in the field.
 */
import { useCallback, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { MessageCircle, Plus, Terminal } from 'lucide-react'
import type { ControlSession } from '@agentistics/tui/control/session-fleet'
import { SessionChat } from '../sessions/SessionChat'
import type { ChatAct, ChatSource } from '../sessions/chatSource'
import type { ChatTurn } from '../sessions/ChatBubble'
import { Pill } from '../Pill'
import { dialogButtonStyle } from '../../pages/settings/primitives'
import { homeOptions, type HomeOption, type HomeRow } from '../../lib/homeScreen'
import type { ComposerFront, ComposerHandle } from '../../lib/composerFront'
import type { VaultSelection } from '../../lib/vaultChip'
import { attachmentName, splitMessage } from '../../lib/messageAttachments'

/** What was written in the box, as the composer would have sent it. */
export interface HomeMessage {
  /** Attachment paths first, then the words — exactly what a session would receive. */
  full: string
  text: string
  attachments: { name: string; path: string }[]
  vault?: VaultSelection
}

export interface HomeAskProps {
  lang: 'pt' | 'en'
  isMobile: boolean
  rows: readonly HomeRow[]
  canAsk: boolean
  canStart: boolean
  suggestions: readonly string[]
  /** Runs the choice. Resolves to a sentence when it could not be done, else null. */
  onRun: (option: HomeOption, message: HomeMessage) => Promise<string | null>
  /** The caller's way to put content back into the box (a dialog that was cancelled). */
  handle?: MutableRefObject<ComposerHandle | null>
}

/** The Home box is no session: this is only what the composer needs to know to be writable. */
const HOME_SESSION = { id: 'home', harness: 'claude', cwd: '', title: '', actionable: true, state: 'idle' } as unknown as ControlSession
const NO_TURNS: ChatTurn[] = []

const keyOf = (o: HomeOption) => (o.kind === 'open' ? o.id : o.kind)

function describe(o: HomeOption, pt: boolean): { icon: ReactNode; lead: string; what: string } {
  if (o.kind === 'open') return { icon: <Terminal size={15} />, lead: o.title, what: [pt ? 'Abrir esta sessão' : 'Open this session', o.project].filter(Boolean).join(' · ') }
  if (o.kind === 'ask') return { icon: <MessageCircle size={15} />, lead: pt ? 'Perguntar à Nay' : 'Ask Nay', what: pt ? 'Ela responde com os seus números' : 'She answers with your own numbers' }
  return { icon: <Plus size={15} />, lead: pt ? 'Começar uma sessão com este pedido' : 'Start a session with this request', what: pt ? 'Você confere a pasta e o assistente antes' : 'You check the folder and the assistant first' }
}

export function HomeAsk({ lang, isMobile, rows, canAsk, canStart, suggestions, onRun, handle }: HomeAskProps) {
  const pt = lang === 'pt'
  const own = useRef<ComposerHandle | null>(null)
  const composer = handle ?? own
  const [field, setField] = useState({ draft: '', attachments: 0, sending: false })
  const [picked, setPicked] = useState(0)
  const draft = field.draft
  // Files or audio with no words still ask something: a new session or Nay, never a title search.
  const options: HomeOption[] = draft.trim() !== ''
    ? homeOptions(draft, rows, { ask: canAsk, start: canStart })
    : field.attachments > 0
      ? [...(canStart ? [{ kind: 'new' as const }] : []), ...(canAsk ? [{ kind: 'ask' as const }] : [])]
      : []
  const at = Math.min(picked, Math.max(0, options.length - 1))
  // What Send means, frozen while a send is on its way (the field is already empty by then).
  const chosen = useRef<HomeOption | null>(null)
  if (!field.sending) chosen.current = options[at] ?? null

  const onState = useCallback((next: { draft: string; attachments: number; sending: boolean }) => {
    setField(prev => {
      if (prev.draft !== next.draft) setPicked(0)
      return next
    })
  }, [])

  const act: ChatAct = async req => {
    if (req.action !== 'prompt') return { ok: false, message: '' }
    const option = chosen.current ?? (canAsk ? { kind: 'ask' as const } : canStart ? { kind: 'new' as const } : null)
    if (!option) return { ok: false, message: pt ? 'Não há para onde enviar neste acesso.' : 'There is nowhere to send this from this access.' }
    const full = req.text ?? ''
    const parts = splitMessage(full)
    const vault = composer.current?.vault() ?? undefined
    const why = await onRun(option, {
      full, text: parts.text,
      attachments: parts.attachments.map(path => ({ name: attachmentName(path), path })),
      ...(vault ? { vault } : {}),
    })
    return why ? { ok: false, message: why } : { ok: true, message: '' }
  }
  const source: ChatSource = { turns: NO_TURNS, working: false, liveText: null, canStop: false, act }

  const front = useMemo<ComposerFront>(() => ({
    placeholder: pt ? 'Peça, pergunte ou procure uma sessão…' : 'Ask for something, ask a question or find a session…',
    label: pt ? 'O que você precisa?' : 'What do you need?',
    onState,
    onKey: () => false,
    handle: composer,
  }), [pt, onState, composer])
  front.onKey = e => {
    if (e.nativeEvent.isComposing || options.length < 2 || draft.includes('\n') || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return false
    e.preventDefault()
    setPicked((at + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length)
    return true
  }

  return (
    <div data-home-ask style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%', textAlign: 'left' }}>
      <SessionChat session={HOME_SESSION} lang={lang} act={act} source={source} front={front} />

      {options.length > 0 ? (
        <div data-home-options style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: 6, background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)' }}>
          {options.map((o, i) => {
            const d = describe(o, pt)
            const on = i === at
            return (
              <button
                key={keyOf(o)} type="button" data-agx-write={o.kind === 'open' ? undefined : true} data-option={o.kind} aria-current={on || undefined}
                disabled={field.sending} onMouseEnter={() => setPicked(i)}
                onClick={() => { setPicked(i); chosen.current = o; composer.current?.send() }}
                style={{
                  display: 'flex', alignItems: 'center', gap: 10, width: '100%', minHeight: 44, padding: '6px 10px', borderRadius: 8, border: 'none',
                  background: on ? 'var(--anthropic-orange-dim)' : 'transparent', cursor: field.sending ? 'default' : 'pointer', textAlign: 'left', fontFamily: 'inherit',
                }}
              >
                <span style={{ display: 'flex', flexShrink: 0, color: on ? 'var(--anthropic-orange)' : 'var(--text-tertiary)' }}>{d.icon}</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.lead}</span>
                  <span style={{ display: 'block', marginTop: 1, fontSize: 11.5, color: 'var(--text-primary)' }}>{d.what}</span>
                </span>
                {on && !isMobile && <Pill tone="muted">Enter</Pill>}
              </button>
            )
          })}
        </div>
      ) : draft.trim() === '' && (
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
          {suggestions.map(s => (
            <button key={s} type="button" onClick={() => composer.current?.setDraft(s)}
              style={{ ...dialogButtonStyle('secondary', isMobile), width: 'auto', fontWeight: 500 }}>{s}</button>
          ))}
        </div>
      )}
    </div>
  )
}
