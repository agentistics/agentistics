/**
 * RN.12 · the Cloud's sessions (design §1.4, §3): the list with the slots and the reason something is not
 * running, and one session with Resume / Take to… / Delete. Only routed when `cloudLaunched()`.
 */
import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Download, Info, Pause, Play, Trash2 } from 'lucide-react'
import { useNavigate, useOutletContext, useParams } from 'react-router-dom'
import type { AppContext } from '../lib/app-context'
import { Button } from './settings/primitives'
import { pushNotification } from '../lib/notifications'
import {
  canStart, canTakeOut, cloudState, freeSlots, lostBackground, sessionLook, takeCandidates,
  type CloudData, type CloudResult, type CloudRunnerClient, type CloudSession,
} from '../lib/cloudRunner'
import { crt, type CRKey, type CRLang } from '../lib/cloudRunnerText'
import { Chip, CloudTag, Kv, Note, Status, sessionName } from '../components/cloudRunner/parts'
import { ListBanner, WorkspaceSlots, expiredSessions } from '../components/cloudRunner/SessionNotices'
import { DeleteSessionDialog, TakeoutDialog } from '../components/cloudRunner/Dialogs'
import { defaultCloudClient } from '../components/cloudRunner/RunOnCloud'

const resultKey = (r: CloudResult<unknown>): CRKey =>
  r.ok ? 'created' : r.error === 'not_available' ? 'notAvailable' : r.error === 'paused' ? 'pausedShort' : 'failed'

export function useCloudData(client: CloudRunnerClient) {
  const [data, setData] = useState<CloudData | null | undefined>(undefined)
  const reload = useCallback(() => client.load().then(d => setData(d)).catch(() => setData(null)), [client])
  useEffect(() => {
    void reload()
    const t = setInterval(() => void reload(), 15_000)
    return () => clearInterval(t)
  }, [reload])
  return { data, reload }
}

function StateChip({ lang, s }: { lang: CRLang; s: CloudSession }) {
  switch (sessionLook(s)) {
    case 'running': return <Chip tone="ok">{crt('running', lang)}</Chip>
    case 'queued': return <Chip tone="warn">{crt('queuedChip', lang, { position: s.position ?? 1 })}</Chip>
    case 'resuming': return <Chip tone="warn">{crt('resumingChip', lang, { position: s.position ?? 1 })}</Chip>
    case 'suspended': return <Chip>{crt('suspendedChip', lang)}</Chip>
    case 'failed2x': return <Chip tone="bad">{crt('failedChip', lang)}</Chip>
    case 'expired': return <Chip>{crt('expiredChip', lang)}</Chip>
    case 'failed': return <Chip tone="bad">{crt('failedOpenChip', lang)}</Chip>
    case 'canceled': return <Chip>{crt('canceledChip', lang)}</Chip>
  }
}

/** Why this session is suspended, in the words of what actually happened (never "idle" for everything). */
const SUSPENDED_WHY: Record<string, CRKey> = {
  idle: 'suspendedIdle', owner: 'suspendedOwner', queue_timeout: 'suspendedExpired', canceled_by_owner: 'suspendedCanceled', suspend_timeout: 'suspendedLate',
  oom_at_max: 'suspendedOomMax', too_many_losses: 'suspendedManyLosses', start_failed: 'suspendedStartFailed',
}
export const suspendedKey = (reason: string | null): CRKey => SUSPENDED_WHY[reason ?? ''] ?? 'suspendedOther'

export function CloudSessionsView({ lang, id, client = defaultCloudClient, onOpen, onNavigate }: {
  lang: CRLang; id?: string; client?: CloudRunnerClient; onOpen: (id: string | null) => void; onNavigate: (to: string) => void
}) {
  const { data, reload } = useCloudData(client)
  const [takeIds, setTakeIds] = useState<string[] | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [result, setResult] = useState<CRKey | null>(null)

  // §1.4-6 and §3.2: the second loss and an expired queue entry are announced like the push they are.
  useEffect(() => {
    for (const s of data?.sessions ?? []) {
      const look = sessionLook(s)
      if (look === 'failed2x') {
        pushNotification({ type: 'error', title: crt('pushTitle', lang, { name: sessionName(s) }), message: crt('pushBody', lang), meta: { notificationKey: `cloud-lost2:${s.id}:${s.updatedAt}` } })
      } else if (look === 'expired') {
        pushNotification({ type: 'warning', title: crt('expiredTitle', lang), message: crt('expiredBody', lang, { name: sessionName(s) }), meta: { notificationKey: `cloud-expired:${s.id}` } })
      }
    }
  }, [data, lang])

  const done = async (r: CloudResult<unknown>) => { setResult(r.ok ? null : resultKey(r)); await reload() }
  const resume = (sid: string) => void client.resume(sid).then(done)
  // Asking again goes through the normal flow, where the keys are chosen: a silent re-create would drop them.
  const retry = (s: CloudSession) => (s.state === 'suspended' ? resume(s.id) : onNavigate('/sessions'))

  if (data === undefined) return <p role="status">{crt('loading', lang)}</p>
  if (data === null) {
    return <div style={{ padding: 16 }}>
      <p role="alert">{crt('unavailable', lang)}</p>
      <Button onClick={() => void reload()}>{crt('retry', lang)}</Button>
    </div>
  }

  const sessions = data.sessions
  const session = id ? sessions.find(s => s.id === id) : undefined
  const state = cloudState(data)
  const mayResume = canStart(state)
  const nuvem = data.nuvem
  const takeSessions = sessions.filter(s => takeIds?.includes(s.id))

  const actions = {
    onRunLocal: () => onNavigate('/sessions'),
    onLeaveQueue: (sid: string) => void client.cancel(sid).then(done),
    onSuspend: (sid: string) => void client.suspend(sid).then(done),
    onTakeAll: () => setTakeIds(takeCandidates(sessions).map(s => s.id)),
    onTake: (sid: string) => setTakeIds([sid]),
    onRetry: () => void reload(),
    onPlans: () => onNavigate('/settings/cloud'),
    onPayment: () => onNavigate('/settings/cloud'),
  }

  const dialogs = <>
    {takeIds && takeSessions.length > 0 && (
      <TakeoutDialog lang={lang} sessions={takeSessions} machines={data.machines ?? []} result={result} onClose={() => { setTakeIds(null); setResult(null) }}
        onTake={(mid, ids) => void client.takeOut(ids, mid).then(r => { setResult(resultKey(r)); if (r.ok) { setTakeIds(null); void reload() } })}
        onSuspend={actions.onSuspend}
        onResume={takeSessions.length === 1 && takeSessions[0]!.state === 'suspended' && mayResume ? () => { setTakeIds(null); resume(takeSessions[0]!.id) } : undefined} />
    )}
    {deleting && sessions.find(s => s.id === deleting) && (
      <DeleteSessionDialog lang={lang} session={sessions.find(s => s.id === deleting)!} onClose={() => setDeleting(null)}
        onTake={sessions.find(s => s.id === deleting)!.state === 'suspended' ? () => { setTakeIds([deleting]); setDeleting(null) } : undefined}
        onDelete={() => void client.remove(deleting).then(async r => { setDeleting(null); await done(r); if (r.ok) onOpen(null) })} />
    )}
  </>

  const shell = (children: React.ReactNode) => (
    <div data-cloud-sessions style={{ maxWidth: 720, width: '100%', minWidth: 0, padding: '16px 16px 96px', boxSizing: 'border-box' }}>
      {children}
      {result && !takeIds && <Status>{crt(result, lang)}</Status>}
      {dialogs}
    </div>
  )

  if (session) {
    const look = sessionLook(session)
    const lost = session.history?.some(e => e.kind === 'lost') && session.history.some(e => e.kind === 'resumed') && look === 'running'
    const mem = session.history?.filter(e => e.kind === 'resumed').at(-1)?.memGiB
    const events = session.history ?? []
    return shell(<>
      <Button onClick={() => onOpen(null)}>{crt('back', lang)}</Button>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, margin: '12px 0 14px' }}>
        <h1 style={{ margin: 0, fontSize: 20, overflowWrap: 'anywhere' }}>{sessionName(session)}</h1>
        <CloudTag lang={lang} />
        {lost ? <Chip tone="ok">{crt('resumedChip', lang)}</Chip> : <StateChip lang={lang} s={session} />}
      </div>
      {look === 'failed2x' && (
        <Note tone="bad" role="alert" icon={<AlertTriangle size={15} />} actions={<>
          <Button kind="primary" write disabled={!mayResume} onClick={() => retry(session)}><Play size={13} aria-hidden /> {crt('tryAgain', lang)}</Button>
          {canTakeOut(session) && <Button onClick={() => setTakeIds([session.id])}><Download size={13} aria-hidden /> {crt('takeTo', lang)}</Button>}
        </>}>{crt('lost2', lang)}</Note>
      )}
      {look === 'suspended' && (lostBackground(session) ? <>
        <Note icon={<Pause size={15} />}>{crt('suspendedBg', lang)}</Note>
        <div data-lost-processes style={{ margin: '-6px 0 14px', padding: '10px 12px', borderRadius: 9, background: 'var(--bg-elevated)', fontFamily: 'var(--font-mono, monospace)', fontSize: 12 }}>
          {session.lostProcesses!.map(p => (
            <div key={p.command} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)', gap: 12 }}>
              <span style={{ overflowWrap: 'anywhere' }}>{p.command}</span><span style={{ color: 'var(--text-tertiary)' }}>{p.note}</span>
            </div>
          ))}
        </div>
      </> : <Note icon={<Pause size={15} />}>{crt(suspendedKey(session.reason), lang)}</Note>)}
      {session.state === 'suspended' && session.redoPending && <Note tone="info" icon={<Info size={15} />}>{crt('redoPending', lang)}</Note>}
      {session.discarded?.redone === false && <Note tone="warn" icon={<AlertTriangle size={15} />}>{crt('redoInterrupted', lang)}</Note>}
      {(look === 'failed' || look === 'canceled' || look === 'expired') && (
        <Note tone={look === 'failed' ? 'bad' : 'muted'} icon={<Info size={15} />} actions={<>
          {look !== 'canceled' && <Button write disabled={!canStart(state)} onClick={() => retry(session)}>{crt('requestAgain', lang)}</Button>}
          <Button write kind="danger" onClick={() => setDeleting(session.id)}><Trash2 size={13} aria-hidden /> {crt('delete', lang)}</Button>
        </>}>{look === 'expired' ? crt('expiredBody', lang, { name: sessionName(session) }) : crt(look === 'failed' ? 'failedOpen' : 'canceledBody', lang)}</Note>
      )}
      {lost && (
        <Note tone="info" icon={<Info size={15} />}>{crt('lost', lang)}{mem ? ` ${crt('lostMem', lang, { mem })}` : ''}</Note>
      )}
      {(look === 'suspended' || look === 'failed2x') && (
        <div style={{ border: '1px solid var(--border)', borderRadius: 12, padding: 14, background: 'var(--bg-card)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
            <div style={{ minWidth: 0 }}>
              {look === 'suspended' && <>
                <strong>{crt('resumeInCloud', lang)}</strong>
                {nuvem && <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>{crt('resumeSlot', lang, { free: freeSlots(nuvem), total: nuvem.perPerson })}</div>}
              </>}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {look === 'suspended' && <Button kind="primary" write disabled={!mayResume} onClick={() => resume(session.id)}><Play size={13} aria-hidden /> {crt('resume', lang)}</Button>}
              {/* A twice-failed session already offers this in the alert above. */}
              {look === 'suspended' && <Button onClick={() => setTakeIds([session.id])}><Download size={13} aria-hidden /> {crt('takeTo', lang)}</Button>}
              <Button write kind="danger" onClick={() => setDeleting(session.id)}><Trash2 size={13} aria-hidden /> {crt('delete', lang)}</Button>
            </div>
          </div>
          <hr style={{ border: 'none', borderTop: '1px solid var(--border)', margin: '14px 0' }} />
          <Kv rows={[
            [crt('repository', lang), [session.repo, session.branch].filter(Boolean).join(' · ') || '—'],
            ...(session.checkpoint ? [[crt('lastPoint', lang), `${session.checkpoint.at} · ${Math.round(session.checkpoint.bytes / 1_048_576)} MB`] as [string, string]] : []),
            [crt('kept', lang), crt('keptValue', lang)],
          ]} />
        </div>
      )}
      {events.length > 0 && (
        <div style={{ border: '1px solid var(--border)', borderRadius: 12, padding: 14, marginTop: 14 }}>
          <strong style={{ fontSize: 13 }}>{crt('runHistory', lang)}</strong>
          {events.map((e, i) => (
            <div key={i} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '6px 0', fontSize: 13 }}>
              <span aria-hidden style={{ width: 8, height: 8, borderRadius: '50%', background: e.kind === 'lost' ? '#ef4444' : '#10b981', flexShrink: 0 }} />
              <span style={{ width: 48, color: 'var(--text-tertiary)' }}>{e.at}</span>
              <span style={{ minWidth: 0 }}>{crt(e.kind === 'checkpoint' ? 'evCheckpoint' : e.kind === 'lost' ? 'evLost' : 'evResumed', lang)}{e.memGiB ? ` · ${e.memGiB} GiB` : ''}</span>
            </div>
          ))}
        </div>
      )}
    </>)
  }

  return shell(<>
    <h1 style={{ margin: '0 0 14px', fontSize: 20 }}>{crt('sessionsTitle', lang)}</h1>
    <ListBanner lang={lang} data={data} actions={actions} />
    <WorkspaceSlots lang={lang} data={data} />
    {sessions.length === 0 && !data.listFailed && <p style={{ color: 'var(--text-tertiary)' }}>{crt('noSessions', lang)}</p>}
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
      {sessions.map(s => {
        const look = sessionLook(s)
        const sub = look === 'expired' ? crt('expiredRow', lang) : [s.repo, s.branch].filter(Boolean).join(' · ') || s.harness
        const parked = look === 'suspended' || look === 'failed2x'
        return (
          <li key={s.id} data-session-row={look} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
            <button type="button" onClick={() => onOpen(s.id)} style={{ background: 'none', border: 'none', color: 'inherit', textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit', padding: 0, minHeight: 44, minWidth: 0 }}>
              <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 7 }}>
                <span style={{ fontSize: 13, fontWeight: 700, overflowWrap: 'anywhere' }}>{sessionName(s)}</span>
                <CloudTag lang={lang} />
                <StateChip lang={lang} s={s} />
              </span>
              <span style={{ display: 'block', fontSize: 12, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sub}</span>
            </button>
            {/* The buttons sit under the title, so a phone's title never wraps into three lines. */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {parked && <Button write disabled={!mayResume} onClick={() => resume(s.id)}><Play size={12} aria-hidden /> {crt('resume', lang)}</Button>}
              {parked && canTakeOut(s) && <Button kind="primary" onClick={() => setTakeIds([s.id])}><Download size={12} aria-hidden /> {crt('takeTo', lang)}</Button>}
              {(look === 'queued') && <Button onClick={() => actions.onLeaveQueue(s.id)}>{crt('leaveQueue', lang)}</Button>}
              {look === 'resuming' && <Button onClick={() => actions.onLeaveQueue(s.id)}>{crt('cancel', lang)}</Button>}
              {(look === 'expired' || look === 'failed') && <Button write disabled={!canStart(state)} onClick={() => retry(s)}>{crt('requestAgain', lang)}</Button>}
              {(look === 'expired' || look === 'failed' || look === 'canceled') && <Button write kind="danger" onClick={() => setDeleting(s.id)}><Trash2 size={12} aria-hidden /> {crt('delete', lang)}</Button>}
            </div>
          </li>
        )
      })}
    </ul>
    {expiredSessions(sessions).length > 0 && <Button onClick={actions.onRunLocal}>{crt('runOnMine', lang)}</Button>}
  </>)
}

export default function CloudSessionsPage() {
  const { lang } = useOutletContext<AppContext>()
  const { id } = useParams()
  const navigate = useNavigate()
  return <CloudSessionsView lang={lang === 'pt' ? 'pt' : 'en'} id={id} onNavigate={navigate}
    onOpen={sid => navigate(sid ? `/cloud-sessions/${encodeURIComponent(sid)}` : '/cloud-sessions')} />
}
