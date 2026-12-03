import { describe, expect, test } from 'bun:test'
import { NATIVE_HARNESS_ENABLED } from '@agentistics/core'
import { nativeUsageOf } from './nativeUsage'

describe('nativeUsageOf — the native calls card', () => {
  test('nothing to show is null (no card), never a zero row', () => {
    expect(nativeUsageOf({ groups: [] })).toBeNull()
    expect(nativeUsageOf(null)).toBeNull()
  })
  test('a provider-stated cost is kept; an unpriced model stays unpriced, not guessed', () => {
    const u = nativeUsageOf({ groups: [
      { key: { model: 'aion-labs/aion-2.0', provider: 'openai-compatible' }, metrics: { responses: { count: 2 }, tokens: { total: 52, input: 20, output: 32 }, cost: { usd: 0.00007, pricedRows: 2, unpricedRows: 0, partial: false } } },
      { key: { model: 'mystery/x', provider: 'openai-compatible' }, metrics: { responses: { count: 1 }, tokens: { total: 10 }, cost: { usd: 0, pricedRows: 0, unpricedRows: 1, partial: true } } },
    ] })!
    expect(u.rows.map(r => [r.model, r.costUSD])).toEqual([['aion-labs/aion-2.0', 0.00007], ['mystery/x', null]])
    expect(u.calls).toBe(3)
    expect(u.costUSD).toBeCloseTo(0.00007)
    expect(u.costPartial).toBe(true) // one row could not be priced: the total is a floor
  })
})

import { nativeCard } from './nativeUsage'
describe('nativeCard — shown whenever the native runtime may be shown (engine + experimental flag)', () => {
  test('engine + no calls: hidden, the central switch is off', () => expect(nativeCard(true, null)).toEqual({ show: false, usage: null }))
  test('no engine, no calls: hidden', () => expect(nativeCard(false, null).show).toBe(false))
  test('the flag off (or no engine) with usage on record: hidden — the native card is experimental', () => {
    const u = nativeUsageOf({ groups: [{ key: { model: 'm' }, metrics: { responses: { count: 1 }, tokens: { total: 1 } } }] })
    expect(nativeCard(false, u)).toEqual({ show: false, usage: null })
    expect(NATIVE_HARNESS_ENABLED).toBe(false)
    expect(nativeCard(true, u)).toEqual({ show: false, usage: null })
  })
})
