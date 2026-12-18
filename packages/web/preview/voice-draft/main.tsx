/**
 * CHAT.AUDIO-RASCUNHO — a dev-only render of the REAL draft audio blocks (`VoiceBlocks`) on the REAL page
 * controller and browser store, seeded with what the owner's browser held on 17/12: the record of a 0:24
 * clip whose sound was already deleted. Send runs the controller's real `sendMany`.
 * Not shipped. Query: &theme=dark|light &lang=pt|en &text=1 (something typed too)
 */
import { useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import '../../src/index.css'
import { VoiceBlocks } from '../../src/components/chat/VoiceBlocks'
import { ComposerSendButton } from '../../src/components/chat/ComposerShell'
import { voiceController } from '../../src/lib/voiceController'
import { createVoiceStore } from '../../src/lib/voiceStore'
import { missingAudioNotice } from '../../src/lib/voiceMessage'
import { useIsMobile } from '../../src/hooks/useIsMobile'

const q = new URLSearchParams(location.search)
const lang = (q.get('lang') ?? 'pt') as 'pt' | 'en'
const pt = lang === 'pt'
document.documentElement.setAttribute('data-theme', q.get('theme') === 'light' ? 'light' : 'dark')
const c = voiceController()
const typed = q.get('text') === '1' ? (pt ? 'olha esse áudio' : 'listen to this') : ''

function Composer() {
  const snap = useSyncExternalStore(c.subscribe, c.getSnapshot)
  const isMobile = useIsMobile()
  const [notice, setNotice] = useState<string | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  const drafts = snap.drafts.filter(d => d.origin === 'conv:preview')
  const voice = {
    drafts,
    blobOf: c.blobOf, reorder: c.reorder,
    discardDraft: (id: string) => c.discard(id),
  } as never
  const send = async () => {
    setNotice(null)
    const ok = await c.sendMany(drafts.map(d => d.id), async recs => {
      // What the composer does with nothing typed and no clip: nothing to send.
      if (recs.length === 0 && typed === '') return false
      setSent(`${recs.length} audio(s)${typed ? ' + text' : ''}`)
      return true
    }, ids => setNotice(missingAudioNotice(ids.length, pt)))
    ;(window as unknown as { __sendResult?: boolean }).__sendResult = ok
  }
  return (
    <div style={{ maxWidth: 1200, margin: isMobile ? '12px 8px' : '40px auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ padding: 16, borderRadius: 14, background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-primary)', fontSize: 15 }}>
        {pt ? 'Esse aviso também foi só um vigia batendo o limite de 40 minutos.' : 'That notice was also just a watcher hitting its 40-minute limit.'}
      </div>
      <div data-composer-field style={{ padding: '8px 10px', borderRadius: 14, background: 'var(--bg-input)', border: '1px solid var(--border)' }}>
        <VoiceBlocks voice={voice} pt={pt} isMobile={isMobile} attachments={0} />
        <div style={{ padding: '10px 4px', color: typed ? 'var(--text-primary)' : 'var(--text-tertiary)', fontSize: 15 }}>
          {typed || (pt ? 'Escreva para esta sessão…' : 'Write to this session…')}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <ComposerSendButton onClick={() => void send()} disabled={drafts.length === 0 && typed === ''} sending={false} active={drafts.length > 0 || typed !== ''} label={pt ? 'Enviar' : 'Send'} />
        </div>
      </div>
      {notice && <div role="status" data-notice style={{ fontSize: 12.5, color: 'var(--accent-amber)', padding: '0 6px' }}>{notice}</div>}
      {sent && <div data-sent style={{ fontSize: 12.5, color: 'var(--text-secondary)', padding: '0 6px' }}>sent: {sent}</div>}
    </div>
  )
}

async function seed(): Promise<void> {
  const store = createVoiceStore()
  if ((await store.list()).some(d => d.id === 'ghost-0-24')) return
  // The owner's record: a 0:24 clip, status draft, its chunks already gone.
  await store.put({ id: 'ghost-0-24', origin: 'conv:preview', sessionId: 'preview', startedAt: 1, mime: 'audio/webm;codecs=opus', durationMs: 24_000, transcript: null, status: 'draft', heartbeat: 1 })
}

void seed().then(() => c.restore()).then(() => {
  createRoot(document.getElementById('root')!).render(<MemoryRouter><Composer /></MemoryRouter>)
})
