import { describe, expect, test } from 'bun:test'
import type { AccountBudget, HarnessId } from '@agentistics/core'
import { spawnAlternatives, type SpawnAccountRow } from './spawn-account'
import { spawnRefusalText } from './spawn-account-io'

const row = (harness: HarnessId, id: string, extra: Partial<SpawnAccountRow> = {}): SpawnAccountRow =>
  ({ id, harness, root: `/r/${id}`, bound: true, available: true, firstSeen: 1, ...extra })
const budget = (harness: HarnessId, account: string, extra: Record<string, unknown> = {}) =>
  ({ harness, account, status: 'ok', fiveHourPct: 20, weekPct: 30, plan: 'p', ...extra }) as unknown as AccountBudget
const one = (extra: Record<string, unknown>) => spawnAlternatives({
  refused: { harness: 'codex', accountId: 'acc_off' },
  context: { enabled: true, accounts: [row('claude', 'acc_c')] },
  harnesses: ['claude'],
  budgets: [budget('claude', 'acc_c', extra)],
})

describe('QA r2 extra', () => {
  test('brakes at exactly 85 / 95, not below', () => {
    expect(one({ fiveHourPct: 85 })).toEqual([])
    expect(one({ weekPct: 95 })).toEqual([])
    expect(one({ fiveHourPct: 84.9, weekPct: 94.9 })).toHaveLength(1)
  })
  test('pace over with status ok below brakes is offered; status hold is not', () => {
    expect(one({ paceStatus: 'over' })).toHaveLength(1)
    expect(one({ status: 'hold' })).toEqual([])
  })
  test('the refused account is never offered even with room', () => {
    const alts = spawnAlternatives({
      refused: { harness: 'claude', accountId: 'acc_c' },
      context: { enabled: true, accounts: [row('claude', 'acc_c'), row('claude', 'acc_d')] },
      harnesses: ['claude'], budgets: [budget('claude', 'acc_c', { fiveHourPct: 1 }), budget('claude', 'acc_d', { fiveHourPct: 50 })],
    })
    expect(alts.map(a => a.account)).toEqual(['acc_d'])
  })
  test('flag off: an expired default login is not offered; a fine one is, without --account', () => {
    const ctx = (expired: boolean) => ({ enabled: false, accounts: [row('claude', 'acc_home', { root: null, ...(expired ? { expired: true as const } : {}) })] })
    expect(spawnAlternatives({ refused: { harness: 'codex' }, harnesses: ['claude'], budgets: [], context: ctx(true) })).toEqual([])
    const ok = spawnAlternatives({ refused: { harness: 'codex' }, harnesses: ['claude'], budgets: [], context: ctx(false) })
    expect(ok).toHaveLength(1)
    expect(ok[0]!.command).not.toContain('--account')
  })
  test('flag off: a default login held as unmeasured is not offered; its budget brakes too', () => {
    const context = { enabled: false, accounts: [row('claude', 'acc_home', { root: null })] }
    expect(spawnAlternatives({ refused: { harness: 'codex' }, harnesses: ['claude'], budgets: [], context, unmeasured: [{ harness: 'claude', account: 'acc_home' }] })).toEqual([])
    expect(spawnAlternatives({ refused: { harness: 'codex' }, harnesses: ['claude'], budgets: [budget('claude', 'acc_home', { weekPct: 96 })], context })).toEqual([])
  })
  test('unmeasured is keyed by harness: the same id on another harness is still offered', () => {
    const alts = spawnAlternatives({
      refused: { harness: 'codex' }, harnesses: ['claude'],
      context: { enabled: true, accounts: [row('claude', 'x')] }, budgets: [], unmeasured: [{ harness: 'opencode', account: 'x' }],
    })
    expect(alts).toHaveLength(1)
  })
  test('stale reading with room goes after a fresh one and shows no room', () => {
    const alts = spawnAlternatives({
      refused: { harness: 'codex' }, harnesses: ['claude'],
      context: { enabled: true, accounts: [row('claude', 's'), row('claude', 'f')] },
      budgets: [budget('claude', 's', { stale: true, fiveHourPct: 1 }), budget('claude', 'f', { fiveHourPct: 70 })],
    })
    expect(alts.map(a => a.account)).toEqual(['f', 's'])
    expect(alts[1]!.room).toBeUndefined()
  })
  test('equal readings: refused harness first', () => {
    const alts = spawnAlternatives({
      refused: { harness: 'opencode', accountId: 'gone' }, harnesses: ['claude', 'opencode'],
      context: { enabled: true, accounts: [row('claude', 'c'), row('opencode', 'o')] },
      budgets: [budget('claude', 'c'), budget('opencode', 'o')],
    })
    expect(alts.map(a => a.harness)).toEqual(['opencode', 'claude'])
  })
  test('door with the real shape of plan: unmeasured carrying status/reason is excluded (pt)', async () => {
    const t = await spawnRefusalText({ reason: 'account_unavailable', detail: 'acc_off', lang: 'pt', agentCaller: true, harness: 'opencode' }, {
      context: async () => ({ enabled: true, accounts: [row('opencode', 'acc_off', { available: false }), row('claude', 'q'), row('claude', 'ok')] }),
      plan: async () => ({ harnesses: ['claude', 'opencode'], budgets: [budget('claude', 'ok')], unmeasured: [{ harness: 'claude', account: 'q', status: 'hold', reason: 'r' }] as never }),
    })
    expect(t).not.toContain('--account q ')
    expect(t).toContain('--account ok')
    expect(t).not.toContain('só o dono')
    expect(t).toContain('não use subagente')
  })
})
