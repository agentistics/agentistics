/**
 * DefaultModelModal — "Modelo padrão do Hermes" (and the same window for OpenCode): the providers the harness knows
 * (its whole catalogue, searchable), the ones already connected marked ready (a key pasted for OpenCode serves Hermes
 * too), and the default model of the harness's next sessions. No terminal, no `hermes setup`.
 */
import React, { useEffect, useMemo, useState } from 'react'
import { useIsMobile } from '../../../hooks/useIsMobile'
import { HarnessMark } from '../../../components/sessions/HarnessMark'
import { Pill } from '../../../components/Pill'
import { SearchField } from '../../../components/tasks/SearchField'
import { ConfirmModal, DialogActions, Select, dialogButtonStyle } from '../primitives'
import { ModelPicker } from './ModelPicker'
import {
  HP_COPY, filterCatalog, harnessName, kindOf, modelMeta, orderCatalog, sentenceOf,
  type HpCatalog, type HpCatalogProvider, type HpConnection, type HpHarness, type HpModelSummary, type Lang,
} from './hpModel'
import { ListBox, ListGroup, ListRow, ProviderLogo, hint12, hpGet, hpPost, label12 } from './hpParts'

const SEP = '\u0000'

export default function DefaultModelModal({ lang, harness, connections, onClose, onSaved, onConnect }: {
  lang: Lang
  harness: HpHarness
  connections: readonly HpConnection[]
  onClose: () => void
  onSaved: () => void
  /** A provider of this harness that is not connected yet: open the connect window on it. */
  onConnect: (p: HpCatalogProvider) => void
}) {
  const pt = lang === 'pt', t = HP_COPY(pt), mobile = useIsMobile()
  const name = harnessName(harness), other: HpHarness = harness === 'opencode' ? 'hermes' : 'opencode'
  const [catalog, setCatalog] = useState<HpCatalog | null>(null), [catalogError, setCatalogError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [models, setModels] = useState<Record<string, HpModelSummary[]>>({})
  const mine = useMemo(() => connections.filter(c => c.useIn[harness] && c.harnessIds[harness]), [connections, harness])
  const current = mine.find(c => c.models[harness]?.default)
  const [pick, setPick] = useState(current ? `${current.id}${SEP}${current.models[harness]!.default}` : '')
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let gone = false
    void hpGet<HpCatalog>(`/catalog?harness=${harness}`).then(r => { if (!gone) { if (r.ok) setCatalog(r.value); else setCatalogError(sentenceOf(r.sentence, lang, t.catalogFailed)) } })
    for (const c of mine) {
      const pid = c.harnessIds[harness]!
      void hpGet<HpModelSummary[]>(`/models?harness=${harness}&provider=${encodeURIComponent(pid)}`).then(r => { if (!gone && r.ok) setModels(m => ({ ...m, [c.id]: r.value })) })
    }
    return () => { gone = true }
  }, [harness, mine, lang, t.catalogFailed])

  const options = mine.flatMap(c => {
    const enabled = c.models[harness]?.enabled
    const list = (models[c.id] ?? []).filter(m => !enabled || enabled.includes(m.id))
    const ids = list.length ? list : (c.models[harness]?.default ? [{ id: c.models[harness]!.default!, name: c.models[harness]!.default! }] : [])
    return ids.map(m => ({ value: `${c.id}${SEP}${m.id}`, label: `${c.name} · ${m.id}` }))
  })

  const save = async () => {
    const [connectionId, model] = pick.split(SEP)
    const c = mine.find(x => x.id === connectionId)
    if (!c || !model) { setError(t.pickDefault); return }
    setBusy(true); setError(null)
    const r = await hpPost<HpConnection>('/set-models', { connectionId: c.id, harness, enabled: c.models[harness]?.enabled ?? null, default: model })
    setBusy(false)
    if (!r.ok) { setError(sentenceOf(r.sentence, lang, t.failed)); return }
    onSaved(); onClose()
  }

  const connectedIds = new Set(mine.map(c => c.harnessIds[harness]))
  const rest = catalog ? orderCatalog(filterCatalog(catalog.providers.filter(p => !connectedIds.has(p.id)), query, 'all')) : null
  const total = catalog?.providers.length ?? 0
  const button = (k: 'primary' | 'secondary', d = false) => dialogButtonStyle(k, mobile, d)

  return <ConfirmModal open tone="default" maxWidth={520} mobileSheet closeLabel={t.close} title={t.defaultTitle(name)} message="" icon={<HarnessMark harness={harness} size={22} />}
    confirmLabel={t.save} cancelLabel={t.cancel} onConfirm={() => { void save() }} onCancel={onClose}
    footer={<DialogActions>
      <button type="button" style={button('secondary')} onClick={onClose}>{t.cancel}</button>
      <button data-agx-write type="button" data-hp-primary style={button('primary', busy || !pick)} disabled={busy || !pick} onClick={() => { void save() }}>{t.save}</button>
    </DialogActions>}>
    <div data-hp-default={harness} style={{ paddingTop: 4 }}>
      <div style={{ ...hint12, marginBottom: 10 }}>{catalog ? t.knows(name, total) : catalogError ?? t.loadingCatalog}</div>
      <SearchField value={query} onChange={setQuery} placeholder={t.searchHarness(name, total)} mobile={mobile} />
      <div style={{ height: 10 }} />
      <ListBox label={t.searchHarness(name, total)} maxHeight={mobile ? 340 : 300}>
        {mine.length > 0 && <><ListGroup>{t.connected}</ListGroup>
          {mine.map(c => <ListRow key={c.id} testId={`ready-${c.id}`} mobile={mobile} selected={pick.startsWith(`${c.id}${SEP}`)}
            lead={<ProviderLogo id={c.id} name={c.name} logo={c.custom ? undefined : `/api/harness-providers/logo/${encodeURIComponent(c.id)}`} size={22} />}
            title={c.name} sub={c.useIn[other] ? t.vaultShared(harnessName(other)) : t.vaultOnly} trail={<Pill tone="ok">{t.ready}</Pill>} />)}</>}
        {rest && <><ListGroup>{t.others}</ListGroup>
          {[...rest.popular, ...rest.rest].map(p => <ListRow key={p.id} testId={`other-${p.id}`} mobile={mobile}
            lead={<ProviderLogo id={p.id} name={p.name} logo={p.logo} size={22} />} title={p.name} sub={kindOf(p, pt)} onClick={() => onConnect(p)} />)}</>}
      </ListBox>
      <div style={{ ...label12, margin: '14px 0 6px' }}>{t.defaultFor(name)}</div>
      {options.length ? <Select write value={pick} onChange={setPick} options={options} placeholder={t.pickDefault} searchable={options.length > 8} />
        : <div style={hint12}>{t.noneConnected}</div>}
      <div style={{ ...hint12, marginTop: 6 }}>{t.defaultHint(name)}</div>
      {error && <div role="alert" style={{ fontSize: 13, color: 'var(--accent-red)', marginTop: 8 }}>{error}</div>}
    </div>
  </ConfirmModal>
}

/** "Escolher modelos (3 de 20)" for one connection in one harness. */
export function ModelsModal({ lang, harness, connection, onClose, onSaved }: {
  lang: Lang; harness: HpHarness; connection: HpConnection; onClose: () => void; onSaved: () => void
}) {
  const pt = lang === 'pt', t = HP_COPY(pt), mobile = useIsMobile()
  const [models, setModels] = useState<HpModelSummary[] | null>(null)
  const cur = connection.models[harness]
  const [enabled, setEnabled] = useState<Set<string>>(new Set(cur?.enabled ?? []))
  const [def, setDef] = useState<string | null>(cur?.default ?? null)
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const pid = connection.harnessIds[harness]
    if (!pid) { setModels([]); return }
    let gone = false
    void hpGet<HpModelSummary[]>(`/models?harness=${harness}&provider=${encodeURIComponent(pid)}`).then(r => { if (!gone) setModels(r.ok ? r.value : []) })
    return () => { gone = true }
  }, [connection, harness])
  const save = async () => {
    setBusy(true); setError(null)
    const r = await hpPost<HpConnection>('/set-models', { connectionId: connection.id, harness, enabled: enabled.size ? [...enabled] : null, default: def })
    setBusy(false)
    if (!r.ok) { setError(sentenceOf(r.sentence, lang, t.failed)); return }
    onSaved(); onClose()
  }
  const button = (k: 'primary' | 'secondary', d = false) => dialogButtonStyle(k, mobile, d)
  return <ConfirmModal open tone="default" maxWidth={560} mobileSheet closeLabel={t.close} title={`${connection.name} · ${harnessName(harness)}`} message=""
    icon={<ProviderLogo id={connection.id} name={connection.name} logo={connection.custom ? undefined : `/api/harness-providers/logo/${encodeURIComponent(connection.id)}`} size={22} />}
    confirmLabel={t.save} cancelLabel={t.cancel} onConfirm={() => { void save() }} onCancel={onClose}
    footer={<DialogActions>
      <button type="button" style={button('secondary')} onClick={onClose}>{t.cancel}</button>
      <button data-agx-write type="button" data-hp-primary style={button('primary', busy)} disabled={busy} onClick={() => { void save() }}>{t.save}</button>
    </DialogActions>}>
    <div style={{ paddingTop: 4 }}>
      {models === null ? <div role="status" style={hint12}>{t.loadingCatalog}</div>
        : <ModelPicker models={models.map(m => ({ id: m.id, name: m.name, sub: modelMeta(m, pt) }))} total={models.length} enabled={enabled} onEnabled={setEnabled} def={def} onDefault={setDef} lang={lang} mono={Boolean(connection.custom)} />}
      {error && <div role="alert" style={{ fontSize: 13, color: 'var(--accent-red)', marginTop: 8 }}>{error}</div>}
    </div>
  </ConfirmModal>
}
