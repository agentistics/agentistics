import { describe, expect, test } from 'bun:test'
import { freeSlotTotals, type AccountBudget } from '@agentistics/core'
import { bestAccount, decideAutoSwitch, hasRoom, type AutoInput } from './auto-switch'
import { routerFallbacks, routerPicks } from './spawn-account'

// The two real readings of one machine with three accounts of one harness (ids replaced, numbers kept).
const H = 3_600_000
const AT_1600 = Date.parse('2026-11-28T16:00:00Z')
const PAUSE = Date.parse('2026-11-28T20:20:00Z')

const row = (account: string, over: Partial<AccountBudget> = {}): AccountBudget => ({
  harness: 'claude', account, plan: 'Claude Max 5x', fiveHourPct: 10, weekPct: 30,
  weekResetsAt: AT_1600 + 100 * H, daysToWeekReset: 100 / 24, dailyBudgetPct: 10,
  status: 'ok', paceStatus: 'on', suggestedParallel: 1, freeSlots: 0, freeSlotsMeasured: false,
  stale: false, updatedAt: AT_1600, spawnable: true, ...over,
})
/** Its week resets first, so the old order picked it although it was over pace. */
const paused = (over: Partial<AccountBudget> = {}): AccountBudget => row('acc_paused', {
  plan: 'Claude Pro', fiveHourPct: 48, weekPct: 91, status: 'tight', paceStatus: 'over', suggestedParallel: 0,
  weekResetsAt: AT_1600 + 4 * H, daysToWeekReset: 4 / 24, pauseUntil: PAUSE, ...over,
})
const onPace = row('acc_on', { status: 'tight', weekPct: 27 })
const underPace = row('acc_under', { status: 'tight', paceStatus: 'under', suggestedParallel: 2, weekPct: 42 })

const AT_1600_READING = [paused(), onPace, underPace]
/** 17:47Z: the first account is on hold, the other two on pace. */
const AT_1747_READING = [paused({ fiveHourPct: 96, weekPct: 96, status: 'hold' }), onPace, row('acc_b')]

const IDS = ['acc_paused', 'acc_on', 'acc_under', 'acc_b']
const opts = (ids: string[]) => ids.map(id => ({ id, harness: 'claude', label: id })) as never
const auto = (budgets: AccountBudget[], ids: string[]): AutoInput => ({
  enabled: true, now: AT_1600, harness: 'claude', supported: true, currentAccount: 'acc_cur',
  limit: { resetsAt: AT_1600 + 3 * H }, options: opts(ids), budgets,
})

describe('spawn routing without an explicit account', () => {
  test('16:00Z: the account with most headroom, never the over-pace one', () => {
    expect(routerPicks(AT_1600_READING)).toEqual({ claude: 'acc_under' })
    expect(routerFallbacks(AT_1600_READING)).toEqual([])
  })
  test('17:47Z: an account with headroom, never the held one', () => {
    expect(['acc_on', 'acc_b']).toContain(routerPicks(AT_1747_READING).claude!)
  })
  test('a 5-hour window at 85% and a week at 95% are not picked while another account has room', () => {
    const hot = row('acc_hot', { fiveHourPct: 85, weekResetsAt: AT_1600 + H, daysToWeekReset: 1 / 24 })
    const full = row('acc_full', { weekPct: 95, weekResetsAt: AT_1600 + H, daysToWeekReset: 1 / 24 })
    expect(routerPicks([hot, full, onPace])).toEqual({ claude: 'acc_on' })
  })
  test('nobody has headroom: the old order still answers, and the reason is said', () => {
    const all = [paused(), paused({ account: 'acc_later', weekResetsAt: AT_1600 + 40 * H, daysToWeekReset: 40 / 24 })]
    expect(routerPicks(all)).toEqual({ claude: 'acc_paused' })
    expect(routerFallbacks(all)).toEqual([expect.stringContaining('claude: no account has headroom')])
  })
})

describe('auto-switch', () => {
  test('16:00Z: prefers an account with headroom over the over-pace one', () => {
    expect(hasRoom(paused())).toBe(false)
    expect(hasRoom(paused(), undefined, { move: true })).toBe(false)
    expect(bestAccount('claude', IDS, AT_1600_READING, undefined, { move: true })).toBe('acc_under')
    expect(decideAutoSwitch(auto(AT_1600_READING, ['acc_paused', 'acc_under']))).toMatchObject({ kind: 'move', target: { id: 'acc_under' } })
  })
  test('16:00Z with only the over-pace account as a target: moves there and says why', () => {
    expect(decideAutoSwitch(auto(AT_1600_READING, ['acc_paused']))).toMatchObject({
      kind: 'move', target: { id: 'acc_paused' }, fallback: expect.stringContaining('no account has headroom'),
    })
  })
  test('17:47Z with only the held account as a target: stays', () => {
    expect(decideAutoSwitch(auto(AT_1747_READING, ['acc_paused'])).kind).toBe('none')
  })
  test('17:47Z: moves to an account with headroom', () => {
    expect(['acc_on', 'acc_b']).toContain(bestAccount('claude', IDS, AT_1747_READING, undefined, { move: true })!)
  })
  test('the same order as the recommendation: under before on before tight, whatever week resets first', () => {
    const soon = { weekResetsAt: AT_1600 + H, daysToWeekReset: 1 / 24 }
    const rows = [row('acc_tight', { status: 'tight', ...soon }), row('acc_on', soon), row('acc_under', { paceStatus: 'under' })]
    expect(bestAccount('claude', ['acc_tight', 'acc_on', 'acc_under'], rows)).toBe('acc_under')
    expect(routerPicks(rows)).toEqual({ claude: 'acc_under' })
  })
  test('a per-model group over pace is not room for its model', () => {
    const scoped = row('acc_scoped', {
      scopes: [{ scope: { id: 'opus', models: ['claude-opus-5'], providers: ['anthropic'] }, weekPct: 20, weekResetsAt: AT_1600 + H, daysToWeekReset: 1, dailyBudgetPct: 10, status: 'ok', paceStatus: 'over' }],
    } as never)
    expect(hasRoom(scoped, 'claude-opus-5', { move: true })).toBe(false)
  })
})

describe('top-level free slots: the sum of the measured values only', () => {
  test('nothing measured: no total, and it says so', () => {
    const t = freeSlotTotals(AT_1600_READING)
    expect(t.total).toBeUndefined()
    expect(t.measured).toBe(false)
  })
  test('measured rows are summed across accounts and harnesses; unmeasured numbers are not counted', () => {
    const t = freeSlotTotals([
      row('acc_a', { freeSlots: 2, freeSlotsMeasured: true }),
      row('acc_c', { harness: 'codex', freeSlots: 3, freeSlotsMeasured: true }),
      row('acc_u', { freeSlots: 5 }),
    ])
    expect(t.total).toBe(5)
    expect(t.measured).toBe(true)
  })
  test('a paused account measured at zero does not make the total zero', () => {
    const t = freeSlotTotals([paused({ freeSlotsMeasured: true }), onPace, underPace])
    expect(t.total).toBeUndefined()
    expect(t.measured).toBe(false)
  })
  test('a measured zero is a real total', () => {
    expect(freeSlotTotals([row('acc_a', { freeSlotsMeasured: true })])).toMatchObject({ total: 0, measured: true })
  })
})
