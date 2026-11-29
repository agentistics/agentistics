/**
 * agentScheduleGrid.ts — PURE. The two faces of ONE agent schedule draft (CONTAS.AGENDA-GRADE):
 * the "Grade" (7 days × 24 hours, painted) and the "Digitar" list (typed windows per day). Both tabs
 * read and write only the `AgentSchedule` the drawer holds, so what is painted in one is what is
 * typed in the other — there is no second copy to keep in sync.
 *
 * The model is the core one (`@agentistics/core` `agentSchedule.ts`): a day's windows, `to <= from`
 * crossing midnight into the NEXT day, "23:59" meaning the end of the day, `allDay` for the whole
 * calendar day. The grid shows a window's after-midnight tail on the next day's row, exactly where
 * `scheduleVerdict` turns it on.
 */
import { AGENT_DAYS, type AgentDay, type AgentDaySchedule, type AgentSchedule, type AgentWindow } from '@agentistics/core'

type Lang = 'pt' | 'en'
/** A [start, end) range in minutes of one calendar day, 0..1440. */
export type Range = readonly [number, number]

const DAY_MIN = 1440
export const DEFAULT_FROM = '09:00'
export const DEFAULT_TO = '18:00'

const mins = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))
/** The end of a window: "23:59" is the end of the day. */
const endMins = (hhmm: string): number => (hhmm === '23:59' ? DAY_MIN : mins(hhmm))
const pad = (n: number) => String(n).padStart(2, '0')
/** Minutes → "HH:MM"; the end of the day (1440) is "23:59" — the model has no "24:00". */
export const fmtMinutes = (m: number): string => (m >= DAY_MIN ? '23:59' : `${pad(Math.floor(m / 60))}:${pad(m % 60)}`)

/** Sorted, merged, non-empty ranges. */
export function normRanges(rs: readonly Range[]): Range[] {
  const a = rs.filter(r => r[1] > r[0]).map(r => [r[0], r[1]] as [number, number]).sort((x, y) => x[0] - y[0])
  const out: [number, number][] = []
  for (const r of a) {
    const l = out[out.length - 1]
    if (l && r[0] <= l[1]) l[1] = Math.max(l[1], r[1])
    else out.push(r)
  }
  return out
}
const addRange = (rs: readonly Range[], a: number, b: number) => normRanges([...rs, [a, b]])
const subRange = (rs: readonly Range[], a: number, b: number) =>
  normRanges(rs.flatMap(r => (r[1] <= a || r[0] >= b ? [r] : [[r[0], Math.min(r[1], a)] as Range, [Math.max(r[0], b), r[1]] as Range])))

/** One day, as the grid sees it: its own part of the calendar day, and how far its overnight window runs into tomorrow. */
export interface DayLayout { own: Range[]; tail: number }

export function dayLayout(day: AgentDaySchedule | undefined): DayLayout {
  if (!day) return { own: [], tail: 0 }
  if (day.allDay) return { own: [[0, DAY_MIN]], tail: 0 }
  const own: Range[] = []
  let tail = 0
  for (const w of day.windows) {
    if (!/^\d\d:\d\d$/.test(w.from) || !/^\d\d:\d\d$/.test(w.to) || w.from === w.to) continue
    const f = mins(w.from), t = endMins(w.to)
    if (t > f) own.push([f, t])
    else { own.push([f, DAY_MIN]); tail = Math.max(tail, t) }
  }
  return { own: normRanges(own), tail }
}

const prevIdx = (i: number) => (i + 6) % 7
const nextIdx = (i: number) => (i + 1) % 7

/** Every range that is ON in each calendar day (Monday first): the day's own windows plus yesterday's overnight tail. */
export function dayCoverage(s: AgentSchedule): Range[][] {
  const lay = AGENT_DAYS.map(d => dayLayout(s.days[d]))
  return lay.map((l, i) => {
    const t = lay[prevIdx(i)]!.tail
    return normRanges(t > 0 ? [...l.own, [0, t]] : l.own)
  })
}

/** How much of one hour cell is on, and where: `on` 0..1 plus the first/last covered minute inside it (for a partial fill). */
export interface CellFill { on: number; start: number; end: number }
export function cellFill(ranges: readonly Range[], hour: number): CellFill {
  const a = hour * 60, b = a + 60
  let covered = 0, start = 60, end = 0
  for (const r of ranges) {
    const lo = Math.max(r[0], a), hi = Math.min(r[1], b)
    if (hi > lo) { covered += hi - lo; start = Math.min(start, lo - a); end = Math.max(end, hi - a) }
  }
  return { on: covered / 60, start: covered ? start : 0, end: covered ? end : 0 }
}

/** The 7×24 grid: `fill[day][hour]` from 0 (off) to 1 (the whole hour on). */
export function gridFill(s: AgentSchedule): number[][] {
  return dayCoverage(s).map(rs => Array.from({ length: 24 }, (_, h) => cellFill(rs, h).on))
}

/** A day rebuilt from its layout, keeping its ceiling. `null` = the day leaves the schedule. */
function dayFromLayout(l: DayLayout, base: AgentDaySchedule | undefined): AgentDaySchedule | null {
  if (l.own.length === 0 && l.tail === 0) return null
  const keep = base?.maxDailyPct !== undefined ? { maxDailyPct: base.maxDailyPct } : {}
  if (l.tail === 0 && l.own.length === 1 && l.own[0]![0] === 0 && l.own[0]![1] === DAY_MIN) {
    return { windows: [{ from: '00:00', to: '23:59' }], ...keep, allDay: true }
  }
  const last = l.own.length - 1
  const windows: AgentWindow[] = l.own.map((r, i) => ({
    from: fmtMinutes(r[0]),
    to: i === last && r[1] === DAY_MIN && l.tail > 0 ? fmtMinutes(l.tail) : fmtMinutes(r[1]),
  }))
  return { windows, ...keep }
}

/** Days written back in the display order, so two drafts with the same content compare equal. */
export function withDays(s: AgentSchedule, days: Partial<Record<AgentDay, AgentDaySchedule | null>>): AgentSchedule {
  const out: Partial<Record<AgentDay, AgentDaySchedule>> = {}
  for (const d of AGENT_DAYS) {
    const v = d in days ? days[d] : s.days[d]
    if (v) out[d] = v
  }
  return { ...s, days: out }
}

/**
 * Paint (`on`) or erase one hour cell of the grid. Only the days whose layout actually changed are
 * rewritten; erasing an hour that belongs to yesterday's overnight window shortens THAT window, and
 * erasing the last hour of a day hands its overnight tail to tomorrow, so what stays painted on
 * screen is exactly what stays on.
 */
export function paintCell(s: AgentSchedule, dayIdx: number, hour: number, on: boolean): AgentSchedule {
  const a = hour * 60, b = a + 60
  const lay = AGENT_DAYS.map(d => dayLayout(s.days[d]))
  const cov = dayCoverage(s)[dayIdx]!
  const fill = cellFill(cov, hour).on
  if (on ? fill >= 1 : fill === 0) return s
  const touched = new Set<number>()
  const cur = lay[dayIdx]!
  if (on) {
    cur.own = addRange(cur.own, a, b)
    touched.add(dayIdx)
  } else {
    const before = cur.own
    cur.own = subRange(cur.own, a, b)
    if (cur.own.length !== before.length || cur.own.some((r, i) => r[0] !== before[i]![0] || r[1] !== before[i]![1])) touched.add(dayIdx)
    const p = prevIdx(dayIdx), prev = lay[p]!
    if (prev.tail > a) {
      if (prev.tail > b) cur.own = addRange(cur.own, b, prev.tail)
      prev.tail = a
      touched.add(p); touched.add(dayIdx)
    }
    // The day no longer reaches midnight: its overnight tail becomes tomorrow's own hours.
    if (cur.tail > 0 && !cur.own.some(r => r[1] === DAY_MIN)) {
      const n = nextIdx(dayIdx)
      lay[n]!.own = addRange(lay[n]!.own, 0, cur.tail)
      cur.tail = 0
      touched.add(n)
    }
  }
  const patch: Partial<Record<AgentDay, AgentDaySchedule | null>> = {}
  for (const i of touched) patch[AGENT_DAYS[i]!] = dayFromLayout(lay[i]!, s.days[AGENT_DAYS[i]!])
  return withDays(s, patch)
}

/** Whether the cell is fully on — the mode a drag starts in is the opposite of the first cell. */
export function cellOn(s: AgentSchedule, dayIdx: number, hour: number): boolean {
  return cellFill(dayCoverage(s)[dayIdx]!, hour).on >= 1
}

export type GridPreset = 'weekdays' | 'everyday' | 'clear'
export function applyPreset(s: AgentSchedule, p: GridPreset): AgentSchedule {
  const days: Partial<Record<AgentDay, AgentDaySchedule | null>> = {}
  AGENT_DAYS.forEach((d, i) => {
    const keep = s.days[d]?.maxDailyPct !== undefined ? { maxDailyPct: s.days[d]!.maxDailyPct } : {}
    const on = p === 'everyday' || (p === 'weekdays' && i < 5)
    days[d] = on ? { windows: [{ from: DEFAULT_FROM, to: DEFAULT_TO }], ...keep } : null
  })
  return withDays(s, days)
}

/** "Semana de uma vez": the same window on every chosen day (replacing what they had, keeping each day's ceiling). */
export function applyWeek(s: AgentSchedule, targets: readonly AgentDay[], from: string, to: string): AgentSchedule {
  const days: Partial<Record<AgentDay, AgentDaySchedule | null>> = {}
  for (const d of targets) days[d] = normalizeDay({ windows: [{ from, to }], ...(s.days[d]?.maxDailyPct !== undefined ? { maxDailyPct: s.days[d]!.maxDailyPct } : {}) })
  return withDays(s, days)
}

/** "Copiar para…": the day's windows, whole-day flag and ceiling onto each chosen day. */
export function copyDayTo(s: AgentSchedule, from: AgentDay, targets: readonly AgentDay[]): AgentSchedule {
  const src = s.days[from]
  if (!src) return s
  const days: Partial<Record<AgentDay, AgentDaySchedule | null>> = {}
  for (const d of targets) if (d !== from) days[d] = { windows: src.windows.map(w => ({ ...w })), ...(src.maxDailyPct !== undefined ? { maxDailyPct: src.maxDailyPct } : {}), ...(src.allDay ? { allDay: true } : {}) }
  return withDays(s, days)
}

/** A typed single 00:00–23:59 window IS the whole day ("Dia inteiro"), as painting all 24 hours is. */
export function normalizeDay(day: AgentDaySchedule): AgentDaySchedule {
  if (!day.allDay && day.windows.length === 1 && day.windows[0]!.from === '00:00' && day.windows[0]!.to === '23:59') return { ...day, allDay: true }
  return day
}

/** The windows the Digitar tab shows for a day: an all-day day is 00:00–23:59, whatever older windows it keeps. */
export function dayRows(day: AgentDaySchedule | undefined): AgentWindow[] {
  if (!day) return []
  if (day.allDay) return [{ from: '00:00', to: '23:59' }]
  return day.windows
}

/** Edit one typed window. An all-day day first becomes its one 00:00–23:59 window. */
export function setDayWindow(s: AgentSchedule, d: AgentDay, index: number, patch: Partial<AgentWindow>): AgentSchedule {
  const day = s.days[d]
  if (!day) return s
  const { allDay: _drop, ...rest } = day
  const windows = dayRows(day).map((w, i) => (i === index ? { ...w, ...patch } : { ...w }))
  const next = normalizeDay({ ...rest, windows })
  return withDays(s, { [d]: next })
}

/** Remove one typed window; the last one gone takes the day out of the schedule ("Não usa"). */
export function removeDayWindow(s: AgentSchedule, d: AgentDay, index: number): AgentSchedule {
  const day = s.days[d]
  if (!day) return s
  const windows = dayRows(day).filter((_, i) => i !== index)
  if (windows.length === 0) return withDays(s, { [d]: null })
  const { allDay: _drop, ...rest } = day
  return withDays(s, { [d]: normalizeDay({ ...rest, windows: windows.map(w => ({ ...w })) }) })
}

/** "+ Outro horário": after the last window (the existing rule: from its end to 23:00, else 09:00–18:00). */
export function addDayWindow(s: AgentSchedule, d: AgentDay): AgentSchedule {
  const day = s.days[d]
  if (!day) return s
  const rows = dayRows(day).map(w => ({ ...w }))
  const last = rows[rows.length - 1]
  const next: AgentWindow = last && last.to < '23:00' && last.to > last.from ? { from: last.to, to: '23:00' } : { from: DEFAULT_FROM, to: DEFAULT_TO }
  const { allDay: _drop, ...rest } = day
  return withDays(s, { [d]: { ...rest, windows: [...rows, next] } })
}

/** The day switch in the Digitar list: off removes the day, on adds 09:00–18:00. */
export function setDayOn(s: AgentSchedule, d: AgentDay, on: boolean): AgentSchedule {
  if (on === !!s.days[d]) return s
  return withDays(s, { [d]: on ? { windows: [{ from: DEFAULT_FROM, to: DEFAULT_TO }] } : null })
}

/** "Dia inteiro" from the list: the whole day, keeping the ceiling. */
export function setDayAllDay(s: AgentSchedule, d: AgentDay): AgentSchedule {
  const day = s.days[d]
  return withDays(s, { [d]: { windows: [{ from: '00:00', to: '23:59' }], ...(day?.maxDailyPct !== undefined ? { maxDailyPct: day.maxDailyPct } : {}), allDay: true } })
}

/**
 * A typed time → "HH:MM", or null. Accepts "9", "09", "930", "0930", "9:30", "09:30". "24:00" is
 * read as the end of the day ("23:59"); nothing past it exists.
 */
export function parseTimeText(t: string): string | null {
  const m = /^(\d{1,2})(?::?(\d{2}))?$/.exec(t.trim())
  if (!m) return null
  const h = Number(m[1]), mi = Number(m[2] ?? 0)
  if (h === 24 && mi === 0) return '23:59'
  if (h > 23 || mi > 59) return null
  return `${pad(h)}:${pad(mi)}`
}

const DAY_LC: Record<AgentDay, { pt: string; en: string }> = {
  mon: { pt: 'segunda', en: 'Monday' }, tue: { pt: 'terça', en: 'Tuesday' }, wed: { pt: 'quarta', en: 'Wednesday' },
  thu: { pt: 'quinta', en: 'Thursday' }, fri: { pt: 'sexta', en: 'Friday' }, sat: { pt: 'sábado', en: 'Saturday' }, sun: { pt: 'domingo', en: 'Sunday' },
}

/** The "Resumo" sentence both tabs show: "segunda a sexta, das 09:00 às 18:00 · domingo, dia inteiro." */
export function scheduleSentence(s: AgentSchedule, lang: Lang): string {
  const pt = lang === 'pt'
  const groups: { text: string; first: number; last: number }[] = []
  AGENT_DAYS.forEach((d, i) => {
    const day = s.days[d]
    if (!day) return
    const rows = dayRows(day)
    const text = day.allDay ? (pt ? 'dia inteiro' : 'all day')
      : rows.length === 0 ? (pt ? 'sem horário' : 'no hours')
        : (pt ? 'das ' : 'from ') + rows.map(w => (pt ? `${w.from} às ${w.to}` : `${w.from} to ${w.to}`)).join(pt ? ' e das ' : ' and from ')
    const g = groups[groups.length - 1]
    if (g && g.text === text && g.last === i - 1) g.last = i
    else groups.push({ text, first: i, last: i })
  })
  if (!groups.length) return pt ? 'nenhum dia — os agentes não usam esta conta.' : 'no day — agents do not use this account.'
  const name = (i: number) => DAY_LC[AGENT_DAYS[i]!][lang]
  return groups.map(g => {
    const days = g.first === g.last ? name(g.first)
      : g.last === g.first + 1 ? `${name(g.first)} ${pt ? 'e' : 'and'} ${name(g.last)}`
        : `${name(g.first)} ${pt ? 'a' : 'to'} ${name(g.last)}`
    return `${days}, ${g.text}`
  }).join(' · ') + '.'
}
