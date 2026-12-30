import { describe, expect, test } from 'bun:test'
import { BUNDLED_SNAPSHOT_ID, MODEL_PRICING } from '@agentistics/core'
import { BUNDLED_ONLY_SNAPSHOT, bundledPricingRows, currentSnapshot, startPricingRefresh } from './rates'

describe('rates: the price snapshot', () => {
  test('with nothing cached the product quotes from the bundled table alone (and never touches the network under test)', () => {
    const s = currentSnapshot()
    expect(s).toBe(BUNDLED_ONLY_SNAPSHOT)
    expect(s.snapshotId).toBe(BUNDLED_SNAPSHOT_ID)
    expect(Object.keys(s.rows)).toEqual([])
  })

  test('the read path never starts a refresh or a fetch, even outside test mode', () => {
    const env = process.env.NODE_ENV, realFetch = globalThis.fetch
    let fetched = 0
    process.env.NODE_ENV = 'production'
    globalThis.fetch = (() => { fetched++; return Promise.reject(new Error('no network on the read path')) }) as unknown as typeof fetch
    try {
      currentSnapshot(); currentSnapshot()
      const reg = (globalThis as { [k: symbol]: unknown })[Symbol.for('agentistics.pricing.refreshLoops')] as Map<string, unknown> | undefined
      expect(reg?.size ?? 0).toBe(0)
      expect(fetched).toBe(0)
    } finally {
      process.env.NODE_ENV = env
      globalThis.fetch = realFetch
    }
  })

  test('startPricingRefresh is a no-op under test', () => {
    const reg = () => (globalThis as { [k: symbol]: unknown })[Symbol.for('agentistics.pricing.refreshLoops')] as Map<string, unknown> | undefined
    startPricingRefresh()()
    expect(reg()?.size ?? 0).toBe(0)
  })

  test('the snapshot is frozen: nobody can edit it in place', () => {
    expect(Object.isFrozen(BUNDLED_ONLY_SNAPSHOT)).toBe(true)
    expect(Object.isFrozen(BUNDLED_ONLY_SNAPSHOT.rows)).toBe(true)
  })

  test('the bundled rows list is the bundled table, unmodified', () => {
    const rows = bundledPricingRows()
    expect(rows.length).toBe(Object.keys(MODEL_PRICING).length)
    const r = rows.find(x => x.id === 'claude-sonnet-5')!
    expect(r).toEqual({ id: 'claude-sonnet-5', input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 })
  })
})
