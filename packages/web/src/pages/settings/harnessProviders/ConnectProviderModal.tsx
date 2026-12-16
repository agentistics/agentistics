/**
 * ConnectProviderModal — "Conectar provedor": the approved 4-step window (option B's window, used by option C):
 * Provider (every provider the harness knows, searchable) → Access (key, account sign-in or the extra fields the
 * harness states — the form is DRAWN from the catalogue, no per-provider code) → Models → Test + "use in".
 * A custom provider keeps its address visible beside the models in step 2, as in prototype C.
 *
 * Built on the house dialog (`ConfirmModal` + `DialogActions` + `dialogButtonStyle`, a bottom sheet on a phone) and
 * the house fields (`FieldInput masked mono`, `Select`, `Toggle`, `CheckboxBox`, `SearchField`).
 * The key typed here lives only in this component's state, goes to the host once (sealed by the engine) and is
 * dropped when the window closes.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { useIsMobile } from '../../../hooks/useIsMobile'
import { HarnessMark } from '../../../components/sessions/HarnessMark'
import { Pill } from '../../../components/Pill'
import { SearchField } from '../../../components/tasks/SearchField'
import { CheckboxBox, ConfirmModal, DialogActions, FieldInput, Select, Toggle, dialogButtonStyle } from '../primitives'
import {
  HP_COPY, HP_HARNESSES, KEY_PAGES, filterCatalog, fieldVisible, harnessName, isOauth, kindOf, missingFields, modelMeta, modelsLabel, orderCatalog, sentenceOf,
  type HpCatalog, type HpCatalogProvider, type HpConnection, type HpHarness, type HpMethod, type HpModelSummary, type HpOauthFlow, type HpTestResult, type Lang, type PickerChip,
} from './hpModel'
import { FilterChip, ListBox, ListGroup, ListRow, ProviderLogo, ProviderSteps, SecureNote, TestResultBlock, hint12, hpGet, hpPost, label12, stepTitle } from './hpParts'
import { ModelPicker, type PickModel } from './ModelPicker'

export interface ConnectStart {
  harness?: HpHarness
  /** Open straight on the Access step for this provider (a "Trocar chave" or a Hermes "Outros" row). */
  provider?: HpCatalogProvider
  custom?: boolean
  /** Edit an existing custom connection. */
  customOf?: HpConnection
  terminal?: boolean
  /**
   * The assistant has nothing to answer with yet (Hermes right after installing, or a refused start): the first
   * model is pre-marked as default, in view and changeable — a Hermes connection with no default model is a Hermes
   * still "not connected to any AI provider".
   */
  needsDefault?: boolean
}

type Flow = 'provider' | 'custom'

export default function ConnectProviderModal({ lang, start, onClose, onSaved, available = HP_HARNESSES }: {
  lang: Lang
  start: ConnectStart
  available?: readonly HpHarness[]
  onClose: () => void
  onSaved: (c: HpConnection) => void
}) {
  const pt = lang === 'pt', t = HP_COPY(pt), mobile = useIsMobile()
  const harness: HpHarness = start.harness ?? 'opencode'
  const [flow, setFlow] = useState<Flow>(start.custom || start.customOf ? 'custom' : 'provider')
  const [step, setStep] = useState(start.provider ? 2 : 1)
  const [catalog, setCatalog] = useState<HpCatalog | null>(null)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [query, setQuery] = useState(''), [chip, setChip] = useState<PickerChip>('all')
  const [chosen, setChosen] = useState<HpCatalogProvider | null>(start.provider ?? null)
  const [methodId, setMethodId] = useState<string>(''), [values, setValues] = useState<Record<string, string>>({})
  const [terminal, setTerminal] = useState(Boolean(start.terminal))
  const [models, setModels] = useState<HpModelSummary[] | null>(null)
  const [enabled, setEnabled] = useState<Set<string>>(new Set()), [defaultModel, setDefaultModel] = useState<string | null>(null)
  const [useIn, setUseIn] = useState<Record<HpHarness, boolean>>({ opencode: true, hermes: true })
  const [conn, setConn] = useState<HpConnection | null>(null), [connUseIn, setConnUseIn] = useState<string>('')
  const [testing, setTesting] = useState(false), [result, setResult] = useState<HpTestResult | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const [oauth, setOauth] = useState<HpOauthFlow | null>(null), [oauthCode, setOauthCode] = useState('')
  // custom
  const [cName, setCName] = useState(start.customOf?.name ?? ''), [cUrl, setCUrl] = useState(start.customOf?.custom?.baseUrl ?? ''), [cKey, setCKey] = useState('')
  const [found, setFound] = useState<string[] | null>(null), [typed, setTyped] = useState(''), [extra, setExtra] = useState<string[]>([])
  const [addingModel, setAddingModel] = useState(false)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  /** The default this window marked by itself (`needsDefault`): applied to THIS assistant only. */
  const autoDefault = useRef<string | null>(null)
  const firstModel = flow === 'custom' ? found?.[0] ?? extra[0] : models?.[0]?.id
  useEffect(() => {
    if (!start.needsDefault || defaultModel || !firstModel) return
    autoDefault.current = firstModel
    setDefaultModel(firstModel)
  }, [start.needsDefault, defaultModel, firstModel])

  // The whole catalogue, once (the engine caches it; the first read may start the harness's own server).
  useEffect(() => {
    if (flow !== 'provider' || catalog) return
    let gone = false
    void hpGet<HpCatalog>(`/catalog?harness=${harness}`).then(r => {
      if (gone) return
      if (r.ok) setCatalog(r.value); else setCatalogError(sentenceOf(r.sentence, lang, t.catalogFailed))
    })
    return () => { gone = true }
  }, [flow, catalog, harness, lang, t.catalogFailed])

  const method: HpMethod | undefined = useMemo(() => {
    const usable = chosen?.methods ?? []
    return usable.find(m => m.id === methodId) ?? usable.find(m => !m.unsupported) ?? usable[0]
  }, [chosen, methodId])
  const knownIn = (h: HpHarness) => available.includes(h) && (h === harness || Boolean(chosen?.sharedId) || flow === 'custom')
  const chosenUseIn = HP_HARNESSES.filter(h => useIn[h] && knownIn(h))

  const button = (k: 'primary' | 'secondary', disabled = false) => dialogButtonStyle(k, mobile, disabled)
  const close = () => { setValues({}); setCKey(''); setOauthCode(''); onClose() }
  const providerName = flow === 'custom' ? (cName || t.custom) : chosen?.name ?? ''

  // ── actions ────────────────────────────────────────────────────────────────────────────────────
  const loadModels = async (p: HpCatalogProvider) => {
    setModels(null)
    const r = await hpGet<HpModelSummary[]>(`/models?harness=${harness}&provider=${encodeURIComponent(p.id)}`)
    if (!alive.current) return
    const list = r.ok ? r.value : p.models
    setModels(list)
    setEnabled(new Set())
    setDefaultModel(null)
  }

  const fieldsPayload = () => {
    const out: Record<string, string | { value: string }> = {}
    for (const f of method?.fields ?? []) {
      if (!fieldVisible(f, values)) continue
      const v = (values[f.key] ?? '').trim()
      if (!v) continue
      out[f.key] = f.secret ? { value: v } : v
    }
    return out
  }

  /** A write the assistant refused is SAID (`failed`), never swallowed under a "working" result. */
  const applyModels = async (c: HpConnection): Promise<{ conn: HpConnection; failed: string | null }> => {
    let last = c, failed: string | null = null
    if (enabled.size === 0 && !defaultModel) return { conn: last, failed }
    for (const h of HP_HARNESSES) {
      if (!c.useIn[h] || h !== harness && flow !== 'custom') continue
      const def = h !== harness && defaultModel === autoDefault.current ? c.models[h]?.default ?? null : defaultModel
      const r = await hpPost<HpConnection>('/set-models', { connectionId: c.id, harness: h, enabled: enabled.size ? [...enabled] : null, default: def })
      if (r.ok) last = r.value
      else failed = sentenceOf(r.sentence, lang, t.failed)
    }
    return { conn: last, failed }
  }

  /** Step 4: save with a test. A refused key is not saved; "cannot tell" is saved and said so. */
  const connectAndTest = async (opts: { test?: boolean } = {}) => {
    if (!chosen || !method) return
    setTesting(true); setError(null); setResult(null)
    const r = await hpPost<HpConnection>('/connect', { providerId: chosen.id, harness, methodId: method.id, fields: fieldsPayload(), useIn: chosenUseIn, terminal, test: opts.test ?? true })
    if (!alive.current) return
    setTesting(false)
    if (!r.ok) {
      if (r.code === 'test-refused') { setResult({ state: 'refused', at: new Date().toISOString(), sentence: r.sentence ?? { en: '', pt: '' } }); setValues(v => Object.fromEntries(Object.entries(v).filter(([k]) => !(method.fields.find(f => f.key === k)?.secret)))) }
      else setError(sentenceOf(r.sentence, lang, t.failed))
      return
    }
    const { conn: c, failed } = await applyModels(r.value)
    setConn(c); setConnUseIn(chosenUseIn.join(',')); setResult(failed ? null : c.lastTest); setError(failed)
  }

  const testExisting = async (allowMessage = false) => {
    if (!conn) return
    setTesting(true); setError(null)
    const r = await hpPost<HpTestResult>('/test', { connectionId: conn.id, harness, ...(allowMessage ? { allowMessage: true } : {}) })
    if (!alive.current) return
    setTesting(false)
    if (r.ok) setResult(r.value); else setError(sentenceOf(r.sentence, lang, t.failed))
  }

  const startOauth = async () => {
    if (!chosen || !method) return
    setBusy(true); setError(null)
    const inputs: Record<string, string> = {}
    for (const f of method.fields) if (!f.secret && fieldVisible(f, values) && values[f.key]) inputs[f.key] = values[f.key]!
    const r = await hpPost<HpOauthFlow>('/oauth/start', { providerId: chosen.id, methodId: method.id, inputs })
    if (!alive.current) return
    setBusy(false)
    if (!r.ok) { setError(sentenceOf(r.sentence, lang, t.failed)); return }
    // The sign-in page opens from a LINK the person clicks (below), never a script popup: a popup after an await is
    // what browsers block, and the guard (doors.lint) pins script-opened windows.
    setOauth(r.value)
  }

  const finishOauth = async () => {
    if (!oauth) return
    setBusy(true); setError(null)
    const r = await hpPost<HpConnection>('/oauth/finish', { flowId: oauth.flowId, ...(oauthCode.trim() ? { code: oauthCode.trim() } : {}) })
    if (!alive.current) return
    setBusy(false)
    if (!r.ok) { setError(sentenceOf(r.sentence, lang, t.oauthWaiting)); return }
    setConn(r.value); setResult(r.value.lastTest)
    if (chosen) void loadModels(chosen)
    setStep(3)
  }

  const discover = async (): Promise<boolean> => {
    if (!/^https?:\/\//i.test(cUrl.trim())) { setError(t.badUrl); return false }
    setBusy(true); setError(null)
    const r = await hpPost<{ models: string[]; test: HpTestResult }>('/discover', { baseUrl: cUrl.trim(), ...(cKey.trim() ? { key: { value: cKey.trim() } } : {}) })
    if (!alive.current) return false
    setBusy(false)
    if (!r.ok) { setError(sentenceOf(r.sentence, lang, t.failed)); return false }
    setFound(r.value.models); setResult(r.value.test)
    if (r.value.test.state === 'refused') { setError(t.badNote); return false }
    return true
  }

  const saveCustom = async () => {
    setTesting(true); setError(null)
    const r = await hpPost<HpConnection>('/custom', {
      name: cName.trim(), baseUrl: cUrl.trim(), ...(start.customOf ? { id: start.customOf.id } : {}),
      ...(cKey.trim() ? { key: { value: cKey.trim() } } : {}), models: extra, useIn: chosenUseIn, terminal,
    })
    if (!alive.current) return
    // Nothing was handed over: the "working" the discovery found must not stay on screen beside the refusal.
    if (!r.ok) { setTesting(false); setResult(null); setError(sentenceOf(r.sentence, lang, t.failed)); return }
    const { conn: c, failed } = await applyModels(r.value)
    setTesting(false)
    setConn(c); setConnUseIn(chosenUseIn.join(','))
    if (failed) { setResult(null); setError(failed); return }
    if (c.lastTest) setResult(c.lastTest)
    else { const tr = await hpPost<HpTestResult>('/test', { connectionId: c.id }); if (tr.ok) setResult(tr.value) }
  }

  const finish = async () => {
    if (!conn) return
    // "Use in" changed after the save: say it again, without a second test.
    if (chosenUseIn.join(',') !== connUseIn && flow === 'custom') {
      const r = await hpPost<HpConnection>('/custom', {
        name: cName.trim(), baseUrl: cUrl.trim(), id: conn.id, ...(cKey.trim() ? { key: { value: cKey.trim() } } : {}), models: extra, useIn: chosenUseIn, terminal,
      })
      if (r.ok) { onSaved(r.value); close(); return }
    } else if (chosenUseIn.join(',') !== connUseIn && flow === 'provider' && method?.type !== 'oauth') {
      const r = await hpPost<HpConnection>('/connect', { providerId: chosen!.id, harness, methodId: method!.id, fields: fieldsPayload(), useIn: chosenUseIn, terminal, test: false })
      if (r.ok) { onSaved(r.value); close(); return }
    }
    onSaved(conn); close()
  }

  // Entering the test step runs the test.
  const lastStep = flow === 'custom' ? 3 : 4
  useEffect(() => {
    if (step !== lastStep || conn || testing || result) return
    if (flow === 'custom') void saveCustom()
    else if (method?.type !== 'oauth') void connectAndTest()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step])

  // ── step bodies ────────────────────────────────────────────────────────────────────────────────
  const providerRow = (p: HpCatalogProvider, sub: string, trail?: React.ReactNode) => <div data-hp-chosen style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', margin: '0 0 12px', border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', background: 'var(--bg-card)', minWidth: 0 }}>
    <ProviderLogo id={p.id} name={p.name} logo={p.logo} />
    <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontSize: 14, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</div><div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{sub}</div></div>
    {trail}
  </div>

  const pickerBody = () => {
    if (!catalog) return <div role="status" style={hint12}>{catalogError ?? t.loadingCatalog}</div>
    const total = catalog.providers.length
    const hits = filterCatalog(catalog.providers, query, chip)
    const { popular, rest } = orderCatalog(hits)
    const row = (p: HpCatalogProvider) => <ListRow key={p.id} testId={p.id} mobile={mobile} selected={chosen?.id === p.id}
      lead={<ProviderLogo id={p.id} name={p.name} logo={p.logo} size={22} />} title={p.name} sub={`${modelsLabel(p.modelCount, pt)} · ${kindOf(p, pt)}`}
      onClick={() => { setChosen(p); setMethodId(''); setValues({}) }} />
    const q = query.trim()
    return <>
      {catalog.sentence && <div role="note" style={{ ...hint12, marginBottom: 8 }}>{sentenceOf(catalog.sentence, lang, t.degraded)}</div>}
      <SearchField value={query} onChange={setQuery} placeholder={t.search(total)} mobile={mobile} />
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '10px 0' }}>
        <FilterChip testId="all" on={chip === 'all'} onClick={() => setChip('all')}>{t.all} {total}</FilterChip>
        <FilterChip testId="oauth" on={chip === 'oauth'} onClick={() => setChip('oauth')}>{t.oauthChip} {catalog.providers.filter(isOauth).length}</FilterChip>
        <FilterChip testId="custom" on={false} onClick={() => { setFlow('custom'); setStep(1); setError(null) }}>{t.customChip}</FilterChip>
      </div>
      <ListBox label={t.search(total)} maxHeight={mobile ? 420 : 380}>
        {q
          ? <><ListGroup>{t.results(hits.length, q)}</ListGroup>{[...popular, ...rest].map(row)}</>
          : <>{popular.length > 0 && <><ListGroup>{t.popular}</ListGroup>{popular.map(row)}</>}<ListGroup>{t.az}</ListGroup>{rest.map(row)}</>}
        <ListRow testId="custom" mobile={mobile} lead={<ProviderLogo id="custom:new" name="+" size={22} />} title={t.custom} sub={t.customNote} onClick={() => { setFlow('custom'); setStep(1); setError(null) }} />
      </ListBox>
    </>
  }

  const fieldInput = (f: HpMethod['fields'][number], label: string, invalid: boolean) => f.kind === 'select'
    ? <label key={f.key} style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 12 }}><span style={label12}>{label}</span>
      <Select write value={values[f.key] ?? ''} onChange={v => setValues(s => ({ ...s, [f.key]: v }))} placeholder={f.placeholder ?? label} options={(f.options ?? []).map(o => ({ value: o.value, label: o.label, ...(o.hint ? { hint: o.hint } : {}) }))} /></label>
    : <FieldInput key={f.key} label={label} value={values[f.key] ?? ''} onChange={v => setValues(s => ({ ...s, [f.key]: v }))} masked={f.secret} mono={f.secret}
      placeholder={f.secret ? t.keyPlaceholder : f.placeholder} invalid={invalid} isMobile={mobile} minHeight={mobile ? 44 : 36} autoComplete="off" spellCheck={false} maxLength={4096} />

  const accessBody = () => {
    if (!chosen) return null
    const usable = chosen.methods
    const missing = new Set(error === t.missing && method ? missingFields(method.fields, values) : [])
    const site = KEY_PAGES[chosen.sharedId ?? chosen.id] ?? KEY_PAGES[chosen.id]
    return <>
      {providerRow(chosen, modelsLabel(chosen.modelCount, pt), !start.provider ? <button type="button" data-hp-swap style={{ ...button('secondary'), width: 'auto', flex: '0 0 auto', padding: '5px 10px', fontSize: 12, minHeight: mobile ? 44 : undefined }} onClick={() => { setStep(1); setError(null) }}>{t.swap}</button> : undefined)}
      {usable.length > 1 && <>
        <div style={{ ...label12, marginBottom: 6 }}>{t.methodPick}</div>
        <ListBox label={t.methodPick}>
          {usable.map(m => <ListRow key={m.id} testId={`method-${m.id}`} mobile={mobile} selected={method?.id === m.id} onClick={() => { setMethodId(m.id); setOauth(null) }}
            lead={<span aria-hidden style={{ width: 16, height: 16, borderRadius: '50%', border: `1.5px solid ${method?.id === m.id ? 'var(--anthropic-orange)' : 'var(--text-tertiary)'}`, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{method?.id === m.id && <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--anthropic-orange)' }} />}</span>}
            title={m.label} sub={m.unsupported ? sentenceOf(m.unsupported, lang, t.unsupported) : undefined} trail={<span />} />)}
        </ListBox>
        <div style={{ height: 12 }} />
      </>}
      {method?.unsupported && <div role="note" style={{ ...hint12, marginBottom: 12 }}>{sentenceOf(method.unsupported, lang, t.unsupported)}</div>}
      {method && !method.unsupported && method.type === 'oauth' && <>
        {method.fields.filter(f => fieldVisible(f, values)).map(f => fieldInput(f, f.label, missing.has(f.key)))}
        <div style={stepTitle}>1. {t.oauthStep1}</div>
        <div style={{ ...hint12, margin: '2px 0 8px' }}>{t.oauthStep1Note}</div>
        {!oauth && <button data-agx-write type="button" data-hp-oauth-start style={{ ...button('primary', busy), marginBottom: 14 }} disabled={busy} onClick={() => { void startOauth() }}><ExternalLink size={14} aria-hidden />{t.oauthOpen(chosen.name === 'OpenAI' ? 'ChatGPT' : chosen.name)}</button>}
        {oauth && /^https?:\/\//i.test(oauth.url) && <a data-hp-oauth-link href={oauth.url} target="_blank" rel="noopener noreferrer" style={{ ...button('primary'), textDecoration: 'none', marginBottom: 14 }}><ExternalLink size={14} aria-hidden />{t.oauthGo(chosen.name === 'OpenAI' ? 'ChatGPT' : chosen.name)}</a>}
        {oauth && <>
          {oauth.instructions && <div style={{ ...hint12, marginBottom: 8 }}>{oauth.instructions}</div>}
          <FieldInput label={`2. ${t.oauthCode}`} sub={t.oauthWaiting} value={oauthCode} onChange={setOauthCode} mono isMobile={mobile} minHeight={mobile ? 44 : 36} autoComplete="off" spellCheck={false} maxLength={4096} placeholder="ac_…" />
        </>}
        <div style={hint12}>{t.oauthNote}</div>
      </>}
      {method && !method.unsupported && method.type !== 'oauth' && <>
        {method.type === 'api' && <>
          <div style={stepTitle}>1. {t.keyStep1}</div>
          <div style={{ ...hint12, margin: '2px 0 8px' }}>{site ? t.keyStep1Note(chosen.name) : t.keyStep1NoLink(chosen.name)}</div>
          {site && <a href={site} target="_blank" rel="noopener noreferrer" style={{ ...button('primary'), textDecoration: 'none', marginBottom: 14 }}><ExternalLink size={14} aria-hidden />{t.openSite(chosen.name)}</a>}
          <div style={{ ...stepTitle, margin: '4px 0 6px' }}>2. {t.keyStep2}</div>
        </>}
        {method.fields.filter(f => fieldVisible(f, values)).map(f => fieldInput(f, f.secret && method.type === 'api' && method.fields.filter(x => x.secret).length === 1 ? t.keyStep2 : f.label, missing.has(f.key)))}
        <SecureNote>{t.secure}</SecureNote>
        {terminalToggle()}
      </>}
    </>
  }

  function terminalToggle() {
    return <div data-hp-terminal style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, color: 'var(--text-secondary)', padding: '9px 11px', borderRadius: 'var(--radius-md)', background: 'var(--bg-card)', border: '1px solid var(--border)', margin: '0 0 12px' }}>
      <Toggle on={terminal} onToggle={() => setTerminal(v => !v)} label={`${t.terminalCopy(harnessName(harness))}. ${t.terminalWarn}`} targetSize={mobile ? 44 : undefined} />
      <span style={{ flex: 1, minWidth: 0 }}>{t.terminalCopy(harnessName(harness))}<br /><span style={hint12}>{t.terminalWarn}</span></span>
    </div>
  }

  const modelList = (ids: PickModel[], total: number) => <ModelPicker models={ids} total={total} enabled={enabled} onEnabled={setEnabled}
    def={defaultModel} onDefault={setDefaultModel} mono={flow === 'custom'} lang={lang}
    {...(flow === 'custom' ? { title: t.customSteps[1], summary: found ? <Pill tone="ok">{t.found(found.length)}</Pill> : undefined, hint: false,
      // r9: in the title line (first fold at 390 and 1440), the prototype's quiet text, not at the end of a scrolled list
      addAction: <button data-agx-write type="button" data-hp-row="add-model" onClick={() => setAddingModel(true)} style={{ border: 0, background: 'transparent', padding: mobile ? '10px 0' : '2px 0', color: 'var(--text-tertiary)', fontSize: 11.5, fontFamily: 'inherit', fontWeight: 500, cursor: 'pointer', minHeight: mobile ? 44 : undefined }}>+ {t.addModel}</button> } : {})} />

  const modelsBody = () => {
    if (flow === 'custom') {
      const ids = [...new Set([...(found ?? []), ...extra])].map(id => ({ id, name: id }))
      return <>
        {modelList(ids, ids.length)}
        {addingModel && <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'flex-end', flexWrap: mobile ? 'wrap' : 'nowrap' }}>
          <div style={{ flex: 1, minWidth: 0 }}><FieldInput label={t.addModel} value={typed} onChange={setTyped} mono isMobile={mobile} minHeight={mobile ? 44 : 36} placeholder="gpt-…" maxLength={200} spellCheck={false} /></div>
          <button data-agx-write type="button" style={{ ...button('secondary', !typed.trim()), marginBottom: 14 }} disabled={!typed.trim()} onClick={() => { const m = typed.trim(); setExtra(x => x.includes(m) ? x : [...x, m]); setEnabled(s => new Set(s).add(m)); setTyped('') }}>{t.add}</button>
        </div>}
      </>
    }
    if (!models) return <div role="status" style={hint12}>{t.loadingCatalog}</div>
    return modelList(models.map(m => ({ id: m.id, name: m.name, sub: modelMeta(m, pt) })), chosen?.modelCount ?? models.length)
  }

  const last4 = conn?.fields.find(f => f.last4)?.last4
  const testBody = () => {
    const p = flow === 'custom' ? { id: conn?.id ?? 'custom:new', name: providerName, logo: undefined } : chosen!
    const refused = result?.state === 'refused' && !conn
    const secretField = method?.fields.find(f => f.secret && fieldVisible(f, values))
    return <>
      <div data-hp-chosen style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', margin: '0 0 12px', border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', background: 'var(--bg-card)', minWidth: 0 }}>
        <ProviderLogo id={p.id} name={p.name} logo={p.logo} />
        <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontSize: 14, fontWeight: 600 }}>{p.name}</div>{last4 && <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{t.keyEnds(last4)}</div>}</div>
      </div>
      <TestResultBlock result={result} testing={testing} providerName={providerName} t={t} lang={lang} />
      {refused && secretField && <FieldInput label={t.otherKey} value={values[secretField.key] ?? ''} onChange={v => setValues(s => ({ ...s, [secretField.key]: v }))} masked mono isMobile={mobile} minHeight={mobile ? 44 : 36} autoComplete="off" spellCheck={false} maxLength={4096} placeholder={t.keyPlaceholder} />}
      {!refused && <>
        <div style={{ ...label12, margin: '14px 0 6px' }}>{t.useIn}</div>
        <ListBox label={t.useIn}>
          {HP_HARNESSES.map(h => {
            // An account sign-in is kept by OpenCode alone: it never ticks another assistant, and cannot be unticked.
            const oauth = method?.type === 'oauth'
            const known = knownIn(h), usable = known && (!oauth || h === 'opencode'), on = oauth ? usable : useIn[h] && known
            const toggle = () => { if (usable && !oauth) setUseIn(s => ({ ...s, [h]: !s[h] })) }
            const sub = !available.includes(h) ? t.notInstalled(harnessName(h)) : !known ? t.notKnown(harnessName(h)) : oauth && !usable ? t.oauthStays : h === harness ? (defaultModel ? `${providerName} · ${models?.find(m => m.id === defaultModel)?.name ?? defaultModel}` : providerName) : t.sameKey(harnessName(h))
            return <ListRow key={h} testId={`usein-${h}`} mobile={mobile}
              lead={<span data-agx-write role="checkbox" aria-checked={on} aria-disabled={!usable || oauth || undefined} aria-label={harnessName(h)} tabIndex={usable ? 0 : -1} style={{ display: 'inline-flex', gap: 8, alignItems: 'center', cursor: usable && !oauth ? 'pointer' : 'not-allowed', opacity: usable ? 1 : 0.5 }}
                onClick={toggle}
                onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle() } }}><CheckboxBox checked={on} /><HarnessMark harness={h} size={16} /></span>}
              title={harnessName(h)} sub={sub} trail={<span />} />
          })}
        </ListBox>
      </>}
    </>
  }

  const customAddressBody = () => <>
    <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
      {(['LiteLLM', 'OmniRoute'] as const).map(name => <button key={name} type="button" data-hp-preset={name} style={{ ...button('secondary'), width: 'auto', flex: 1 }}
        onClick={() => { setCName(name); setCUrl(name === 'LiteLLM' ? 'http://localhost:4000' : 'http://localhost:20128/v1'); setCKey(''); setFound(null); setError(null) }}>{name}</button>)}
    </div>
    <div style={{ ...hint12, marginBottom: 12 }}>{pt ? 'LiteLLM lista os aliases do seu proxy em /models. OmniRoute usa a API compatível com OpenAI. Ajuste o endereço e informe a chave somente se o proxy exigir.' : 'LiteLLM lists your proxy aliases from /models. OmniRoute uses its OpenAI-compatible API. Adjust the address and enter a key only if your proxy requires one.'}</div>
    <FieldInput label={t.name} value={cName} onChange={setCName} placeholder={t.namePh} isMobile={mobile} minHeight={mobile ? 44 : 36} maxLength={120} />
    <FieldInput label={t.url} sub={t.urlHint} value={cUrl} onChange={v => { setCUrl(v); setFound(null) }} placeholder="https://…/v1" isMobile={mobile} minHeight={mobile ? 44 : 36} maxLength={2048} spellCheck={false} autoComplete="off" />
    <FieldInput label={t.customKey} value={cKey} onChange={v => { setCKey(v); setFound(null) }} masked mono isMobile={mobile} minHeight={mobile ? 44 : 36} autoComplete="off" spellCheck={false} maxLength={4096} placeholder={t.keyPlaceholder} />
    {step === 1 && <SecureNote>{t.secure}</SecureNote>}
    {/* r10 (RE-QA r9 c): the custom flow shows the SAME visible switch + "unencrypted" warning as a provider; what it
        sends is exactly what the person sees (off unless they turn it on, or opened it from the row's own switch). */}
    {terminalToggle()}
  </>

  // ── frame ──────────────────────────────────────────────────────────────────────────────────────
  const labels = flow === 'custom' ? t.customSteps : t.steps
  const title = flow === 'custom' ? t.custom : step === 1 || !chosen ? t.connect : t.title(chosen.name)
  const icon = flow === 'custom' ? <ProviderLogo id="custom:new" name="+" size={22} /> : step === 1 || !chosen ? <HarnessMark harness={harness} size={22} /> : <ProviderLogo id={chosen.id} name={chosen.name} logo={chosen.logo} size={22} />

  const onPrimary = async () => {
    setError(null)
    if (flow === 'custom') {
      if (step === 1) { if (!cName.trim() || !cUrl.trim()) { setError(t.missing); return } if (found || await discover()) setStep(2); return }
      if (step === 2) {
        if (!cName.trim() || !cUrl.trim()) { setError(t.missing); return }
        if (!found && !await discover()) return
        setConn(null); setResult(null); setStep(3); return
      }
      if (result?.state === 'refused') { setConn(null); setResult(null); void saveCustom(); return }
      return finish()
    }
    if (step === 1) { if (chosen) { setStep(2); setMethodId('') } return }
    if (step === 2) {
      if (!method || method.unsupported) return
      if (method.type === 'oauth') { if (oauth) await finishOauth(); else await startOauth(); return }
      if (missingFields(method.fields, values).length) { setError(t.missing); return }
      void loadModels(chosen!); setStep(3); return
    }
    if (step === 3) {
      setStep(4)
      if (conn && method?.type === 'oauth') { const { conn: c, failed } = await applyModels(conn); setConn(c); if (failed) setError(failed); else if (!c.lastTest) void testExisting() }
      return
    }
    // step 4
    if (result?.state === 'refused' && !conn) { await connectAndTest(); return }
    if (result?.state === 'unknown' && conn) return finish()
    return finish()
  }

  const primaryLabel = (() => {
    if (flow === 'custom') return step === 1 ? t.continue : step === 2 ? t.testAndSave : result?.state === 'refused' ? t.testAgain : t.finish
    if (step === 1) return t.continue
    if (step === 2) return t.continue // r9: the sign-in CTA lives in the body only (one CTA, as in prototype B4)
    if (step === 3) return t.continue
    if (result?.state === 'refused' && !conn) return t.testAgain
    if (result?.state === 'unknown') return t.finishAnyway
    return t.finish
  })()
  const primaryDisabled = busy || testing || (flow === 'provider' && step === 1 && !chosen) || (flow === 'provider' && step === 2 && (!method || Boolean(method.unsupported) || (method.type === 'oauth' && !oauth)))
    || (step === lastStep && !conn && !(result?.state === 'refused'))
  const secondary = (() => {
    if (step === 1 && flow === 'provider') return { label: t.cancel, run: close }
    if (step === lastStep && result?.state === 'unknown' && conn) return { label: t.testAgain, run: () => { void testExisting() } }
    if (step === lastStep && result?.state === 'untested' && conn) return { label: t.testWithMessage, run: () => { void testExisting(true) } }
    if (step === lastStep && conn) return { label: t.back, run: () => setStep(s => s - 1) }
    if (step === 1 && flow === 'custom') return { label: start.custom ? t.cancel : t.back, run: () => { if (start.custom) close(); else { setFlow('provider'); setStep(1); setResult(null); setError(null) } } }
    return { label: t.back, run: () => { setError(null); if (step === lastStep && !conn) setResult(null); setStep(s => s - 1) } }
  })()

  // r8: the sticky footer covers the dialog's own bottom padding too, so no row of the scrolled body shows beneath it.
  const footPad = mobile ? 'max(18px, env(safe-area-inset-bottom))' : '22px'
  return <ConfirmModal open tone="default" maxWidth={560} mobileSheet closeLabel={t.close} title={title} message="" icon={icon}
    confirmLabel={primaryLabel} cancelLabel={t.cancel} onConfirm={() => { void onPrimary() }} onCancel={close}
    footer={<div data-hp-footer style={{ position: 'sticky', bottom: `calc(-1 * ${footPad})`, zIndex: 2, background: 'var(--bg-card)', padding: `8px 0 ${footPad}`, marginBottom: `calc(-1 * ${footPad})` }}>{/* r9: the error lives IN the sticky footer, right above the actions: always in view (a 429 at 390 was hidden below the fold) */}
      {error && <div role="alert" data-hp-error style={{ fontSize: 13, color: 'var(--accent-red)', margin: '0 0 8px' }}>{error}</div>}
      <DialogActions>
      <button type="button" data-hp-secondary style={button('secondary')} onClick={secondary.run}>{secondary.label}</button>
      <button data-agx-write type="button" data-hp-primary style={button('primary', primaryDisabled)} disabled={primaryDisabled} onClick={() => { void onPrimary() }}>{primaryLabel}</button>
    </DialogActions></div>}>
    <div data-hp-connect data-step={step} data-flow={flow} style={{ paddingTop: 4 }}>
      <ProviderSteps labels={labels} current={step} />
      {flow === 'provider' && step === 1 && pickerBody()}
      {flow === 'provider' && step === 2 && accessBody()}
      {flow === 'custom' && step <= 2 && customAddressBody()}
      {step === (flow === 'custom' ? 2 : 3) && modelsBody()}
      {step === lastStep && testBody()}
    </div>
  </ConfirmModal>
}
