/**
 * VoiceStrip — the full-width strip on top while a recording runs outside its conversation (prototype
 * r4 "S"): time, live wave, where it is, pause/resume, stop (keeps it in that conversation's draft,
 * never sends or discards) and "back to the conversation". Plus the mark a session row wears.
 *
 * It sets `--ag-voice-strip-h` on the document while shown; the fixed chrome (top bar, side nav, the
 * page's own top padding) reads it, so the strip never covers anything.
 */

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, Mic, Pause, Square } from 'lucide-react'
import { LiveWave } from './VoicePresentation'
import { useIsMobile } from '../../hooks/useIsMobile'
import { draftOf, type VoiceStripController } from '../../lib/voiceTypes'
import { elapsedMs, formatClock, recording } from '../../lib/voiceRecorder'
import { sessionPath } from '../../lib/sessionRoute'

export const STRIP_VAR = '--ag-voice-strip-h'

/** A clock that ticks only while something is being recorded. */
function useTicking(on: boolean): void {
  const [, setN] = useState(0)
  useEffect(() => {
    if (!on) return
    const t = setInterval(() => setN(n => n + 1), 200)
    return () => clearInterval(t)
  }, [on])
}

export function VoiceStrip({ lang, controller }: { lang: 'pt' | 'en'; controller: VoiceStripController }) {
  const pt = lang === 'pt'
  const c = controller
  const snap = useSyncExternalStore(c.subscribe, c.getSnapshot, c.getSnapshot)
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  const active = snap.active && recording(snap.active.state) && !snap.active.shown ? snap.active : null
  const box = useRef<HTMLDivElement>(null)
  useTicking(active !== null)
  const shown = active !== null

  useLayoutEffect(() => {
    const root = document.documentElement.style
    if (shown) root.setProperty(STRIP_VAR, `${box.current?.offsetHeight || 46}px`)
    else root.removeProperty(STRIP_VAR)
    return () => { root.removeProperty(STRIP_VAR) }
  }, [shown, isMobile])

  if (!active) return null
  const paused = active.state.pausedAt !== null
  const name = active.label ?? active.sessionId
  const verb = paused ? (pt ? 'Pausado' : 'Paused') : (pt ? 'Gravando' : 'Recording')
  const where = <>{verb} {pt ? 'em' : 'in'} <b>{name}</b></>
  const back = pt ? 'Voltar à conversa' : 'Back to the conversation'
  const pauseLabel = paused ? (pt ? 'Retomar' : 'Resume') : (pt ? 'Pausar' : 'Pause')
  const stopLabel = pt ? 'Parar e guardar no rascunho' : 'Stop and keep in the draft'
  const one = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const
  return (
    <div ref={box} role="status" aria-label={`${verb} ${pt ? 'em' : 'in'} ${name}`} data-voice-strip style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 500 }}>
      <div className="ag-voice-strip">
        <span aria-hidden className={paused ? undefined : 'ag-voice-recdot'} style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--accent-red)', opacity: paused ? 0.4 : 1, flexShrink: 0 }} />
        <span data-voice-timer style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{formatClock(elapsedMs(active.state, performance.now()))}</span>
        <span style={{ display: 'flex', width: isMobile ? undefined : 140, flex: isMobile ? 1 : undefined, minWidth: 0 }}><LiveWave levels={c.levels} /></span>
        {!isMobile && <span style={{ ...one, minWidth: 0, color: 'var(--text-secondary)' }}>{where}</span>}
        {!isMobile && <span style={{ flex: 1 }} />}
        <button data-agx-write type="button" className="ag-voice-strip-btn" aria-label={pauseLabel} title={pauseLabel}
          onClick={() => c.dispatch(paused ? { type: 'resume', at: performance.now() } : { type: 'pause', at: performance.now() })}>
          {paused ? <Mic size={15} /> : <Pause size={14} />}
        </button>
        <button data-agx-write type="button" className="ag-voice-strip-btn" aria-label={stopLabel} title={stopLabel} onClick={() => c.stopToDraft('user')} style={{ color: 'var(--accent-red)' }}>
          <Square size={13} fill="currentColor" />
        </button>
        <button type="button" className="ag-voice-strip-btn" aria-label={back} title={back} onClick={() => navigate(sessionPath(active.sessionId))}
          style={{ background: 'var(--anthropic-orange)', borderColor: 'var(--anthropic-orange)', color: '#fff' }}>
          <ArrowLeft size={15} />{!isMobile && <span>{back}</span>}
        </button>
      </div>
      {isMobile && (
        <div style={{ ...one, padding: '2px 10px 3px', fontSize: 11, lineHeight: '16px', color: 'var(--text-secondary)', background: 'color-mix(in srgb, var(--accent-red) 14%, var(--bg-card))' }}>
          {where} · {pt ? 'o botão laranja volta à conversa' : 'the orange button goes back'}
        </div>
      )}
    </div>
  )
}

/** On a session's row: ● and the time while it is being recorded, "rascunho" while it holds audios. */
export function VoiceRowMark({ origin, sessionId, lang, controller }: { origin: string; sessionId: string; lang: 'pt' | 'en'; controller: VoiceStripController }) {
  const c = controller
  const snap = useSyncExternalStore(c.subscribe, c.getSnapshot, c.getSnapshot)
  const mine = { origin, sessionId }
  const active = snap.active && recording(snap.active.state) && draftOf(snap.active, mine) ? snap.active : null
  useTicking(active !== null)
  if (active) {
    const clock = formatClock(elapsedMs(active.state, performance.now()))
    return (
      <span data-voice-row aria-label={lang === 'pt' ? `Gravando, ${clock}` : `Recording, ${clock}`}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0, fontSize: 11, fontWeight: 600, color: 'var(--accent-red)', fontVariantNumeric: 'tabular-nums' }}>
        <span aria-hidden className={active.state.pausedAt === null ? 'ag-voice-recdot' : undefined} style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--accent-red)' }} />
        {clock}
      </span>
    )
  }
  if (!snap.drafts.some(d => draftOf(d, mine))) return null
  return (
    <span data-voice-row="draft" style={{ flexShrink: 0, fontSize: 10, padding: '0 6px', borderRadius: 999, border: '1px solid var(--border)', color: 'var(--text-tertiary)' }}>
      {lang === 'pt' ? 'rascunho' : 'draft'}
    </span>
  )
}
