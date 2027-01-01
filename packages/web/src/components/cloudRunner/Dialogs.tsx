/** RN.12 · "Take to…", "Send to the Cloud" and "Delete" (design §4.2, §1.4-5). */
import { useState } from 'react'
import { Check, Download, Info, Lock, Monitor, AlertTriangle, Pause, Trash2, Upload, Play } from 'lucide-react'
import { Button, ConfirmModal, DialogActions } from '../../pages/settings/primitives'
import { continuesThere, leftOut, type CloudMachineTarget, type CloudSession, type SendFacts, type SendJob } from '../../lib/cloudRunner'
import { crt, type CRKey, type CRLang } from '../../lib/cloudRunnerText'
import { Kv, Note, Status, sessionName } from './parts'

/** The Vault could not be listed: said as it is, never as "there are no keys". */
export function KeysProblem({ lang, problem, onRetry }: { lang: CRLang; problem?: CRKey | null; onRetry?: () => void }) {
  if (!problem) return null
  return <Note tone="bad" role="alert" icon={<AlertTriangle size={15} />}
    actions={problem === 'keysFailed' && onRetry && <Button onClick={onRetry}>{crt('retry', lang)}</Button>}>{crt(problem, lang)}</Note>
}

const pRow = (on: boolean, dim: boolean): React.CSSProperties => ({
  display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left', padding: '10px 12px', minHeight: 44, borderRadius: 9,
  border: `1px solid ${on ? 'var(--anthropic-orange)' : 'var(--border)'}`, background: on ? 'var(--anthropic-orange-dim)' : 'transparent',
  color: 'var(--text-primary)', cursor: dim ? 'default' : 'pointer', opacity: dim ? 0.55 : 1, fontFamily: 'inherit', fontSize: 13, minWidth: 0,
})

/**
 * `sessions.length > 1` is "Take all…". What cannot go now is never dropped quietly: a running session
 * says so (and can be suspended from here), one already on its way says so.
 */
export function TakeoutDialog({ lang, sessions, machines, result, onClose, onTake, onResume, onSuspend }: {
  lang: CRLang; sessions: CloudSession[]; machines: CloudMachineTarget[]; result?: CRKey | null
  onClose: () => void; onTake: (machineId: string, sessionIds: string[]) => void; onResume?: () => void; onSuspend?: (id: string) => void
}) {
  const take = sessions.filter(s => !leftOut(s))
  const out = sessions.filter(s => leftOut(s))
  const blocked = take.length === 0
  // Why the computers are dimmed when nothing can go: a running session can still go once suspended.
  const blockedTag: CRKey = out.some(s => leftOut(s) === 'running') ? 'runningTag' : 'leavingTag'
  const count = take.length
  const all = count > 1
  const [sel, setSel] = useState<string>(() => (machines.find(m => m.thisMachine) ?? machines[0])?.id ?? '')
  const name = machines.find(m => m.id === sel)?.name ?? ''
  return (
    <ConfirmModal open title={all ? crt('takeAllTitle', lang, { count }) : crt('takeTitle', lang)} message="" confirmLabel="" cancelLabel=""
      onConfirm={() => {}} onCancel={onClose} noIcon mobileSheet maxWidth={620}
      footer={<DialogActions sticky>
        {blocked ? <>
          <Button onClick={onClose}>{crt('close', lang)}</Button>
          {onResume && <Button kind="primary" write onClick={onResume}><Play size={13} aria-hidden /> {crt('resumeInCloud', lang)}</Button>}
        </> : <>
          <Button onClick={onClose}>{crt('cancel', lang)}</Button>
          <Button kind="primary" write disabled={!sel} onClick={() => onTake(sel, take.map(x => x.id))}>
            <Download size={13} aria-hidden /> {all ? crt('takeAllConfirm', lang, { count, name }) : crt('takeConfirm', lang, { name })}
          </Button>
        </>}
      </DialogActions>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
        {out.map(x => (
          <div key={x.id} data-left-out={leftOut(x)!}>
            {leftOut(x) === 'running'
              ? <Note tone="warn" icon={<Pause size={15} />} actions={onSuspend && <Button write onClick={() => onSuspend(x.id)}>{crt('suspendNamed', lang, { name: sessionName(x) })}</Button>}>
                  {crt('leftRunning', lang, { name: sessionName(x) })}
                </Note>
              : <Note icon={<Download size={15} />}>{crt('leftLeaving', lang, { name: sessionName(x) })}</Note>}
          </div>
        ))}
        {blocked && <p style={{ margin: 0, fontSize: 13 }}>{crt('nothingToTake', lang)}</p>}
        {!blocked && <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55 }}>{crt('takeIntro', lang)}</p>}
        {take.filter(x => x.redoPending).map(x => (
          <Note key={x.id} tone="warn" icon={<AlertTriangle size={15} />}>{crt('takeNoRedo', lang, { name: sessionName(x) })}</Note>
        ))}
        {machines.length === 0 && <Note tone="warn" icon={<AlertTriangle size={15} />}>{crt('noMachines', lang)}</Note>}
        <div role="radiogroup" aria-label={crt('computer', lang)} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {machines.map(m => {
            return (
              <button key={m.id} type="button" role="radio" aria-checked={sel === m.id && !blocked} disabled={blocked} onClick={() => setSel(m.id)} style={pRow(sel === m.id && !blocked, blocked)}>
                <Monitor size={14} aria-hidden />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'block', fontWeight: 600, overflowWrap: 'anywhere' }}>{m.name}{m.thisMachine ? ` · ${crt('thisComputer', lang)}` : ''}</span>
                  <span style={{ display: 'block', fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                    {blocked ? crt(blockedTag, lang) : [m.os, m.lastSeen && crt('seen', lang, { when: m.lastSeen })].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
        {take.filter(x => !continuesThere(x)).map(x => (
          <div key={x.id} data-code-only><Note tone="warn" icon={<Info size={15} />}>{crt('takeCodeOnly', lang, { name: sessionName(x) })}</Note></div>
        ))}
        {!blocked && <Note tone="info" icon={<Info size={15} />}>{crt('takeNote', lang)}</Note>}
        {result && <Status>{crt(result, lang)}</Status>}
      </div>
    </ConfirmModal>
  )
}

/** Where one send is. `refused` carries the local app's own sentence; nothing had left when it says so. */
export type SendView =
  | { at: 'checking' }
  | { at: 'refused'; sentence: string }
  | { at: 'ready'; facts: SendFacts; busy?: boolean }
  | { at: 'moving' | 'done'; job: SendJob }
const MOVING: Partial<Record<SendJob['state'], CRKey>> = { waiting: 'sendWaiting', holding: 'sendHolding', packing: 'sendPacking', sending: 'sendSending' }
const sizeOf = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${Math.round(n / 1024 / 1024)} MB`)

/**
 * §4.2: the sentence and what goes and stays are shown on EVERY open. The key and the acceptance are not here: they need the
 * person's own step-up, which only the Cloud's page has.
 */
export function SendToCloudDialog({ lang, view, onClose, onSend, onRetry, onOpenCloud }: {
  lang: CRLang; view: SendView; onClose: () => void; onSend: () => void; onRetry: () => void; onOpenCloud: (cloudId: string) => void
}) {
  const facts = view.at === 'ready' ? view.facts : view.at === 'moving' ? view.job.facts : null
  return (
    <ConfirmModal open title={crt(view.at === 'done' ? 'sentTitle' : 'sendTitle', lang)} message="" confirmLabel="" cancelLabel="" onConfirm={() => {}} onCancel={onClose} noIcon mobileSheet maxWidth={620}
      footer={<DialogActions sticky>
        <Button onClick={onClose}>{crt(view.at === 'ready' ? 'cancel' : 'close', lang)}</Button>
        {view.at === 'refused' && <Button onClick={onRetry}>{crt('retry', lang)}</Button>}
        {view.at === 'ready' && <Button kind="primary" write disabled={view.busy} onClick={onSend}><Upload size={13} aria-hidden /> {crt('continueInBrowser', lang)}</Button>}
        {view.at === 'done' && <Button kind="primary" onClick={() => onOpenCloud(view.job.id)}>{crt('sentOpen', lang)}</Button>}
      </DialogActions>}>
      <div data-send={view.at} style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
        {view.at === 'done' ? <Note tone={view.job.stillOpen ? 'warn' : 'ok'} icon={view.job.stillOpen ? <AlertTriangle size={15} /> : <Check size={15} />}>{crt(view.job.stillOpen ? 'sentStillOpen' : 'sentBody', lang)}</Note> : <>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55 }}>{crt('sendIntro', lang)}</p>
          {view.at === 'refused' && <Note tone="bad" role="alert" icon={<AlertTriangle size={15} />}>{view.sentence}</Note>}
          {view.at === 'checking' && <p role="status" style={{ margin: 0, fontSize: 13 }}>{crt('sendChecking', lang)}</p>}
          {view.at === 'moving' && <Note tone="info" icon={<Upload size={15} />} actions={view.job.state === 'waiting' && view.job.link
            ? <a href={view.job.link} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--anthropic-orange)', fontSize: 13 }}>{crt('openConfirmation', lang)}</a> : undefined}>
            {crt(MOVING[view.job.state] ?? 'sendSending', lang)}
            <div style={{ marginTop: 4, fontSize: 12, color: 'var(--text-secondary)' }}>{crt('sendCanClose', lang)}</div>
          </Note>}
          <Note icon={<Lock size={15} />}>
            <strong>{crt('beforeSending', lang)}</strong>
            <div data-consent-phrase style={{ marginTop: 3 }}>“{crt('phrase', lang)}”</div>
          </Note>
          {/* Right after the consent sentence: lower down they sit behind the phone's button bar (390 px). */}
          {facts && facts.conversationSecrets > 0 && <Note tone="warn" icon={<AlertTriangle size={15} />}>{crt('sendTalkSecrets', lang, { count: facts.conversationSecrets })}</Note>}
          {facts && <p data-not-scanned style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.55 }}>{crt('sendNotScanned', lang)}</p>}
          {facts && <>
            <Kv rows={[
              [crt('repository', lang), `${facts.repo}${facts.branch === 'HEAD' ? '' : ` · ${facts.branch}`}`],
              [crt('sendGoes', lang), crt('sendGoesValue', lang, { commits: facts.commits, size: sizeOf(facts.size) })],
              [crt('sendStays', lang), <div key="stays" data-excluded>
                {crt('sendStaysIgnored', lang)}
                {facts.excluded.length > 0 && <>
                  {' '}{crt('sendStaysFiles', lang)}
                  <ul style={{ margin: '6px 0 0', paddingLeft: 18, maxHeight: 180, overflowY: 'auto', fontFamily: 'var(--font-mono, monospace)', fontSize: 12, overflowWrap: 'anywhere' }}>
                    {facts.excluded.map(f => <li key={f}>{f}</li>)}
                  </ul>
                  {facts.moreExcluded > 0 && crt('bringReviewMore', lang, { count: facts.moreExcluded })}
                </>}
              </div>],
            ]} />
          </>}
          {view.at === 'ready' && <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55 }}>{crt('sendNext', lang)}</p>}
          <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text-tertiary)' }}>{crt('everyTime', lang)}</p>
        </>}
      </div>
    </ConfirmModal>
  )
}

export function DeleteSessionDialog({ lang, session, onClose, onTake, onDelete }: {
  lang: CRLang; session: CloudSession; onClose: () => void; onTake?: () => void; onDelete: () => void
}) {
  return (
    <ConfirmModal open title={crt('deleteTitle', lang)} message="" confirmLabel="" cancelLabel="" onConfirm={() => {}} onCancel={onClose} mobileSheet maxWidth={620}
      footer={<DialogActions sticky>
        <Button onClick={onClose}>{crt('cancel', lang)}</Button>
        {onTake && <Button onClick={onTake}><Download size={13} aria-hidden /> {crt('takeTo', lang)}</Button>}
        <Button write kind="danger" onClick={onDelete}><Trash2 size={13} aria-hidden /> {crt('deleteForever', lang)}</Button>
      </DialogActions>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>{crt('deleteBody', lang, { name: sessionName(session) })}</p>
        <Note tone="bad" role="alert" icon={<AlertTriangle size={15} />}>{crt('deleteWarn', lang)}</Note>
        <Kv rows={[
          [crt('stays', lang), crt('staysValue', lang)],
          [crt('ends', lang), crt('endsValue', lang)],
        ]} />
        {onTake && <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text-tertiary)' }}>{crt('takeBeforeDelete', lang)}</p>}
      </div>
    </ConfirmModal>
  )
}
