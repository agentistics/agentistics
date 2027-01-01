/**
 * "Copy to my workspace" (RN.6c): the vault's own dialog. The disclosure is read BEFORE anything leaves; the key is
 * opened and sealed by the local server, and the person confirms in the Cloud. A copy — the secret stays here.
 */
import { useEffect, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { AgentisticsLoader } from '../AgentisticsLoader'
import { Err } from '../dialogStyles'
import { Field } from '../sessions/formBits'
import { DialogActions, Select, dialogButtonStyle } from '../../pages/settings/primitives'
import { Sheet } from '../../pages/vault/vaultUi'
import { ProviderField, openCloud } from '../../pages/vault/VaultPlaces'
import { pt_, type PKey } from '../../lib/personalText'
import { isUseOnly, type PersonalMeta } from '../../lib/vaultPersonal'
import type { ModelProvider } from '../../lib/vaultPlaces'
import { COPY_POLL_MS, copyStep, readCopy, startCopy, type CopyPhase, type CopyStarted, type CopyStep } from '../../lib/vaultCloudCopy'
import type { Reply } from '../../lib/vaultApi'
import { Note } from './VaultFlows'

const PHASE_TEXT: Record<CopyPhase, PKey> = {
  waiting_value: 'copyCloudSending', waiting_person: 'copyCloudWaiting', copied: 'copyCloudCopied',
  canceled: 'copyCloudCanceled', refused: 'copyCloudRefused', expired: 'copyCloudExpired',
}

export function CopyToCloud({ m, lang, isMobile, send, onClose, read = readCopy }: {
  m: PersonalMeta; lang: 'en' | 'pt'; isMobile: boolean
  /** The page's gated call: it raises the confirmation the reveal asks, then `startCopy`. */
  send: (run: (code?: string, token?: string) => Promise<Reply<CopyStarted>>) => Promise<Reply<CopyStarted>>
  onClose: () => void
  read?: typeof readCopy
}) {
  const t = (k: PKey, v?: Record<string, string | number>) => pt_(k, lang, v)
  const [as, setAs] = useState<'api-key' | 'model-api'>('api-key')
  const [provider, setProvider] = useState<ModelProvider | ''>('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState<CopyStarted | null>(null)
  const [step, setStep] = useState<CopyStep | null>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  useEffect(() => {
    if (!sent) return
    let timer: ReturnType<typeof setTimeout>
    let stop = false
    let last: CopyPhase = 'waiting_person'
    const ask = (delay: number) => {
      timer = setTimeout(async () => {
        const next = copyStep(await read(sent.intentId), { exp: sent.exp, now: Date.now(), delay, last })
        if (stop) return
        if (next.phase !== 'error') last = next.phase
        setStep(next)
        if (next.again !== null) ask(next.again)
      }, delay)
    }
    ask(COPY_POLL_MS)
    return () => { stop = true; clearTimeout(timer) }
  }, [sent]) // eslint-disable-line react-hooks/exhaustive-deps

  const model = m.kind === 'api-key' && as === 'model-api'
  const ready = !busy && (!model || provider !== '')
  const go = async () => {
    setBusy(true); setError(null)
    const r = await send((code, token) => startCopy(m.id, model && provider ? provider : undefined, code, token))
    if (!alive.current) return
    setBusy(false)
    if (!r.ok) { setError(r.sentence || t('network')); return }
    setSent(r)
    openCloud(r.link)
  }
  const phase: CopyPhase = step && step.phase !== 'error' ? step.phase : 'waiting_person'
  const over = step !== null && step.again === null

  return (
    <Sheet closeLabel={t('close')} isMobile={isMobile} title={`${t('copyCloud')} · ${m.name}`} onClose={onClose}
      footer={<DialogActions>
        <button type="button" onClick={onClose} style={dialogButtonStyle('secondary', isMobile)}>{sent ? t('close') : t('cancel')}</button>
        {!sent && (
          <button data-agx-write type="button" data-vault-copy-cloud-send disabled={!ready} onClick={() => { void go() }} style={dialogButtonStyle('primary', isMobile, !ready)}>
            {busy && <AgentisticsLoader size={14} />} {busy ? t('working') : t('copyCloud')}
          </button>
        )}
        {sent && !over && (
          <button type="button" data-vault-copy-cloud-open onClick={() => openCloud(sent.link)} style={dialogButtonStyle('primary', isMobile)}><ExternalLink size={14} /> {t('copyCloudConfirm')}</button>
        )}
      </DialogActions>}>
      {!sent ? (
        <div data-vault-copy-cloud="ask">
          <Note>{t('copyCloudDisclosure')}</Note>
          {isUseOnly(m) && <Note>{t('copyCloudUseOnly')}</Note>}
          {m.kind === 'login' && <Note>{t('copyCloudLogin')}</Note>}
          <Note>{t('copyCloudKeeps')}</Note>
          {m.kind === 'api-key' && (
            <div style={{ marginBottom: 14 }}>
              <Field label={t('copyCloudAs')}>
                <Select write value={as} onChange={v => setAs(v as 'api-key' | 'model-api')} options={[
                  { value: 'api-key', label: t('kind_api-key' as PKey) }, { value: 'model-api', label: t('kind_model_api') },
                ]} />
              </Field>
            </div>
          )}
          {model && <ProviderField lang={lang} value={provider} onChange={setProvider} />}
          {error && <Err text={error} />}
        </div>
      ) : (
        <div data-vault-copy-cloud={step?.phase ?? 'waiting_person'} role="status" aria-live="polite">
          {step?.phase === 'error'
            ? <Err text={step.sentence || t('network')} />
            : <Note tone={phase === 'refused' || phase === 'expired' ? 'warn' : undefined}>{t(PHASE_TEXT[phase])}</Note>}
          {step?.ref && <code style={{ fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 12, overflowWrap: 'anywhere' }}>{step.ref}</code>}
        </div>
      )}
    </Sheet>
  )
}
