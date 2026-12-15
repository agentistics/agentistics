/**
 * VoiceRecoveryHost — app-level care for kept voice recordings: says once that one was recovered,
 * and when its session can no longer take it offers the successor or the file. It never sends and
 * never deletes by itself.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router-dom'
import { ConfirmModal } from '../pages/settings/primitives'
import { downloadVoiceDraft } from './chat/VoiceDrafts'
import { voiceController, type VoiceController } from '../lib/voiceController'
import { planRecovery, type RecoveryOffer, type RecoveryRow } from '../lib/voiceRecovery'
import { formatClock } from '../lib/voiceRecorder'
import { scratchKey } from '../lib/sessionScratch'
import { sessionPath } from '../lib/sessionRoute'
import { pushLocalNotification } from '../lib/notifications'

type Row = RecoveryRow & { title?: string }

const EVERY_MS = 20_000

/** `null` when the fleet could not be read: then nothing is judged gone. */
async function fleetRows(lang: 'pt' | 'en'): Promise<Row[] | null> {
  try {
    const res = await fetch(`/api/fleet?lang=${lang}`)
    if (!res.ok) return null
    const body = await res.json() as { sessions?: Row[]; unavailable?: string; historyLoading?: boolean }
    return Array.isArray(body.sessions) && !body.unavailable && !body.historyLoading ? body.sessions : null
  } catch { return null }
}

export function VoiceRecoveryHost({ lang, controller, rows = fleetRows }: {
  lang: 'pt' | 'en'
  controller?: VoiceController
  rows?: (lang: 'pt' | 'en') => Promise<Row[] | null>
}) {
  const pt = lang === 'pt'
  const c = controller ?? voiceController()
  const snap = useSyncExternalStore(c.subscribe, c.getSnapshot, c.getSnapshot)
  const navigate = useNavigate()
  const [offers, setOffers] = useState<RecoveryOffer<Row>[]>([])
  const later = useRef(new Set<string>())
  const langRef = useRef(lang); langRef.current = lang
  const running = useRef(false)

  const check = useCallback(async () => {
    if (running.current) return
    running.current = true
    try {
      const en = langRef.current === 'en'
      for (const d of await c.restore()) {
        const clock = formatClock(d.durationMs)
        pushLocalNotification({
          type: 'info',
          title: en ? `Recovered audio (${clock})` : `Áudio recuperado (${clock})`,
          message: en ? 'It is kept as an unsent clip in its chat.' : 'Ele está guardado, sem enviar, na conversa dele.',
          meta: { localAction: true, id: d.sessionId },
        })
      }
      const active = c.getSnapshot().active
      const drafts = c.getSnapshot().drafts
      if (!active && drafts.length === 0) { setOffers([]); return }
      const list = await rows(langRef.current)
      if (!list) return
      // A recording whose session is gone would hold the microphone with nowhere to stop it from.
      if (active && !list.some(r => r.id === active.sessionId || `conv:${r.conversationId}` === active.origin)) {
        // A session born seconds ago may not be listed yet.
        if (c.getSnapshot().active?.id === active.id && performance.now() - (active.state.startedAt ?? 0) > EVERY_MS) c.stopToDraft()
      }
      const plan = planRecovery(drafts, list)
      for (const r of plan.remember) await c.rememberSuccessor(r.id, r.successorId)
      setOffers(plan.offers)
    } finally { running.current = false }
  }, [c, rows])

  useEffect(() => {
    void check().catch(() => {})
    const t = setInterval(() => { void check().catch(() => {}) }, EVERY_MS)
    return () => clearInterval(t)
  }, [check])

  const offer = offers.find(o => !later.current.has(o.draft.id) && snap.drafts.some(d => d.id === o.draft.id))
  if (!offer) return null
  const { draft, successor } = offer
  const clock = formatClock(draft.durationMs)
  const close = () => { later.current.add(draft.id); setOffers(list => list.filter(o => o.draft.id !== draft.id)) }
  const download = () => { void c.blobOf(draft).then(b => downloadVoiceDraft(draft, b, pt)) }
  const move = () => {
    if (!successor) return
    close()
    void c.moveDraft(draft.id, { origin: scratchKey(successor), sessionId: successor.id }).then(() => navigate(sessionPath(successor.id)))
  }
  return (
    <ConfirmModal write={!!successor}
      open
      tone="default"
      title={pt ? `Há um áudio não enviado (${clock})` : `There is an unsent audio (${clock})`}
      message={offer.gone
        ? (pt ? 'A sessão em que ele foi gravado não existe mais. Ele continua guardado neste navegador.' : 'The session it was recorded in no longer exists. It is still kept in this browser.')
        : (pt ? 'A sessão em que ele foi gravado foi encerrada e passou o trabalho adiante. Ele continua guardado neste navegador.' : 'The session it was recorded in ended and handed its work over. It is still kept in this browser.')}
      confirmLabel={successor ? (pt ? 'Levar para a sucessora' : 'Move to the successor') : (pt ? 'Baixar o áudio' : 'Download the audio')}
      cancelLabel={pt ? 'Depois' : 'Later'}
      onConfirm={successor ? move : () => { download(); close() }}
      onCancel={close}
    >
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
        {successor && (
          <button type="button" onClick={download} style={linkStyle}>{pt ? 'Baixar o áudio' : 'Download the audio'}</button>
        )}
        <button data-agx-write type="button" onClick={() => { close(); void c.discard(draft.id) }} style={{ ...linkStyle, color: 'var(--accent-red)' }}>
          {pt ? 'Apagar o áudio' : 'Delete the audio'}
        </button>
      </div>
    </ConfirmModal>
  )
}

const linkStyle = {
  border: 'none', background: 'transparent', padding: '6px 0', minHeight: 44, cursor: 'pointer',
  fontFamily: 'inherit', fontSize: 12.5, color: 'var(--anthropic-orange)',
} as const
