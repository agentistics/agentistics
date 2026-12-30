import { describe, expect, test } from 'bun:test'
import type { SessionMeta } from '@agentistics/core'
import {
  agentHours, agentMinutesByDay, dayKey, dayShort, deliveriesBetween, deliveriesByTask, delta, groupProjects, nInt,
  previousRange,
} from './overviewScope'

const session = (over: Partial<SessionMeta>): SessionMeta => ({
  session_id: 's', harness: 'claude', start_time: '2026-12-10T12:00:00', active_minutes: 120, ...over,
}) as SessionMeta

describe('agentMinutesByDay', () => {
  test('a lifetime figure is shared across the days by their messages', () => {
    const out = agentMinutesByDay(session({
      daily: {
        '2026-12-10': { messages: 3, hours: { 9: 1, 10: 2 } },
        '2026-12-11': { messages: 1, hours: { 9: 1 } },
      } as never,
    }))
    expect(out.get('2026-12-10')).toBe(90)
    expect(out.get('2026-12-11')).toBe(30)
  })

  test('a day never counts more than the clock hours it had activity in', () => {
    const out = agentMinutesByDay(session({ active_minutes: 6000, daily: { '2026-12-10': { messages: 1, hours: { 9: 1, 14: 1 } } } as never }))
    expect(out.get('2026-12-10')).toBe(120)
  })

  test('without a per-day split the start day takes it; without active time there is nothing', () => {
    expect([...agentMinutesByDay(session({ daily: undefined }))]).toEqual([['2026-12-10', 120]])
    expect(agentMinutesByDay(session({ active_minutes: undefined })).size).toBe(0)
  })
})

describe('the period before', () => {
  test('is equally long and ends the day before; "all time" has none', () => {
    const range = { start: new Date('2026-12-01T00:00:00'), end: new Date('2026-12-30T23:59:59') }
    expect(previousRange(range)).toEqual({ start: '2026-11-01', end: '2026-11-30', days: 30 })
    expect(previousRange({ start: new Date(0), end: range.end })).toBeNull()
  })

  test('a named period is compared with as many days as its name says', () => {
    // "30d" opens 30 days ago and runs through today: 31 calendar days, compared with 30.
    const thirty = { start: new Date('2026-11-30T00:00:00'), end: new Date('2026-12-30T10:00:00') }
    expect(previousRange(thirty, '30d')).toEqual({ start: '2026-10-31', end: '2026-11-29', days: 30 })
  })

  test('delta is null when there is nothing to compare with', () => {
    expect(delta(12, 10)).toBeCloseTo(20)
    expect(delta(12, 0)).toBeNull()
    expect(delta(12, undefined)).toBeNull()
  })
})

describe('deliveries', () => {
  const all = [
    { at: '2026-12-10T12:00:00', title: 'a', task: 'T' },
    { at: '2026-12-11T12:00:00', title: 'b', task: 'T' },
    { at: '2026-11-01T12:00:00', title: 'c', task: 'U' },
  ]
  test('are cut to the window by local day and counted per task', () => {
    const done = deliveriesBetween(all, '2026-12-01', '2026-12-31')
    expect(done).toHaveLength(2)
    expect(deliveriesByTask(done)).toEqual([{ task: 'T', count: 2 }])
  })
})

describe('agentHours', () => {
  const range = { start: new Date('2026-12-09T00:00:00'), end: new Date('2026-12-12T23:59:59') }
  const a = session({ session_id: 'a', daily: { '2026-12-10': { messages: 1, hours: { 9: 4 } } } as never, active_minutes: 60 })
  const b = session({ session_id: 'b', harness: 'codex', daily: { '2026-12-11': { messages: 1, hours: { 1: 1, 2: 1, 3: 1 } } } as never, active_minutes: 180 })

  test('every day of the window is present, the best day is named, assistants are ranked by hours', () => {
    const out = agentHours([a, b], new Map(), range)
    expect(out.days).toEqual(['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'])
    expect(out.hoursByDay.map(d => d.value)).toEqual([0, 1, 3, 0])
    expect(out.hours).toBe(4)
    expect(out.best).toEqual({ date: '2026-12-11', value: 3 })
    expect(out.racers.map(r => [r.harness, r.hours, r.sessions])).toEqual([['codex', 3, 1], ['claude', 1, 1]])
    // 2026-12-10 is a Thursday → row 3, Monday first.
    expect(out.cells[3]![9]).toBe(4)
  })

  test('the unsliced session is used when the filtered copy lost its per-day split', () => {
    const out = agentHours([session({ session_id: 'a', daily: undefined, start_time: '' })], new Map([['a', a]]), range)
    expect(out.hours).toBe(1)
  })

  test('an unbounded window starts at the first day with activity and is not truncated at its end', () => {
    const old = session({ session_id: 'o', daily: { '2024-01-01': { messages: 1 } } as never })
    const end = new Date('2026-12-12T12:00:00')
    const out = agentHours([old], new Map(), { start: new Date(0), end })
    expect(out.days[0]).toBe('2024-01-01')
    expect(out.days.at(-1)).toBe(dayKey(end))
  })
})

describe('words and names', () => {
  test('worktrees read as their project and keep every path for the filter', () => {
    const p = { sessions: 1, messages: 2, tools: 3 }
    const out = groupProjects({ '/w/repo': p, '/w/repo/.worktrees/a': p, '/w/repo/.claude/worktrees/b': p })
    expect(Object.keys(out)).toEqual(['/w/repo'])
    expect(out['/w/repo']!.sessions).toBe(3)
    expect(out['/w/repo']!.paths).toHaveLength(3)
  })

  test('numbers and days follow the language', () => {
    expect(nInt(2673.2, 'pt')).toBe('2.673')
    expect(nInt(2673.2, 'en')).toBe('2,673')
    expect(dayShort('2026-12-17', 'pt')).toBe('17 dez')
    expect(dayShort('2026-12-17', 'en')).toBe('Dec 17')
  })
})
