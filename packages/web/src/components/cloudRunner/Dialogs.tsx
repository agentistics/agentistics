/** RN.12 · "Take to…", "Send to the Cloud" and "Delete" (design §4.2, §1.4-5). */
import { useState } from 'react'
import { Ban, Download, Info, KeyRound, Lock, Monitor, AlertTriangle, Pause, Trash2, Upload, Play } from 'lucide-react'
import { Button, ConfirmModal, DialogActions } from '../../pages/settings/primitives'
import { Field, inputStyle } from '../sessions/formBits'
import { isModelKey, leftOut, type CloudMachineTarget, type CloudSession, type VaultName } from '../../lib/cloudRunner'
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
 * says so (and can be suspended from here), an unverified harness says so.
 */
export function TakeoutDialog({ lang, sessions, machines, result, onClose, onTake, onResume, onSuspend }: {
  lang: CRLang; sessions: CloudSession[]; machines: CloudMachineTarget[]; result?: CRKey | null
  onClose: () => void; onTake: (machineId: string, sessionIds: string[]) => void; onResume?: () => void; onSuspend?: (id: string) => void
}) {
  const take = sessions.filter(s => !leftOut(s))
  const out = sessions.filter(s => leftOut(s))
  const blocked = take.length === 0
  const soleUnverified = sessions.length === 1 && leftOut(sessions[0]!) === 'not_verified'
  // Why the computers are dimmed when nothing can go: a running session can still go once suspended, an unverified one cannot.
  const blockedTag: CRKey = out.some(s => leftOut(s) === 'running') ? 'runningTag' : 'notVerifiedTag'
  const count = take.length
  const all = count > 1
  const [sel, setSel] = useState<string>(() => machines.find(m => m.thisMachine && m.approved)?.id ?? machines.find(m => m.approved)?.id ?? '')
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
        {soleUnverified && <Note tone="bad" icon={<Ban size={15} />}>{crt('notVerified', lang)}</Note>}
        {!soleUnverified && out.map(x => (
          <div key={x.id} data-left-out={leftOut(x)!}>
            {leftOut(x) === 'running'
              ? <Note tone="warn" icon={<Pause size={15} />} actions={onSuspend && <Button write onClick={() => onSuspend(x.id)}>{crt('suspendNamed', lang, { name: sessionName(x) })}</Button>}>
                  {crt('leftRunning', lang, { name: sessionName(x) })}
                </Note>
              : <Note tone="bad" icon={<Ban size={15} />}>{crt('leftNotVerified', lang, { name: sessionName(x) })}</Note>}
          </div>
        ))}
        {blocked && !soleUnverified && <p style={{ margin: 0, fontSize: 13 }}>{crt('nothingToTake', lang)}</p>}
        {!blocked && <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55 }}>{crt('takeIntro', lang)}</p>}
        {take.filter(x => x.redoPending).map(x => (
          <Note key={x.id} tone="warn" icon={<AlertTriangle size={15} />}>{crt('takeNoRedo', lang, { name: sessionName(x) })}</Note>
        ))}
        {machines.length === 0 && <Note tone="warn" icon={<AlertTriangle size={15} />}>{crt('noMachines', lang)}</Note>}
        <div role="radiogroup" aria-label={crt('computer', lang)} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {machines.map(m => {
            const dim = blocked || !m.approved
            return (
              <button key={m.id} type="button" role="radio" aria-checked={sel === m.id && !blocked} disabled={dim} onClick={() => setSel(m.id)} style={pRow(sel === m.id && !blocked, dim)}>
                <Monitor size={14} aria-hidden />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: 'block', fontWeight: 600, overflowWrap: 'anywhere' }}>{m.name}{m.thisMachine ? ` · ${crt('thisComputer', lang)}` : ''}</span>
                  <span style={{ display: 'block', fontSize: 11.5, color: 'var(--text-tertiary)' }}>
                    {blocked ? crt(blockedTag, lang) : !m.approved ? crt('notApproved', lang) : [m.os, m.lastSeen && crt('seen', lang, { when: m.lastSeen })].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
        {!blocked && <Note tone="info" icon={<Info size={15} />}>{crt('takeNote', lang)}</Note>}
        {result && <Status>{crt(result, lang)}</Status>}
      </div>
    </ConfirmModal>
  )
}

/** §4.2: the sentence is shown on EVERY open; a session that does not carry its key asks for a Vault API key on this same screen. */
export function SendToCloudDialog({ lang, needsKey, keys, keysProblem, onRetryKeys, repo, branch, result, onClose, onSend }: {
  lang: CRLang; needsKey: boolean; keys: VaultName[]; keysProblem?: CRKey | null; onRetryKeys?: () => void
  repo?: string; branch?: string; result?: CRKey | null
  onClose: () => void; onSend: (keyId: string | null) => void
}) {
  const [keyId, setKeyId] = useState('')
  const modelKeys = keys.filter(isModelKey)
  const blocked = needsKey && !keyId
  return (
    <ConfirmModal open title={crt('sendTitle', lang)} message="" confirmLabel="" cancelLabel="" onConfirm={() => {}} onCancel={onClose} noIcon mobileSheet maxWidth={620}
      footer={<DialogActions sticky>
        <Button onClick={onClose}>{crt('cancel', lang)}</Button>
        <Button kind="primary" write disabled={blocked} onClick={() => onSend(needsKey ? keyId : null)}><Upload size={13} aria-hidden /> {crt('sendConfirm', lang)}</Button>
      </DialogActions>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.55 }}>{crt('sendIntro', lang)}</p>
        <Note icon={<Lock size={15} />}>
          <strong>{crt('beforeSending', lang)}</strong>
          <div data-consent-phrase style={{ marginTop: 3 }}>“{crt('phrase', lang)}”</div>
        </Note>
        {needsKey ? <>
          <Note icon={<KeyRound size={15} />}>{crt('modelKeyNeeded', lang)}</Note>
          <KeysProblem lang={lang} problem={keysProblem} onRetry={onRetryKeys} />
          {!keysProblem && keys.filter(isModelKey).length === 0 && <Note tone="warn" icon={<AlertTriangle size={15} />}>{crt('noKeys', lang)}</Note>}
          <Field label={crt('apiKey', lang)} hint={crt('apiKeyHint', lang)}>
            <select aria-label={crt('apiKey', lang)} value={keyId} onChange={e => setKeyId(e.target.value)} style={{ ...inputStyle, paddingLeft: 12, fontSize: 16 }}>
              <option value="">{crt('chooseKey', lang)}</option>
              {modelKeys.map(k => <option key={k.id} value={k.id}>{k.ref.replace('vault://', '')}</option>)}
            </select>
          </Field>
        </> : <Kv rows={[
          [crt('repository', lang), repo ? `${repo}${branch ? ` · ${branch}` : ''}` : '—'],
          [crt('startPoint', lang), crt('startPointValue', lang)],
        ]} />}
        <p style={{ margin: 0, fontSize: 11.5, color: 'var(--text-tertiary)' }}>{crt('everyTime', lang)}</p>
        {result && <Status>{crt(result, lang)}</Status>}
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
