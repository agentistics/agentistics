import { describe, expect, test } from 'bun:test'
import { priceKey, quoteUsageCost, type PricingSnapshot } from '@agentistics/core'
import { snapshotIdOf } from '@agentistics/core'
import { parseOpenRouterModels } from './pricing-openrouter'

const AT = '2026-12-23T12:00:00.000Z'

/** A sanitised slice of the public `/api/v1/models` response: the five price keys, overrides with a boundary,
 *  a router sentinel, extra units, a duplicate id and a row that cannot be read. */
const FIXTURE = {
  data: [
    {
      id: 'anthropic/claude-opus-5',
      pricing: {
        prompt: '0.000005', completion: '0.000025', input_cache_read: '0.0000005',
        input_cache_write: '0.00000625', input_cache_write_1h: '0.00001',
        overrides: [{ min_prompt_tokens: 200000, prompt: '0.00001', completion: '0.0000375', input_cache_read: '0.000001' }],
      },
    },
    { id: 'vendor/no-1h', pricing: { prompt: '0.000001', completion: '0.000004', input_cache_read: '0.0000001', input_cache_write: '0.00000125' } },
    { id: 'openrouter/auto', pricing: { prompt: '-1', completion: '-1' } },
    { id: '~unbiased/pareto-latest', pricing: { prompt: '-1', completion: '0.000002' } },
    { id: 'vendor/search', pricing: { prompt: '0.000002', completion: '0.000008', web_search: '0.01', request: '0', image: '0.004' } },
    { id: 'vendor/free', pricing: { prompt: '0', completion: '0' } },
    { id: 'vendor/junk', pricing: { prompt: 'abc', completion: '0.000002' } },
    { id: 'vendor/bad-tier', pricing: { prompt: '0.000002', completion: '0.000002', overrides: [{ prompt: '0.00001' }] } },
    { id: 'vendor/no-1h', pricing: { prompt: '0.000009', completion: '0.000009' } },
  ],
}

const parse = () => {
  const r = parseOpenRouterModels(FIXTURE, { fetchedAt: AT })
  if (!r.ok) throw new Error('envelope')
  return r.parse
}

describe('parseOpenRouterModels', () => {
  test('maps the five price keys, USD/token -> USD/1M, 1h only when published', () => {
    const p = parse()
    const opus = p.rows[priceKey('openrouter', 'anthropic/claude-opus-5')]!
    expect([opus.input, opus.output, opus.cacheRead, opus.cacheWrite, opus.cacheWrite1h]).toEqual([5, 25, 0.5, 6.25, 10])
    const no1h = p.rows[priceKey('openrouter', 'vendor/no-1h')]!
    expect(no1h.cacheWrite).toBe(1.25)
    expect(no1h.cacheWrite1h).toBeNull() // never input x 2
  })

  test('rows carry the official-api provenance and the whole OpenRouter id as key', () => {
    const row = parse().rows[priceKey('openrouter', 'anthropic/claude-opus-5')]!
    expect(row.sourceKind).toBe('official-api')
    expect(row.sourceUrl).toBe('https://openrouter.ai/api/v1/models')
    expect(row.fetchedAt).toBe(AT)
    expect(Object.keys(parse().rows).some(k => k === 'anthropic|claude-opus-5')).toBe(false)
  })

  test('overrides become per-request tiers; the base is used below the boundary and the tier at/above it', () => {
    const rows = parse().rows
    const snapshot: PricingSnapshot = { schemaVersion: 1, snapshotId: snapshotIdOf(rows), revision: 1, rows, sources: {} }
    const usage = { inputTokens: 1_000_000, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: 0 }
    const q = (promptTokens?: number) => quoteUsageCost({
      usage, model: 'anthropic/claude-opus-5', billingProvider: 'openrouter', basis: 'table-estimate',
      pricingContext: { snapshot }, ...(promptTokens === undefined ? {} : { promptTokens }),
    })
    expect(q(199_999).costUSD).toBe(5)
    expect(q(200_000).costUSD).toBe(10)
    expect(q(300_000).costUSD).toBe(10)
    // Without the request's prompt size the tier cannot be chosen: base rate + a named gap, never a guess.
    const none = q()
    expect(none.costUSD).toBe(5)
    expect(none.gaps).toContain('tier-undeterminable')
  })

  test('a negative price is a router sentinel: reported as variable, never a row (even with one good component)', () => {
    const p = parse()
    expect(p.variable.sort()).toEqual(['openrouter/auto', '~unbiased/pareto-latest'])
    expect(p.rows[priceKey('openrouter', 'openrouter/auto')]).toBeUndefined()
    expect(p.rows[priceKey('openrouter', '~unbiased/pareto-latest')]).toBeUndefined()
  })

  test('extra units are named, never turned into token prices; a zero one is not a charge', () => {
    const row = parse().rows[priceKey('openrouter', 'vendor/search')]!
    expect(row.extraUnits).toEqual(['image', 'web_search'])
    expect(row.input).toBe(2)
    expect(parse().rows[priceKey('openrouter', 'vendor/free')]!.extraUnits).toBeUndefined()
  })

  test('an explicit zero is a published zero, not an absence', () => {
    const free = parse().rows[priceKey('openrouter', 'vendor/free')]!
    expect([free.input, free.output, free.cacheRead]).toEqual([0, 0, null])
  })

  test('unreadable rows, unreadable tiers and duplicate ids are rejected one by one', () => {
    const p = parse()
    expect(p.rejected).toEqual(expect.arrayContaining([
      { id: 'vendor/junk', reason: 'invalid' },
      { id: 'vendor/bad-tier', reason: 'invalid-tier' },
      { id: 'vendor/no-1h', reason: 'duplicate-id' },
    ]))
    expect(p.rows[priceKey('openrouter', 'vendor/junk')]).toBeUndefined()
    // The first of the duplicates wins and is not overwritten by the second.
    expect(p.rows[priceKey('openrouter', 'vendor/no-1h')]!.input).toBe(1)
  })

  test('a broken envelope refuses the whole source', () => {
    for (const bad of [null, [], {}, { data: {} }, { data: [{ pricing: {} }] }, { data: [null] }, { data: [{ id: '' }] }]) {
      expect(parseOpenRouterModels(bad, { fetchedAt: AT })).toEqual({ ok: false, reason: 'bad-envelope' })
    }
  })

  test('no float noise from the unit conversion', () => {
    const r = parseOpenRouterModels({ data: [{ id: 'a/b', pricing: { prompt: '0.0000003', completion: '0.0000012' } }] }, { fetchedAt: AT })
    if (!r.ok) throw new Error('x')
    const row = r.parse.rows[priceKey('openrouter', 'a/b')]!
    expect([row.input, row.output]).toEqual([0.3, 1.2])
  })
})
