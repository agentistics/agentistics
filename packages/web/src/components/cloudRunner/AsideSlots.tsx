/** RN.12 · the slot bars at the foot of the aside (decision 5 of the mockup). Gated by the caller's `cloudLaunched()`. */
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { cloudState, type CloudData, type CloudRunnerClient } from '../../lib/cloudRunner'
import { crt, type CRLang } from '../../lib/cloudRunnerText'
import { defaultCloudClient } from './RunOnCloud'

export function AsideSlots({ lang, client = defaultCloudClient }: { lang: CRLang; client?: CloudRunnerClient }) {
  const [data, setData] = useState<CloudData | null>(null)
  const navigate = useNavigate()
  useEffect(() => {
    let live = true
    const read = () => { void client.load().then(d => { if (live) setData(d) }).catch(() => {}) }
    read()
    const t = setInterval(read, 30_000)
    return () => { live = false; clearInterval(t) }
  }, [client])
  if (!data) return null
  const state = cloudState(data)
  const nuvem = data.nuvem
  const warn = state !== 'ok'
  const word = state === 'paused' ? crt('asidePaused', lang) : state === 'noplan' ? crt('asideNoPlan', lang)
    : state === 'nopay' ? crt('asideNoPay', lang) : state === 'error' ? crt('asideNoRead', lang) : nuvem ? `${nuvem.mine} / ${nuvem.perPerson}` : ''
  return (
    <button type="button" data-cloud-slots={state} onClick={() => navigate('/cloud-sessions')} style={{
      display: 'block', width: '100%', textAlign: 'left', background: 'transparent', border: 'none', borderTop: '1px solid var(--border)',
      padding: '10px 6px 8px', cursor: 'pointer', fontFamily: 'inherit', minHeight: 44,
    }}>
      <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11.5, color: 'var(--text-tertiary)' }}>
        <span>{crt('asideSlots', lang)}</span><span style={{ color: warn ? '#f59e0b' : '#10b981' }}>{word}</span>
      </span>
      <span aria-hidden style={{ display: 'flex', gap: 5, marginTop: 6 }}>
        {nuvem && state !== 'noplan' && Array.from({ length: nuvem.perPerson }, (_, i) => (
          <span key={i} style={{ flex: 1, height: 5, borderRadius: 3, background: i < nuvem.mine ? 'var(--anthropic-orange)' : 'var(--bg-elevated)' }} />
        ))}
      </span>
    </button>
  )
}
