import { describe, expect, test } from 'bun:test'
import {
  BUNDLED_SNAPSHOT_ID, normalizePriceRow, priceKey, quoteUsageCost, reconcileRowUpdate, snapshotIdOf,
  type PriceRow, type PricingContext, type PricingSnapshot, type QuoteInput,
} from './pricing'
import type { PricingAdjustmentsV1, PricingRule } from './pricing-adjustments'
import { emptyModelUsage, modelCostUSD, MODEL_PRICING, type ModelUsage } from './types'

const M = 1_000_000
const use = (o: Partial<ModelUsage>): ModelUsage => ({ ...emptyModelUsage(), ...o })
const T0 = '2026-12-01T00:00:00Z'

const row = (o: Partial<PriceRow>): PriceRow => ({
  input: 2, output: 10, cacheRead: null, cacheWrite: null, cacheWrite1h: null, sourceKind: 'official-api', ...o,
})
function snapshot(rows: Record<string, PriceRow>): PricingSnapshot {
  return { schemaVersion: 1, snapshotId: snapshotIdOf(rows), revision: 1, rows, sources: { fixture: { status: 'ok', fetchedAt: T0 } } }
}
const rule = (o: Partial<PricingRule>): PricingRule => ({
  id: 'r', billingProvider: 'openrouter', enabled: true, kind: 'percent', percent: 20,
  createdAt: T0, updatedAt: T0, ...o,
})
const docOf = (...rules: PricingRule[]): PricingAdjustmentsV1 => ({ schemaVersion: 1, revision: 7, rules })

const MODEL = 'vendor/model-x'
const SNAP = snapshot({ [priceKey('openrouter', MODEL)]: row({}) })
const sample = use({ inputTokens: M, outputTokens: M })

function q(o: Partial<QuoteInput> & { ctx?: PricingContext }) {
  const { ctx, ...rest } = o
  return quoteUsageCost({
    usage: sample, model: MODEL, billingProvider: 'openrouter', occurredAt: '2026-12-10T12:00:00Z',
    basis: 'reported-or-table', pricingContext: ctx ?? { snapshot: SNAP }, ...rest,
  })
}

describe('acceptance example (spec §5)', () => {
  test('list 2/10 x 1M/1M = 12', () => {
    const r = q({})
    expect(r.costUSD).toBeCloseTo(12, 10)
    expect(r.source).toBe('table')
    expect(r.coverage).toBe('full')
    expect(r.snapshotId).toBe(SNAP.snapshotId)
  })

  test('provider rule 20% -> 9.60 with savings 2.40', () => {
    const r = q({ ctx: { snapshot: SNAP, adjustments: docOf(rule({})) } })
    expect(r.costUSD).toBeCloseTo(9.6, 10)
    expect(r.listCostUSD).toBeCloseTo(12, 10)
    expect(r.savingsUSD).toBeCloseTo(2.4, 10)
    expect(r.adjustmentId).toBe('r')
    expect(r.adjustmentsRevision).toBe(7)
  })

  test('account rule 10% beats provider 20%: 10.80, NOT stacked 8.64 (mutant: stacking)', () => {
    const doc = docOf(rule({ id: 'p' }), rule({ id: 'a', accountKey: 'acct-1', percent: 10 }))
    const r = q({ accountKey: 'acct-1', ctx: { snapshot: SNAP, adjustments: doc } })
    expect(r.costUSD).toBeCloseTo(10.8, 10)
    expect(Math.abs((r.costUSD as number) - 8.64)).toBeGreaterThan(1)
    expect(r.adjustmentId).toBe('a')
  })

  test('account generic beats model override; account+model override beats account generic', () => {
    const model = rule({ id: 'm', modelKey: MODEL, kind: 'rateOverride', percent: undefined, ratesUSDPer1M: { input: 1, output: 5 } })
    const acct = rule({ id: 'a', accountKey: 'acct-1', percent: 10 })
    const both = rule({ id: 'am', accountKey: 'acct-1', modelKey: MODEL, kind: 'rateOverride', percent: undefined, ratesUSDPer1M: { input: 1, output: 5 } })
    expect(q({ accountKey: 'acct-1', ctx: { snapshot: SNAP, adjustments: docOf(model, acct) } }).adjustmentId).toBe('a')
    const r = q({ accountKey: 'acct-1', ctx: { snapshot: SNAP, adjustments: docOf(model, acct, both) } })
    expect(r.adjustmentId).toBe('am')
    expect(r.costUSD).toBeCloseTo(6, 10)
    expect(r.source).toBe('user-override')
  })

  test('declared cost 7.00 stays 7.00 and names the rule it did not apply', () => {
    const declared = use({ inputTokens: M, outputTokens: M, costUSD: 7, costSource: 'harness' })
    const r = q({ usage: declared, ctx: { snapshot: SNAP, adjustments: docOf(rule({})) } })
    expect(r.costUSD).toBe(7)
    expect(r.source).toBe('harness')
    expect(r.ruleNotApplied).toEqual({ adjustmentId: 'r', reason: 'declared-cost' })
  })
})

describe('percent edges', () => {
  test('0% equals list; 100% on a known model is 0', () => {
    expect(q({ ctx: { snapshot: SNAP, adjustments: docOf(rule({ percent: 0 })) } }).costUSD).toBe(12)
    const r = q({ ctx: { snapshot: SNAP, adjustments: docOf(rule({ percent: 100 })) } })
    expect(r.costUSD).toBe(0)
    expect(r.savingsUSD).toBeCloseTo(12, 10)
  })

  test('100% on an UNKNOWN model stays unknown (a rule never creates a price)', () => {
    const r = quoteUsageCost({
      usage: sample, model: 'nobody/never-heard-of-it', billingProvider: 'openrouter', basis: 'reported-or-table',
      pricingContext: { adjustments: docOf(rule({ percent: 100 })) },
    })
    expect(r.costUSD).toBeNull()
    expect(r.coverage).toBe('unknown')
    expect(r.gaps).toContain('unknown-model')
  })

  test('a rate override DOES price an unknown model, with gaps for the components it did not state', () => {
    const ov = rule({ kind: 'rateOverride', percent: undefined, ratesUSDPer1M: { input: 1, output: 3 } })
    const r = quoteUsageCost({
      usage: use({ inputTokens: M, outputTokens: M, cacheReadInputTokens: M }), model: 'nobody/new', billingProvider: 'openrouter',
      basis: 'reported-or-table', pricingContext: { adjustments: docOf(ov) },
    })
    expect(r.coverage).toBe('partial')
    expect(r.gaps).toContain('rate-missing:cacheRead')
    expect(r.costUSD).toBeCloseTo(4, 10)
    expect(r.listCostUSD).toBeNull()
    expect(r.source).toBe('user-override')
  })
})

describe('gateway, unknown, local, zero', () => {
  test('gateway id with no row: estimated at the direct rate, LABELLED, route rule not applied', () => {
    const id = 'openrouter/anthropic/claude-opus-4.8'
    const doc = docOf(rule({}))
    const r = quoteUsageCost({ usage: sample, model: id, billingProvider: 'openrouter', basis: 'reported-or-table', pricingContext: { adjustments: doc } })
    expect(r.rateOrigin).toBe('direct-estimate')
    expect(r.gaps).toContain('estimated-from-direct-rate')
    expect(r.ruleNotApplied).toEqual({ adjustmentId: 'r', reason: 'direct-estimate' })
    expect(r.costUSD).toBe(r.listCostUSD)
    expect(r.costUSD).toBeGreaterThan(0)
  })

  test('P1-2: a PURE model id billed by a gateway with no row is a labelled direct estimate; the gateway rule is NOT applied', () => {
    const r = quoteUsageCost({ usage: sample, model: 'claude-opus-5', billingProvider: 'openrouter', basis: 'reported-or-table', pricingContext: { adjustments: docOf(rule({})) } })
    expect(r.rateOrigin).toBe('direct-estimate')
    expect(r.gaps).toContain('estimated-from-direct-rate')
    expect(r.ruleNotApplied).toEqual({ adjustmentId: 'r', reason: 'direct-estimate' })
    expect(r.adjustmentId).toBeUndefined()
    expect(r.costUSD).toBe(r.listCostUSD)
  })

  test('P1-2: the model\'s own direct biller keeps the bundled base and its rule applies', () => {
    const r = quoteUsageCost({ usage: sample, model: 'claude-opus-5', billingProvider: 'anthropic', basis: 'reported-or-table', pricingContext: { adjustments: docOf(rule({ billingProvider: 'anthropic' })) } })
    expect(r.rateOrigin).toBe('bundled')
    expect(r.adjustmentId).toBe('r')
    expect(r.costUSD).toBeCloseTo((r.listCostUSD as number) * 0.8, 8)
  })

  test('P1-2: an incompatible biller (OpenAI model billed as anthropic) is an estimate too', () => {
    const r = quoteUsageCost({ usage: sample, model: 'gpt-6.1-sol', billingProvider: 'anthropic', basis: 'reported-or-table', pricingContext: { adjustments: docOf(rule({ billingProvider: 'anthropic' })) } })
    expect(r.rateOrigin).toBe('direct-estimate')
    expect(r.adjustmentId).toBeUndefined()
  })

  test('P1-2: a prefixed gateway id WITH a rateOverride uses the override, not the direct rate', () => {
    const id = 'openrouter/anthropic/claude-opus-4.8'
    const ov = rule({ kind: 'rateOverride', percent: undefined, ratesUSDPer1M: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1, cacheWrite1h: 2 } })
    const r = quoteUsageCost({ usage: sample, model: id, billingProvider: 'openrouter', basis: 'reported-or-table', pricingContext: { adjustments: docOf(ov) } })
    expect(r.costUSD).toBeCloseTo(3, 10)
    expect(r.source).toBe('user-override')
    expect(r.adjustmentId).toBe('r')
    expect(r.rateOrigin).toBe('direct-estimate')
    expect(r.ruleNotApplied).toBeUndefined()
  })

  test('P2-1: region / serviceTier select the row; an unmatched context falls back to the plain row and says so', () => {
    const S = snapshot({
      [priceKey('openrouter', MODEL)]: row({}),
      [priceKey('openrouter', MODEL, { region: 'eu' })]: row({ input: 4, output: 20, region: 'eu', fetchedAt: T0, normalizerRevision: 3 }),
    })
    const eu = q({ region: 'eu', ctx: { snapshot: S } })
    expect(eu.costUSD).toBeCloseTo(24, 10)
    expect(eu.rowProvenance).toMatchObject({ key: priceKey('openrouter', MODEL, { region: 'eu' }), fetchedAt: T0, normalizerRevision: 3, sourceKind: 'official-api' })
    const us = q({ region: 'us', ctx: { snapshot: S } })
    expect(us.costUSD).toBeCloseTo(12, 10)
    expect(us.gaps).toContain('price-context-unmatched')
    expect(priceKey('openrouter', MODEL, { serviceTier: 'priority' })).not.toBe(priceKey('openrouter', MODEL))
  })

  test('P2-1 r3: a snapshot row\'s context dimensions are readonly (type-level)', () => {
    const s = snapshot({ [priceKey('openrouter', MODEL)]: row({}) })
    const r = s.rows[priceKey('openrouter', MODEL)]!
    // @ts-expect-error region is readonly
    r.region = 'x'
    // @ts-expect-error serviceTier is readonly
    r.serviceTier = 'x'
    // @ts-expect-error deployment is readonly
    r.deployment = 'x'
    expect(true).toBe(true)
  })

  test('P2-5: context-unmatched fallback is partial; list and savings are not reported as complete', () => {
    const S = snapshot({ [priceKey('openrouter', MODEL)]: row({}), [priceKey('openrouter', MODEL, { region: 'eu' })]: row({ input: 4, output: 20, region: 'eu' }) })
    const us = q({ region: 'us', ctx: { snapshot: S, adjustments: docOf(rule({})) } })
    expect(us.gaps).toContain('price-context-unmatched')
    expect(us.coverage).toBe('partial')
    expect(us.listCostUSD).toBeNull()
    expect(us.savingsUSD).toBeNull()
    expect(q({ region: 'eu', ctx: { snapshot: S, adjustments: docOf(rule({})) } }).coverage).toBe('full')
  })

  test('P2-6: a rule naming a region applies only to that region; a rule without dimensions applies to all', () => {
    const S = snapshot({ [priceKey('openrouter', MODEL)]: row({}), [priceKey('openrouter', MODEL, { region: 'eu' })]: row({ input: 4, output: 20, region: 'eu' }) })
    const euRule = docOf(rule({ region: 'eu' }))
    expect(q({ region: 'eu', ctx: { snapshot: S, adjustments: euRule } }).costUSD).toBeCloseTo(24 * 0.8, 10)
    expect(q({ region: 'eu', ctx: { snapshot: S, adjustments: euRule } }).adjustmentId).toBe('r')
    expect(q({ region: 'us', ctx: { snapshot: S, adjustments: euRule } }).adjustmentId).toBeUndefined()
    expect(q({ ctx: { snapshot: S, adjustments: euRule } }).adjustmentId).toBeUndefined()
    const tierRule = docOf(rule({ serviceTier: 'priority' }))
    expect(q({ serviceTier: 'priority', ctx: { snapshot: SNAP, adjustments: tierRule } }).adjustmentId).toBe('r')
    expect(q({ serviceTier: 'flex', ctx: { snapshot: SNAP, adjustments: tierRule } }).adjustmentId).toBeUndefined()
    const any = docOf(rule({}))
    expect(q({ region: 'eu', ctx: { snapshot: S, adjustments: any } }).adjustmentId).toBe('r')
    expect(q({ region: 'us', ctx: { snapshot: S, adjustments: any } }).adjustmentId).toBe('r')
    // generic + eu rule at the same level both match eu: ambiguous, no rule
    const both = docOf(rule({ id: 'a' }), rule({ id: 'b', region: 'eu' }))
    expect(q({ region: 'eu', ctx: { snapshot: S, adjustments: both } }).gaps).toContain('ambiguous-rules')
  })

  test('P2-1: the quote carries per-component tokens and rates', () => {
    const r = q({ ctx: { snapshot: SNAP, adjustments: docOf(rule({})) } })
    expect(r.components).toEqual([
      { component: 'input', tokens: M, listRateUSDPer1M: 2, effectiveRateUSDPer1M: 1.6 },
      { component: 'output', tokens: M, listRateUSDPer1M: 10, effectiveRateUSDPer1M: 8 },
    ])
    expect(r.rowProvenance?.sourceKind).toBe('official-api')
  })

  test('P2-2: usage in a unit the row cannot price (web search) makes the quote partial, with a named gap', () => {
    const r = q({ usage: use({ inputTokens: M, outputTokens: M, webSearchRequests: 3 }), ctx: { snapshot: SNAP } })
    expect(r.costUSD).toBeCloseTo(12, 10)
    expect(r.coverage).toBe('partial')
    expect(r.gaps).toContain('unpriced-unit:webSearchRequests')
    expect(r.savingsUSD).toBeNull()
    expect(q({ usage: use({ inputTokens: M, outputTokens: M }), ctx: { snapshot: SNAP } }).coverage).toBe('full')
  })

  test('local model is zero with no fictitious saving', () => {
    const r = quoteUsageCost({ usage: sample, model: 'opencode/big-pickle', billingProvider: 'opencode-zen', basis: 'reported-or-table', pricingContext: { adjustments: docOf(rule({ billingProvider: 'opencode-zen' })) } })
    expect(r.costUSD).toBe(0)
    expect(r.savingsUSD).toBe(0)
    expect(r.rateOrigin).toBe('local')
  })

  test('declared explicit ZERO is kept (not unknown, not discounted)', () => {
    const r = q({ usage: use({ inputTokens: 5, costUSD: 0, costSource: 'harness' }), ctx: { snapshot: SNAP, adjustments: docOf(rule({})) } })
    expect(r.costUSD).toBe(0)
    expect(r.coverage).toBe('full')
  })

  test('mixed without decomposition keeps the stored total and says it could not be redone', () => {
    const r = q({ usage: use({ inputTokens: M, costUSD: 5, costSource: 'mixed', unpricedTokens: 10 }), ctx: { snapshot: SNAP, adjustments: docOf(rule({})) } })
    expect(r.costUSD).toBe(5)
    expect(r.source).toBe('mixed')
    expect(r.gaps).toContain('mixed-not-decomposable')
  })

  test('mixed WITH decomposition: the discount reaches only the tabled part', () => {
    const r = q({
      usage: use({ inputTokens: 2 * M, costUSD: 7, costSource: 'mixed' }),
      decomposition: { declaredCostUSD: 7, tabledUsage: use({ inputTokens: M, outputTokens: M }) },
      ctx: { snapshot: SNAP, adjustments: docOf(rule({})) },
    })
    expect(r.costUSD).toBeCloseTo(7 + 9.6, 10)
    expect(r.source).toBe('mixed')
  })

  test('table-estimate ignores a declared cost and, by default, user rules', () => {
    const declared = use({ inputTokens: M, outputTokens: M, costUSD: 7, costSource: 'harness' })
    const r = q({ usage: declared, basis: 'table-estimate', ctx: { snapshot: SNAP, adjustments: docOf(rule({})) } })
    expect(r.costUSD).toBeCloseTo(12, 10)
    expect(r.adjustmentsRevision).toBeNull()
    const opt = q({ usage: declared, basis: 'table-estimate', adjustmentPolicy: 'user-rules', ctx: { snapshot: SNAP, adjustments: docOf(rule({})) } })
    expect(opt.costUSD).toBeCloseTo(9.6, 10)
  })
})

describe('TTL cache-write split', () => {
  const ROW = row({ cacheRead: 0.2, cacheWrite: 2.5, cacheWrite1h: 4 })
  const S = snapshot({ [priceKey('openrouter', MODEL)]: ROW })
  test('split present prices each portion at its rate; discount scales both', () => {
    const u = use({ cacheCreationInputTokens: 2 * M, cacheCreation1hInputTokens: M, cacheCreation5mInputTokens: M })
    expect(q({ usage: u, ctx: { snapshot: S } }).costUSD).toBeCloseTo(6.5, 10)
    expect(q({ usage: u, ctx: { snapshot: S, adjustments: docOf(rule({ percent: 50 })) } }).costUSD).toBeCloseTo(3.25, 10)
  })
  test('no split: everything at the 5-minute rate', () => {
    expect(q({ usage: use({ cacheCreationInputTokens: 2 * M }), ctx: { snapshot: S } }).costUSD).toBeCloseTo(5, 10)
  })
  test('a half split is no split (both-or-neither)', () => {
    const u = use({ cacheCreationInputTokens: 2 * M, cacheCreation1hInputTokens: M })
    expect(q({ usage: u, ctx: { snapshot: S } }).costUSD).toBeCloseTo(5, 10)
  })
  test('a needed component the source never published is a partial, never a zero', () => {
    const r = q({ usage: use({ cacheCreationInputTokens: M, cacheCreation1hInputTokens: M, cacheCreation5mInputTokens: 0 }), ctx: { snapshot: snapshot({ [priceKey('openrouter', MODEL)]: row({ cacheWrite: 2.5 }) }) } })
    expect(r.coverage).toBe('partial')
    expect(r.gaps).toContain('rate-missing:cacheWrite1h')
    expect(r.savingsUSD).toBeNull()
  })
})

describe('surviving-mutant guards (QA S1 r1)', () => {
  const S = snapshot({ [priceKey('openrouter', MODEL)]: row({ input: 2, output: 10, cacheRead: 0.5, cacheWrite: 2.5, cacheWrite1h: 4 }) })
  test('a percent rule scales cacheRead too', () => {
    const r = q({ usage: use({ cacheReadInputTokens: M }), ctx: { snapshot: S, adjustments: docOf(rule({ percent: 20 })) } })
    expect(r.costUSD).toBeCloseTo(0.4, 10)
    expect(r.components[0]).toMatchObject({ component: 'cacheRead', listRateUSDPer1M: 0.5 })
  })
  test('tiers listed OUT of order still pick the highest boundary, not the last in the array', () => {
    const t = row({ input: 1, output: 0, tiers: [{ minPromptTokens: 1000, rates: { input: 3 } }, { minPromptTokens: 100, rates: { input: 2 } }] })
    const s = snapshot({ [priceKey('openrouter', MODEL)]: t })
    expect(q({ usage: use({ inputTokens: M }), promptTokens: 5000, ctx: { snapshot: s } }).costUSD).toBeCloseTo(3, 10)
    expect(q({ usage: use({ inputTokens: M }), promptTokens: 500, ctx: { snapshot: s } }).costUSD).toBeCloseTo(2, 10)
  })
  test('a half split with ONLY the 5m half is no split either (both-or-neither, both directions)', () => {
    const u = use({ cacheCreationInputTokens: 2 * M, cacheCreation5mInputTokens: M })
    expect(q({ usage: u, ctx: { snapshot: S } }).costUSD).toBeCloseTo(5, 10)
    expect(q({ usage: u, ctx: { snapshot: S } }).components).toEqual([{ component: 'cacheWrite', tokens: 2 * M, listRateUSDPer1M: 2.5, effectiveRateUSDPer1M: 2.5 }])
    expect(quoteUsageCost({ usage: u, model: 'claude-opus-5', billingProvider: null, basis: 'reported-or-table' }).costUSD).toBe(modelCostUSD(u, 'claude-opus-5'))
    const only1h = use({ cacheCreationInputTokens: 2 * M, cacheCreation1hInputTokens: M })
    expect(quoteUsageCost({ usage: only1h, model: 'claude-opus-5', billingProvider: null, basis: 'reported-or-table' }).costUSD).toBe(modelCostUSD(only1h, 'claude-opus-5'))
  })
})

describe('UTC validity intervals [from, until)', () => {
  const dated = rule({ validFrom: '2026-12-10T00:00:00Z', validUntil: '2026-12-11T00:00:00Z' })
  const at = (t: string | null) => q({ occurredAt: t, ctx: { snapshot: SNAP, adjustments: docOf(dated) } })
  test('start inclusive, end exclusive', () => {
    expect(at('2026-12-10T00:00:00Z').adjustmentId).toBe('r')
    expect(at('2026-12-10T23:59:59.999Z').adjustmentId).toBe('r')
    expect(at('2026-12-11T00:00:00Z').adjustmentId).toBeUndefined()
    expect(at('2026-12-09T23:59:59Z').adjustmentId).toBeUndefined()
  })
  test('an offset instant is compared as UTC', () => {
    expect(at('2026-12-10T20:59:59-03:00').adjustmentId).toBe('r') // 23:59:59Z
    expect(at('2026-12-10T21:00:00-03:00').adjustmentId).toBeUndefined() // 00:00:00Z of the 11th: end exclusive
    expect(at('2026-12-10T02:00:00+03:00').adjustmentId).toBeUndefined() // 23:00Z of the 9th
    expect(at('2026-12-11T01:00:00+03:00').adjustmentId).toBe('r') // 22:00Z of the 10th
  })
  test('no timestamp: a dated rule does not apply and the quote says why', () => {
    const r = at(null)
    expect(r.adjustmentId).toBeUndefined()
    expect(r.gaps).toContain('timestamp-missing')
    expect(r.costUSD).toBeCloseTo(12, 10)
  })
  test('an undated rule applies without a timestamp', () => {
    expect(q({ occurredAt: null, ctx: { snapshot: SNAP, adjustments: docOf(rule({})) } }).adjustmentId).toBe('r')
  })
})

describe('identity gates the rules', () => {
  test('no billing provider -> no rule applies, base rate only, gap named', () => {
    const r = quoteUsageCost({ usage: sample, model: 'claude-opus-5', billingProvider: null, basis: 'reported-or-table', pricingContext: { adjustments: docOf(rule({ billingProvider: 'anthropic' })) } })
    expect(r.adjustmentId).toBeUndefined()
    expect(r.gaps).toContain('billing-provider-unknown')
    expect(r.costUSD).toBe(r.listCostUSD)
  })
  test('an account rule does not apply without a known account (and says so)', () => {
    const r = q({ accountKey: null, ctx: { snapshot: SNAP, adjustments: docOf(rule({ accountKey: 'acct-1' })) } })
    expect(r.adjustmentId).toBeUndefined()
    expect(r.gaps).toContain('account-unknown')
  })
  test("another provider's rule never reaches this route", () => {
    expect(q({ ctx: { snapshot: SNAP, adjustments: docOf(rule({ billingProvider: 'anthropic' })) } }).adjustmentId).toBeUndefined()
  })
  test('two applicable rules at the same level are ambiguous: NONE applies, order never decides', () => {
    const r = q({ ctx: { snapshot: SNAP, adjustments: docOf(rule({ id: 'a', percent: 10 }), rule({ id: 'b', percent: 50 })) } })
    expect(r.adjustmentId).toBeUndefined()
    expect(r.gaps).toContain('ambiguous-rules')
    const rev = q({ ctx: { snapshot: SNAP, adjustments: docOf(rule({ id: 'b', percent: 50 }), rule({ id: 'a', percent: 10 })) } })
    expect(rev.costUSD).toBe(r.costUSD)
  })
  test('a disabled rule is ignored', () => {
    expect(q({ ctx: { snapshot: SNAP, adjustments: docOf(rule({ enabled: false })) } }).adjustmentId).toBeUndefined()
  })
})

describe('tiers (per-request prompt size)', () => {
  const tiered = row({ input: 1, output: 4, tiers: [{ minPromptTokens: 200_000, rates: { input: 2, output: 8 } }] })
  const S = snapshot({ [priceKey('openrouter', MODEL)]: tiered })
  const one = use({ inputTokens: M, outputTokens: M })
  test('below the boundary the base applies; at/above it the tier applies', () => {
    expect(q({ usage: one, promptTokens: 199_999, ctx: { snapshot: S } }).costUSD).toBeCloseTo(5, 10)
    expect(q({ usage: one, promptTokens: 200_000, ctx: { snapshot: S } }).costUSD).toBeCloseTo(10, 10)
  })
  test('tiers never add up: the highest matching one only', () => {
    const two = row({ input: 1, output: 0, tiers: [{ minPromptTokens: 100, rates: { input: 2 } }, { minPromptTokens: 1000, rates: { input: 3 } }] })
    const s = snapshot({ [priceKey('openrouter', MODEL)]: two })
    expect(q({ usage: use({ inputTokens: M }), promptTokens: 5000, ctx: { snapshot: s } }).costUSD).toBeCloseTo(3, 10)
  })
  test('no per-request size: base rate + partial "tier-undeterminable"', () => {
    const r = q({ usage: one, ctx: { snapshot: S } })
    expect(r.costUSD).toBeCloseTo(5, 10)
    expect(r.coverage).toBe('partial')
    expect(r.gaps).toContain('tier-undeterminable')
  })
})

describe('published rates (sentinel, strings, zero)', () => {
  test('strings are decimals, empty/absent are absent, explicit 0 stays 0', () => {
    const n = normalizePriceRow({ input: '0.000002', output: 0, cacheRead: '', cacheWrite: undefined })
    expect(n.ok && n.row).toEqual({ input: 0.000002, output: 0, cacheRead: null, cacheWrite: null, cacheWrite1h: null })
  })
  test('-1 is the router sentinel: refused as a rate', () => {
    expect(normalizePriceRow({ input: '-1', output: '-1' })).toEqual({ ok: false, reason: 'variable-price-sentinel' })
  })
  test('N2: an ordinary invalid row KEEPS the previous rate; a sentinel NEVER does', () => {
    const prev = { input: 2, output: 10, cacheRead: null, cacheWrite: null, cacheWrite1h: null }
    expect(reconcileRowUpdate(prev, { input: 'abc', output: 1 })).toMatchObject({ row: prev, keptPrevious: true })
    expect(reconcileRowUpdate(prev, { input: -1, output: -1 })).toEqual({ row: null, keptPrevious: false, reason: 'variable-price-sentinel' })
  })
  test('P2-3: the sentinel wins in ANY component, even after an ordinary invalid one', () => {
    const prev = { input: 2, output: 10, cacheRead: null, cacheWrite: null, cacheWrite1h: null }
    expect(normalizePriceRow({ input: 'abc', output: -1 })).toEqual({ ok: false, reason: 'variable-price-sentinel' })
    expect(reconcileRowUpdate(prev, { input: 'abc', output: -1 })).toEqual({ row: null, keptPrevious: false, reason: 'variable-price-sentinel' })
    expect(reconcileRowUpdate(prev, { input: 1, output: 2, cacheRead: 'x', cacheWrite1h: '-1' })).toMatchObject({ row: null, reason: 'variable-price-sentinel' })
    expect(reconcileRowUpdate(prev, { input: 'abc', output: 1 })).toMatchObject({ row: prev, keptPrevious: true })
  })
  test('snapshot id is a content id: same rows same id, any change a new one', () => {
    const a = { x: row({}) }
    expect(snapshotIdOf(a)).toBe(snapshotIdOf({ x: row({}) }))
    expect(snapshotIdOf(a)).not.toBe(snapshotIdOf({ x: row({ input: 3 }) }))
  })
})

describe('wrappers without rules are byte-identical to modelCostUSD', () => {
  const usages: ModelUsage[] = [
    use({}),
    use({ inputTokens: 123_456, outputTokens: 7_890, cacheReadInputTokens: 4_000_000, cacheCreationInputTokens: 55_555 }),
    use({ inputTokens: 1, outputTokens: 2, cacheCreationInputTokens: 900_000, cacheCreation1hInputTokens: 600_000, cacheCreation5mInputTokens: 300_000 }),
    use({ inputTokens: 10, cacheCreationInputTokens: 10, cacheCreation1hInputTokens: 10 }),
    use({ inputTokens: 5_000, costUSD: 0, costSource: 'harness' }),
    use({ inputTokens: 5_000, costUSD: 3.14159, costSource: 'harness' }),
    use({ inputTokens: 5_000, costUSD: 2, costSource: 'mixed', unpricedTokens: 3 }),
  ]
  const models = [...Object.keys(MODEL_PRICING), 'claude-opus-5-20260101', 'openrouter/anthropic/claude-opus-4.8', 'opencode/big-pickle', 'opencode/x-free', 'no-such-model', '']
  test('every bundled model x every fixture usage, with and without an (empty) context', () => {
    let n = 0
    for (const model of models) for (const usage of usages) {
      const legacy = modelCostUSD(usage, model)
      for (const ctx of [undefined, { adjustments: docOf() }]) {
        const r = quoteUsageCost({ usage, model, billingProvider: null, basis: 'reported-or-table', pricingContext: ctx })
        expect(r.costUSD).toBe(legacy)
        expect(r.snapshotId).toBe(BUNDLED_SNAPSHOT_ID)
        n++
      }
    }
    expect(n).toBeGreaterThan(500)
  })
})
