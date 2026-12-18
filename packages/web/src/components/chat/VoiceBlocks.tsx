/**
 * VoiceBlocks — the draft's audio blocks, INSIDE the composer (prototype r4, section 3): each with a
 * grip (drag, or ↑/↓ on the keyboard), a player, its transcription and a ×. The composer's one Send
 * sends them all, in this order, with whatever else the draft holds.
 */

import { useEffect, useState } from 'react'
import { AlertTriangle, GripVertical, X } from 'lucide-react'
import { VoiceMessageBody } from './VoicePresentation'
import { ConfirmModal } from '../../pages/settings/primitives'
import { formatClock } from '../../lib/voiceRecorder'
import { moveItem } from '../../lib/voiceBlocks'
import type { VoiceRecorder, VoiceDraft } from '../../lib/voiceTypes'

function Block({ draft, index, total, voice, pt, isMobile, over, onGrip, onMove }: {
  draft: VoiceDraft; index: number; total: number; voice: VoiceRecorder; pt: boolean; isMobile: boolean
  over: boolean
  onGrip: (id: string, e: React.PointerEvent) => void
  onMove: (id: string, to: number) => void
}) {
  const [src, setSrc] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const { blobOf } = voice
  useEffect(() => {
    let url: string | null = null
    let alive = true
    void blobOf(draft).then(b => { if (alive) { url = URL.createObjectURL(b); setSrc(url) } })
    return () => { alive = false; if (url) URL.revokeObjectURL(url) }
  }, [blobOf, draft.id])
  const clock = formatClock(draft.durationMs)
  const size = 28
  return (
    <div className="ag-voice-block" data-voice-block={draft.id} data-over={over}>
      <button
        type="button"
        className="ag-voice-grip"
        aria-label={pt ? `Reordenar o áudio ${index + 1} de ${total} (arraste, ou setas ↑ ↓)` : `Reorder audio ${index + 1} of ${total} (drag, or ↑ ↓ keys)`}
        onPointerDown={e => onGrip(draft.id, e)}
        onKeyDown={e => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
          e.preventDefault()
          onMove(draft.id, index + (e.key === 'ArrowUp' ? -1 : 1))
        }}
      >
        <GripVertical size={14} />
      </button>
      <div style={{ flex: 1, minWidth: 0 }}>
        {draft.missingAudio ? <MissingAudio draft={draft} voice={voice} pt={pt} isMobile={isMobile} /> : src && (
          <VoiceMessageBody
            compact
            message={{ audioPath: draft.id, durationSec: Math.round(draft.durationMs / 1000), transcript: draft.transcript }}
            src={src} pt={pt} isMobile={isMobile}
          />
        )}
      </div>
      <button data-agx-write
        type="button"
        aria-label={pt ? `Remover o áudio de ${clock}` : `Remove the ${clock} audio`}
        title={pt ? 'Remover' : 'Remove'}
        className="ag-tap-icon"
        onClick={() => setAsking(true)}
        style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: size, height: size, flexShrink: 0, border: 'none', background: 'transparent', color: 'var(--text-tertiary)', cursor: 'pointer', padding: 0 }}
      >
        <X size={14} />
      </button>
      <ConfirmModal
        open={asking}
        title={pt ? 'Apagar áudio' : 'Delete audio'}
        message={pt ? `Apagar o áudio de ${clock}? Não dá para desfazer.` : `Delete the ${clock} audio? This cannot be undone.`}
        confirmLabel={pt ? 'Apagar' : 'Delete'}
        cancelLabel={pt ? 'Cancelar' : 'Cancel'}
        onConfirm={() => { setAsking(false); void voice.discardDraft(draft.id) }}
        onCancel={() => setAsking(false)}
        layer={400}
      />
    </div>
  )
}

/**
 * A block whose record is here and whose sound is not (`VoiceDraft.missingAudio`): a player would
 * play nothing and Send cannot send it, so it says why and offers the one thing to do. Removing it
 * loses nothing — there is no sound left to lose — so it asks no confirmation.
 */
export function MissingAudio({ draft, voice, pt, isMobile }: { draft: VoiceDraft; voice: Pick<VoiceRecorder, 'discardDraft'>; pt: boolean; isMobile: boolean }) {
  const clock = formatClock(draft.durationMs)
  return (
    <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '6px 2px', fontSize: 12.5, color: 'var(--text-secondary)' }}>
      <AlertTriangle size={14} style={{ color: 'var(--accent-amber)', flexShrink: 0 }} />
      <span style={{ flex: 1, minWidth: 180 }}>
        {pt
          ? `Este áudio (${clock}) perdeu o som neste navegador — talvez já tenha sido enviado. Ele não pode ser enviado.`
          : `This audio (${clock}) lost its sound in this browser — it may have been sent already. It cannot be sent.`}
      </span>
      <button data-agx-write data-voice-missing-remove
        type="button"
        onClick={() => { void voice.discardDraft(draft.id) }}
        style={{ border: 'none', background: 'transparent', padding: '0 4px', minHeight: isMobile ? 44 : 28, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, fontWeight: 600, color: 'var(--anthropic-orange)' }}
      >
        {pt ? 'Remover este áudio' : 'Remove this audio'}
      </button>
    </div>
  )
}

/**
 * "Rascunho · 3 áudios · 1 anexo · sai tudo num envio só", the files (`children`, the composer's
 * attachments row), then the audio blocks in sending order.
 */
export function VoiceBlocks({ voice, pt, isMobile, attachments, children }: { voice: VoiceRecorder; pt: boolean; isMobile: boolean; attachments: number; children?: React.ReactNode }) {
  const [over, setOver] = useState<string | null>(null)
  const drafts = voice.drafts
  if (drafts.length === 0) return <>{children}</>
  const ids = drafts.map(d => d.id)
  const move = (id: string, to: number) => { void voice.reorder(moveItem(ids, id, to)) }
  const onGrip = (id: string, e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    let target: string | null = null
    const at = (ev: PointerEvent) => {
      target = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-voice-block]')?.getAttribute('data-voice-block') ?? null
      setOver(target !== id ? target : null)
    }
    const end = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', at)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      setOver(null)
      if (ev.type === 'pointerup' && target && target !== id) move(id, ids.indexOf(target))
    }
    window.addEventListener('pointermove', at)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }
  // A block with no sound is not something "one send" sends: it is counted apart, and the line says
  // what to do instead of promising it goes.
  const silent = drafts.filter(d => d.missingAudio).length
  const ready = drafts.length - silent
  const count = [
    ready > 0 ? (pt ? `${ready} ${ready === 1 ? 'áudio' : 'áudios'}` : `${ready} audio${ready === 1 ? '' : 's'}`) : '',
    silent > 0 ? (pt ? `${silent} sem som` : `${silent} without sound`) : '',
    attachments > 0 ? (pt ? `${attachments} ${attachments === 1 ? 'anexo' : 'anexos'}` : `${attachments} attachment${attachments === 1 ? '' : 's'}`) : '',
    silent > 0
      ? (pt ? `remova ${silent === 1 ? 'o áudio sem som' : 'os áudios sem som'} para enviar` : `remove ${silent === 1 ? 'the audio' : 'the audios'} without sound to send`)
      : (pt ? 'sai tudo num envio só' : 'one send sends it all'),
  ].filter(Boolean).join(' · ')
  return (
    <div>
      <div style={{ padding: '2px 4px 4px', fontSize: 11, color: 'var(--text-tertiary)' }}>
        <b style={{ color: 'var(--text-secondary)', marginRight: 8 }}>{pt ? 'Rascunho' : 'Draft'}</b>{count}
      </div>
      {children}
      <div
        aria-label={pt ? 'Áudios desta mensagem' : 'Audios in this message'}
        style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '0 2px', overflowY: 'auto', maxHeight: `calc(${isMobile ? 40 : 44}vh / var(--ui-zoom, 1))` }}
      >
        {drafts.map((d, i) => (
          <Block key={d.id} draft={d} index={i} total={drafts.length} voice={voice} pt={pt} isMobile={isMobile}
            over={over === d.id} onGrip={onGrip} onMove={move} />
        ))}
      </div>
    </div>
  )
}
