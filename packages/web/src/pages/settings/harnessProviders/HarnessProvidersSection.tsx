/**
 * HarnessProvidersSection — Usage → Accounts, "Provedores de modelo" (HARNESS.CONFIG-PELA-INTERFACE, owner's choice:
 * option C + option B's connect window). Organised by PROVIDER, not by assistant: each connection shows which
 * assistants use it (chips), the state of its last test, and opens IN ITS ROW to change the key, choose models and
 * test. "Conectar provedor" opens the 4-step window. Each assistant's default model has its own row.
 *
 * With no engine (community build, or an engine older than 1.33) the host answers `engine: false` and the previous
 * OpenCode key form (`fallback`) is drawn instead, unchanged.
 */
import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { providerConnectStore } from '../../../lib/accountSignIn'
import { ChevronDown, ChevronUp, Plus } from 'lucide-react'
import { useIsMobile } from '../../../hooks/useIsMobile'
import { HarnessMark } from '../../../components/sessions/HarnessMark'
import { MetricNote } from '../../../components/MetricNote'
import { Pill } from '../../../components/Pill'
import { ConfirmModal, Toggle, dialogButtonStyle } from '../primitives'
import ConnectProviderModal, { type ConnectStart } from './ConnectProviderModal'
import DefaultModelModal, { ModelsModal } from './DefaultModelModal'
import {
  HP_COPY, HP_HARNESSES, accessLine, ago, connectionMeta, harnessDefault, harnessName, sentenceOf, testPill,
  type HpCatalog, type HpCatalogProvider, type HpConnection, type HpHarness, type HpTestResult, type Lang,
} from './hpModel'
import { HarnessChip, ProviderLogo, hpGet, hpPost } from './hpParts'

interface Status { engine: boolean; harnesses: { harness: HpHarness; available: boolean; sentence?: { en: string; pt: string } }[] }

const logoOf = (c: HpConnection) => (c.custom ? undefined : `/api/harness-providers/logo/${encodeURIComponent(c.id)}`)

export default function HarnessProvidersSection({ lang, fallback }: { lang: Lang; fallback: React.ReactNode }) {
  const pt = lang === 'pt', t = HP_COPY(pt), mobile = useIsMobile()
  const [status, setStatus] = useState<Status | null | 'none'>(null)
  const [conns, setConns] = useState<HpConnection[]>([])
  const [counts, setCounts] = useState<Record<string, number>>({})
  /** `<harness>:<shared connection id>` for every provider each assistant's catalogue knows. */
  const [known, setKnown] = useState<ReadonlySet<string>>(new Set())
  const [adding, setAdding] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [connect, setConnect] = useState<ConnectStart | null>(null)
  const [defaultOf, setDefaultOf] = useState<HpHarness | null>(null)
  const [modelsOf, setModelsOf] = useState<{ c: HpConnection; h: HpHarness } | null>(null)
  const [removing, setRemoving] = useState<HpConnection | null>(null)
  const [testing, setTesting] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/harness-providers')
      const body = res.ok ? await res.json() as Status : null
      if (!body || !body.engine) { setStatus('none'); return }
      setStatus(body)
    } catch { setStatus('none'); return }
    const r = await hpGet<HpConnection[]>('/connections')
    if (r.ok) setConns(r.value)
    setNow(Date.now())
  }, [])
  useEffect(() => { void load() }, [load])

  // "Connect a provider" asked from elsewhere (the install dialog's last step): open the wizard here, once.
  const asked = useSyncExternalStore(providerConnectStore.subscribe, providerConnectStore.get, providerConnectStore.get)
  useEffect(() => {
    if (!asked || status === null) return
    providerConnectStore.take(asked.nonce)
    if (status === 'none') return
    setNote(null)
    setConnect({ harness: asked.harness as HpHarness, needsDefault: asked.harness === 'hermes' })
    void load() // it may have been installed a moment ago
  }, [asked, status, load])

  // Model counts for the subtitles, from the catalogue (read in the background; the list never waits for it).
  useEffect(() => {
    if (!status || status === 'none') return
    let gone = false
    for (const h of HP_HARNESSES) {
      if (!status.harnesses.find(x => x.harness === h)?.available) continue
      void hpGet<HpCatalog>(`/catalog?harness=${h}`).then(r => {
        if (gone || !r.ok) return
        setCounts(c => { const n = { ...c }; for (const p of r.value.providers) n[`${h}:${p.id}`] = p.modelCount; return n })
        setKnown(s => new Set([...s, ...r.value.providers.map(p => `${h}:${p.sharedId ?? p.id}`)]))
      })
    }
    return () => { gone = true }
  }, [status])

  if (status === null) return null
  if (status === 'none') return <>{fallback}</>
  const available = HP_HARNESSES.filter(h => status.harnesses.find(x => x.harness === h)?.available)
  const countOf = (c: HpConnection): number | null => {
    for (const h of HP_HARNESSES) { const id = c.harnessIds[h]; if (id && counts[`${h}:${id}`] != null) return counts[`${h}:${id}`]! }
    return null
  }
  const small = (k: 'primary' | 'secondary', d = false): React.CSSProperties => ({ ...dialogButtonStyle(k, mobile, d), ...(mobile ? {} : { padding: '5px 10px', fontSize: 12 }), width: 'auto' })

  const test = async (c: HpConnection) => {
    setTesting(c.id)
    const r = await hpPost<HpTestResult>('/test', { connectionId: c.id })
    setTesting(null)
    setNote(r.ok ? null : sentenceOf(r.sentence, lang, t.failed))
    await load()
  }
  const protect = async (c: HpConnection) => {
    const r = await hpPost<HpConnection>('/protect', { connectionId: c.id })
    setNote(r.ok ? null : sentenceOf(r.sentence, lang, t.failed))
    await load()
  }
  const remove = async (c: HpConnection) => {
    setRemoving(null)
    const r = await hpPost<{ removed: boolean }>('/remove', { connectionId: c.id, terminal: true })
    setNote(r.ok ? null : sentenceOf(r.sentence, lang, t.failed))
    await load()
  }
  /** D10: may `h` be given this connection's sealed key from its chip? A sentence says why not. */
  const chipOf = (c: HpConnection, h: HpHarness): { add: boolean; title?: string } => {
    if (c.useIn[h]) return { add: false }
    const name = harnessName(h)
    if (!available.includes(h)) return { add: false, title: t.notInstalled(name) }
    if (c.storage === 'oauth') return { add: false, title: t.oauthOnly(name) }
    if (c.storage !== 'sealed') return { add: false, title: t.protectFirst(name) }
    const singleKey = h !== 'hermes' || c.fields.some(f => f.key === 'key' && f.set)
    if (!c.custom && !(singleKey && (c.harnessIds[h] || known.has(`${h}:${c.id}`)))) return { add: false, title: t.notKnown(name) }
    return { add: true, title: t.addTo(name, c.name) }
  }
  const addTo = async (c: HpConnection, h: HpHarness) => {
    setAdding(`${c.id}:${h}`)
    const r = await hpPost<HpConnection>('/extend', { connectionId: c.id, harness: h })
    setAdding(null)
    setNote(r.ok ? t.added(harnessName(h), c.name) : sentenceOf(r.sentence, lang, t.failed))
    await load()
    if (!r.ok) return
    setOpen(c.id)
    // Hermes with no default model anywhere reads as "not connected to any provider": ask for one now.
    if (h === 'hermes' && !harnessDefault(conns, 'hermes')) setModelsOf({ c: r.value, h })
  }
  const providerOf = (c: HpConnection): HpCatalogProvider | undefined => {
    const h = HP_HARNESSES.find(x => c.harnessIds[x])
    if (!h) return undefined
    return { id: c.harnessIds[h]!, name: c.name, harness: h, sharedId: c.id, env: [], family: 'other', methods: [], modelCount: countOf(c) ?? 0, models: [], popular: null, connected: true, logo: logoOf(c) }
  }
  /** "Trocar chave": the connect window on this provider's Access step (the catalogue row is re-read there). */
  const changeKey = async (c: HpConnection, terminal?: boolean) => {
    if (c.custom) { setConnect({ customOf: c, ...(terminal !== undefined ? { terminal } : {}) }); return }
    const h = HP_HARNESSES.find(x => c.harnessIds[x]) ?? 'opencode'
    const r = await hpGet<HpCatalog>(`/catalog?harness=${h}`)
    const p = r.ok ? r.value.providers.find(x => x.id === c.harnessIds[h]) : undefined
    setConnect({ harness: h, provider: p ?? providerOf(c), ...(terminal !== undefined ? { terminal } : {}) })
  }

  const kv = (label: string, body: React.ReactNode) => <div style={{ fontSize: 12, color: 'var(--text-tertiary)', minWidth: 0 }}>{label}<div style={{ color: 'var(--text-primary)', fontSize: 13, marginTop: 2 }}>{body}</div></div>

  const row = (c: HpConnection) => {
    const isOpen = open === c.id
    const pill = testPill(c.lastTest, c.storage, pt)
    const knownIn = HP_HARNESSES.filter(h => c.harnessIds[h])
    const enabledCount = (h: HpHarness) => c.models[h]?.enabled?.length ?? null
    const total = countOf(c)
    const primaryH = knownIn.find(h => c.useIn[h]) ?? knownIn[0] ?? 'opencode'
    return <div key={c.id} data-hp-connection={c.id} style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', background: 'var(--bg-card)', marginBottom: 8, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', minWidth: 0, flexWrap: 'wrap' }}>
        <ProviderLogo id={c.id} name={c.name} logo={logoOf(c)} />
        <div style={{ flex: mobile ? '1 1 60%' : 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: mobile ? 'normal' : 'nowrap' }}>{connectionMeta(c, total, pt)}</div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', ...(mobile ? { width: '100%', paddingLeft: 38 } : {}) }}>
          {HP_HARNESSES.map(h => { const chip = chipOf(c, h); return <HarnessChip key={h} harness={h} on={Boolean(c.useIn[h])} mobile={mobile} title={chip.title} busy={adding === `${c.id}:${h}`} {...(chip.add ? { onAdd: () => { void addTo(c, h) } } : {})} /> })}
          <span data-hp-state={c.lastTest?.state ?? 'none'}><Pill tone={pill.tone} nowrap>{pill.text}</Pill></span>
          <button type="button" aria-expanded={isOpen} aria-label={isOpen ? t.collapse(c.name) : t.expand(c.name)} onClick={() => setOpen(isOpen ? null : c.id)}
            style={{ ...small('secondary'), width: mobile ? 44 : 32, height: mobile ? 44 : 32, padding: 0, marginLeft: mobile ? 'auto' : 0 }}>{isOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</button>
        </div>
      </div>
      {isOpen && <div data-hp-detail style={{ borderTop: '1px solid var(--border-subtle)', padding: '12px 14px', display: 'grid', gridTemplateColumns: mobile ? 'minmax(0,1fr)' : 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
        {kv(t.access, <>{accessLine(c, pt)}<div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
          {c.protectable
            ? <button data-agx-write type="button" data-hp-protect style={small('primary')} title={t.protectNote} onClick={() => { void protect(c) }}>{t.protect}</button>
            : c.storage !== 'oauth' && <button data-agx-write type="button" data-hp-change-key style={small('secondary')} onClick={() => { void changeKey(c) }}>{t.changeKey}</button>}
        </div></>)}
        {kv(t.defaultModel, <>{knownIn.filter(h => c.useIn[h]).map(h => <div key={h}>{harnessName(h)}: {c.models[h]?.default ?? '—'}</div>)}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
            <button data-agx-write type="button" data-hp-choose-models style={small('secondary')} onClick={() => setModelsOf({ c, h: primaryH })}>{t.chooseModels(enabledCount(primaryH), total)}</button>
          </div></>)}
        {kv(t.lastTest, <><span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}><Pill tone={pill.tone}>{pill.tone === 'ok' ? `✓ ${pill.text}` : pill.text}</Pill>
          {c.lastTest && <span>{ago(c.lastTest.at, now, pt)}{c.lastTest.latencyMs != null ? ` · ${c.lastTest.latencyMs} ms` : ''}</span>}</span>
          {c.lastTest?.state === 'refused' && <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 4 }}>{t.badNote}</div>}
          {c.lastTest?.state === 'unknown' && <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginTop: 4 }}>{t.netNote}</div>}
          <div style={{ marginTop: 6 }}><button data-agx-write type="button" data-hp-test-now style={small('secondary', testing === c.id)} disabled={testing === c.id} onClick={() => { void test(c) }}>{testing === c.id ? t.testing : t.testNow}</button></div></>)}
        {kv(t.terminal, <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <Toggle on={HP_HARNESSES.some(h => c.terminal[h])} label={`${t.useOutside}. ${t.terminalWarn}`} targetSize={mobile ? 44 : undefined} disabled={c.storage === 'oauth'} onToggle={() => { void changeKey(c, !HP_HARNESSES.some(h => c.terminal[h])) }} />
          <span data-hp-outside>{t.useOutside}<br /><span style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>{t.terminalWarn}</span></span></div>)}
        <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-end' }}>
          <button data-agx-write type="button" data-hp-remove style={{ ...small('secondary'), color: 'var(--accent-red)' }} onClick={() => setRemoving(c)}>{t.remove}</button>
        </div>
      </div>}
    </div>
  }

  return <div data-harness-providers style={{ marginTop: 14 }}>
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', margin: '14px 0 6px' }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>{t.section}</span>
      <button data-agx-write type="button" data-hp-connect-open style={small('primary')} onClick={() => { setNote(null); setConnect({ harness: available[0] ?? 'opencode' }) }}><Plus size={14} aria-hidden />{t.connect}</button>
    </div>
    {status.harnesses.filter(h => !h.available && h.sentence).map(h => <MetricNote key={h.harness}>{harnessName(h.harness)}: {sentenceOf(h.sentence, lang, '')}</MetricNote>)}
    {conns.length === 0 && <MetricNote>{t.none}</MetricNote>}
    {conns.map(row)}
    {note && <div role="status" style={{ fontSize: 13, color: 'var(--text-secondary)', margin: '0 0 8px' }}>{note}</div>}
    {available.length > 0 && <>
      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', margin: '14px 0 6px' }}>{t.defaults}</div>
      {available.map(h => {
        const d = harnessDefault(conns, h)
        return <div key={h} data-hp-default-row={h} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', marginBottom: 8, border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', background: 'var(--bg-card)', minWidth: 0 }}>
          <HarnessMark harness={h} size={18} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 14, fontWeight: 600 }}>{harnessName(h)}</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d ? `${d.conn.name} · ${d.model}` : t.noDefault}</div>
          </div>
          <button data-agx-write type="button" data-hp-default-open={h} style={small('secondary')} onClick={() => setDefaultOf(h)}>{t.change}</button>
        </div>
      })}
    </>}

    {connect && <ConnectProviderModal lang={lang} start={connect} available={available} onClose={() => setConnect(null)} onSaved={c => { setNote(null); setOpen(c.id); void load() }} />}
    {defaultOf && <DefaultModelModal lang={lang} harness={defaultOf} connections={conns} onClose={() => setDefaultOf(null)} onSaved={() => { setNote(null); void load() }}
      onConnect={p => { setDefaultOf(null); setConnect({ harness: p.harness, provider: p }) }} />}
    {modelsOf && <ModelsModal lang={lang} harness={modelsOf.h} connection={modelsOf.c} onClose={() => setModelsOf(null)} onSaved={() => { setNote(null); void load() }} />}
    {removing && <ConfirmModal open title={t.removeTitle(removing.name)} message={t.removeNote} confirmLabel={t.removeConfirm} cancelLabel={t.cancel}
      onConfirm={() => { void remove(removing) }} onCancel={() => setRemoving(null)} />}
  </div>
}
