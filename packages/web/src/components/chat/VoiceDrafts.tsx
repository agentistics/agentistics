/**
 * VoiceDrafts — the recordings of this session that were kept and not sent: play, download, delete
 * or send. Composed from the parts the composer already has (the voice bubble's player and the
 * toolbar buttons); it is drawn ABOVE the composer, so it is still there when the session ended and
 * the field is replaced by Reopen.
 */

import { useEffect, useState } from 'react'
import { Download, Trash2 } from 'lucide-react'
import { ComposerIconButton, ComposerSendButton } from './ComposerShell'
import { VoiceLockedToolbar, VoiceMessageBody, VoiceRecordBar } from './VoiceMessage'
import { ConfirmModal } from '../../pages/settings/primitives'
import { voiceFileName } from '../../lib/voiceMessage'
import { formatClock } from '../../lib/voiceRecorder'
import type { VoiceRecorder } from '../../lib/useVoiceRecorder'
import type { VoiceDraft } from '../../lib/voiceStore'

/** Hand the kept audio to the browser's own download. */
export function downloadVoiceDraft(draft: VoiceDraft, blob: Blob, pt: boolean): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = voiceFileName(draft.mime, new Date(draft.startedAt), pt)
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

function DraftClip({ draft, voice, pt, isMobile, canSend }: {
  draft: VoiceDraft; voice: VoiceRecorder; pt: boolean; isMobile: boolean; canSend: boolean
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
  return (
    <div data-voice-draft style={{
      display: 'flex', flexDirection: 'column', gap: 4, padding: '10px 12px', borderRadius: 12,
      background: 'var(--bg-base)', border: '1px solid var(--border)', maxWidth: '100%',
    }}>
      <span role="status" style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>
        {pt ? `Áudio não enviado (${clock})` : `Unsent audio (${clock})`}
      </span>
      {src && (
        <VoiceMessageBody
          message={{ audioPath: draft.id, durationSec: Math.round(draft.durationMs / 1000), transcript: draft.transcript }}
          src={src} pt={pt} isMobile={isMobile}
        />
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <ComposerIconButton
          className="ag-tap-icon"
          aria-label={pt ? 'Apagar áudio' : 'Delete audio'}
          title={pt ? 'Apagar áudio' : 'Delete audio'}
          onClick={() => setAsking(true)}
          style={{ color: 'var(--accent-red)' }}
        >
          <Trash2 size={15} />
        </ComposerIconButton>
        <ComposerIconButton
          className="ag-tap-icon"
          aria-label={pt ? 'Baixar áudio' : 'Download audio'}
          title={pt ? 'Baixar áudio' : 'Download audio'}
          onClick={() => { void voice.blobOf(draft).then(b => downloadVoiceDraft(draft, b, pt)) }}
          style={{ color: 'var(--text-tertiary)' }}
        >
          <Download size={15} />
        </ComposerIconButton>
        <span style={{ flex: 1 }} />
        <ComposerSendButton
          onClick={() => { void voice.sendDraft(draft) }}
          disabled={!canSend}
          sending={false}
          active={canSend}
          label={pt ? 'Enviar áudio guardado' : 'Send the kept audio'}
        />
      </div>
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

export function VoiceDrafts({ voice, pt, isMobile, canSend }: { voice: VoiceRecorder; pt: boolean; isMobile: boolean; canSend: boolean }) {
  return <>{voice.drafts.map(d => <DraftClip key={d.id} draft={d} voice={voice} pt={pt} isMobile={isMobile} canSend={canSend} />)}</>
}

/** Where the composer is not drawn (an ended session with nothing to read): the recording's own bar
 *  and buttons, and the kept clips. Nothing can be sent from here — it is kept instead. */
export function VoiceInReach({ voice, pt, isMobile, sending }: { voice: VoiceRecorder; pt: boolean; isMobile: boolean; sending: boolean }) {
  return (
    <>
      {voice.active && (
        <div data-composer-field style={{ padding: '5px 8px', borderRadius: 14, background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
          <VoiceRecordBar voice={voice} pt={pt} isMobile={isMobile} />
          {voice.locked && <VoiceLockedToolbar voice={voice} pt={pt} sending={sending} />}
        </div>
      )}
      <VoiceDrafts voice={voice} pt={pt} isMobile={isMobile} canSend={false} />
    </>
  )
}
