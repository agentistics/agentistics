import { describe, expect, test } from 'bun:test'
import {
  EMPTY_ADJUSTMENTS, planRuleRemove, planRuleUpsert, ruleLevel, selectRule, validateRule,
  type PricingAdjustmentsV1, type PricingRule,
} from './pricing-adjustments'

const T = '2026-12-01T00:00:00Z'
const rule = (o: Partial<PricingRule> = {}): PricingRule => ({
  id: 'r1', billingProvider: 'openrouter', enabled: true, kind: 'percent', percent: 20, createdAt: T, updatedAt: T, ...o,
})
const doc = (...rules: PricingRule[]): PricingAdjustmentsV1 => ({ schemaVersion: 1, revision: 3, rules })
const codes = (r: PricingRule) => validateRule(r).map(i => i.code)

describe('validateRule', () => {
  test('a good percent and a good override pass', () => {
    expect(validateRule(rule())).toEqual([])
    expect(validateRule(rule({ kind: 'rateOverride', percent: undefined, ratesUSDPer1M: { input: 1, output: 0 } }))).toEqual([])
  })
  test('percent bounds 0..100 inclusive, four decimals at most', () => {
    expect(codes(rule({ percent: 0 }))).toEqual([])
    expect(codes(rule({ percent: 100 }))).toEqual([])
    expect(codes(rule({ percent: 100.0001 }))).toContain('percent')
    expect(codes(rule({ percent: -0.0001 }))).toContain('percent')
    expect(codes(rule({ percent: NaN }))).toContain('percent')
    expect(codes(rule({ percent: 12.3456 }))).toEqual([])
    expect(codes(rule({ percent: 12.34567 }))).toContain('percent-precision')
  })
  test('percent and override never combine', () => {
    expect(codes(rule({ ratesUSDPer1M: { input: 1 } }))).toContain('mixed')
    expect(codes(rule({ kind: 'rateOverride', percent: 5, ratesUSDPer1M: { input: 1 } }))).toContain('mixed')
  })
  test('override rates are finite and >= 0, known components, at least one', () => {
    const ov = (r: PricingRule['ratesUSDPer1M']) => rule({ kind: 'rateOverride', percent: undefined, ratesUSDPer1M: r })
    expect(codes(ov({}))).toContain('rates')
    expect(codes(ov({ input: -1 }))).toContain('rate-value')
    expect(codes(ov({ input: Infinity }))).toContain('rate-value')
    expect(codes(ov({ bogus: 1 } as never))).toContain('rate-component')
  })
  test('dates are zoned ISO instants with from < until', () => {
    expect(codes(rule({ validFrom: '2026-12-01' }))).toContain('date')
    expect(codes(rule({ validFrom: '2026-12-02T00:00:00Z', validUntil: '2026-12-01T00:00:00Z' }))).toContain('interval')
    expect(codes(rule({ validFrom: '2026-12-01T00:00:00Z', validUntil: '2026-12-01T00:00:00Z' }))).toContain('interval')
    expect(codes(rule({ validFrom: '2026-12-01T00:00:00Z', validUntil: '2026-12-02T00:00:00Z' }))).toEqual([])
  })
})

describe('planRuleUpsert', () => {
  test('creates, bumps the revision, appends', () => {
    const p = planRuleUpsert(EMPTY_ADJUSTMENTS, rule(), 0)
    expect(p.ok && p.doc.revision).toBe(1)
    expect(p.ok && p.doc.rules.length).toBe(1)
  })
  test('a stale revision is a 409', () => {
    const p = planRuleUpsert(doc(), rule(), 2)
    expect(p).toMatchObject({ ok: false, status: 409 })
  })
  test('invalid is a 400 and changes nothing', () => {
    expect(planRuleUpsert(doc(), rule({ percent: 101 }), 3)).toMatchObject({ ok: false, status: 400 })
  })
  test('same scope + overlapping interval is a 409 naming the conflicting ids', () => {
    const p = planRuleUpsert(doc(rule({ id: 'a' })), rule({ id: 'b' }), 3)
    expect(p).toMatchObject({ ok: false, status: 409, conflicts: ['a'] })
  })
  test('adjacent half-open intervals do not overlap; one second of overlap does', () => {
    const a = rule({ id: 'a', validFrom: '2026-12-01T00:00:00Z', validUntil: '2026-12-10T00:00:00Z' })
    expect(planRuleUpsert(doc(a), rule({ id: 'b', validFrom: '2026-12-10T00:00:00Z' }), 3).ok).toBe(true)
    expect(planRuleUpsert(doc(a), rule({ id: 'b', validFrom: '2026-12-09T23:59:59Z' }), 3).ok).toBe(false)
  })
  test('different scope never conflicts; a disabled rule never conflicts', () => {
    expect(planRuleUpsert(doc(rule({ id: 'a' })), rule({ id: 'b', accountKey: 'x' }), 3).ok).toBe(true)
    expect(planRuleUpsert(doc(rule({ id: 'a', enabled: false })), rule({ id: 'b' }), 3).ok).toBe(true)
  })
  test('replacing the same id is an update, not a conflict with itself', () => {
    const p = planRuleUpsert(doc(rule({ id: 'a' })), rule({ id: 'a', percent: 30 }), 3)
    expect(p.ok && p.doc.rules.map(r => r.percent)).toEqual([30])
  })
})

describe('planRuleRemove', () => {
  test('removes, bumps revision; unknown id 400; stale revision 409', () => {
    const d = doc(rule({ id: 'a' }))
    const ok = planRuleRemove(d, 'a', 3)
    expect(ok.ok && ok.doc).toMatchObject({ revision: 4, rules: [] })
    expect(planRuleRemove(d, 'zz', 3)).toMatchObject({ ok: false, status: 400 })
    expect(planRuleRemove(d, 'a', 1)).toMatchObject({ ok: false, status: 409 })
  })
})

describe('selectRule', () => {
  const ctx = { billingProvider: 'openrouter' as const, accountKey: 'acct-1', routeModelId: 'm', occurredAt: '2026-12-10T00:00:00Z' }
  test('levels: account+model 4 > account 3 > model 2 > provider 1', () => {
    expect([ruleLevel({ accountKey: 'a', modelKey: 'm' }), ruleLevel({ accountKey: 'a' }), ruleLevel({ modelKey: 'm' }), ruleLevel({})]).toEqual([4, 3, 2, 1])
  })
  test('the highest level wins regardless of array order', () => {
    const rules = [rule({ id: 'p' }), rule({ id: 'm', modelKey: 'm' }), rule({ id: 'a', accountKey: 'acct-1' }), rule({ id: 'am', accountKey: 'acct-1', modelKey: 'm' })]
    for (const order of [rules, [...rules].reverse(), [rules[2]!, rules[0]!, rules[3]!, rules[1]!]]) {
      const s = selectRule(doc(...order), ctx)
      expect(s.kind === 'rule' && s.rule.id).toBe('am')
    }
  })
  test('a model rule must name the EXACT route id (no prefix, no canonical form)', () => {
    expect(selectRule(doc(rule({ modelKey: 'm' })), { ...ctx, routeModelId: 'openrouter/m' }).kind).toBe('none')
  })
  test('null / empty document selects nothing, silently', () => {
    expect(selectRule(null, ctx)).toEqual({ kind: 'none', gaps: [] })
    expect(selectRule(doc(), ctx)).toEqual({ kind: 'none', gaps: [] })
  })
  test('a rule of a DIFFERENT account is a plain non-match, not a gap', () => {
    expect(selectRule(doc(rule({ accountKey: 'other' })), ctx)).toEqual({ kind: 'none', gaps: [] })
  })
})
