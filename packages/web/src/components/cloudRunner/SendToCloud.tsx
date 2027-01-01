/** RN.9 · "Send to the Cloud" for one session of this computer, and what is said where it was. Gated by the caller's `cloudLaunched()`. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Cloud } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { Button } from '../../pages/settings/primitives'
import { isSending, type CloudRunnerClient, type SendJob, type SentSession } from '../../lib/cloudRunner'
import { crt, type CRLang } from '../../lib/cloudRunnerText'
import { SendToCloudDialog, type SendView } from './Dialogs'
import { Note } from './parts'
import { defaultCloudClient } from './RunOnCloud'

const POLL_MS = 2_000
const cloudPath = (id: string) => `/cloud-sessions/${encodeURIComponent(id)}`

export function SendToCloud({ lang, sessionId, onClose, client = defaultCloudClient }: {
  lang: CRLang; sessionId: string; onClose: () => void; client?: CloudRunnerClient
}) {
  const [view, setView] = useState<SendView>({ at: 'checking' })
  const navigate = useNavigate()
  const alive = useRef(true)
  const show = useCallback((v: SendView) => { if (alive.current) setView(v) }, [])
  const jobNow = useCallback(async (): Promise<SendJob | null> => {
    const r = await client.sends()
    return r.ok ? r.value.jobs.find(j => j.sessionId === sessionId) ?? null : null
  }, [client, sessionId])
  const check = useCallback(async () => {
    show({ at: 'checking' })
    const r = await client.checkSend(sessionId)
    show(r.ok ? { at: 'ready', facts: r.value } : { at: 'refused', sentence: r.sentence ?? crt(r.error === 'not_available' ? 'notAvailable' : 'failed', lang) })
  }, [client, sessionId, lang, show])
  // One already on its way (the dialog was closed meanwhile) is picked up where it is.
  useEffect(() => {
    alive.current = true
    void jobNow().then(j => (j && j.state !== 'failed' ? show({ at: j.state === 'done' ? 'done' : 'moving', job: j }) : check()))
    return () => { alive.current = false }
  }, [jobNow, check, show])
  const moving = view.at === 'moving'
  useEffect(() => {
    if (!moving) return
    const t = setInterval(() => void jobNow().then(j => {
      if (j) show(isSending(j) ? { at: 'moving', job: j } : j.state === 'done' ? { at: 'done', job: j } : { at: 'refused', sentence: j.sentence ?? crt('failed', lang) })
    }), POLL_MS)
    return () => clearInterval(t)
  }, [moving, jobNow, show, lang])

  async function send() {
    if (view.at !== 'ready') return
    show({ ...view, busy: true })
    const r = await client.sendToCloud(sessionId)
    if (!r.ok) { show({ at: 'refused', sentence: r.sentence ?? crt('failed', lang) }); return }
    const job = await jobNow()
    show({ at: 'moving', job: job ?? { sessionId, id: '', link: r.value.link, facts: view.facts, state: 'waiting' } })
  }
  // Portalled: opened from the phone's session drawer, the dialog would otherwise be boxed inside it.
  return createPortal(<SendToCloudDialog lang={lang} view={view} onClose={onClose} onSend={() => void send()} onRetry={() => void check()}
    onOpenCloud={id => { onClose(); navigate(cloudPath(id)) }} />, document.body)
}

/** On the ended session: where it goes on. Nothing for one that was not sent. */
export function ContinuesInCloud({ lang, conversationId, client = defaultCloudClient }: { lang: CRLang; conversationId: string | undefined; client?: CloudRunnerClient }) {
  const [sent, setSent] = useState<SentSession | null>(null)
  const navigate = useNavigate()
  useEffect(() => {
    let live = true
    setSent(null)
    if (conversationId) void client.sends().then(r => { if (live && r.ok) setSent(r.value.sent[conversationId] ?? null) })
    return () => { live = false }
  }, [client, conversationId])
  if (!sent) return null
  return (
    <div data-continues-in-cloud style={{ flexBasis: '100%', minWidth: 0 }}>
      <Note icon={<Cloud size={15} />} actions={<Button onClick={() => navigate(cloudPath(sent.cloudId))}>{crt('sentOpen', lang)}</Button>}>
        <strong>{crt('sentTitle', lang)}</strong>
        <div>{crt('sentReopen', lang)}</div>
      </Note>
    </div>
  )
}
