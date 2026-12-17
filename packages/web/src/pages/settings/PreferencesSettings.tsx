import React, { useRef, useState, useEffect } from 'react'
import { useOutletContext } from 'react-router-dom'
import { GripVertical, RotateCcw, Save } from 'lucide-react'
import type { Lang, Theme } from '@agentistics/core'
import type { AppContext, PrefsDraft } from '../../lib/app-context'
import { SectionHeader, Divider, TabSelect, PrefRow, Toggle, Checkbox } from './primitives'
import { DEFAULT_CARD_ORDER, type CardId } from '../../lib/cardOrder'
import ProjectDisksSection from './ProjectDisksSection'
import { TelemetryPreview } from '../../components/TelemetryPreview'
import { setUsageSignal } from '../../lib/usageConsent'
import { chatActivityStore, sessionTabsStore } from '../../lib/appFlags'

/** One label per `CardId`. Typed as the Record so the build fails if a card is added and this is
 *  not — the same reason `HARNESS_CAPABILITIES` is a Record rather than a list. */
const CARD_LABELS: Record<CardId, { en: string; pt: string }> = {
  messages:         { en: 'Messages',        pt: 'Mensagens' },
  sessions:         { en: 'Sessions',        pt: 'Sessões' },
  'tool-calls':     { en: 'Tool calls',      pt: 'Tool calls' },
  tokens:           { en: 'Tokens',          pt: 'Tokens' },
  cost:             { en: 'Est. cost',       pt: 'Custo estimado' },
  streak:           { en: 'Streak',          pt: 'Sequência' },
  'longest-session':{ en: 'Longest session', pt: 'Sessão mais longa' },
  commits:          { en: 'Commits',         pt: 'Commits' },
  files:            { en: 'Files',           pt: 'Arquivos' },
}

// The order lived here as a SECOND copy and had to be edited in lockstep with App.tsx's — the
// duplication CLAUDE.md forbids for harness lists, for the same reason: an array literal with a
// member missing still compiles.
const METRIC_IDS = ['kpi.messages', 'kpi.sessions', 'kpi.tool-calls', 'kpi.tokens']

function seedDraft(ctx: AppContext): PrefsDraft {
  return {
    lang: ctx.lang,
    theme: ctx.theme,
    cursors: ctx.cursors,
    currency: ctx.currency,
    cardOrder: [...ctx.cardOrder],
    cardPrecision: { ...ctx.cardPrecision },
  }
}

export default function PreferencesSettings() {
  const ctx = useOutletContext<AppContext>()
  const [sessionTabsOn, setSessionTabsOn] = useState(() => sessionTabsStore.get())
  useEffect(() => sessionTabsStore.subscribe(() => setSessionTabsOn(sessionTabsStore.get())), [])
  const [chatActivityOn, setChatActivityOn] = useState(() => chatActivityStore.get())
  useEffect(() => chatActivityStore.subscribe(() => setChatActivityOn(chatActivityStore.get())), [])
  const [telemetryEnabled, setTelemetryEnabled] = useState(false)
  const [savingTelemetry, setSavingTelemetry] = useState(false)
  const [privacyResult, setPrivacyResult] = useState('')
  const privacyButton: React.CSSProperties = { padding: '7px 12px', borderRadius: 7, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-secondary)', font: 'inherit', fontSize: 12, cursor: savingTelemetry ? 'wait' : 'pointer' }
  async function privacyAction(action: 'rotate' | 'erase') {
    setSavingTelemetry(true)
    try {
      const r = await fetch(`/api/telemetry/${action}`, { method: action === 'erase' ? 'DELETE' : 'POST' })
      if (!r.ok) throw new Error()
      setPrivacyResult(pt ? (action === 'erase' ? 'Dados enviados apagados. Novo id gerado.' : 'Novo id anônimo gerado.') : (action === 'erase' ? 'Sent data erased. New id generated.' : 'New anonymous id generated.'))
    } catch { setPrivacyResult(pt ? 'Não foi possível concluir. Seu id foi mantido para tentar novamente.' : 'Could not complete. Your id was kept for retry.') } finally { setSavingTelemetry(false) }
  }
  // The box is the daily signal's switch; the counts on top of it need a yes, which ticking it here also is.
  const [countsApproved, setCountsApproved] = useState(true)
  useEffect(() => { void fetch('/api/preferences').then(r => r.ok ? r.json() : null).then(p => { if (p) { setTelemetryEnabled(p.telemetryEnabled !== false); setCountsApproved(!!p.usageApprovedAt) } }).catch(() => {}) }, [])
  async function toggleTelemetry(value: boolean) {
    setSavingTelemetry(true); setTelemetryEnabled(value)
    try {
      if (!await setUsageSignal(value)) setTelemetryEnabled(!value)
      else if (value) setCountsApproved(true)
    } finally { setSavingTelemetry(false) }
  }
  const [draft, setDraft] = useState<PrefsDraft>(() => seedDraft(ctx))
  const pt = draft.lang === 'pt'

  function set<K extends keyof PrefsDraft>(k: K, v: PrefsDraft[K]) {
    setDraft(d => ({ ...d, [k]: v }))
  }

  const dragRef = useRef<string | null>(null)
  const [dragOver, setDragOver] = useState<string | null>(null)

  function handleDragStart(id: string) { dragRef.current = id }
  function handleDragOver(e: React.DragEvent, id: string) {
    e.preventDefault()
    if (dragRef.current !== id) setDragOver(id)
  }
  function handleDrop(id: string) {
    const from = dragRef.current
    if (!from || from === id) { dragRef.current = null; setDragOver(null); return }
    const next = [...draft.cardOrder]
    const fi = next.indexOf(from); const ti = next.indexOf(id)
    next.splice(fi, 1); next.splice(ti, 0, from)
    set('cardOrder', next)
    dragRef.current = null; setDragOver(null)
  }
  function handleDragEnd() { dragRef.current = null; setDragOver(null) }

  const allFull = METRIC_IDS.every(id => draft.cardPrecision[id] === true)
  const numFormat = allFull ? 'full' : 'abbr'
  function setAllNumbers(full: boolean) {
    const next = { ...draft.cardPrecision }
    for (const id of METRIC_IDS) next[id] = full
    set('cardPrecision', next)
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(seedDraft(ctx))


  return (
    <>
      <SectionHeader label={pt ? 'Sessões' : 'Sessions'} />
      <PrefRow
        label={pt ? 'Abas de sessões (experimental)' : 'Session tabs (experimental)'}
        sub={pt ? 'Mostra as conversas abertas como abas no topo da conversa, com fixar e o estado de cada uma.' : 'Shows the open conversations as tabs at the top of the chat, with pinning and each one’s state.'}
      >
        <Toggle on={sessionTabsOn} onToggle={() => sessionTabsStore.set(!sessionTabsOn)} />
      </PrefRow>
      <Divider />
      <PrefRow
        label={pt ? 'Atividade resumida no chat (experimental)' : 'Summarised activity in chat (experimental)'}
        sub={pt ? 'Agrupa os passos de uma sessão numa linha recolhível, como “Criou um arquivo, atualizou 3 memórias · 1 min 20 s”.' : 'Groups a session’s steps into one collapsible line, like “Created a file, updated 3 memories · 1 min 20 s”.'}
      >
        <Toggle on={chatActivityOn} onToggle={() => chatActivityStore.set(!chatActivityOn)} />
      </PrefRow>
      <Divider />
      {/*  Display  */}
      <SectionHeader label={pt ? 'Privacidade' : 'Privacy'} />
      <PrefRow
        label={pt ? 'Enviar um sinal anônimo de uso' : 'Send an anonymous usage signal'}
        sub={telemetryEnabled && !countsApproved
          ? (pt ? 'O sinal diário anônimo está ligado. As contagens de telas, comandos, blocos de 5 minutos e assistentes estão desligadas: para ligá-las, desmarque e marque de novo. Nunca enviamos textos, prompts, arquivos, projetos ou sessões.' : 'The anonymous daily signal is on. Counts of screens, commands, 5-minute blocks and assistants are off: to turn them on, untick and tick again. We never send text, prompts, files, projects or sessions.')
          : (pt ? 'Uma vez por dia, contagens anônimas de telas e comandos, blocos de 5 minutos de uso e assistentes. Nunca enviamos textos, prompts, arquivos, projetos ou sessões. Desligar também apaga o lote local pendente.' : 'Once a day, anonymous counts of screens and commands, 5-minute activity blocks and assistants. We never send text, prompts, files, projects or sessions. Turning off also clears the pending local batch.')}
      >
        <span style={{ opacity: savingTelemetry ? 0.6 : 1 }}><Checkbox write checked={telemetryEnabled} onChange={toggleTelemetry} label={pt ? 'Enviar sinal anônimo' : 'Send anonymous signal'} disabled={savingTelemetry} /></span>
      </PrefRow>
      <TelemetryPreview pt={pt} />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, margin: '10px 0' }}>
        <button data-agx-write type="button" style={privacyButton} disabled={savingTelemetry} onClick={() => void privacyAction('rotate')}>{pt ? 'Gerar novo id anônimo' : 'Generate new anonymous id'}</button>
        <button data-agx-write type="button" style={privacyButton} disabled={savingTelemetry} onClick={() => void privacyAction('erase')}>{pt ? 'Apagar meus dados enviados' : 'Erase my sent data'}</button>
      </div>
      <p role="status" style={{ fontSize: 12 }}>{privacyResult}</p>
      <Divider />
      <SectionHeader label={pt ? 'Exibição' : 'Display'} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 16 }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', fontWeight: 600, marginBottom: 5, letterSpacing: '0.04em', textTransform: 'uppercase' }}>{pt ? 'Tema' : 'Theme'}</div>
            <TabSelect write
              options={[{ value: 'dark' as Theme, label: pt ? 'Escuro' : 'Dark' }, { value: 'light' as Theme, label: pt ? 'Claro' : 'Light' }]}
              value={draft.theme}
              onChange={v => set('theme', v)}
            />
          </div>
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', fontWeight: 600, marginBottom: 5, letterSpacing: '0.04em', textTransform: 'uppercase' }}>{pt ? 'Idioma' : 'Language'}</div>
            <TabSelect write
              options={[{ value: 'en' as Lang, label: 'English' }, { value: 'pt' as Lang, label: 'Português' }]}
              value={draft.lang}
              onChange={v => set('lang', v)}
            />
          </div>
        </div>
        <div>
          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', fontWeight: 600, marginBottom: 5, letterSpacing: '0.04em', textTransform: 'uppercase' }}>{pt ? 'Cursor do mouse' : 'Mouse cursor'}</div>
          <TabSelect
            options={[
              { value: 'on', label: 'agentistics' },
              { value: 'off', label: pt ? 'Do sistema' : 'System' },
            ]}
            value={draft.cursors ? 'on' : 'off'}
            onChange={v => set('cursors', v === 'on')}
          />
          <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginTop: 5 }}>
            {pt
              ? 'A seta e a mãozinha laranja do agentistics, ou os cursores do seu próprio sistema. Vale só neste painel; o app do terminal não tem cursor.'
              : 'The agentistics orange arrow and hand, or your own system’s cursors. This dashboard only; the terminal app has no cursor.'}
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', fontWeight: 600, marginBottom: 5, letterSpacing: '0.04em', textTransform: 'uppercase' }}>{pt ? 'Moeda' : 'Currency'}</div>
            <TabSelect write
              options={[{ value: 'USD' as 'USD'|'BRL', label: 'USD $' }, { value: 'BRL' as 'USD'|'BRL', label: 'BRL R$' }]}
              value={draft.currency}
              onChange={v => set('currency', v)}
            />
          </div>
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-tertiary)', fontWeight: 600, marginBottom: 5, letterSpacing: '0.04em', textTransform: 'uppercase' }}>{pt ? 'Números' : 'Numbers'}</div>
            <TabSelect write
              options={[{ value: 'abbr', label: '1.2M' }, { value: 'full', label: '1,234,567' }]}
              value={numFormat}
              onChange={v => setAllNumbers(v === 'full')}
            />
          </div>
        </div>
      </div>

      <Divider />

      <ProjectDisksSection pt={pt} />
      <Divider />

      {/*  Card order  */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
        <SectionHeader label={pt ? 'Ordem dos cards' : 'Card order'} />
        <button data-agx-write
          onClick={() => set('cardOrder', [...DEFAULT_CARD_ORDER])}
          style={{
            display: 'flex', alignItems: 'center', gap: 4, marginTop: -14,
            padding: '3px 8px', borderRadius: 5, fontSize: 11, fontWeight: 600,
            border: '1px solid var(--border)', background: 'transparent',
            color: 'var(--text-tertiary)', cursor: 'pointer', fontFamily: 'inherit',
          }}
        >
          <RotateCcw size={9} />{pt ? 'Resetar' : 'Reset'}
        </button>
      </div>
      {/* 2-column drag grid */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2, marginBottom: 4 }}>
        {draft.cardOrder.map(id => (
          <div key={id} draggable
            onDragStart={() => handleDragStart(id)}
            onDragOver={e => handleDragOver(e, id)}
            onDrop={() => handleDrop(id)}
            onDragEnd={handleDragEnd}
            style={{
              display: 'flex', alignItems: 'center', gap: 7, padding: '5px 8px', borderRadius: 6,
              background: dragOver === id ? 'var(--bg-elevated)' : 'transparent',
              border: dragOver === id ? '1px dashed var(--anthropic-orange)' : '1px solid transparent',
              cursor: 'grab', transition: 'background 0.1s, border-color 0.1s', userSelect: 'none',
            }}
          >
            <GripVertical size={11} style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
            <span style={{ fontSize: 12, color: 'var(--text-primary)' }}>{CARD_LABELS[id as CardId]?.[draft.lang] ?? id}</span>
          </div>
        ))}
      </div>

      {/*  Save / Reset row  */}
      <div style={{
        display: 'flex', justifyContent: 'flex-end', gap: 8,
        marginTop: 24, paddingTop: 16, borderTop: '1px solid var(--border)',
      }}>
        <button
          onClick={() => setDraft(seedDraft(ctx))}
          disabled={!dirty}
          style={{
            display: 'flex', alignItems: 'center', gap: 6,
            padding: '7px 16px', borderRadius: 7, fontSize: 13, fontWeight: 500,
            border: '1px solid var(--border)', background: 'transparent',
            color: 'var(--text-secondary)', cursor: dirty ? 'pointer' : 'default',
            fontFamily: 'inherit', transition: 'all 0.15s', opacity: dirty ? 1 : 0.5,
          }}
        >
          <RotateCcw size={13} />{pt ? 'Reverter' : 'Reset'}
        </button>
        <button data-agx-write
          onClick={() => ctx.savePreferences(draft)}
          disabled={!dirty}
          style={{
            display: 'flex', alignItems: 'center', gap: 6,
            padding: '7px 16px', borderRadius: 7, fontSize: 13, fontWeight: 600,
            border: '1px solid var(--anthropic-orange)',
            background: 'var(--anthropic-orange-dim)',
            color: 'var(--anthropic-orange)', cursor: dirty ? 'pointer' : 'default',
            fontFamily: 'inherit', transition: 'all 0.15s', opacity: dirty ? 1 : 0.5,
          }}
        >
          <Save size={13} />{pt ? 'Salvar' : 'Save'}
        </button>
      </div>
    </>
  )
}
