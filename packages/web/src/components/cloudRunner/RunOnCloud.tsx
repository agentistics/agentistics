/**
 * RN.12 · the "Nuvem" half of the existing "Run on…" dialog (design §1.4-1, §2.3): assistant,
 * repository and keys. The Cloud is one more COMPUTER button of that dialog, never a new door.
 */
import { useEffect, useState } from 'react'
import { AlertTriangle, Info, Pause } from 'lucide-react'
import { HARNESS_LABELS } from '../../lib/harness'
import { Button } from '../../pages/settings/primitives'
import { Field } from '../sessions/formBits'
import {
  CLOUD_HARNESSES, CLOUD_HARNESS_STRUCK, canStart, cleanCloudFields, cloudState, freeSlots, grantProblem, httpCloudRunner, isModelKey, keysForHarness, keysProblemKey,
  type CloudData, type CloudField, type CloudRepo, type CloudRunnerClient, type CloudState, type VaultName,
} from '../../lib/cloudRunner'
import { crt, type CRKey, type CRLang } from '../../lib/cloudRunnerText'
import { Note, Status } from './parts'
import { KeysDialog, RepoDialog } from './Pickers'

export const defaultCloudClient = httpCloudRunner()

export interface CloudRunOn {
  data: CloudData | null
  state: CloudState
  /** The Nuvem button is greyed (paused, not in the plan, payment pending): it cannot be picked. */
  disabled: boolean
  harness: string; setHarness: (h: string) => void
  repo: CloudRepo | null
  /** The word that cannot be sent as it is, checked here or refused by the Cloud; null when none. */
  badField: CloudField | null
  keys: VaultName[]; chosen: string[]; target: string
  /** Why the Vault could not be listed; null when it was. */
  keysProblem: CRKey | null
  reload: () => void
  overlay: 'repo' | 'keys' | null; open: (o: 'repo' | 'keys' | null) => void
  repos: CloudRepo[]; reposUnavailable: boolean
  setRepo: (r: CloudRepo) => void
  toggleKey: (id: string) => void
  setTarget: (t: string) => void
  ready: boolean
  /** "1 of 2 slots free" */
  footer: string
  busy: boolean
  notice: string
  done: boolean
  /** The browser confirmation waiting for the person; '' when none. */
  confirmLink: string
  submit: () => Promise<void>
}

export function useCloudRunOn(lang: CRLang, enabled: boolean, client: CloudRunnerClient = defaultCloudClient): CloudRunOn {
  const [data, setData] = useState<CloudData | null>(null)
  const [keys, setKeys] = useState<VaultName[]>([])
  const [keysProblem, setKeysProblem] = useState<CRKey | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [repos, setRepos] = useState<CloudRepo[]>([])
  const [reposUnavailable, setReposUnavailable] = useState(false)
  const [harness, setHarness] = useState<string>('claude')
  const [repo, setRepo] = useState<CloudRepo | null>(null)
  const [picks, setChosen] = useState<string[]>([])
  const [target, setTarget] = useState('')
  const [overlay, open] = useState<'repo' | 'keys' | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [done, setDone] = useState(false)
  const [confirmLink, setConfirmLink] = useState('')
  const [refusedField, setRefusedField] = useState<CloudField | null>(null)

  useEffect(() => {
    if (!enabled) return
    let live = true
    void client.load().then(d => { if (live) setData(d) }).catch(() => {})
    void client.listKeys().then(k => {
      if (!live) return
      setKeys(k.ok ? k.value : [])
      setKeysProblem(k.ok ? null : keysProblemKey(k.error))
    }).catch(() => { if (live) setKeysProblem('keysFailed') })
    void client.listRepos().then(r => {
      if (!live) return
      if (r.ok) setRepos(r.value)
      else setReposUnavailable(true)
    }).catch(() => {})
    return () => { live = false }
  }, [enabled, client, attempt])

  const state: CloudState = data ? cloudState(data) : 'unknown'
  const nuvem = data?.nuvem ?? null
  const free = freeSlots(nuvem)
  // Only the keys of this assistant's provider are offered, and a pick made for another assistant is not sent.
  const offered = keysForHarness(keys, harness)
  const chosen = picks.filter(id => offered.some(k => k.id === id))
  const words = cleanCloudFields({ repo: repo?.fullName ?? null, branch: repo?.defaultBranch ?? null, model: null })
  const badField = words.ok ? refusedField : words.field
  const ready = !badField && state !== 'unknown' && canStart(state) && !busy && !done && !confirmLink && (chosen.length === 0 || grantProblem(offered, chosen, target) === null)
  // A confirmation is of what was on screen when it was asked for.
  useEffect(() => { setConfirmLink(''); setNotice(''); setRefusedField(null) }, [harness, repo, picks])

  async function submit() {
    if (!ready || !words.ok) return
    setBusy(true)
    setNotice('')
    const input = {
      harness, ...words.value, keyIds: chosen,
      keyTarget: offered.some(k => chosen.includes(k.id) && !isModelKey(k)) ? target.trim() : null,
    }
    // Vault keys are granted by the person in the browser ('Run on'), never by this computer's POST.
    if (chosen.length) {
      const c = await client.confirmInBrowser(input)
      setBusy(false)
      if (c.ok) { setConfirmLink(c.link); setNotice(crt('confirmInBrowser', lang)) }
      else if (c.field) setRefusedField(c.field)
      else setNotice(c.sentence ?? crt('failed', lang))
      return
    }
    const r = await client.create(input)
    setBusy(false)
    if (r.ok) { setDone(true); setNotice(crt('created', lang)); return }
    if (r.field) { setRefusedField(r.field); return }
    const key: CRKey = r.error === 'paused' ? 'pausedShort' : r.error === 'no_plan' ? 'noPlanShort'
      : r.error === 'payment_pending' ? 'noPayment' : r.error === 'stepup_required' ? 'confirmInBrowser' : r.error === 'not_available' ? 'notAvailable' : 'failed'
    setNotice(crt(key, lang))
  }

  return {
    data, state, disabled: state === 'paused' || state === 'noplan' || state === 'nopay' || state === 'error' || state === 'unknown',
    keysProblem, reload: () => setAttempt(n => n + 1),
    harness, setHarness, repo, setRepo, badField, keys: offered, chosen, target, overlay, open, repos, reposUnavailable,
    // One model key per session (the Cloud refuses a second): picking one replaces the other.
    toggleKey: id => setChosen(c => c.includes(id) ? c.filter(x => x !== id) : [...c.filter(x => !(isModelKey(keys.find(k => k.id === id)!) && keys.some(k => k.id === x && isModelKey(k)))), id]), setTarget,
    ready, footer: nuvem ? crt('slotsFree', lang, { free, total: nuvem.perPerson }) : '', busy, notice, done, confirmLink, submit,
  }
}

/** The assistant row of the Cloud: Claude and Gemini on, Codex struck through, Copilot not there at all. */
export function CloudAssistants({ lang, value, onChange }: { lang: CRLang; value: string; onChange: (h: string) => void }) {
  return (
    <Field label={crt('assistant', lang)} hint={crt('assistantHint', lang)}>
      <div role="radiogroup" aria-label={crt('assistant', lang)} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {CLOUD_HARNESSES.map(h => (
          <Button key={h} role="radio" aria-checked={value === h} data-harness={h} kind={value === h ? 'primary' : 'secondary'} onClick={() => onChange(h)}>{HARNESS_LABELS[h]}</Button>
        ))}
        {CLOUD_HARNESS_STRUCK.map(h => (
          <Button key={h} role="radio" aria-checked={false} data-harness={h} disabled style={{ textDecoration: 'line-through' }}>{HARNESS_LABELS[h]}</Button>
        ))}
      </div>
    </Field>
  )
}

const FIELD_TEXT: Record<CloudField, CRKey> = { repo: 'badRepo', branch: 'badBranch', model: 'badModel' }

export function CloudRunFields({ lang, cloud }: { lang: CRLang; cloud: CloudRunOn }) {
  const picked = cloud.keys.filter(k => cloud.chosen.includes(k.id))
  const box: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '9px 12px', borderRadius: 9, border: '1px solid var(--border)', minWidth: 0 }
  const mono: React.CSSProperties = { fontFamily: 'var(--font-mono, monospace)', fontSize: 12.5, flex: 1, minWidth: 0, overflowWrap: 'anywhere' }
  return <>
    <CloudAssistants lang={lang} value={cloud.harness} onChange={cloud.setHarness} />
    <Field label={crt('repository', lang)} hint={crt('repositoryHint', lang)}>
      <div style={box}>
        <span style={mono}>{cloud.repo ? `${cloud.repo.fullName} · ${cloud.repo.defaultBranch}` : '—'}</span>
        <Button onClick={() => cloud.open('repo')}>{crt(cloud.repo ? 'change' : 'choose', lang)}</Button>
      </div>
      {cloud.badField && <div data-cloud-field={cloud.badField}><Note icon={<AlertTriangle size={15} />} tone="bad" role="alert">{crt(FIELD_TEXT[cloud.badField], lang)}</Note></div>}
    </Field>
    <Field label={crt('keys', lang)} hint={crt('keysHint', lang)}>
      <div style={box}>
        <span style={mono}>{picked.length ? picked.map(k => k.ref.replace('vault://', '')).join(', ') : '—'}</span>
        <Button onClick={() => cloud.open('keys')}>{crt('choose', lang)}</Button>
      </div>
    </Field>
  </>
}

/** What the run answered, and the way back to the browser confirmation while one is waiting. */
export function CloudRunNotice({ lang, cloud }: { lang: CRLang; cloud: CloudRunOn }) {
  if (!cloud.notice) return null
  return <>
    <Status>{cloud.notice}</Status>
    {cloud.confirmLink && <a data-cloud-confirm href={cloud.confirmLink} target="_blank" rel="noopener noreferrer">{crt('openConfirmation', lang)}</a>}
  </>
}

/** Why the Nuvem button is greyed, said next to it. */
export function CloudBlockedNote({ lang, state, onPlans, onRetry }: { lang: CRLang; state: CloudState; onPlans?: () => void; onRetry?: () => void }) {
  if (state === 'error') return <Note icon={<AlertTriangle size={15} />} tone="bad" role="alert" actions={onRetry && <Button onClick={onRetry}>{crt('retry', lang)}</Button>}>{crt('readFailed', lang)}</Note>
  if (state === 'paused') return <Note icon={<Pause size={15} />} tone="warn">{crt('pausedShort', lang)}</Note>
  if (state === 'noplan') return <Note icon={<Info size={15} />} tone="warn" actions={onPlans && <Button kind="primary" onClick={onPlans}>{crt('seePlans', lang)}</Button>}>{crt('noPlanShort', lang)}</Note>
  if (state === 'nopay') return <Note icon={<Info size={15} />} tone="warn">{crt('noPayment', lang)}</Note>
  return null
}

export function CloudOverlay({ lang, cloud }: { lang: CRLang; cloud: CloudRunOn }) {
  if (cloud.overlay === 'repo') {
    return <RepoDialog lang={lang} repos={cloud.repos} unavailable={cloud.reposUnavailable} value={cloud.repo}
      onBack={() => cloud.open(null)} onUse={r => { cloud.setRepo(r); cloud.open(null) }} />
  }
  if (cloud.overlay === 'keys') {
    return <KeysDialog lang={lang} keys={cloud.keys} keysProblem={cloud.keysProblem} onRetry={cloud.reload} chosen={cloud.chosen} target={cloud.target} onToggle={cloud.toggleKey} onTarget={cloud.setTarget}
      confirmLabel={crt('continueInBrowser', lang)}
      onBack={() => cloud.open(null)} onConfirm={() => { cloud.open(null); void cloud.submit() }} />
  }
  return null
}
