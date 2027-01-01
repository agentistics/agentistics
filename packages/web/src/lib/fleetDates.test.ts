import { expect, test } from 'bun:test'
import { fleetDates } from './fleetDates'
import { fmtDateLocalized } from './dateFormat'

const cache = {
  firstSessionDate: '2026-01-06T12:00:00.000Z',
  lastComputedDate: '2026-07-19',
  dailyActivity: [{ date: '2026-07-19', messageCount: 1, sessionCount: 1, toolCallCount: 0 }],
}

const show = (d: Date | null) => fmtDateLocalized(d?.toISOString(), 'pt')

test('a session older than the cache moves "since", a newer day moves "updated"', () => {
  const r = fleetDates(cache, [
    { start_time: '2025-11-16T15:00:00.000Z' },
    { start_time: '2026-12-30T15:00:00.000Z', daily: { '2027-01-01': {} as never } },
  ])
  expect(show(r.since)).toBe('16 nov 2025')
  expect(show(r.updated)).toBe('01 jan 2027')
})

test('a date-only day does not slip to the day before', () => {
  const r = fleetDates({ ...cache, dailyActivity: [] }, [])
  expect(show(r.updated)).toBe('19 jul 2026')
})

test('nothing on record says nothing', () => {
  expect(fleetDates(null, [])).toEqual({ since: null, updated: null })
})
