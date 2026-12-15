/**
 * ModelPicker — "which models appear to choose in sessions" + the default: ticks and a "Padrão" pill. ONE piece,
 * used by the connect window's Models step and by a connection's "Escolher modelos" window.
 */
import React, { useState } from 'react'
import { useIsMobile } from '../../../hooks/useIsMobile'
import { Pill } from '../../../components/Pill'
import { SearchField } from '../../../components/tasks/SearchField'
import { CheckboxBox, dialogButtonStyle } from '../primitives'
import { HP_COPY, type Lang } from './hpModel'
import { ListBox, ListRow, hint12, label12 } from './hpParts'

export interface PickModel { id: string; name: string; sub?: string }

export function ModelPicker({ models, total, enabled, onEnabled, def, onDefault, mono, lang, title, summary, hint = true, addAction, afterModels }: {
  models: readonly PickModel[]
  total: number
  enabled: ReadonlySet<string>
  onEnabled: (next: Set<string>) => void
  def: string | null
  onDefault: (id: string) => void
  mono?: boolean
  lang: Lang
  title?: string
  summary?: React.ReactNode
  hint?: boolean
  afterModels?: React.ReactNode
  /** A quiet action drawn at the end of the title line (r9: custom provider's "+ Add a model", first fold). */
  addAction?: React.ReactNode
}) {
  const pt = lang === 'pt', t = HP_COPY(pt), mobile = useIsMobile()
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const shown = q ? models.filter(m => `${m.name} ${m.id}`.toLowerCase().includes(q)) : models
  const flip = (id: string) => { const n = new Set(enabled); if (n.has(id)) n.delete(id); else n.add(id); onEnabled(n) }
  return <div data-hp-models>
    <div style={{ ...label12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>{title ?? t.modelsTitle} {summary ?? <Pill tone="muted">{t.modelsTotal(total)}</Pill>}{addAction && <span style={{ marginLeft: 'auto' }}>{addAction}</span>}</div>
    {/* r9: the search is always there, as in prototype C (it was hidden under 9 models) */}
    {<SearchField value={query} onChange={setQuery} placeholder={t.searchModel} mobile={mobile} />}
    <div style={{ height: 10 }} />
    {models.length === 0 && !afterModels ? <div style={hint12}>{t.noModels}</div> : <ListBox label={title ?? t.modelsTitle} maxHeight={mobile ? 360 : 320}>
      {shown.map(m => {
        const on = enabled.has(m.id), isDef = def === m.id
        return <ListRow key={m.id} testId={`model-${m.id}`} mobile={mobile} mono={mono}
          lead={<span data-agx-write role="checkbox" aria-checked={on} aria-label={m.name} tabIndex={0} style={{ cursor: 'pointer', display: 'inline-flex' }}
            onClick={() => flip(m.id)} onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(m.id) } }}><CheckboxBox checked={on} /></span>}
          title={m.name} sub={m.sub}
          trail={isDef ? <span data-hp-default-badge style={{ display: 'inline-flex', fontSize: 11.5, fontWeight: 600, padding: '2px 8px', borderRadius: 999, color: 'var(--accent-blue)', background: 'var(--accent-blue-dim)' }}>{t.isDefault}</span>
            : <button data-agx-write type="button" data-hp-make-default={m.id} onClick={() => { onDefault(m.id); if (!on) flip(m.id) }}
              style={{ ...dialogButtonStyle('secondary', false), padding: '3px 8px', fontSize: 11.5, minHeight: mobile ? 36 : undefined }}>{t.makeDefault}</button>} />
      })}
      {afterModels}
    </ListBox>}
    {hint && <div style={{ ...hint12, marginTop: 8 }}>{t.modelsHint}</div>}
  </div>
}
