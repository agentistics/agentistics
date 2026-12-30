/** RN.12 · choose the repository and the Vault keys of a Cloud session (design §1.5, §2.2). */
import { useState } from 'react'
import { GitBranch, KeyRound, Search, AlertTriangle, Info, ExternalLink } from 'lucide-react'
import { Button, ConfirmModal, DialogActions } from '../../pages/settings/primitives'
import { Field, inputStyle } from '../sessions/formBits'
import { grantProblem, isModelKey, type CloudRepo, type VaultName } from '../../lib/cloudRunner'
import { crt, type CRKey, type CRLang } from '../../lib/cloudRunnerText'
import { KeysProblem } from './Dialogs'
import { useIsMobile } from '../../hooks/useIsMobile'
import { Chip, Note } from './parts'

const pickRow = (isMobile: boolean, on = false): React.CSSProperties => ({
  display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left', padding: '10px 12px', minHeight: isMobile ? 44 : 38,
  borderRadius: 9, border: '1px solid', borderColor: on ? 'var(--anthropic-orange)' : 'var(--border)',
  background: on ? 'var(--anthropic-orange-dim)' : 'transparent', color: 'var(--text-primary)',
  cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, minWidth: 0,
})
const mono: React.CSSProperties = { fontFamily: 'var(--font-mono, monospace)', fontSize: 12.5, fontWeight: 600, overflowWrap: 'anywhere' }
const sub: React.CSSProperties = { fontSize: 11.5, color: 'var(--text-tertiary)', overflowWrap: 'anywhere' }

export function RepoDialog({ lang, repos, value, unavailable, onBack, onUse, onGrantAccess }: {
  lang: CRLang; repos: CloudRepo[]; value: CloudRepo | null; unavailable: boolean
  onBack: () => void; onUse: (r: CloudRepo) => void; onGrantAccess?: () => void
}) {
  const isMobile = useIsMobile()
  const [q, setQ] = useState('')
  const [sel, setSel] = useState<CloudRepo | null>(value)
  const shown = repos.filter(r => r.fullName.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <ConfirmModal open title={crt('chooseRepo', lang)} message="" confirmLabel="" cancelLabel="" onConfirm={() => {}} onCancel={onBack} noIcon mobileSheet maxWidth={620}
      footer={<DialogActions sticky>
        <Button onClick={onBack}>{crt('back', lang)}</Button>
        <Button kind="primary" disabled={!sel} onClick={() => sel && onUse(sel)}>{sel ? crt('useRepo', lang, { name: sel.fullName }) : crt('choose', lang)}</Button>
      </DialogActions>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
        {unavailable ? <Note tone="warn" icon={<AlertTriangle size={15} />}>{crt('noRepos', lang)}</Note> : <>
          <div style={{ position: 'relative' }}>
            <Search size={14} aria-hidden style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-tertiary)' }} />
            <input aria-label={crt('searchRepo', lang)} placeholder={crt('searchRepo', lang)} value={q} onChange={e => setQ(e.target.value)} style={inputStyle} />
          </div>
          <div role="radiogroup" aria-label={crt('repository', lang)} style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 260, overflowY: 'auto' }}>
            {shown.map(r => (
              <button key={r.fullName} type="button" role="radio" aria-checked={sel?.fullName === r.fullName} onClick={() => setSel(r)} style={pickRow(isMobile, sel?.fullName === r.fullName)}>
                <span style={{ ...mono, flex: 1, minWidth: 0 }}>{r.fullName}</span>
                <span style={sub}><GitBranch size={12} aria-hidden /> {r.defaultBranch}</span>
              </button>
            ))}
          </div>
          {sel && <Field label={crt('startBranch', lang)} hint={crt('worksOn', lang)}><div style={{ ...pickRow(isMobile), cursor: 'default' }}><span style={mono}>{sel.defaultBranch}</span></div></Field>}
        </>}
        <Note tone="info" icon={<Info size={15} />} actions={onGrantAccess && <Button onClick={onGrantAccess}><ExternalLink size={12} aria-hidden /> {crt('grantAccess', lang)}</Button>}>
          {crt('repoNote', lang)}
        </Note>
      </div>
    </ConfirmModal>
  )
}

export function KeysDialog({ lang, keys, keysProblem, onRetry, chosen, target, onToggle, onTarget, onBack, onConfirm, confirmLabel }: {
  lang: CRLang; keys: VaultName[]; keysProblem?: CRKey | null; onRetry?: () => void; chosen: string[]; target: string
  onToggle: (id: string) => void; onTarget: (v: string) => void; onBack: () => void; onConfirm: () => void; confirmLabel?: string
}) {
  const isMobile = useIsMobile()
  const problem = grantProblem(keys, chosen, target)
  const generic = keys.filter(k => chosen.includes(k.id) && !isModelKey(k))
  return (
    <ConfirmModal open title={crt('keysTitle', lang)} message="" confirmLabel="" cancelLabel="" onConfirm={() => {}} onCancel={onBack} noIcon mobileSheet maxWidth={620}
      footer={<DialogActions sticky>
        <Button onClick={onBack}>{crt('back', lang)}</Button>
        <Button kind="primary" disabled={problem !== null} onClick={onConfirm}><KeyRound size={13} aria-hidden /> {confirmLabel ?? crt('grantAndRun', lang)}</Button>
      </DialogActions>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>{crt('keysIntro', lang)}</p>
        <KeysProblem lang={lang} problem={keysProblem} onRetry={onRetry} />
        {!keysProblem && keys.length === 0 && <Note tone="warn" icon={<AlertTriangle size={15} />}>{crt('noKeys', lang)}</Note>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {keys.map(k => {
            const on = chosen.includes(k.id)
            return (
              <button key={k.id} type="button" role="checkbox" aria-checked={on} onClick={() => onToggle(k.id)} style={pickRow(isMobile, on)}>
                <span aria-hidden style={{ width: 16, height: 16, flexShrink: 0, borderRadius: 4, border: '1.5px solid var(--border-subtle)', background: on ? 'var(--anthropic-orange)' : 'transparent' }} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ ...mono, display: 'block' }}>{k.ref.replace('vault://', '')}</span>
                  <span style={{ ...sub, display: 'block' }}>
                    {isModelKey(k) ? `${k.name} · ${crt(k.place === 'org' ? 'orgVault' : 'wsVault', lang)}` : crt('genericLine', lang)}
                  </span>
                </span>
                <Chip tone={isModelKey(k) ? 'ok' : 'warn'} dot={false}>{crt(isModelKey(k) ? 'modelTag' : 'genericTag', lang)}</Chip>
              </button>
            )
          })}
        </div>
        <p style={{ margin: 0, ...sub }}>{crt('personalVault', lang)}</p>
        <p data-model-key-note style={{ margin: 0, ...sub }}>{crt('keysHint', lang)}</p>
        {generic.length > 0 && (
          <Field label={`${crt('whichProcess', lang)} *`} hint={crt('whichProcessHint', lang)}>
            <input required aria-required="true" aria-label={crt('whichProcess', lang)} value={target} onChange={e => onTarget(e.target.value)}
              placeholder="stripe-mcp" style={{ ...inputStyle, paddingLeft: 12, ...mono }} />
          </Field>
        )}
        {problem && <p role="status" style={{ margin: 0, fontSize: 12, color: '#f59e0b' }}>{crt(problem === 'no_target' ? 'needTarget' : 'needModelKey', lang)}</p>}
        <p style={{ margin: 0, ...sub }}>{crt('stepUpOnce', lang)}</p>
      </div>
    </ConfirmModal>
  )
}
