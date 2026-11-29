import { describe, expect, test } from 'bun:test'
import { scheduleVerdict, type AgentSchedule } from '@agentistics/core'
import {
  addDayWindow, applyPreset, applyWeek, cellFill, copyDayTo, dayCoverage, dayRows, gridFill, paintCell, parseTimeText,
  removeDayWindow, scheduleSentence, setDayAllDay, setDayOn, setDayWindow,
} from './agentScheduleGrid'
import { sameSchedule } from './agentScheduleView'

const S = (days: AgentSchedule['days']): AgentSchedule => ({ enabled: true, days })
const MON = 0, TUE = 1, SUN = 6

describe('the grid reads the same schedule the Digitar list writes', () => {
  test('09:00–18:00 fills hours 9..17 only', () => {
    const g = gridFill(S({ mon: { windows: [{ from: '09:00', to: '18:00' }] } }))
    expect(g[MON]!.map((v, h) => v ? h : -1).filter(h => h >= 0)).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17])
    expect(g[TUE]!.every(v => v === 0)).toBe(true)
  })
  test('a half hour is a partial cell, placed where it is', () => {
    const f = cellFill(dayCoverage(S({ mon: { windows: [{ from: '09:30', to: '11:00' }] } }))[MON]!, 9)
    expect(f).toEqual({ on: 0.5, start: 30, end: 60 })
  })
  test('an overnight window paints its tail on the NEXT day (Sunday wraps to Monday)', () => {
    const g = gridFill(S({ sun: { windows: [{ from: '22:00', to: '02:00' }] } }))
    expect(g[SUN]![22]).toBe(1); expect(g[SUN]![23]).toBe(1)
    expect(g[MON]![0]).toBe(1); expect(g[MON]![1]).toBe(1); expect(g[MON]![2]).toBe(0)
  })
  test('all day fills the 24 hours; "23:59" is the end of the day, no gap', () => {
    expect(gridFill(S({ mon: { windows: [], allDay: true } }))[MON]!.every(v => v === 1)).toBe(true)
    expect(gridFill(S({ mon: { windows: [{ from: '20:00', to: '23:59' }] } }))[MON]![23]).toBe(1)
  })
})

describe('painting writes windows', () => {
  test('painting an empty day adds that day with one window', () => {
    const s = paintCell(S({}), TUE, 10, true)
    expect(s.days.tue).toEqual({ windows: [{ from: '10:00', to: '11:00' }] })
  })
  test('adjacent hours merge into one window, a gap makes two', () => {
    let s = S({ mon: { windows: [{ from: '09:00', to: '12:00' }] } })
    s = paintCell(s, MON, 12, true)
    expect(s.days.mon!.windows).toEqual([{ from: '09:00', to: '13:00' }])
    s = paintCell(s, MON, 10, false)
    expect(s.days.mon!.windows).toEqual([{ from: '09:00', to: '10:00' }, { from: '11:00', to: '13:00' }])
  })
  test('erasing the last hour takes the day out of the schedule, keeping no empty day', () => {
    const s = paintCell(S({ mon: { windows: [{ from: '09:00', to: '10:00' }] } }), MON, 9, false)
    expect(s.days.mon).toBeUndefined()
  })
  test('painting all 24 hours makes "dia inteiro"; the day ceiling survives', () => {
    let s = S({ mon: { windows: [{ from: '00:00', to: '23:00' }], maxDailyPct: 20 } })
    s = paintCell(s, MON, 23, true)
    expect(s.days.mon).toEqual({ windows: [{ from: '00:00', to: '23:59' }], maxDailyPct: 20, allDay: true })
    expect(scheduleSentence(s, 'pt')).toBe('segunda, dia inteiro.')
  })
  test('painting an already-full cell / erasing an empty one changes nothing (same object)', () => {
    const s = S({ mon: { windows: [{ from: '09:00', to: '18:00' }] } })
    expect(paintCell(s, MON, 9, true)).toBe(s)
    expect(paintCell(s, MON, 3, false)).toBe(s)
  })
  test('erasing an hour of yesterday’s overnight tail shortens THAT window', () => {
    const s = paintCell(S({ mon: { windows: [{ from: '22:00', to: '03:00' }] } }), TUE, 1, false)
    expect(s.days.mon!.windows).toEqual([{ from: '22:00', to: '01:00' }])
    // 02:00–03:00 stays on, now as Tuesday's own hours
    expect(s.days.tue!.windows).toEqual([{ from: '02:00', to: '03:00' }])
    expect(gridFill(s)[TUE]!.slice(0, 4)).toEqual([1, 0, 1, 0])
  })
  test('erasing the last hour of a day hands its overnight tail to tomorrow', () => {
    const s = paintCell(S({ mon: { windows: [{ from: '22:00', to: '02:00' }] } }), MON, 23, false)
    expect(s.days.mon!.windows).toEqual([{ from: '22:00', to: '23:00' }])
    expect(s.days.tue!.windows).toEqual([{ from: '00:00', to: '02:00' }])
  })
  test('the painted grid and the verdict agree: an overnight tail is ON at 01:00 on the next day', () => {
    const s = S({ mon: { windows: [{ from: '22:00', to: '02:00' }] } })
    const tue0130 = new Date(2026, 10, 3, 1, 30) // a Tuesday
    expect(tue0130.getDay()).toBe(2)
    expect(scheduleVerdict(s, tue0130, null).on).toBe(gridFill(s)[TUE]![1] === 1)
  })
})

describe('the Digitar edits', () => {
  test('typing 00:00–23:59 is "Dia inteiro"; editing it again leaves all day', () => {
    let s = S({ mon: { windows: [{ from: '09:00', to: '18:00' }] } })
    s = setDayWindow(s, 'mon', 0, { from: '00:00' })
    s = setDayWindow(s, 'mon', 0, { to: '23:59' })
    expect(s.days.mon!.allDay).toBe(true)
    s = setDayWindow(s, 'mon', 0, { to: '12:00' })
    expect(s.days.mon).toEqual({ windows: [{ from: '00:00', to: '12:00' }] })
  })
  test('an all-day day is listed as its one 00:00–23:59 window, whatever older windows it keeps', () => {
    expect(dayRows({ windows: [{ from: '09:00', to: '10:00' }], allDay: true })).toEqual([{ from: '00:00', to: '23:59' }])
  })
  test('removing the last window turns the day off ("Não usa")', () => {
    expect(removeDayWindow(S({ mon: { windows: [{ from: '09:00', to: '10:00' }] } }), 'mon', 0).days.mon).toBeUndefined()
    const two = removeDayWindow(S({ mon: { windows: [{ from: '08:00', to: '12:00' }, { from: '14:00', to: '20:00' }] } }), 'mon', 0)
    expect(two.days.mon!.windows).toEqual([{ from: '14:00', to: '20:00' }])
  })
  test('another window starts where the last ended', () => {
    expect(addDayWindow(S({ wed: { windows: [{ from: '08:00', to: '12:00' }] } }), 'wed').days.wed!.windows[1]).toEqual({ from: '12:00', to: '23:00' })
  })
  test('the day switch, the week at once, copy to and dia inteiro', () => {
    let s = setDayOn(S({}), 'sat', true)
    expect(s.days.sat).toEqual({ windows: [{ from: '09:00', to: '18:00' }] })
    s = applyWeek(s, ['mon', 'tue'], '22:00', '02:00')
    expect(s.days.mon!.windows).toEqual([{ from: '22:00', to: '02:00' }])
    s = copyDayTo(s, 'mon', ['fri'])
    expect(s.days.fri).toEqual(s.days.mon)
    s = setDayAllDay(s, 'sun')
    expect(s.days.sun!.allDay).toBe(true)
    expect(Object.keys(s.days)).toEqual(['mon', 'tue', 'fri', 'sat', 'sun'])
  })
  test('presets', () => {
    expect(Object.keys(applyPreset(S({}), 'weekdays').days)).toEqual(['mon', 'tue', 'wed', 'thu', 'fri'])
    expect(Object.keys(applyPreset(S({}), 'everyday').days).length).toBe(7)
    expect(applyPreset(S({ mon: { windows: [] } }), 'clear').days).toEqual({})
  })
})

test('typed times', () => {
  expect(parseTimeText('9')).toBe('09:00')
  expect(parseTimeText('930')).toBe('09:30')
  expect(parseTimeText(' 18:05 ')).toBe('18:05')
  expect(parseTimeText('24:00')).toBe('23:59')
  expect(parseTimeText('24:30')).toBeNull()
  expect(parseTimeText('9:61')).toBeNull()
  expect(parseTimeText('abc')).toBeNull()
})

test('the Resumo sentence groups consecutive equal days', () => {
  const s = S({
    mon: { windows: [{ from: '09:00', to: '18:00' }] }, tue: { windows: [{ from: '09:00', to: '18:00' }] },
    wed: { windows: [{ from: '08:00', to: '12:00' }, { from: '14:00', to: '20:00' }] },
    thu: { windows: [{ from: '09:00', to: '18:00' }] }, fri: { windows: [{ from: '09:00', to: '18:00' }] }, sat: { windows: [{ from: '10:00', to: '14:00' }] },
  })
  expect(scheduleSentence(s, 'pt')).toBe('segunda e terça, das 09:00 às 18:00 · quarta, das 08:00 às 12:00 e das 14:00 às 20:00 · quinta e sexta, das 09:00 às 18:00 · sábado, das 10:00 às 14:00.')
  expect(scheduleSentence(applyPreset(S({}), 'weekdays'), 'en')).toBe('Monday to Friday, from 09:00 to 18:00.')
  expect(scheduleSentence(S({}), 'pt')).toBe('nenhum dia — os agentes não usam esta conta.')
})

test('a day painted off and on again is not an unsaved change', () => {
  const saved = S({ sat: { windows: [{ from: '10:00', to: '11:00' }] }, mon: { windows: [{ from: '09:00', to: '10:00' }] } })
  const back = paintCell(paintCell(saved, MON, 9, false), MON, 9, true)
  expect(Object.keys(back.days)).toEqual(['mon', 'sat'])
  expect(sameSchedule(saved, back)).toBe(true)
})
