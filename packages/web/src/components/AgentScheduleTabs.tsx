/**
 * AgentScheduleTabs — the "Quando os agentes podem usar" editor of the account drawer
 * (CONTAS.AGENDA-GRADE, the owner's 17/11 choice, prototype options-r3): a tab menu over ONE draft.
 *
 * - **Grade** (default): 7 days × all 24 hours. Click or drag to paint/erase; keyboard: arrows move,
 *   Space/Enter toggle the focused hour. A touch tap toggles one hour (a swipe scrolls the grid).
 * - **Digitar**: the typed list — the same week at once, several windows per day, "Dia inteiro",
 *   windows that end the next day, copy to other days and the per-day ceiling.
 *
 * Neither tab keeps a copy of the schedule: both draw from `draft` and hand every edit to
 * `onChange`, so what is painted in one is what is typed in the other. The arithmetic is the pure
 * `lib/agentScheduleGrid.ts`.
 */
import { useEffect, useRef, useState } from 'react'
import { AGENT_DAYS, type AgentDay, type AgentSchedule } from '@agentistics/core'
import { X } from 'lucide-react'
import { SegmentedTabs } from './nav/SegmentedTabs'
import { ToggleSwitch } from './ToggleSwitch'
import { DAY_LONG } from '../lib/agentUseDraft'
import { DAY_SHORT, setDailyCap } from '../lib/agentScheduleView'
import {
  addDayWindow, applyPreset, applyWeek, cellFill, copyDayTo, dayCoverage, dayRows, paintCell, parseTimeText,
  removeDayWindow, setDayAllDay, setDayOn, setDayWindow, type GridPreset,
} from '../lib/agentScheduleGrid'

type Lang = 'pt' | 'en'
export type ScheduleTab = 'grade' | 'digitar'

const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const shortName = (d: AgentDay, lang: Lang) => cap1(DAY_SHORT[d][lang])
const LINE = 'var(--ag-line, var(--border))'
const linkBtn: React.CSSProperties = { background: 'none', border: 0, padding: 0, color: 'var(--anthropic-orange-light)', cursor: 'pointer', fontSize: 12.5, fontFamily: 'inherit' }

export function AgentScheduleTabs({ draft, onChange, lang, isMobile = false, initialTab = 'grade' }: {
  draft: AgentSchedule
  onChange: (next: AgentSchedule) => void
  lang: Lang
  isMobile?: boolean
  initialTab?: ScheduleTab
}) {
  const pt = lang === 'pt'
  const [tab, setTab] = useState<ScheduleTab>(initialTab)
  return <div data-agent-schedule-tabs={tab} style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
    <SegmentedTabs<ScheduleTab> equal ariaLabel={pt ? 'Como editar a agenda' : 'How to edit the schedule'} containerName="agent-schedule-tabs"
      tabs={[{ id: 'grade', label: pt ? 'Grade' : 'Grid' }, { id: 'digitar', label: pt ? 'Digitar' : 'Type' }]}
      value={tab} onChange={setTab} />
    <div role="tabpanel" aria-label={tab === 'grade' ? (pt ? 'Grade' : 'Grid') : (pt ? 'Digitar' : 'Type')} style={{ minWidth: 0 }}>
      {tab === 'grade'
        ? <ScheduleGrid draft={draft} onChange={onChange} lang={lang} isMobile={isMobile} />
        : <ScheduleTyped draft={draft} onChange={onChange} lang={lang} isMobile={isMobile} />}
    </div>
  </div>
}

/* ───────────────────────────── Grade ───────────────────────────── */

export function ScheduleGrid({ draft, onChange, lang, isMobile = false }: { draft: AgentSchedule; onChange: (s: AgentSchedule) => void; lang: Lang; isMobile?: boolean }) {
  const pt = lang === 'pt'
  const latest = useRef(draft)
  latest.current = draft
  const painting = useRef<{ on: boolean; last: string } | null>(null)
  const [focus, setFocus] = useState<[number, number]>([0, 9])
  const gridRef = useRef<HTMLDivElement>(null)
  const coverage = dayCoverage(draft)

  useEffect(() => {
    const stop = () => { painting.current = null }
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    return () => { window.removeEventListener('pointerup', stop); window.removeEventListener('pointercancel', stop) }
  }, [])

  const cellOf = (el: Element | null): [number, number] | null => {
    const c = el?.closest?.('[data-grid-cell]') as HTMLElement | null
    if (!c) return null
    return [Number(c.dataset.d), Number(c.dataset.h)]
  }
  const paint = (d: number, h: number, on: boolean) => {
    const next = paintCell(latest.current, d, h, on)
    if (next !== latest.current) { latest.current = next; onChange(next) }
  }
  const isOn = (d: number, h: number) => cellFill(dayCoverage(latest.current)[d]!, h).on >= 1

  const onPointerDown = (e: React.PointerEvent) => {
    const at = cellOf(e.target as Element)
    if (!at) return
    setFocus(at)
    // A touch tap toggles one hour on pointerup (a swipe scrolls the grid instead of painting it).
    if (e.pointerType === 'touch') return
    e.preventDefault()
    const on = !isOn(at[0], at[1])
    painting.current = { on, last: `${at[0]}:${at[1]}` }
    paint(at[0], at[1], on)
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const p = painting.current
    if (!p || e.pointerType === 'touch') return
    const at = cellOf(document.elementFromPoint(e.clientX, e.clientY))
    if (!at) return
    const key = `${at[0]}:${at[1]}`
    if (key === p.last) return
    p.last = key
    paint(at[0], at[1], p.on)
  }
  const touchStart = useRef<{ x: number; y: number } | null>(null)
  const onTouchUp = (e: React.PointerEvent) => {
    if (e.pointerType !== 'touch') return
    const s = touchStart.current
    touchStart.current = null
    if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 8) return
    const at = cellOf(e.target as Element)
    if (at) paint(at[0], at[1], !isOn(at[0], at[1]))
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    let [d, h] = focus
    switch (e.key) {
      case 'ArrowRight': h = Math.min(23, h + 1); break
      case 'ArrowLeft': h = Math.max(0, h - 1); break
      case 'ArrowDown': d = Math.min(6, d + 1); break
      case 'ArrowUp': d = Math.max(0, d - 1); break
      case 'Home': h = 0; break
      case 'End': h = 23; break
      case ' ': case 'Enter': e.preventDefault(); paint(d, h, !isOn(d, h)); return
      default: return
    }
    e.preventDefault()
    setFocus([d, h])
    ;(gridRef.current?.querySelector(`[data-d="${d}"][data-h="${h}"]`) as HTMLElement | null)?.focus()
  }

  const cellH = isMobile ? 26 : 24
  const cols = isMobile ? '30px repeat(24, minmax(20px, 1fr))' : '34px repeat(24, minmax(0, 1fr))'
  const hourLabel = (h: number) => String(h).padStart(2, '0')
  return <div data-agent-grid style={{ minWidth: 0 }}>
    <div style={{ overflowX: 'auto', overflowY: 'hidden' }}>
      <div ref={gridRef} role="grid" aria-label={pt ? 'Agenda: dias × horas' : 'Schedule: days × hours'} aria-rowcount={8}
        onPointerDown={e => { if (e.pointerType === 'touch') touchStart.current = { x: e.clientX, y: e.clientY }; onPointerDown(e) }}
        onPointerMove={onPointerMove} onPointerUp={onTouchUp} onKeyDown={onKeyDown}
        style={{ display: 'grid', gridTemplateColumns: cols, gap: isMobile ? 1 : 2, userSelect: 'none', minWidth: isMobile ? 600 : 0, touchAction: 'pan-x pan-y' }}>
        <div role="row" style={{ display: 'contents' }}>
          <span role="columnheader" />
          {Array.from({ length: 24 }, (_, h) => <span key={h} role="columnheader" style={{ fontSize: 9.5, color: 'var(--text-tertiary)', textAlign: 'center', whiteSpace: 'nowrap' }}>{hourLabel(h)}</span>)}
        </div>
        {AGENT_DAYS.map((day, d) => <div key={day} role="row" style={{ display: 'contents' }}>
          <span role="rowheader" style={{ fontSize: 12, color: 'var(--text-secondary)', alignSelf: 'center' }}>{shortName(day, lang)}</span>
          {Array.from({ length: 24 }, (_, h) => {
            const f = cellFill(coverage[d]!, h)
            const full = f.on >= 1, part = f.on > 0 && !full
            const s = (f.start / 60) * 100, en = (f.end / 60) * 100
            const tabbable = focus[0] === d && focus[1] === h
            return <span key={h} role="gridcell" tabIndex={tabbable ? 0 : -1} data-grid-cell data-d={d} data-h={h} data-on={full ? 'on' : part ? 'part' : 'off'}
              aria-selected={full} aria-label={`${DAY_LONG[day][lang]} ${hourLabel(h)}:00–${h === 23 ? '23:59' : `${hourLabel(h + 1)}:00`}, ${full ? (pt ? 'agentes podem usar' : 'agents may use') : part ? (pt ? 'em parte' : 'partly') : (pt ? 'não usam' : 'not used')}`}
              onFocus={() => setFocus([d, h])}
              className="ag-schedule-cell"
              style={{ height: cellH, borderRadius: isMobile ? 2 : 3, cursor: 'pointer', backgroundColor: full ? 'var(--anthropic-orange)' : 'var(--ag-tint-3)',
                ...(part ? { backgroundImage: `linear-gradient(90deg, transparent ${s}%, var(--anthropic-orange) ${s}%, var(--anthropic-orange) ${en}%, transparent ${en}%)` } : {}) }} />
          })}
        </div>)}
      </div>
    </div>
    <style>{'.ag-schedule-cell:hover{outline:1px solid var(--anthropic-orange-light);outline-offset:-1px}.ag-schedule-cell:focus-visible{outline:2px solid var(--anthropic-orange-light);outline-offset:-1px}'}</style>
    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 11.5, color: 'var(--text-tertiary)', marginTop: 8 }}>
      <span><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, marginRight: 5, verticalAlign: -1, background: 'var(--anthropic-orange)' }} />{pt ? 'agentes podem usar' : 'agents may use'}</span>
      <span><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, marginRight: 5, verticalAlign: -1, background: 'var(--ag-tint-3)' }} />{pt ? 'não usam' : 'not used'}</span>
      <span>00:00 → 23:59</span>
    </div>
    <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', marginTop: 8, lineHeight: 1.45 }}>
      {pt
        ? 'Clique ou arraste. Das 00:00 às 23:59 no mesmo dia vira “dia inteiro”. Horários quebrados (ex.: 09:30) aparecem pela metade e são editados na aba Digitar.'
        : 'Click or drag. 00:00 to 23:59 on one day becomes “all day”. Times off the hour (e.g. 09:30) show half-filled and are edited in the Type tab.'}
    </div>
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
      {([['weekdays', pt ? 'Dias úteis 9–18' : 'Weekdays 9–18'], ['everyday', pt ? 'Todos os dias' : 'Every day'], ['clear', pt ? 'Limpar' : 'Clear']] as [GridPreset, string][]).map(([p, label]) =>
        <button data-agx-write key={p} type="button" data-grid-preset={p} onClick={() => onChange(applyPreset(draft, p))}
          style={{ fontSize: 12, padding: '4px 10px', borderRadius: 99, border: `1px dashed ${LINE}`, background: 'transparent', color: 'var(--text-secondary)', cursor: 'pointer', minHeight: isMobile ? 44 : undefined, fontFamily: 'inherit' }}>{label}</button>)}
    </div>
  </div>
}

/* ───────────────────────────── Digitar ───────────────────────────── */

/** A typed time: free text ("9", "0930", "09:30"), committed on blur/Enter; an unreadable one is outlined red and not applied. */
function TimeField({ value, onCommit, label, isMobile, dataKey }: { value: string; onCommit: (v: string) => void; label: string; isMobile: boolean; dataKey?: string }) {
  const [text, setText] = useState(value)
  const [bad, setBad] = useState(false)
  useEffect(() => { setText(value); setBad(false) }, [value])
  const commit = () => {
    const v = parseTimeText(text)
    if (v === null) { setBad(true); return }
    setBad(false)
    setText(v)
    if (v !== value) onCommit(v)
  }
  return <input data-agx-write type="text" inputMode="numeric" aria-label={label} aria-invalid={bad || undefined} data-time-field={dataKey} value={text}
    onChange={e => setText(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit() } }}
    style={{ width: isMobile ? 70 : 62, height: isMobile ? 44 : 34, padding: '0 6px', textAlign: 'center', borderRadius: 'var(--radius-md, 8px)',
      border: `1px solid ${bad ? 'var(--accent-red)' : LINE}`, background: 'var(--ag-tint-3)', color: 'var(--text-primary)', fontFamily: 'inherit',
      fontSize: isMobile ? 16 : 13, fontVariantNumeric: 'tabular-nums', fontWeight: 550, outline: 'none', boxSizing: 'border-box' }} />
}

function DayChip({ day, on, onClick, lang, isMobile, data }: { day: AgentDay; on: boolean; onClick: () => void; lang: Lang; isMobile: boolean; data: Record<string, string> }) {
  return <button type="button" aria-pressed={on} onClick={onClick} {...data}
    style={{ minWidth: isMobile ? 34 : 38, height: isMobile ? 40 : 30, flex: isMobile ? '1 1 0' : undefined, fontSize: 12, borderRadius: 99, cursor: 'pointer', fontFamily: 'inherit',
      border: `1px solid ${on ? 'var(--anthropic-orange)' : LINE}`, background: on ? 'var(--anthropic-orange-dim)' : 'transparent',
      color: on ? 'var(--anthropic-orange-light)' : 'var(--text-secondary)', fontWeight: on ? 650 : 550, padding: '0 8px' }}>{shortName(day, lang)}</button>
}

export function ScheduleTyped({ draft, onChange, lang, isMobile = false }: { draft: AgentSchedule; onChange: (s: AgentSchedule) => void; lang: Lang; isMobile?: boolean }) {
  const pt = lang === 'pt'
  const [weekDays, setWeekDays] = useState<Set<AgentDay>>(() => new Set(['mon', 'tue', 'wed', 'thu', 'fri']))
  const [wFrom, setWFrom] = useState('09:00')
  const [wTo, setWTo] = useState('18:00')
  const [copyOpen, setCopyOpen] = useState<AgentDay | null>(null)
  const [copyTo, setCopyTo] = useState<Set<AgentDay>>(new Set())
  const [capOpen, setCapOpen] = useState<Set<AgentDay>>(new Set())
  const toggleSet = (s: Set<AgentDay>, d: AgentDay) => { const n = new Set(s); if (n.has(d)) n.delete(d); else n.add(d); return n }
  const small = { minHeight: isMobile ? 44 : 32, padding: '4px 12px', borderRadius: 'var(--radius-md, 8px)', border: `1px solid ${LINE}`, background: 'transparent', color: 'var(--text-primary)', cursor: 'pointer', fontWeight: 550, fontFamily: 'inherit', fontSize: 12.5 } as const

  return <div data-agent-typed style={{ minWidth: 0 }}>
    <div data-agent-week style={{ marginBottom: 10, padding: 12, border: `1px solid ${LINE}`, borderRadius: 'var(--radius-xl, 12px)', background: 'var(--bg-card)' }}>
      <div style={{ fontWeight: 600, marginBottom: 8 }}>{pt ? 'Semana de uma vez' : 'The whole week at once'}</div>
      <div role="group" aria-label={pt ? 'Dias' : 'Days'} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {AGENT_DAYS.map(d => <DayChip key={d} day={d} on={weekDays.has(d)} onClick={() => setWeekDays(s => toggleSet(s, d))} lang={lang} isMobile={isMobile} data={{ 'data-week-day': d }} />)}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        <span style={{ color: 'var(--text-secondary)' }}>{pt ? 'Das' : 'From'}</span>
        <TimeField value={wFrom} onCommit={setWFrom} label={pt ? 'Início' : 'Start'} isMobile={isMobile} dataKey="week-from" />
        <span style={{ color: 'var(--text-secondary)' }}>{pt ? 'às' : 'to'}</span>
        <TimeField value={wTo} onCommit={setWTo} label={pt ? 'Fim' : 'End'} isMobile={isMobile} dataKey="week-to" />
        <button data-agx-write type="button" data-week-apply disabled={weekDays.size === 0 || wFrom === wTo} onClick={() => onChange(applyWeek(draft, AGENT_DAYS.filter(d => weekDays.has(d)), wFrom, wTo))} style={{ ...small, opacity: weekDays.size === 0 || wFrom === wTo ? 0.5 : 1 }}>
          {pt ? 'Aplicar aos dias' : 'Apply to the days'}
        </button>
      </div>
    </div>

    <div data-agent-day-list style={{ border: `1px solid ${LINE}`, borderRadius: 'var(--radius-xl, 12px)', overflow: 'hidden', background: 'var(--bg-card)' }}>
      {AGENT_DAYS.map((d, i) => {
        const day = draft.days[d]
        const on = !!day
        const rows = dayRows(day)
        return <div key={d} data-agent-day-row={d} style={{ padding: isMobile ? 10 : '9px 12px', display: 'grid', gridTemplateColumns: isMobile ? 'auto 1fr' : 'auto 76px 1fr', gap: '8px 10px', alignItems: 'start', borderTop: i ? '1px solid var(--border)' : undefined }}>
          <span style={{ marginTop: isMobile ? 0 : 8 }}><ToggleSwitch on={on} onToggle={() => onChange(setDayOn(draft, d, !on))} label={DAY_LONG[d][lang]} tap={isMobile ? 44 : undefined} /></span>
          <span style={{ fontWeight: 550, marginTop: isMobile ? 12 : 6, color: on ? undefined : 'var(--text-tertiary)' }}>{DAY_LONG[d][lang]}</span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0, ...(isMobile ? { gridColumn: '1 / -1' } : {}) }}>
            {!on && <span style={{ marginTop: 6, color: 'var(--text-tertiary)' }}>{pt ? 'Não usa' : 'Not used'}</span>}
            {on && rows.map((w, k) => <div key={k} data-agent-window style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <TimeField value={w.from} onCommit={v => onChange(setDayWindow(draft, d, k, { from: v }))} label={`${DAY_LONG[d][lang]} · ${pt ? 'início' : 'from'} ${k + 1}`} isMobile={isMobile} dataKey={`${d}:${k}:from`} />
              <span style={{ color: 'var(--text-secondary)' }}>{pt ? 'às' : 'to'}</span>
              <TimeField value={w.to} onCommit={v => onChange(setDayWindow(draft, d, k, { to: v }))} label={`${DAY_LONG[d][lang]} · ${pt ? 'fim' : 'to'} ${k + 1}`} isMobile={isMobile} dataKey={`${d}:${k}:to`} />
              <button data-agx-write type="button" aria-label={pt ? 'Remover horário' : 'Remove window'} data-agent-remove={`${d}:${k}`} onClick={() => onChange(removeDayWindow(draft, d, k))}
                /* @touch-intentional approved prototype paints this remove button 44×44 on the phone, level with the 44px time fields */
                style={{ width: isMobile ? 44 : 28, height: isMobile ? 44 : 28, borderRadius: 8, border: `1px solid ${LINE}`, background: 'transparent', color: 'var(--text-tertiary)', cursor: 'pointer', display: 'inline-grid', placeItems: 'center', padding: 0 }}><X size={13} aria-hidden /></button>
              {w.to <= w.from && w.to !== '23:59' && <span data-agent-overnight style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>{pt ? 'termina no dia seguinte' : 'ends the next day'}</span>}
            </div>)}
            {on && day!.allDay && <span data-agent-allday-pill style={{ alignSelf: 'flex-start', padding: '2px 9px', borderRadius: 99, fontWeight: 600, fontSize: 11.5, background: 'var(--accent-green-dim, color-mix(in srgb, var(--accent-green) 14%, transparent))', color: 'var(--accent-green)' }}>{pt ? 'Dia inteiro' : 'All day'}</span>}
            {on && <div style={{ display: 'flex', columnGap: 14, rowGap: 0, flexWrap: 'wrap', alignItems: 'center', marginTop: 2 }}>
              <button data-agx-write type="button" data-agent-add={d} onClick={() => onChange(addDayWindow(draft, d))} style={{ ...linkBtn, minHeight: isMobile ? 44 : undefined }}>{pt ? '+ Outro horário' : '+ Another window'}</button>
              <button data-agx-write type="button" data-agent-copy={d} onClick={() => { setCopyOpen(copyOpen === d ? null : d); setCopyTo(new Set()) }} style={{ ...linkBtn, minHeight: isMobile ? 44 : undefined }}>{pt ? 'Copiar para…' : 'Copy to…'}</button>
              {!day!.allDay && <button data-agx-write type="button" data-agent-allday={d} onClick={() => onChange(setDayAllDay(draft, d))} style={{ ...linkBtn, minHeight: isMobile ? 44 : undefined }}>{pt ? 'Dia inteiro' : 'All day'}</button>}
              {day!.maxDailyPct === undefined && !capOpen.has(d) && <button data-agx-write type="button" data-agent-cap-open={d} onClick={() => setCapOpen(s => toggleSet(s, d))} style={{ ...linkBtn, color: 'var(--text-secondary)', minHeight: isMobile ? 44 : undefined }}>{pt ? 'Teto do dia…' : 'Daily ceiling…'}</button>}
            </div>}
            {on && (day!.maxDailyPct !== undefined || capOpen.has(d)) && <label data-agent-day-cap={d} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12, color: 'var(--text-secondary)' }}>
              {pt ? 'Gastar no máximo' : 'Spend at most'}
              <input data-agx-write type="number" inputMode="decimal" min={1} max={100} step={1} placeholder="—" aria-label={`${DAY_LONG[d][lang]} · ${pt ? 'teto do dia (% da semana)' : 'daily ceiling (% of the week)'}`}
                value={day!.maxDailyPct ?? ''} onChange={e => { const v = e.target.value.trim(); onChange(setDailyCap(draft, d, v === '' ? undefined : Number(v))) }}
                style={{ width: 64, height: isMobile ? 44 : 30, padding: '0 8px', borderRadius: 8, border: `1px solid ${LINE}`, background: 'var(--ag-tint-3)', color: 'var(--text-primary)', fontFamily: 'inherit', fontSize: isMobile ? 16 : 12.5, boxSizing: 'border-box' }} />
              {pt ? '% da semana neste dia' : '% of the week on this day'}
            </label>}
          </div>
          {copyOpen === d && on && <div data-agent-copy-panel={d} style={{ gridColumn: '1 / -1', marginTop: 2, padding: 10, borderRadius: 'var(--radius-lg, 10px)', background: 'var(--ag-tint-2)' }}>
            <div style={{ color: 'var(--text-secondary)', marginBottom: 8 }}>{pt ? 'Copiar' : 'Copy'} {rows.map(w => `${w.from}–${w.to}`).join(pt ? ' e ' : ' and ')} {pt ? 'para:' : 'to:'}</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {AGENT_DAYS.filter(x => x !== d).map(x => <DayChip key={x} day={x} on={copyTo.has(x)} onClick={() => setCopyTo(s => toggleSet(s, x))} lang={lang} isMobile={isMobile} data={{ 'data-copy-target': x }} />)}
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <button data-agx-write type="button" data-agent-copy-ok disabled={copyTo.size === 0} onClick={() => { onChange(copyDayTo(draft, d, AGENT_DAYS.filter(x => copyTo.has(x)))); setCopyOpen(null) }}
                style={{ ...small, background: 'var(--anthropic-orange)', borderColor: 'var(--anthropic-orange)', color: '#000', fontWeight: 650, opacity: copyTo.size ? 1 : 0.5 }}>{pt ? 'Copiar' : 'Copy'}</button>
              <button type="button" onClick={() => setCopyOpen(null)} style={{ ...small, color: 'var(--text-secondary)' }}>{pt ? 'Cancelar' : 'Cancel'}</button>
            </div>
          </div>}
        </div>
      })}
    </div>
  </div>
}
