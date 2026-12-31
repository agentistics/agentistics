/**
 * RN.9 · the Cloud sessions waiting for THIS computer: the gesture that brings one, how it goes, and where it landed. It
 * arrives closed and nothing here opens it. Only mounted by the Cloud sessions page, which exists once `cloudLaunched()`.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, Download, Loader2, Monitor } from 'lucide-react'
import { Button } from '../../pages/settings/primitives'
import { isMoving, type CloudRunnerClient, type Incoming, type IncomingSession } from '../../lib/cloudRunner'
import { crt, type CRLang } from '../../lib/cloudRunnerText'
import { Note, sessionName } from './parts'

const IDLE_MS = 60_000
const MOVING_MS = 3_000

/** Read on open and every minute (the app must be open to receive); every few seconds while one is being brought. */
export function useIncoming(client: CloudRunnerClient) {
  const [value, setValue] = useState<Incoming | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const alive = useRef(true)
  const reload = useCallback(async () => {
    const r = await client.incoming()
    if (!alive.current) return
    if (r.ok) setValue(r.value)
    setProblem(r.ok ? null : r.sentence ?? null)
  }, [client])
  const moving = value?.handoffs.some(isMoving) ?? false
  useEffect(() => { alive.current = true; void reload(); return () => { alive.current = false } }, [reload])
  useEffect(() => {
    const t = setInterval(() => void reload(), moving ? MOVING_MS : IDLE_MS)
    return () => clearInterval(t)
  }, [reload, moving])
  return { value, problem, reload }
}

function Row({ lang, h, busy, onBring, onSessions }: { lang: CRLang; h: IncomingSession; busy: boolean; onBring: () => void; onSessions: () => void }) {
  const name = sessionName({ id: h.sessionId, repo: h.repo ?? null })
  const job = h.job
  if (job?.state === 'waiting' || job?.state === 'running') {
    return <Note tone="info" icon={<Loader2 size={15} aria-hidden style={{ animation: 'ag-working-spin 1s linear infinite' }} />}>{crt(job.state === 'running' ? 'bringRunning' : 'bringWaiting', lang, { name })}</Note>
  }
  if (job?.state === 'done') {
    return <>
      <Note tone="ok" icon={<Check size={15} />} actions={<Button onClick={onSessions}>{crt('goToSessions', lang)}</Button>}>
        {crt('bringDone', lang, { name })}
        <div data-brought-folder style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: 12, margin: '4px 0', overflowWrap: 'anywhere' }}>{job.folder}</div>
        {crt(job.resumable ? 'bringDoneResume' : 'bringDoneCode', lang)}
      </Note>
      {job.review.length > 0 && (
        <Note tone="warn" role="alert" icon={<AlertTriangle size={15} />}>
          {crt('bringReview', lang)}
          <ul data-review style={{ margin: '6px 0 0', paddingLeft: 18, fontFamily: 'var(--font-mono, monospace)', fontSize: 12 }}>
            {job.review.map(f => <li key={f} style={{ overflowWrap: 'anywhere' }}>{f}</li>)}
          </ul>
        </Note>
      )}
    </>
  }
  if (job?.state === 'failed') {
    return <Note tone="bad" role="alert" icon={<AlertTriangle size={15} />} actions={<Button write disabled={busy} onClick={onBring}>{crt('retry', lang)}</Button>}>
      {crt('bringFailed', lang, { name, why: job.sentence ?? '' }).trim()}
    </Note>
  }
  return <Note tone="info" icon={<Monitor size={15} />} actions={
    <Button kind="primary" write disabled={busy} onClick={onBring}><Download size={13} aria-hidden /> {crt('bringHere', lang)}</Button>
  }>
    {crt('incomingReady', lang, { name })}
    {!h.resumable && <div style={{ marginTop: 4 }}>{crt('takeCodeOnly', lang, { name })}</div>}
  </Note>
}

export function IncomingSessions({ lang, incoming, problem, client, onChange, onSessions }: {
  lang: CRLang; incoming: Incoming | null; problem: string | null; client: CloudRunnerClient; onChange: () => void; onSessions: () => void
}) {
  const [asking, setAsking] = useState<string | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const list = incoming?.handoffs ?? []
  const said = refused ?? problem
  if (list.length === 0 && !said) return null
  const bring = async (id: string) => {
    setAsking(id); setRefused(null)
    const r = await client.bring(id)
    setAsking(null)
    if (!r.ok) setRefused(r.sentence ?? crt('failed', lang))
    onChange()
  }
  return (
    <section data-incoming aria-label={crt('incomingTitle', lang)}>
      {list.length > 0 && <h2 style={{ margin: '0 0 8px', fontSize: 13 }}>{crt('incomingTitle', lang)}</h2>}
      {said && <Note tone="warn" icon={<AlertTriangle size={15} />}>{said}</Note>}
      {list.map(h => <div key={h.id} data-incoming-row={h.job?.state ?? 'offered'}><Row lang={lang} h={h} busy={asking !== null} onBring={() => void bring(h.id)} onSessions={onSessions} /></div>)}
    </section>
  )
}
