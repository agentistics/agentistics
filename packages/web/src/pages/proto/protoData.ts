/**
 * PROTOTYPE ONLY (branch never merged). The figures the proposals draw that the app does not derive
 * today: agent hours per day and per assistant, the comparison with the period before, deliveries.
 * Everything else comes from the app's own `derived`.
 */
import { useEffect, useMemo, useState } from 'react'
import { addDays, format, parseISO, subDays } from 'date-fns'
import { sessionTokenTotal, type SessionMeta } from '@agentistics/core'
import type { ControlSession } from '@agentistics/tui/control/session-fleet'
import type { AppContext } from '../../lib/app-context'
import { getDateRangeFilter, useDerivedStats } from '../../hooks/useData'

const day = (d: Date) => format(d, 'yyyy-MM-dd')
export const nInt = (n: number) => Math.round(n).toLocaleString('pt-BR')
export const nDec = (n: number, max = 1) => n.toLocaleString('pt-BR', { maximumFractionDigits: max })
/** "17 dez" */
export const dayShort = (iso: string) =>
  parseISO(iso).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' }).replace('.', '').replace(' de ', ' ')

/**
 * Hours an assistant was at work, per local day. A session's active time is a lifetime figure, so it is
 * shared across its days by messages and a day never counts more than the clock hours it had activity in.
 */
export function agentMinutesByDay(s: SessionMeta): Map<string, number> {
  const out = new Map<string, number>()
  const active = s.active_minutes ?? 0
  if (active <= 0) return out
  const days = Object.entries(s.daily ?? {}).filter(([, d]) => d.messages > 0)
  if (days.length === 0) {
    if (s.start_time) out.set(day(new Date(s.start_time)), Math.min(active, 24 * 60))
    return out
  }
  const total = days.reduce((n, [, d]) => n + d.messages, 0)
  for (const [key, d] of days) {
    const cap = (d.hours ? Object.keys(d.hours).length : 24) * 60
    out.set(key, Math.min((active * d.messages) / total, cap))
  }
  return out
}

export interface Delivery { at: string; title: string; task: string }
export interface Racer { harness: string; hours: number; sessions: number; tokens: number }

function useJson<T>(url: string): T | null {
  const [v, set] = useState<T | null>(null)
  useEffect(() => {
    let on = true
    fetch(url).then(r => (r.ok ? r.json() : null)).then(j => { if (on) set(j as T | null) }).catch(() => {})
    return () => { on = false }
  }, [url])
  return v
}

/** Deliveries concluded on the board (a snapshot file: the prototype does not read the live board). */
export const useDeliveries = () => useJson<Delivery[]>('/proto-data/concluded.json')

/** The period on screen (the app's own date filter) with the one right before it. */
export function useScope(ctx: AppContext) {
  const deliveries = useDeliveries()
  const { filters } = ctx
  const range = useMemo(() => getDateRangeFilter(filters.dateRange, filters.customStart, filters.customEnd),
    [filters.dateRange, filters.customStart, filters.customEnd])
  const bounded = range.start.getTime() > 0
  const spanDays = bounded ? Math.max(1, Math.round((range.end.getTime() - range.start.getTime()) / 86_400_000)) : 0
  const prevEnd = day(subDays(range.start, 1))
  const prevStart = day(subDays(range.start, spanDays))
  const prevFilters = useMemo(() => bounded
    ? { ...filters, dateRange: 'all' as const, customStart: prevStart, customEnd: prevEnd }
    : filters, [filters, bounded, prevStart, prevEnd])
  const prev = useDerivedStats(ctx.data, prevFilters)

  return useMemo(() => {
    const raw = new Map(ctx.data.sessions.map(s => [s.session_id, s]))
    const from = bounded ? day(range.start) : '0000'
    const to = day(range.end)
    const byDay = new Map<string, number>()
    const racers = new Map<string, Racer>()
    const byDayHarness = new Map<string, Record<string, number>>()
    const cells = Array.from({ length: 7 }, () => new Array<number>(24).fill(0))
    for (const s of ctx.derived.filteredSessions) {
      const full = raw.get(s.session_id) ?? s
      const h = full.harness ?? 'claude'
      const r = racers.get(h) ?? { harness: h, hours: 0, sessions: 0, tokens: 0 }
      r.sessions++
      r.tokens += sessionTokenTotal(s) ?? 0
      for (const [d, min] of agentMinutesByDay(full)) {
        if (d < from || d > to) continue
        r.hours += min / 60
        byDay.set(d, (byDay.get(d) ?? 0) + min / 60)
        const row = byDayHarness.get(d) ?? {}
        row[h] = (row[h] ?? 0) + min / 60
        byDayHarness.set(d, row)
      }
      racers.set(h, r)
      for (const [d, u] of Object.entries(full.daily ?? {})) {
        if (d < from || d > to || !u.hours) continue
        const week = (parseISO(d).getDay() + 6) % 7
        for (const [hour, n] of Object.entries(u.hours)) cells[week]![+hour]! += n
      }
    }
    let prevHours = 0
    if (bounded) for (const s of ctx.data.sessions) for (const [d, min] of agentMinutesByDay(s)) if (d >= prevStart && d <= prevEnd) prevHours += min / 60

    // Every day of the window, so a day off reads as a day off instead of a missing point.
    const days: string[] = []
    const first = bounded ? range.start : parseISO([...byDay.keys()].sort()[0] ?? to)
    for (let d = first; day(d) <= to && days.length < 500; d = addDays(d, 1)) days.push(day(d))
    const hoursByDay = days.map(date => ({ date, value: Math.round(byDay.get(date) ?? 0), sessions: 0, tools: 0 }))
    const hours = [...byDay.values()].reduce((a, b) => a + b, 0)
    const best = hoursByDay.reduce((a, b) => (b.value > a.value ? b : a), hoursByDay[0] ?? { date: to, value: 0, sessions: 0, tools: 0 })
    const heat = new Map(ctx.derived.heatmapData.map(h => [h.date, h]))

    const doneIn = (a: string, b: string) => (deliveries ?? []).filter(x => { const k = day(new Date(x.at)); return k >= a && k <= b })
    const done = doneIn(from, to)
    const doneByDay = new Map<string, number>()
    for (const x of done) { const k = day(new Date(x.at)); doneByDay.set(k, (doneByDay.get(k) ?? 0) + 1) }
    const byTask = new Map<string, Delivery[]>()
    for (const x of done) byTask.set(x.task, [...(byTask.get(x.task) ?? []), x])

    // Several folders of one project (its worktrees) read as one project, under the name people use.
    const projects: Record<string, { sessions: number; messages: number; tools: number }> = {}
    for (const [path, p] of Object.entries(ctx.derived.projectStats)) {
      const name = projectOf(path)
      const o = projects[name] ??= { sessions: 0, messages: 0, tools: 0 }
      o.sessions += p.sessions; o.messages += p.messages; o.tools += p.tools
    }

    return {
      projects: Object.fromEntries(Object.entries(projects).sort((a, b) => b[1].sessions - a[1].sessions).slice(0, 10)),
      bounded, days, hours, hoursByDay, best, cells,
      stacked: days.map(date => ({ date, ...(byDayHarness.get(date) ?? {}) }) as Record<string, number | string>),
      racers: [...racers.values()].sort((a, b) => b.hours - a.hours || b.sessions - a.sessions),
      done, doneReady: deliveries !== null,
      doneTasks: [...byTask.entries()].map(([task, items]) => ({ task, count: items.length })).sort((a, b) => b.count - a.count),
      series: {
        done: days.map(d => doneByDay.get(d) ?? 0),
        hours: hoursByDay.map(d => d.value),
        sessions: days.map(d => heat.get(d)?.sessions ?? 0),
        messages: days.map(d => heat.get(d)?.value ?? 0),
        cost: days.map(d => Object.values(ctx.derived.apiCostByDay.days).reduce((n, h) => n + (h?.[d]?.costUSD ?? 0), 0)),
      },
      prev: bounded ? {
        hours: prevHours, sessions: prev?.totalSessions ?? 0, messages: prev?.totalMessages ?? 0,
        tools: prev?.totalToolCalls ?? 0, cost: prev?.totalCostUSD ?? 0,
        tokens: prev ? prev.tokenTotals : null, done: doneIn(prevStart, prevEnd).length,
      } : null,
    }
  }, [ctx.data, ctx.derived, deliveries, prev, bounded, range, prevStart, prevEnd])
}
export type Scope = ReturnType<typeof useScope>

/** Change against the period before, in percent. `null` when there is nothing to compare with. */
export const delta = (now: number, before: number | undefined | null): number | null =>
  before && before > 0 ? ((now - before) / before) * 100 : null

// ── The fleet, from a snapshot: the prototype never touches the live sessions ──

interface SnapshotRow {
  id: string; status: string; activity: string | null; harness: string; cwd: string
  label: string | null; task: string | null; conversationId: string | null
}
export interface ProtoRow { session: ControlSession; endMs: number | null; time: string | null; running: boolean }

export function ago(ms: number, now = Date.now()): string {
  const min = Math.max(1, Math.round((now - ms) / 60_000))
  if (min < 60) return `${min} min`
  if (min < 60 * 24) return `${Math.round(min / 60)} h`
  return `${Math.round(min / 1440)} d`
}

const projectOf = (cwd: string) => {
  const base = cwd.split('/.worktrees/')[0]!.split('/.claude/worktrees/')[0]!
  return base.split('/').filter(Boolean).pop() ?? cwd
}

export function useProtoFleet(ctx: AppContext) {
  const snap = useJson<{ sessions: SnapshotRow[] }>('/proto-data/fleet.json')
  return useMemo(() => {
    const byId = new Map(ctx.data.sessions.map(s => [s.session_id, s]))
    const rows: ProtoRow[] = (snap?.sessions ?? []).map(r => {
      const meta = r.conversationId ? byId.get(r.conversationId) : undefined
      const running = r.status === 'running'
      const end = meta?.end_time ? new Date(meta.end_time).getTime() : null
      return {
        running, endMs: end, time: end ? ago(end) : null,
        session: {
          id: r.id, title: r.label || meta?.title || 'Sessão sem nome', harness: r.harness, cwd: r.cwd,
          project: projectOf(r.cwd), task: r.task ?? undefined, conversationId: r.conversationId ?? undefined,
          state: running ? (r.activity === 'working' ? 'working' : 'waiting') : 'exited', stateLabel: '',
        } as unknown as ControlSession,
      }
    })
    const recent = rows.filter(r => !r.running && r.endMs).sort((a, b) => b.endMs! - a.endMs!)
    return {
      ready: snap !== null,
      waiting: rows.filter(r => r.running && r.session.state === 'waiting').sort((a, b) => (b.endMs ?? 0) - (a.endMs ?? 0)),
      working: rows.filter(r => r.running && r.session.state === 'working'),
      recent,
    }
  }, [snap, ctx.data.sessions])
}

/** Today alone, through the app's own derivation. */
export function useToday(ctx: AppContext) {
  const deliveries = useDeliveries()
  const filters = useMemo(() => ({ dateRange: 'today' as const, customStart: '', customEnd: '', projects: [], models: [] }), [])
  const d = useDerivedStats(ctx.data, filters)
  return useMemo(() => {
    const today = day(new Date())
    let hours = 0
    for (const s of ctx.data.sessions) hours += (agentMinutesByDay(s).get(today) ?? 0) / 60
    const two = new Map(Array.from({ length: 14 }, (_, i) => [day(subDays(new Date(), 13 - i)), 0] as [string, number]))
    for (const s of ctx.data.sessions) for (const [d, min] of agentMinutesByDay(s)) if (two.has(d)) two.set(d, two.get(d)! + min / 60)
    const fortnight = [...two].map(([date, v]) => ({ date, value: Math.round(v), sessions: 0, tools: 0 }))
    const perHour = new Array<number>(24).fill(0)
    for (const s of ctx.data.sessions) for (const [h, n] of Object.entries(s.daily?.[today]?.hours ?? {})) perHour[+h]! += n
    const projects = Object.entries(d?.projectStats ?? {}).sort((a, b) => b[1].messages - a[1].messages)
      .map(([p]) => projectOf(p)).filter((p, i, all) => all.indexOf(p) === i)
    return {
      fortnight,
      hours, perHour, projects, sessions: d?.totalSessions ?? 0, messages: d?.totalMessages ?? 0, cost: d?.totalCostUSD ?? 0,
      done: (deliveries ?? []).filter(x => day(new Date(x.at)) === today).length, hourMeta: d?.hourMeta, hourCounts: d?.hourCounts,
    }
  }, [d, deliveries, ctx.data.sessions])
}
