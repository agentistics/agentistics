/**
 * RN.9 · the Cloud sessions waiting for THIS computer: the gesture that brings one, how it goes, and where it landed. It
 * arrives closed and nothing here opens it: a folder with files that run by themselves waits for the person's word first.
 * Only mounted by the Cloud sessions page, which exists once `cloudLaunched()`.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, Download, Loader2, Monitor, ShieldCheck, Trash2 } from 'lucide-react'
import { Button, ConfirmModal } from '../../pages/settings/primitives'
import { isMoving, type BroughtFolder, type CloudRunnerClient, type Incoming, type IncomingSession } from '../../lib/cloudRunner'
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
    setProblem(r.ok ? r.value.problem ?? null : r.sentence ?? null)
  }, [client])
  const moving = value?.handoffs.some(isMoving) ?? false
  useEffect(() => { alive.current = true; void reload(); return () => { alive.current = false } }, [reload])
  useEffect(() => {
    const t = setInterval(() => void reload(), moving ? MOVING_MS : IDLE_MS)
    return () => clearInterval(t)
  }, [reload, moving])
  return { value, problem, reload }
}

const MONO: React.CSSProperties = { fontFamily: 'var(--font-mono, monospace)', fontSize: 12, overflowWrap: 'anywhere' }
const Folder = ({ path }: { path: string }) => <div data-brought-folder style={{ ...MONO, margin: '4px 0' }}>{path}</div>
const Warn = ({ lang, files }: { lang: CRLang; files?: string[] }) => (files?.length ? <div data-warn style={{ marginTop: 6, overflowWrap: 'anywhere' }}>{crt('bringWarn', lang, { files: files.join(', ') })}</div> : null)

/** A folder that is here and that nothing opens yet: what to read, and the person's word that they did. */
function ToReview({ lang, f, busy, onReviewed }: { lang: CRLang; f: BroughtFolder; busy: boolean; onReviewed: () => void }) {
  return (
    <Note tone="warn" role="alert" icon={<AlertTriangle size={15} />} actions={<Button kind="primary" write disabled={busy} onClick={onReviewed}><ShieldCheck size={13} aria-hidden /> {crt('reviewDone', lang)}</Button>}>
      {crt('bringDone', lang, { name: folderLabel(f) })}
      <Folder path={f.folder} />
      {crt('bringReview', lang)}
      <ul data-review style={{ margin: '6px 0 0', paddingLeft: 18, maxHeight: 220, overflowY: 'auto', ...MONO }}>
        {f.review.map(x => <li key={x}>{x}</li>)}
      </ul>
      {f.more > 0 && <div data-review-more>{crt('bringReviewMore', lang, { count: f.more })}</div>}
      <Warn lang={lang} files={f.warn} />
      <div data-review-limits style={{ marginTop: 6 }}>{crt('reviewOutside', lang)}</div>
    </Note>
  )
}
/** A bring that stopped in the middle: nothing to confirm, only to delete. */
function CutOff({ lang, f, busy, onDelete }: { lang: CRLang; f: BroughtFolder; busy: boolean; onDelete: () => void }) {
  return (
    <Note tone="bad" role="alert" icon={<AlertTriangle size={15} />} actions={<Button write disabled={busy} onClick={onDelete}><Trash2 size={13} aria-hidden /> {crt('cutOffDelete', lang)}</Button>}>
      {crt('cutOff', lang, { name: folderLabel(f) })}
      <Folder path={f.folder} />
    </Note>
  )
}
const folderLabel = (f: BroughtFolder) => sessionName({ id: f.sessionId, repo: f.repo ?? null })

function Row({ lang, h, busy, onBring, onSessions }: { lang: CRLang; h: IncomingSession; busy: boolean; onBring: () => void; onSessions: () => void }) {
  const name = sessionName({ id: h.sessionId, repo: h.repo ?? null })
  const job = h.job
  if (job?.state === 'waiting' || job?.state === 'running') {
    return <Note tone="info" icon={<Loader2 size={15} aria-hidden style={{ animation: 'ag-working-spin 1s linear infinite' }} />}>{crt(job.state === 'running' ? 'bringRunning' : 'bringWaiting', lang, { name })}</Note>
  }
  if (job?.state === 'done') {
    return (
      <Note tone="ok" icon={<Check size={15} />} actions={<Button onClick={onSessions}>{crt('goToSessions', lang)}</Button>}>
        {crt('bringDone', lang, { name })}
        <Folder path={job.folder} />
        {crt(job.resumable ? 'bringDoneResume' : 'bringDoneCode', lang)}
        <Warn lang={lang} files={job.warn} />
      </Note>
    )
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
  const [checking, setChecking] = useState<BroughtFolder | null>(null)
  const [deleting, setDeleting] = useState<BroughtFolder | null>(null)
  const folders = incoming?.folders ?? []
  // A folder waiting for the person says everything in its own card; its row would only repeat it, with a way to open.
  const list = (incoming?.handoffs ?? []).filter(h => h.job?.state !== 'done' || !folders.some(f => f.folder === (h.job as { folder: string }).folder))
  const said = refused ?? problem
  if (list.length === 0 && folders.length === 0 && !said) return null
  const run = async (id: string, act: () => ReturnType<CloudRunnerClient['bring']>) => {
    setAsking(id); setRefused(null)
    const r = await act()
    setAsking(null)
    if (!r.ok) setRefused(r.sentence ?? crt('failed', lang))
    onChange()
  }
  return (
    <section data-incoming aria-label={crt('incomingTitle', lang)}>
      {list.length + folders.length > 0 && <h2 style={{ margin: '0 0 8px', fontSize: 13 }}>{crt('incomingTitle', lang)}</h2>}
      {said && <Note tone="warn" icon={<AlertTriangle size={15} />}>{said}</Note>}
      {folders.map(f => f.arriving
        ? <div key={f.folder} data-cut-off><CutOff lang={lang} f={f} busy={asking !== null} onDelete={() => setDeleting(f)} /></div>
        : <div key={f.folder} data-to-review><ToReview lang={lang} f={f} busy={asking !== null} onReviewed={() => setChecking(f)} /></div>)}
      {list.map(h => <div key={h.id} data-incoming-row={h.job?.state ?? 'offered'}><Row lang={lang} h={h} busy={asking !== null} onBring={() => void run(h.id, () => client.bring(h.id))} onSessions={onSessions} /></div>)}
      <ConfirmModal open={checking !== null} tone="default" icon={<ShieldCheck size={17} />} focusCancel title={crt('reviewTitle', lang)}
        message={checking ? crt('reviewBody', lang, { name: folderLabel(checking) }) : ''} confirmLabel={crt('reviewDone', lang)} cancelLabel={crt('cancel', lang)}
        onCancel={() => setChecking(null)} onConfirm={() => { const { folder } = checking!; setChecking(null); void run(folder, () => client.reviewed(folder)) }} />
      <ConfirmModal open={deleting !== null} icon={<Trash2 size={17} />} focusCancel title={crt('cutOffTitle', lang)}
        message={deleting ? crt('cutOffBody', lang, { folder: deleting.folder }) : ''} confirmLabel={crt('cutOffDelete', lang)} cancelLabel={crt('cancel', lang)}
        onCancel={() => setDeleting(null)} onConfirm={() => { const { folder } = deleting!; setDeleting(null); void run(folder, () => client.clear(folder)) }} />
    </section>
  )
}
