import { describe, expect, test } from 'bun:test'
import type { AccountBudget, HarnessId } from '@agentistics/core'
import { spawnAccountMessage, spawnAlternatives, type SpawnAccountContext, type SpawnAccountRow } from './spawn-account'
import { alternativesPlanFrom, spawnRefusalText } from './spawn-account-io'

const row = (harness: HarnessId, id: string, extra: Partial<SpawnAccountRow> = {}): SpawnAccountRow =>
  ({ id, harness, root: `/r/${id}`, bound: true, available: true, firstSeen: 1, ...extra })
const budget = (harness: HarnessId, account: string, extra: Record<string, unknown> = {}) =>
  ({ harness, account, status: 'ok', fiveHourPct: 20, weekPct: 30, plan: 'p', ...extra }) as unknown as AccountBudget

const context: SpawnAccountContext = {
  enabled: true,
  accounts: [
    row('opencode', 'acc_off', { available: false, root: null }),
    row('opencode', 'acc_two'),
    row('claude', 'acc_c'),
    row('claude', 'acc_out', { bound: false }),
    row('codex', 'acc_held'),
  ],
}
const base = {
  refused: { harness: 'opencode' as HarnessId, accountId: 'acc_off' },
  context,
  harnesses: ['claude', 'codex', 'opencode', 'copilot'] as HarnessId[],
  budgets: [budget('claude', 'acc_c'), budget('codex', 'acc_held', { status: 'hold' })],
}

describe('spawnAlternatives', () => {
  const alts = spawnAlternatives(base)

  test('measured room first, then same harness; refused, signed-out, off and held accounts never listed', () => {
    expect(alts.map(a => `${a.harness}:${a.account ?? '-'}`)).toEqual(['claude:acc_c', 'opencode:acc_two', 'copilot:-'])
  })
  test('a harness with no registered account is offered on its default login with no --account', () => {
    expect(alts.at(-1)!.command).toStartWith('agentop session copilot --bg')
  })
  test('flag off: no --account, and a default login off for agents is not offered', () => {
    const off = spawnAlternatives({ ...base, context: { enabled: false, accounts: context.accounts } })
    expect(off.map(a => a.harness)).toEqual(['claude', 'codex', 'copilot'])
    expect(off.every(a => !a.command.includes('--account'))).toBe(true)
  })
})

describe('headroom: only 5h >= 85% and week >= 95% brake', () => {
  const one = (extra: Record<string, unknown>) => spawnAlternatives({
    refused: { harness: 'codex', accountId: 'acc_off' },
    context: { enabled: true, accounts: [row('claude', 'acc_c')] },
    harnesses: ['claude'],
    budgets: [budget('claude', 'acc_c', extra)],
  })
  test('over pace below the brakes is still offered', () => {
    expect(one({ status: 'tight', paceStatus: 'over', fiveHourPct: 40, weekPct: 70 })).toHaveLength(1)
  })
  test('5h at 86% is not offered', () => expect(one({ fiveHourPct: 86 })).toEqual([]))
  test('week at 96% is not offered', () => expect(one({ weekPct: 96 })).toEqual([]))
  test('a login that cannot start is not offered', () => expect(one({ spawnable: false })).toEqual([]))
  test('an expired login is not offered, flag on or off', () => {
    for (const enabled of [true, false]) {
      expect(spawnAlternatives({
        refused: { harness: 'codex' }, harnesses: ['claude'], budgets: [],
        context: { enabled, accounts: [row('claude', 'acc_c', { root: null, expired: true })] },
      })).toEqual([])
    }
  })
  test('a stale duplicate meter follows the fresh row of the same login', () => {
    expect(spawnAlternatives({
      refused: { harness: 'codex' }, harnesses: ['claude'],
      context: { enabled: true, accounts: [row('claude', 'acc_c')] },
      budgets: [budget('claude', 'acc_c', { stale: true, yieldsTo: 'acc_f' }), budget('claude', 'acc_f', { fiveHourPct: 90 })],
    })).toEqual([])
  })
  test('ordered by room before the cap, so the roomiest is never cut', () => {
    const ids = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']
    const alts = spawnAlternatives({
      refused: { harness: 'claude' }, harnesses: ['claude'],
      context: { enabled: true, accounts: ids.map(id => row('claude', id)) },
      budgets: ids.map((id, i) => budget('claude', id, { fiveHourPct: 80 - i * 10, weekPct: 10 })),
    })
    expect(alts).toHaveLength(6)
    expect(alts[0]!.account).toBe('a7')
    expect(alts.map(a => a.account)).not.toContain('a1')
  })
})

describe('the refusal handed to a model', () => {
  const text = spawnAccountMessage('account_unavailable', 'acc_off', 'en', false, spawnAlternatives(base))

  test('names the alternatives with ready commands', () => {
    expect(text).toContain('agentop session opencode --account acc_two --bg')
    expect(text).toContain('agentop session claude --account acc_c --bg')
  })
  test('forbids asking the owner and offering a subagent; never says only the owner can start it', () => {
    expect(text).toContain('Do not ask the owner to turn it on')
    expect(text).toContain('do not use a subagent')
    expect(text).not.toContain('only the owner can start')
  })
  test('Portuguese carries the same', () => {
    const pt = spawnAccountMessage('account_unavailable', 'acc_off', 'pt', false, spawnAlternatives(base))
    expect(pt).toContain('Não peça ao dono para ligá-la')
    expect(pt).toContain('não use subagente')
    expect(pt).toContain('agentop session claude --account acc_c --bg')
  })
  test('with nothing left it says to record the block, still without asking', () => {
    const none = spawnAccountMessage('account_unavailable', 'acc_off', 'en', false, [])
    expect(none).toContain('Do not ask the owner')
    expect(none).toContain('agentistics_task_comment')
  })
})

describe('spawnRefusalText (the doors)', () => {
  const deps = { context: async () => context, plan: async () => ({ budgets: base.budgets, harnesses: base.harnesses }) }

  test('an agent refusal lists alternatives', async () => {
    const t = await spawnRefusalText({ reason: 'account_unavailable', detail: 'acc_off', lang: 'en', agentCaller: true, harness: 'opencode' }, deps)
    expect(t).toContain('agentop session claude --account acc_c --bg')
  })
  test('an account plan_limits holds as unmeasured is never offered', async () => {
    const t = await spawnRefusalText({ reason: 'account_unavailable', detail: 'acc_off', lang: 'en', agentCaller: true, harness: 'codex' }, {
      context: async () => ({ enabled: true, accounts: [row('claude', 'acc_unknown_quota')] }),
      plan: async () => ({ harnesses: ['claude'], budgets: [], unmeasured: [{ harness: 'claude', account: 'acc_unknown_quota' }] }),
    })
    expect(t).not.toContain('--account acc_unknown_quota')
  })
  test('the plan_limits payload keeps its unmeasured holds and drops harnesses agents cannot start', async () => {
    const payload = {
      budgets: [] as never[],
      harnesses: { claude: { spawnable: true }, hermes: { spawnable: false } },
      unmeasured: [{ harness: 'claude' as const, account: 'acc_unknown_quota', status: 'hold', reason: 'quota unknown' }],
    }
    const plan = alternativesPlanFrom(payload)
    expect(plan.harnesses).toEqual(['claude'])
    expect(plan.unmeasured).toEqual(payload.unmeasured)
    const t = await spawnRefusalText({ reason: 'account_unavailable', detail: 'acc_off', lang: 'en', agentCaller: true, harness: 'codex' }, {
      context: async () => ({ enabled: true, accounts: [row('claude', 'acc_unknown_quota')] }),
      plan: async () => plan,
    })
    expect(t).not.toContain('--account acc_unknown_quota')
  })
  test('the owner gets the plain sentence, with no fleet read', async () => {
    const t = await spawnRefusalText({ reason: 'account_retired', detail: 'x', lang: 'en', agentCaller: false, harness: 'opencode' }, { context: async () => { throw new Error('read') }, plan: deps.plan })
    expect(t).toBe(spawnAccountMessage('account_retired', 'x', 'en'))
  })
  test('a failing read still refuses in words', async () => {
    const t = await spawnRefusalText({ reason: 'account_unavailable', detail: 'acc_off', lang: 'en', agentCaller: true, harness: 'opencode' }, { context: deps.context, plan: async () => { throw new Error('boom') } })
    expect(t).toContain('Do not ask the owner')
  })
})
