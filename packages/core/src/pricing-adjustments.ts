/**
 * pricing-adjustments.ts — the user's API discounts and negotiated rates (PRECOS S1, spec §5).
 *
 * `PricingAdjustmentsV1` is a MACHINE document, separate from plans (`billing.accountProfiles`) and
 * from credentials. This module is PURE: it validates a document, plans a write (refusing overlaps),
 * and SELECTS the one rule that applies to a usage. It prices nothing — `pricing.ts` does.
 *
 * Invariants:
 *  - ONE rule, never stacked. Precedence (a proposed owner decision, see docs/pricing.md):
 *    account+model > account (any model) > model (any account) > provider.
 *  - Order in the array never decides money: two applicable rules at the SAME level make the result
 *    ambiguous and NO rule applies (the write path refuses to create that state in the first place).
 *  - Validity is `[validFrom, validUntil)` in UTC ISO, evaluated at the USAGE instant — never `now`.
 *    A dated rule with no usage timestamp does not apply (and says why); an undated one may.
 *  - A rule scoped to an account never applies to a usage with no known account, and never borrows
 *    the account connected today.
 *  - `percent` and `rateOverride` are different kinds and never combine in one rule.
 */
import { instantMs, type BillingProviderId } from './pricing-identity'

export const RATE_COMPONENTS = ['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h'] as const
export type RateComponent = (typeof RATE_COMPONENTS)[number]
/** USD per 1M tokens, only the components the user stated. */
export type PartialRates = Partial<Record<RateComponent, number>>

export interface PricingRule {
  id: string
  billingProvider: BillingProviderId
  accountKey?: string
  /** The exact route model id (region/tier belong here when needed). */
  modelKey?: string
  /** Tariff-context dimensions (§5): when set, the rule applies only to a usage quoted in that context; absent = any. */
  region?: string
  serviceTier?: string
  deployment?: string
  enabled: boolean
  kind: 'percent' | 'rateOverride'
  /** 0..100, at most four decimals. */
  percent?: number
  ratesUSDPer1M?: PartialRates
  /** UTC ISO instants, `[validFrom, validUntil)`. */
  validFrom?: string
  validUntil?: string
  createdAt: string
  updatedAt: string
  note?: string
}

export interface PricingAdjustmentsV1 {
  schemaVersion: 1
  revision: number
  rules: PricingRule[]
}

export const EMPTY_ADJUSTMENTS: PricingAdjustmentsV1 = Object.freeze({ schemaVersion: 1, revision: 0, rules: [] }) as PricingAdjustmentsV1

/** A rule's specificity level; higher wins. */
export type RuleLevel = 4 | 3 | 2 | 1
export function ruleLevel(r: Pick<PricingRule, 'accountKey' | 'modelKey'>): RuleLevel {
  if (r.accountKey && r.modelKey) return 4
  if (r.accountKey) return 3
  if (r.modelKey) return 2
  return 1
}

export interface RuleIssue { code: string; field: string; message: string }

const decimalsOf = (n: number): number => {
  const s = String(n)
  if (/e/i.test(s)) return 99
  const i = s.indexOf('.')
  return i < 0 ? 0 : s.length - i - 1
}

/** Schema validation of ONE rule. An empty list means valid. Never throws. */
export function validateRule(r: PricingRule): RuleIssue[] {
  const out: RuleIssue[] = []
  const bad = (code: string, field: string, message: string) => out.push({ code, field, message })
  if (!r || typeof r !== 'object') return [{ code: 'shape', field: '', message: 'not an object' }]
  if (!r.id || typeof r.id !== 'string') bad('id', 'id', 'id is required')
  if (!r.billingProvider) bad('provider', 'billingProvider', 'a billing provider is required')
  if (r.kind === 'percent') {
    if (r.ratesUSDPer1M !== undefined) bad('mixed', 'ratesUSDPer1M', 'a percent rule carries no rates')
    const p = r.percent
    if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 100) bad('percent', 'percent', 'percent must be a number in [0, 100]')
    else if (decimalsOf(p) > 4) bad('percent-precision', 'percent', 'percent has at most four decimals')
  } else if (r.kind === 'rateOverride') {
    if (r.percent !== undefined) bad('mixed', 'percent', 'a rate override carries no percent')
    const rates = r.ratesUSDPer1M
    const keys = rates ? Object.keys(rates) : []
    if (!rates || keys.length === 0) bad('rates', 'ratesUSDPer1M', 'at least one rate is required')
    for (const k of keys) {
      const v = (rates as Record<string, unknown>)[k]
      if (!(RATE_COMPONENTS as readonly string[]).includes(k)) bad('rate-component', `ratesUSDPer1M.${k}`, 'unknown rate component')
      else if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) bad('rate-value', `ratesUSDPer1M.${k}`, 'a rate is a finite number >= 0')
    }
  } else {
    bad('kind', 'kind', 'kind is percent or rateOverride')
  }
  const from = r.validFrom === undefined ? null : instantMs(r.validFrom)
  const until = r.validUntil === undefined ? null : instantMs(r.validUntil)
  if (from !== null && Number.isNaN(from)) bad('date', 'validFrom', 'validFrom must be an ISO timestamp with a zone')
  if (until !== null && Number.isNaN(until)) bad('date', 'validUntil', 'validUntil must be an ISO timestamp with a zone')
  if (from !== null && until !== null && !Number.isNaN(from) && !Number.isNaN(until) && !(from < until)) {
    bad('interval', 'validUntil', 'validFrom must be before validUntil')
  }
  return out
}

const intervalOf = (r: PricingRule): [number, number] => [
  r.validFrom === undefined ? -Infinity : instantMs(r.validFrom),
  r.validUntil === undefined ? Infinity : instantMs(r.validUntil),
]

const sameScope = (a: PricingRule, b: PricingRule): boolean =>
  a.billingProvider === b.billingProvider
  && (a.accountKey ?? null) === (b.accountKey ?? null)
  && (a.modelKey ?? null) === (b.modelKey ?? null)
  && (a.region ?? null) === (b.region ?? null)
  && (a.serviceTier ?? null) === (b.serviceTier ?? null)
  && (a.deployment ?? null) === (b.deployment ?? null)

/** Do two half-open intervals share an instant? */
function overlaps(a: PricingRule, b: PricingRule): boolean {
  const [af, au] = intervalOf(a)
  const [bf, bu] = intervalOf(b)
  return af < bu && bf < au
}

export type WritePlan =
  | { ok: true; doc: PricingAdjustmentsV1 }
  | { ok: false; status: 400 | 409; issues: RuleIssue[]; conflicts: string[] }

/**
 * Plan creating (or replacing, same id) a rule. Refuses an invalid rule (400) and an overlap with an
 * ENABLED rule of the same scope (409, naming the conflicting ids) — so "the last rule wins" can
 * never be what decides money. A disabled rule never conflicts. Optimistic control:
 * `expectedRevision` must equal the document's, else 409 `revision`.
 */
export function planRuleUpsert(doc: PricingAdjustmentsV1, rule: PricingRule, expectedRevision: number): WritePlan {
  if (expectedRevision !== doc.revision) {
    return { ok: false, status: 409, issues: [{ code: 'revision', field: 'revision', message: `revision is ${doc.revision}, not ${expectedRevision}` }], conflicts: [] }
  }
  const issues = validateRule(rule)
  if (issues.length) return { ok: false, status: 400, issues, conflicts: [] }
  const others = doc.rules.filter(r => r.id !== rule.id)
  const conflicts = rule.enabled
    ? others.filter(r => r.enabled && sameScope(r, rule) && overlaps(r, rule)).map(r => r.id)
    : []
  if (conflicts.length) {
    return { ok: false, status: 409, issues: [{ code: 'overlap', field: 'validFrom', message: 'overlaps an enabled rule of the same scope' }], conflicts }
  }
  const rules = doc.rules.some(r => r.id === rule.id)
    ? doc.rules.map(r => (r.id === rule.id ? rule : r))
    : [...doc.rules, rule]
  return { ok: true, doc: { schemaVersion: 1, revision: doc.revision + 1, rules } }
}

/** Plan removing a rule; unknown id is 400, a stale revision 409. */
export function planRuleRemove(doc: PricingAdjustmentsV1, id: string, expectedRevision: number): WritePlan {
  if (expectedRevision !== doc.revision) {
    return { ok: false, status: 409, issues: [{ code: 'revision', field: 'revision', message: `revision is ${doc.revision}, not ${expectedRevision}` }], conflicts: [] }
  }
  if (!doc.rules.some(r => r.id === id)) return { ok: false, status: 400, issues: [{ code: 'unknown-rule', field: 'id', message: 'no such rule' }], conflicts: [] }
  return { ok: true, doc: { schemaVersion: 1, revision: doc.revision + 1, rules: doc.rules.filter(r => r.id !== id) } }
}

export interface RuleContext {
  billingProvider: BillingProviderId | null
  accountKey: string | null
  routeModelId: string
  occurredAt?: string | null
  /** The tariff context of the quote; a rule naming a dimension needs the same value here. */
  region?: string
  serviceTier?: string
  deployment?: string
}

export type RuleSelection =
  | { kind: 'none'; gaps: string[] }
  | { kind: 'rule'; rule: PricingRule; level: RuleLevel; gaps: string[] }

/**
 * Pick the ONE rule that applies to a usage, or none. `gaps` names why a rule that WOULD have applied
 * could not be evaluated (no billing provider, no account, no timestamp, ambiguity) so the quote can
 * say so instead of silently pricing at list.
 */
export function selectRule(doc: PricingAdjustmentsV1 | null | undefined, ctx: RuleContext): RuleSelection {
  const gaps: string[] = []
  if (!doc) return { kind: 'none', gaps }
  const enabled = doc.rules.filter(r => r.enabled)
  if (enabled.length === 0) return { kind: 'none', gaps }
  // No known billing provider: no provider/account/model rule can apply.
  if (ctx.billingProvider === null) return { kind: 'none', gaps: ['billing-provider-unknown'] }
  const t = instantMs(ctx.occurredAt ?? null)
  const candidates: PricingRule[] = []
  for (const r of enabled) {
    if (r.billingProvider !== ctx.billingProvider) continue
    if (r.modelKey !== undefined && r.modelKey !== ctx.routeModelId) continue
    if (r.region !== undefined && r.region !== ctx.region) continue
    if (r.serviceTier !== undefined && r.serviceTier !== ctx.serviceTier) continue
    if (r.deployment !== undefined && r.deployment !== ctx.deployment) continue
    if (r.accountKey !== undefined) {
      if (ctx.accountKey === null) { if (!gaps.includes('account-unknown')) gaps.push('account-unknown'); continue }
      if (r.accountKey !== ctx.accountKey) continue
    }
    if (r.validFrom !== undefined || r.validUntil !== undefined) {
      if (Number.isNaN(t)) { if (!gaps.includes('timestamp-missing')) gaps.push('timestamp-missing'); continue }
      const [from, until] = intervalOf(r)
      if (!(t >= from && t < until)) continue
    }
    candidates.push(r)
  }
  if (candidates.length === 0) return { kind: 'none', gaps }
  const top = Math.max(...candidates.map(ruleLevel)) as RuleLevel
  const atTop = candidates.filter(r => ruleLevel(r) === top)
  if (atTop.length > 1) return { kind: 'none', gaps: [...gaps, 'ambiguous-rules'] }
  return { kind: 'rule', rule: atTop[0]!, level: top, gaps }
}
