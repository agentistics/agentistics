/**
 * overviewScope.ts — PURE. The figures the Overview's "scoreboard" draws that `computeDerivedStats`
 * does not: agent hours per day and per assistant, the weekday × hour grid, the board's deliveries
 * in the period, and the same numbers for the period right before it.
 */
import { addDays, differenceInCalendarDays, format, parseISO, subDays } from 'date-fns'
import { sessionTokenTotal, type SessionMeta } from '@agentistics/core'

/** One thing the board concluded (`GET /api/tasks/deliveries`). */
export interface Delivery { at: string; title: string; task: string }

export interface Racer { harness: string; hours: number; sessions: number; tokens: number }

export interface Range { start: Date; end: Date }

/** A guard against a corrupt date, not a product limit. */
const MAX_DAYS = 3660

export const dayKey = (d: Date): string => format(d, 'yyyy-MM-dd')

/**
 * ESTIMATE of the hours an assistant was at work, per local day. A session's `active_minutes` is a
 * lifetime figure (nothing records it per day), so it is shared across the session's days in
 * proportion to their messages, and no day counts more than the clock hours it had activity in.
 * Sessions running at the same time add up, so a day can exceed 24 h.
 */
export function agentMinutesByDay(s: SessionMeta): Map<string, number> {
  const out = new Map<string, number>()
  const active = s.active_minutes ?? 0
  if (active <= 0) return out
  const days = Object.entries(s.daily ?? {}).filter(([, d]) => d.messages > 0)
  if (days.length === 0) {
    if (s.start_time) out.set(dayKey(new Date(s.start_time)), Math.min(active, 24 * 60))
    return out
  }
  const total = days.reduce((n, [, d]) => n + d.messages, 0)
  for (const [key, d] of days) {
    const cap = (d.hours ? Object.keys(d.hours).length : 24) * 60
    out.set(key, Math.min((active * d.messages) / total, cap))
  }
  return out
}

/** Change against the period before, in percent. `null` when there is nothing to compare with. */
export const delta = (now: number, before: number | undefined | null): number | null =>
  before && before > 0 ? ((now - before) / before) * 100 : null

/** The day counts the period buttons are named after. */
const PRESET_DAYS: Record<string, number> = { '7d': 7, '30d': 30, '90d': 90 }

/**
 * The window that ends the day before `range` begins: as long as the period's own name ("30d" is
 * compared with 30 days), otherwise as many calendar days as `range` covers. `null` for an unbounded
 * range ("all time" starts at the epoch), which has nothing before it.
 */
export function previousRange(range: Range, preset?: string): { start: string; end: string; days: number } | null {
  if (range.start.getTime() <= 0) return null
  const days = (preset ? PRESET_DAYS[preset] : undefined) ?? Math.max(1, differenceInCalendarDays(range.end, range.start) + 1)
  return { start: dayKey(subDays(range.start, days)), end: dayKey(subDays(range.start, 1)), days }
}

export const deliveriesBetween = (all: readonly Delivery[], from: string, to: string): Delivery[] =>
  all.filter(x => { const k = dayKey(new Date(x.at)); return k >= from && k <= to })

export function deliveriesByTask(done: readonly Delivery[]): { task: string; count: number }[] {
  const by = new Map<string, number>()
  for (const x of done) by.set(x.task, (by.get(x.task) ?? 0) + 1)
  return [...by].map(([task, count]) => ({ task, count })).sort((a, b) => b.count - a.count)
}

export interface AgentHours {
  /** Every day of the window, so a day off reads as a day off instead of a missing point. */
  days: string[]
  hours: number
  hoursByDay: { date: string; value: number; sessions: number; tools: number }[]
  best: { date: string; value: number }
  /** Monday-first weekday × local hour message counts. */
  cells: number[][]
  racers: Racer[]
}

/**
 * @param sessions the period's sessions (already filtered)
 * @param raw the unsliced sessions by id — a filtered copy may have lost its per-day split
 */
export function agentHours(sessions: readonly SessionMeta[], raw: ReadonlyMap<string, SessionMeta>, range: Range): AgentHours {
  const bounded = range.start.getTime() > 0
  const from = bounded ? dayKey(range.start) : '0000'
  const to = dayKey(range.end)
  const byDay = new Map<string, number>()
  const racers = new Map<string, Racer>()
  const cells = Array.from({ length: 7 }, () => new Array<number>(24).fill(0))
  for (const s of sessions) {
    const full = raw.get(s.session_id) ?? s
    const h = full.harness ?? 'claude'
    const r = racers.get(h) ?? { harness: h, hours: 0, sessions: 0, tokens: 0 }
    r.sessions++
    r.tokens += sessionTokenTotal(s) ?? 0
    for (const [d, min] of agentMinutesByDay(full)) {
      if (d < from || d > to) continue
      r.hours += min / 60
      byDay.set(d, (byDay.get(d) ?? 0) + min / 60)
    }
    racers.set(h, r)
    for (const [d, u] of Object.entries(full.daily ?? {})) {
      if (d < from || d > to || !u.hours) continue
      const week = (parseISO(d).getDay() + 6) % 7
      for (const [hour, n] of Object.entries(u.hours)) cells[week]![Number(hour)]! += n
    }
  }

  const days: string[] = []
  const firstKey = bounded ? from : [...byDay.keys()].sort()[0] ?? to
  for (let d = parseISO(firstKey); dayKey(d) <= to && days.length < MAX_DAYS; d = addDays(d, 1)) days.push(dayKey(d))
  const hoursByDay = days.map(date => ({ date, value: Math.round(byDay.get(date) ?? 0), sessions: 0, tools: 0 }))
  const hours = [...byDay.values()].reduce((a, b) => a + b, 0)
  const best = hoursByDay.reduce((a, b) => (b.value > a.value ? b : a), hoursByDay[0] ?? { date: to, value: 0, sessions: 0, tools: 0 })
  return {
    days, hours, hoursByDay, best: { date: best.date, value: best.value }, cells,
    racers: [...racers.values()].sort((a, b) => b.hours - a.hours || b.sessions - a.sessions),
  }
}

/** The folder a worktree belongs to: `…/repo/.worktrees/x` and `…/repo/.claude/worktrees/x` are `…/repo`. */
export const projectRoot = (path: string): string => path.split('/.claude/worktrees/')[0]!.split('/.worktrees/')[0]!

export interface ProjectGroup { sessions: number; messages: number; tools: number; paths: string[] }

/** Several folders of one project (its worktrees) read as one, keyed by the project's own folder. */
export function groupProjects(stats: Record<string, { sessions: number; messages: number; tools: number }>): Record<string, ProjectGroup> {
  const out: Record<string, ProjectGroup> = {}
  for (const [path, p] of Object.entries(stats)) {
    const o = out[projectRoot(path)] ??= { sessions: 0, messages: 0, tools: 0, paths: [] }
    o.sessions += p.sessions
    o.messages += p.messages
    o.tools += p.tools
    o.paths.push(path)
  }
  return out
}

/** `null` = still asking; `'unavailable'` = the board did not answer (never drawn as zero). */
export type Deliveries = readonly Delivery[] | null | 'unavailable'

export interface PreviousTotals {
  /** `YYYY-MM-DD` bounds and length of the window before. */
  start: string
  end: string
  days: number
  filteredSessions: readonly SessionMeta[]
  totalSessions: number
  totalMessages: number
  totalToolCalls: number
}

/**
 * Everything the scoreboard draws: the period on screen beside the one right before it (`before`,
 * `null` for "all time" or "running now"), with the board's deliveries.
 */
export function buildOverviewScope(o: {
  sessions: readonly SessionMeta[]
  filteredSessions: readonly SessionMeta[]
  heatmap: readonly { date: string; value: number; sessions: number }[]
  range: Range
  before: PreviousTotals | null
  deliveries: Deliveries
}) {
  const raw = new Map(o.sessions.map(s => [s.session_id, s]))
  const now = agentHours(o.filteredSessions, raw, o.range)
  const b = o.before
  const prev = b && {
    days: b.days,
    hours: agentHours(b.filteredSessions, raw, {
      start: new Date(`${b.start}T00:00:00`), end: new Date(`${b.end}T23:59:59`),
    }).hours,
    sessions: b.totalSessions, messages: b.totalMessages, tools: b.totalToolCalls,
  }

  let delivered: { count: number; previous: number | null; byTask: { task: string; count: number }[]; series: number[] } | null = null
  if (o.deliveries !== null && o.deliveries !== 'unavailable') {
    const from = o.range.start.getTime() > 0 ? dayKey(o.range.start) : '0000'
    const done = deliveriesBetween(o.deliveries, from, dayKey(o.range.end))
    const perDay = new Map<string, number>()
    for (const x of done) {
      const k = dayKey(new Date(x.at))
      perDay.set(k, (perDay.get(k) ?? 0) + 1)
    }
    delivered = {
      count: done.length,
      previous: b ? deliveriesBetween(o.deliveries, b.start, b.end).length : null,
      byTask: deliveriesByTask(done),
      series: now.days.map(d => perDay.get(d) ?? 0),
    }
  }

  const heat = new Map(o.heatmap.map(h => [h.date, h]))
  const series = {
    sessions: now.days.map(d => heat.get(d)?.sessions ?? 0),
    messages: now.days.map(d => heat.get(d)?.value ?? 0),
  }
  return { ...now, prev, delivered, deliveries: o.deliveries, series }
}

export type OverviewScope = ReturnType<typeof buildOverviewScope>

/** A figure with the UI language's thousands separator. */
export const nInt = (n: number, lang: 'pt' | 'en'): string => Math.round(n).toLocaleString(lang === 'pt' ? 'pt-BR' : 'en-US')

export const nDec = (n: number, lang: 'pt' | 'en'): string =>
  n.toLocaleString(lang === 'pt' ? 'pt-BR' : 'en-US', { maximumFractionDigits: 1 })

/** "17 dez" / "Dec 17"; the year only when asked (a window that crosses one). */
export function dayShort(iso: string, lang: 'pt' | 'en', withYear = false): string {
  const text = parseISO(iso).toLocaleDateString(lang === 'pt' ? 'pt-BR' : 'en-US', {
    day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}),
  })
  return lang === 'pt' ? text.replace(/\./g, '').replace(/ de /g, ' ') : text
}
