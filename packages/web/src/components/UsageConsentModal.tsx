import React, { useEffect, useState } from 'react'
import { BarChart3, X } from 'lucide-react'
import { ConsentShell } from './ConsentShell'
import { TelemetryPreview } from './TelemetryPreview'
import { useEscapeOwner } from '../lib/overlayStack'
import { answerUsageConsent, shouldAskUsageConsent, type UsageConsentPrefs } from '../lib/usageConsent'

const T = {
  badge: { en: 'Your choice', pt: 'Você decide' },
  title: { en: 'Help improve Agentistics', pt: 'Ajude a melhorar o Agentistics' },
  sent: {
    en: 'If you say yes, alongside the daily signal we send anonymous daily counts of screens and commands, 5-minute activity blocks and the assistants you use.',
    pt: 'Se você disser sim, além do sinal diário enviamos contagens anônimas por dia de telas e comandos, blocos de 5 minutos de uso e os assistentes que você usa.',
  },
  never: {
    en: 'We never send text, prompts, file names, projects or sessions. Nothing of this is sent until you say yes.',
    pt: 'Nunca enviamos textos, prompts, nomes de arquivos, projetos ou sessões. Nada disso é enviado até você dizer sim.',
  },
  change: { en: 'You can change this later in Settings → Preferences.', pt: 'Você pode mudar isso depois em Configurações → Preferências.' },
  yes: { en: 'Yes', pt: 'Sim' },
  no: { en: 'Not now', pt: 'Agora não' },
  close: { en: 'Close', pt: 'Fechar' },
}

const OTHER_DIALOG = '[aria-modal="true"]:not([data-testid="usage-consent"])'
const POLL_MS = 500

interface Props {
  lang: 'pt' | 'en'
  /** The app knows of another modal (or is still loading): wait. */
  blocked: boolean
  onLangChange?: (lang: 'pt' | 'en') => void
  /** How long the screen must be free before asking, so a startup dialog gets there first. */
  delayMs?: number
}

/** Asks ONCE about the usage counts, and only when no other dialog holds the screen. */
export function UsageConsent({ lang, blocked, onLangChange, delayMs = 800 }: Props) {
  const [ask, setAsk] = useState(false)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let stopped = false
    void fetch('/api/preferences').then(r => r.ok ? r.json() as Promise<UsageConsentPrefs> : null)
      .then(p => { if (!stopped && p) setAsk(shouldAskUsageConsent(p)) }).catch(() => {})
    return () => { stopped = true }
  }, [])

  useEffect(() => {
    if (!ask || blocked) { setOpen(false); return }
    // A dialog the app does not track (it opens from deep inside a page) is read off the document.
    const look = () => { if (!document.querySelector(OTHER_DIALOG)) setOpen(true) }
    if (open) return
    let poll: ReturnType<typeof setInterval> | undefined
    const first = setTimeout(() => { look(); poll = setInterval(look, POLL_MS) }, delayMs)
    return () => { clearTimeout(first); clearInterval(poll) }
  }, [ask, blocked, open, delayMs])

  const answer = (yes: boolean) => {
    setAsk(false); setOpen(false)
    // A write that fails leaves the question unanswered, so the next load asks again.
    void answerUsageConsent(yes)
  }
  const visible = ask && open && !blocked
  useEscapeOwner(visible, () => answer(false))
  if (!visible) return null

  const paragraph: React.CSSProperties = { fontSize: 14, color: 'var(--text-secondary)', lineHeight: 1.6, margin: '0 0 12px' }
  const button: React.CSSProperties = { flex: '1 1 160px', minHeight: 44, padding: '10px 14px', borderRadius: 'var(--radius-md)', fontSize: 14, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }
  return (
    <ConsentShell
      lang={lang}
      onLangChange={onLangChange}
      testId="usage-consent"
      badge={<><BarChart3 size={13} />{T.badge[lang]}</>}
      title={T.title[lang]}
      corner={
        <button data-agx-write type="button" onClick={() => answer(false)} aria-label={T.close[lang]} className="ag-tap-icon"
          style={{ background: 'none', border: 'none', color: 'var(--text-tertiary)', cursor: 'pointer', padding: 6, lineHeight: 0 }}>
          <X size={16} />
        </button>
      }
    >
      <p style={paragraph}>{T.sent[lang]}</p>
      <p style={paragraph}>{T.never[lang]}</p>
      <div style={{ fontSize: 13, marginBottom: 12 }}><TelemetryPreview pt={lang === 'pt'} /></div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <button data-agx-write type="button" onClick={() => answer(true)} style={{ ...button, border: 'none', background: 'var(--anthropic-orange)', color: '#fff' }}>{T.yes[lang]}</button>
        <button data-agx-write type="button" onClick={() => answer(false)} style={{ ...button, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-secondary)' }}>{T.no[lang]}</button>
      </div>
      <p style={{ fontSize: 12, color: 'var(--text-tertiary)', textAlign: 'center', margin: '18px 0 0' }}>{T.change[lang]}</p>
    </ConsentShell>
  )
}
