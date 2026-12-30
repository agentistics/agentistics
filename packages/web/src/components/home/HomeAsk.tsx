/**
 * HomeAsk — "what do you need?": the app's composer box, and under it everything the typed text could
 * do, best guess first (`homeOptions`). Enter runs the highlighted row, the arrows move it, a click runs
 * any row. It owns no action: each one is the caller's, and a failure keeps the words in the field.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { MessageCircle, Plus, Terminal } from 'lucide-react'
import { ComposerMicButton, ComposerSendButton, ComposerShell, ComposerToolbar, composerFieldStyle, fitComposerField } from '../chat/ComposerShell'
import { Pill } from '../Pill'
import { dialogButtonStyle } from '../../pages/settings/primitives'
import { appendDictation } from '../../lib/dictation'
import { useDictation } from '../../lib/useDictation'
import { homeOptions, type HomeOption, type HomeRow } from '../../lib/homeScreen'

export interface HomeAskProps {
  lang: 'pt' | 'en'
  isMobile: boolean
  rows: readonly HomeRow[]
  canAsk: boolean
  canStart: boolean
  suggestions: readonly string[]
  /** Runs the choice. Resolves to a sentence when it could not be done, else null. */
  onRun: (option: HomeOption, text: string) => Promise<string | null>
}

const keyOf = (o: HomeOption) => (o.kind === 'open' ? o.id : o.kind)

function describe(o: HomeOption, pt: boolean): { icon: ReactNode; lead: string; what: string } {
  if (o.kind === 'open') return { icon: <Terminal size={15} />, lead: o.title, what: [pt ? 'Abrir esta sessão' : 'Open this session', o.project].filter(Boolean).join(' · ') }
  if (o.kind === 'ask') return { icon: <MessageCircle size={15} />, lead: pt ? 'Perguntar à Nay' : 'Ask Nay', what: pt ? 'Ela responde com os seus números' : 'She answers with your own numbers' }
  return { icon: <Plus size={15} />, lead: pt ? 'Começar uma sessão com este pedido' : 'Start a session with this request', what: pt ? 'Você confere a pasta e o assistente antes' : 'You check the folder and the assistant first' }
}

export function HomeAsk({ lang, isMobile, rows, canAsk, canStart, suggestions, onRun }: HomeAskProps) {
  const pt = lang === 'pt'
  const ref = useRef<HTMLTextAreaElement | null>(null)
  const [text, setText] = useState('')
  const [picked, setPicked] = useState(0)
  const [focused, setFocused] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const mic = useDictation(lang, said => { edit(prev => appendDictation(prev, said)) })
  const edit = (next: string | ((prev: string) => string)) => { setText(next); setPicked(0); setProblem(null) }
  const options = homeOptions(text, rows, { ask: canAsk, start: canStart })
  const at = Math.min(picked, Math.max(0, options.length - 1))
  useLayoutEffect(() => { if (ref.current) fitComposerField(ref.current, 220) }, [text])

  const run = async (o: HomeOption | undefined) => {
    if (!o || busy) return
    mic.stop()
    setBusy(keyOf(o)); setProblem(null)
    const why = await onRun(o, text.trim())
    setBusy(null)
    if (why) setProblem(why)
  }

  const label = pt ? 'O que você precisa?' : 'What do you need?'
  const note = problem ?? mic.error
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%', textAlign: 'left' }}>
      <ComposerShell focused={focused}>
        <textarea
          ref={ref} rows={2} value={text} aria-label={label}
          placeholder={pt ? 'Peça, pergunte ou procure uma sessão…' : 'Ask for something, ask a question or find a session…'}
          onChange={e => edit(e.target.value)}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (options.length > 1 && !text.includes('\n') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
              e.preventDefault()
              setPicked((at + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length)
            } else if (e.key === 'Enter' && !e.shiftKey && !isMobile) {
              e.preventDefault()
              void run(options[at])
            }
          }}
          style={{ ...composerFieldStyle, color: 'var(--text-primary)', fontSize: isMobile ? 16 : 15, minHeight: 60, padding: '10px 8px 6px' }}
        />
        <ComposerToolbar>
          {mic.support.state === 'ready' && (
            <ComposerMicButton onClick={mic.toggle} disabled={false} listening={mic.listening} size={isMobile ? 44 : 34}
              label={mic.listening ? (pt ? 'Parar o ditado' : 'Stop dictating') : (pt ? 'Ditar' : 'Dictate')} />
          )}
          <span aria-live="polite" style={{ flex: 1, minWidth: 0, fontSize: 12, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{mic.heard}</span>
          <ComposerSendButton onClick={() => { void run(options[at]) }} disabled={options.length === 0 || busy !== null} sending={busy !== null} active={options.length > 0} label={pt ? 'Enviar' : 'Send'} />
        </ComposerToolbar>
      </ComposerShell>

      {options.length > 0 ? (
        <div data-home-options style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: 6, background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)' }}>
          {options.map((o, i) => {
            const d = describe(o, pt)
            const on = i === at
            return (
              <button
                key={keyOf(o)} type="button" data-agx-write={o.kind === 'open' ? undefined : true} data-option={o.kind} aria-current={on || undefined}
                disabled={busy !== null} onMouseEnter={() => setPicked(i)} onClick={() => { void run(o) }}
                style={{
                  display: 'flex', alignItems: 'center', gap: 10, width: '100%', minHeight: 44, padding: '6px 10px', borderRadius: 8, border: 'none',
                  background: on ? 'var(--anthropic-orange-dim)' : 'transparent', cursor: busy ? 'default' : 'pointer', textAlign: 'left', fontFamily: 'inherit',
                }}
              >
                <span style={{ display: 'flex', flexShrink: 0, color: on ? 'var(--anthropic-orange)' : 'var(--text-tertiary)' }}>{d.icon}</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.lead}</span>
                  <span style={{ display: 'block', marginTop: 1, fontSize: 11.5, color: 'var(--text-tertiary)' }}>{d.what}</span>
                </span>
                {on && !isMobile && <Pill tone="muted">Enter</Pill>}
              </button>
            )
          })}
        </div>
      ) : text.trim() === '' && (
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
          {suggestions.map(s => (
            <button key={s} type="button" onClick={() => { edit(s); ref.current?.focus() }}
              style={{ ...dialogButtonStyle('secondary', isMobile), width: 'auto', fontWeight: 500 }}>{s}</button>
          ))}
        </div>
      )}
      {note && <p role="alert" style={{ margin: 0, fontSize: 12.5, lineHeight: 1.5, color: problem ? 'var(--accent-red)' : 'var(--text-tertiary)' }}>{note}</p>}
    </div>
  )
}
