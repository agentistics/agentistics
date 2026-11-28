import { describe, expect, test } from 'bun:test'
import { freeSlotTotals, routeRecommendation, type AccountBudget } from './planLimits'

// Two real readings of one machine with three accounts of one harness (ids replaced, numbers kept).
const H = 3_600_000
const AT_1600 = Date.parse('2026-11-28T16:00:00Z')
const PAUSE = Date.parse('2026-11-28T20:20:00Z')

type Row = AccountBudget
const row = (account: string, over: Partial<Row>): Row => ({
  harness: 'claude', account, plan: 'Claude Max 5x', fiveHourPct: 10, weekPct: 30,
  weekResetsAt: AT_1600 + 100 * H, daysToWeekReset: 100 / 24, dailyBudgetPct: 10,
  status: 'ok', paceStatus: 'on', suggestedParallel: 1, freeSlots: 0, freeSlotsMeasured: false,
  stale: false, updatedAt: AT_1600, spawnable: true, note: 'On pace: keep the current cadence through the weekly reset.',
  ...over,
})

/** The week of this account resets first, so the old order drained it even while it was over pace. */
const paused = (over: Partial<Row> = {}): Row => row('acc_paused', {
  plan: 'Claude Pro', fiveHourPct: 48, weekPct: 91, status: 'tight', paceStatus: 'over', suggestedParallel: 0,
  weekResetsAt: AT_1600 + 4 * H, daysToWeekReset: 4 / 24, pauseUntil: PAUSE,
  note: 'Over pace: pause until 2026-11-28T20:20:00.000Z; reduce concurrency until burn is sustainable.',
  ...over,
})
const onPace = (): Row => row('acc_on', { status: 'tight', weekPct: 27 })
const underPace = (): Row => row('acc_under', {
  status: 'tight', paceStatus: 'under', suggestedParallel: 2, weekPct: 42,
  note: 'Under pace: keep up to 2 parallel workers so quota is used before reset.',
})

describe('one paused account never stops the other accounts (reading of 16:00Z)', () => {
  test('the recommendation picks the account with most headroom, not the over-pace one', () => {
    const r = routeRecommendation([paused(), onPace(), underPace()], 'spec-impl')
    expect(r.account).toBe('acc_under')
    expect(r.accountAlternatives.map(a => a.account)).toEqual(['acc_on'])
  })

  test.each([false, true])('cadence sums the eligible accounts (paused row measured=%s)', measured => {
    const r = routeRecommendation([paused({ freeSlotsMeasured: measured }), onPace(), underPace()], 'spec-impl')
    expect(r.cadence.parallel).toBe(3)
    expect(r.cadence.note).not.toContain('pause')
    expect(r.reason).not.toContain('pause')
  })

  test('a 5-hour window at 85% is not picked while another account has room', () => {
    const hot = row('acc_hot', { fiveHourPct: 85, weekResetsAt: AT_1600 + H, daysToWeekReset: 1 / 24 })
    const r = routeRecommendation([hot, onPace()], 'spec-impl')
    expect(r.account).toBe('acc_on')
    expect(r.cadence.parallel).toBe(1)
  })

  test('a harness whose every account is over pace yields to another harness with room', () => {
    const codex = row('acc_codex', { harness: 'codex', weekPct: 20 })
    const r = routeRecommendation([paused(), codex], 'lead')
    expect(r.harness).toBe('codex')
    expect(r.cadence.parallel).toBe(1)
  })

  test('between equal headroom the week that resets first is still drained first', () => {
    const soon = row('acc_soon', { weekResetsAt: AT_1600 + 20 * H, weekPct: 60 })
    const late = row('acc_late', { weekPct: 10 })
    expect(routeRecommendation([late, soon], 'spec-impl').account).toBe('acc_soon')
  })
})

describe('reading of 17:47Z: the first account is on hold, the others on pace', () => {
  test('the held account is left out of the pick and of the cadence', () => {
    const held = paused({ fiveHourPct: 96, weekPct: 96, status: 'hold' })
    const r = routeRecommendation([held, onPace(), row('acc_b', {})], 'spec-impl')
    expect(r.account).not.toBe('acc_paused')
    expect(r.cadence.parallel).toBe(2)
    expect(r.cadence.note).not.toContain('pause')
  })
})

describe('every account paused', () => {
  test('parallel is 0 and the note names the earliest pause', () => {
    const later = paused({ account: 'acc_later', pauseUntil: PAUSE + 5 * H, weekResetsAt: AT_1600 + 2 * H, daysToWeekReset: 2 / 24 })
    const r = routeRecommendation([later, paused()], 'spec-impl')
    expect(r.cadence.parallel).toBe(0)
    expect(r.cadence.note).toContain(new Date(PAUSE).toISOString())
    expect(r.account).toBe('acc_paused')
  })

  test('all on hold still answers parallel 0 with the earliest pause', () => {
    const r = routeRecommendation([
      paused({ status: 'hold', pauseUntil: PAUSE + H }),
      paused({ account: 'acc_b', status: 'hold' }),
    ], 'spec-impl')
    expect(r.harness).toBeNull()
    expect(r.cadence.parallel).toBe(0)
    expect(r.reason).toContain(new Date(PAUSE).toISOString())
  })
})

describe('an unmeasured zero is not "no free slot"', () => {
  test('totals omit what nobody measured and keep the real zeros', () => {
    const t = freeSlotTotals([paused(), onPace(), underPace()])
    expect(t.byAccount).toEqual({ acc_paused: 0 })
    expect(t.byHarness).toEqual({})
    expect(t.total).toBeUndefined()
  })

  test('a measured zero, a hold and an unspawnable row stay 0', () => {
    const t = freeSlotTotals([
      row('acc_a', { freeSlotsMeasured: true }),
      row('acc_b', { status: 'hold', suggestedParallel: 0 }),
      row('acc_c', { spawnable: false, suggestedParallel: 0 }),
    ])
    expect(t.byAccount).toEqual({ acc_a: 0, acc_b: 0, acc_c: 0 })
    expect(t.byHarness).toEqual({ claude: 0 })
    expect(t.total).toBe(0)
  })

  test('a measured free slot is still counted beside an unmeasured zero', () => {
    const t = freeSlotTotals([row('acc_a', { freeSlots: 2, freeSlotsMeasured: true }), onPace()])
    expect(t.byHarness).toEqual({ claude: 2 })
    expect(t.total).toBe(2)
  })
})
