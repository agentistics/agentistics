/**
 * pricing.ts — THE one pure function that turns a usage into money (PRECOS S1, spec §4–§5).
 *
 * `quoteUsageCost` takes tokens, a billing identity, the instant of the usage and an immutable
 * context (a price snapshot + a revision of the user's adjustments), and answers a `CostQuote`.
 * Nothing here reads the clock, the disk or the network, and nothing mutates `MODEL_PRICING`.
 *
 * Order of decisions (spec §5):
 *  1. `reported-or-table`: a cost the provider/harness DECLARED wins, an explicit zero included, and
 *     no rule touches it. A mixed (declared + tabled) total is discounted only when the caller hands
 *     over its decomposition; otherwise it is kept as it is and the quote says it could not be redone.
 *     `table-estimate` (Benchmark) ignores declared costs and, by default, user rules.
 *  2. Resolve the base rate: snapshot row of the billing route -> the bundled legacy table (exactly
 *     what `calcCost` uses) -> unknown. A gateway id with no row of its own is estimated at the
 *     manufacturer's direct rate, LABELLED, and never discounted by the route's rule.
 *  3. Select ONE rule (`selectRule`), apply it to the rates (never to the total), multiply the
 *     reconciled counters, keep the TTL split, and report coverage.
 *
 * "Unknown" is `costUSD: null`, never 0. A rule never creates a price for a model nobody priced
 * (except a `rateOverride`, which IS a price the user stated). 100% off a known model is 0.
 * With no context and no rules the result is byte-identical to `modelCostUSD`.
 */
import { LOCAL_MODEL_PRICE } from './local-models'
import {
  MODEL_PRICING, UNPRICED_PRICE, getModelPrice, pricingKey, rateCost,
  type ModelPrice, type ModelUsage,
} from './types'
import { resolveProvider } from './providers'
import type { BillingProviderId } from './pricing-identity'
import {
  RATE_COMPONENTS, selectRule,
  type PartialRates, type PricingAdjustmentsV1, type PricingRule, type RateComponent,
} from './pricing-adjustments'

/**
 * Who charges the manufacturer's OWN list rate for a model id (the bundled table is that list). A
 * gateway, cloud or plan is never this biller, so a base from the table is only compatible with it.
 * `moonshot` is deliberately unreachable until an unambiguous platform discriminator exists.
 */
function directBillerOf(model: string): BillingProviderId | null {
  switch (resolveProvider(model).id) {
    case 'anthropic': return 'anthropic'
    case 'openai': return 'openai'
    case 'google': return 'google-gemini-api'
    default: return null
  }
}

/** USD per 1M tokens; `null` = the source did not publish this component (never 0). */
export type Rates = Record<RateComponent, number | null>

export interface PriceTier {
  /** Applies to a request whose prompt has at least this many tokens. */
  readonly minPromptTokens: number
  /** Only the components the tier changes. */
  readonly rates: Readonly<PartialRates>
}

/** The price-defining context of a row, besides provider + route id (all optional: absent = the default row). */
export interface PriceContextKey {
  readonly region?: string
  readonly serviceTier?: string
  readonly deployment?: string
}

/** A published price. Read-only: a snapshot is a value, never edited in place. */
export interface PriceRow extends Readonly<Rates>, PriceContextKey {
  readonly tiers?: readonly PriceTier[]
  readonly sourceKind: 'bundled-manual' | 'official-api' | 'official-file' | 'user-override'
  readonly sourceUrl?: string
  readonly sourceVersion?: string
  readonly verifiedAt?: string | null
  /** When the acquisition run read this row (ISO). */
  readonly fetchedAt?: string | null
  /** The validity the source itself published, `[publishedFrom, publishedUntil)`; absent = not stated. */
  readonly publishedFrom?: string | null
  readonly publishedUntil?: string | null
  /** The revision of the normalizer that produced the row from the source's raw bytes. */
  readonly normalizerRevision?: string | number
  /** Defaults: USD, per 1M tokens. A row in any other currency/unit is not priced by this function. */
  readonly currency?: 'USD'
  readonly unit?: 'usd-per-1m-tokens'
  /** Units this model also charges for that are NOT tokens (`web_search`, `image`…), by the source's own key:
   *  usage of them is not covered by this row's token rates, so a quote for it is partial. */
  readonly extraUnits?: readonly string[]
  /** The model's vendor as the source states it (not who bills; that is the key's provider). */
  readonly modelVendor?: string
}

/** What happened to ONE acquisition source the last time it was read. */
export interface QuarantinedPrice {
  /** The snapshot row key whose new price is held back. */
  readonly key: string
  /** `repriced-up` (>10x) or `repriced-down` (cut by >90%). */
  readonly reason: string
  /** When the source first offered this price. */
  readonly since: string
  /** The offered price, so a later read can tell "the source still says it" from "it changed again". */
  readonly fingerprint: string
}

/** A catalogue that shrank by more than 25%, refused while the same offer is counted; accepted on the 3rd identical read. */
export interface ShrunkOffer {
  /** The offered catalogue (keys and prices), comparable across reads. */
  readonly fingerprint: string
  /** Consecutive reads that offered exactly this. */
  readonly count: number
  readonly since: string
  /** Models the snapshot holds for the source, and models the feed offers now. */
  readonly from: number
  readonly to: number
}

/** The catalogue the last ACCEPTED read offered; later offers are measured against it, not against history kept for removed models. */
export interface AcceptedCatalog {
  /** Models the source listed in that read. */
  readonly size: number
  readonly at: string
}

export interface SourceState {
  /** `quarantined`: the source works, but some of its new prices are held back for review (see `quarantined`). */
  readonly status: 'ok' | 'quarantined' | 'stale' | 'failed' | 'never-read'
  readonly fetchedAt?: string | null
  /** A machine code, never a raw error message. */
  readonly reason?: string
  readonly normalizerRevision?: string | number
  /** Prices held back, with the old one still in use. A key leaves when a later read confirms the same price. */
  readonly quarantined?: readonly QuarantinedPrice[]
  /** The feed shrank suddenly and is being confirmed (reason `mass-disappearance`). */
  readonly shrink?: ShrunkOffer
  /** The last accepted catalogue (set on every applied read, kept across failures and 304s). */
  readonly accepted?: AcceptedCatalog
}

export interface PricingSnapshot {
  readonly schemaVersion: 1
  /** A content id (see {@link snapshotIdOf}); two snapshots with the same rows share it. */
  readonly snapshotId: string
  readonly revision: number
  /** Keyed by {@link priceKey}. */
  readonly rows: Readonly<Record<string, PriceRow>>
  /** Per-source state, keyed by a source id (`openrouter`, `openai-official`, …). */
  readonly sources: Readonly<Record<string, SourceState>>
}

/** What a caller passes once per request: one snapshot and one adjustments revision. */
export interface PricingContext {
  snapshot?: PricingSnapshot | null
  adjustments?: PricingAdjustmentsV1 | null
}

/** The id reported when no snapshot is in play: the table compiled into the product. */
export const BUNDLED_SNAPSHOT_ID = 'bundled-legacy'

/**
 * The key of a price row: provider + the route id AS WRITTEN, plus each context dimension that is SET
 * (`region`, `serviceTier`, `deployment`), so two tariffs of one model in two regions/tiers are two rows.
 */
export const priceKey = (billingProvider: BillingProviderId, routeModelId: string, ctx: PriceContextKey = {}): string =>
  `${billingProvider}|${routeModelId}` +
  (ctx.region ? `|region=${ctx.region}` : '') + (ctx.serviceTier ? `|tier=${ctx.serviceTier}` : '') + (ctx.deployment ? `|deploy=${ctx.deployment}` : '')

/** A stable, NON-cryptographic content id for a set of rows (FNV-1a, two seeds). */
export function snapshotIdOf(rows: Readonly<Record<string, PriceRow>>): string {
  const body = JSON.stringify(Object.keys(rows).sort().map(k => [k, rows[k]]))
  let a = 0x811c9dc5, b = 0x01000193 ^ 0xdeadbeef
  for (let i = 0; i < body.length; i++) {
    const c = body.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193) >>> 0
    b = Math.imul(b ^ c, 0x85ebca6b) >>> 0
  }
  return `px-${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`
}

// ── normalising a published rate ─────────────────────────────────────────────────────────────────

/** A published decimal -> a rate, or `null` when absent/invalid. Strings are allowed (OpenRouter), empty is not. */
function rateOf(v: unknown): { ok: true; value: number | null } | { ok: false; sentinel: boolean } {
  if (v === undefined || v === null) return { ok: true, value: null }
  if (typeof v === 'string' && v.trim() === '') return { ok: true, value: null }
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  if (!Number.isFinite(n)) return { ok: false, sentinel: false }
  if (n < 0) return { ok: false, sentinel: true }
  return { ok: true, value: n }
}

export type NormalizedRow =
  | { ok: true; row: Rates }
  | { ok: false; reason: 'variable-price-sentinel' | 'invalid' }

/**
 * A published row -> `Rates`. A negative value (OpenRouter's `-1` on router models) is a SENTINEL for
 * "price varies", not a price: the whole row is refused. Absent stays `null`; an explicit `0` stays 0.
 */
export function normalizePriceRow(raw: Partial<Record<RateComponent, unknown>>): NormalizedRow {
  const row = {} as Rates
  let invalid = false
  for (const c of RATE_COMPONENTS) {
    const r = rateOf(raw[c])
    if (!r.ok) {
      // The sentinel wins over an ordinary invalid value in ANY component, whatever the order.
      if (r.sentinel) return { ok: false, reason: 'variable-price-sentinel' }
      invalid = true
      continue
    }
    row[c] = r.value
  }
  if (invalid) return { ok: false, reason: 'invalid' }
  if (RATE_COMPONENTS.every(c => row[c] === null)) return { ok: false, reason: 'invalid' }
  return { ok: true, row }
}

/**
 * What an INCOMING row does to the one already held (spec §3 / acquisition step 4, with the N2
 * exception written out). An ordinary invalid row KEEPS the previous version. A router SENTINEL never
 * does: it replaces the previous fixed rate with "no rate" (`row: null`), because the old figure
 * would be a price for a model whose price is not fixed.
 */
export function reconcileRowUpdate(
  previous: Rates | null,
  incoming: Partial<Record<RateComponent, unknown>>,
): { row: Rates | null; keptPrevious: boolean; reason?: 'variable-price-sentinel' | 'invalid' } {
  const n = normalizePriceRow(incoming)
  if (n.ok) return { row: n.row, keptPrevious: false }
  if (n.reason === 'variable-price-sentinel') return { row: null, keptPrevious: false, reason: n.reason }
  return { row: previous, keptPrevious: previous !== null, reason: n.reason }
}

// ── the quote ────────────────────────────────────────────────────────────────────────────────────

export type QuoteBasis = 'reported-or-table' | 'table-estimate'

export interface QuoteInput extends PriceContextKey {
  usage: ModelUsage
  /** The model id as the source wrote it (gateway prefix kept). */
  model: string
  billingProvider: BillingProviderId | null
  /** The model's vendor, when the source states it (information only; never decides who bills). */
  modelVendor?: string
  currency?: 'USD'
  accountKey?: string | null
  /** The instant of the usage, ISO. */
  occurredAt?: string | null
  /** The prompt size of THIS request, for tiered rows. Never an aggregate. */
  promptTokens?: number
  /** For a usage whose `costSource` is `mixed`: the declared part and the tabled counters. */
  decomposition?: { declaredCostUSD: number; tabledUsage: ModelUsage }
  pricingContext?: PricingContext
  basis: QuoteBasis
  /** Default: `user-rules` for `reported-or-table`, `none` for `table-estimate` (neutral Benchmark). */
  adjustmentPolicy?: 'none' | 'user-rules'
}

export interface CostQuote {
  costUSD: number | null
  /** What it costs at list (base) rates; `null` when there is no base. */
  listCostUSD: number | null
  /** `listCostUSD - costUSD`, only when both are whole. */
  savingsUSD: number | null
  source: 'provider' | 'harness' | 'table' | 'user-override' | 'mixed'
  coverage: 'full' | 'partial' | 'unknown'
  /** Why the figure is partial/unknown or why a rule could not be applied. Machine codes. */
  gaps: string[]
  snapshotId: string
  adjustmentsRevision: number | null
  adjustmentId?: string
  /** A rule that WOULD have applied but was not, and why (declared cost). */
  ruleNotApplied?: { adjustmentId: string; reason: 'declared-cost' | 'direct-estimate' | 'local-model' }
  basis: QuoteBasis
  /** Where the base rate came from. */
  rateOrigin?: 'snapshot' | 'bundled' | 'direct-estimate' | 'local'
  /** What was charged per rate component (empty when the cost was declared or unknown). */
  components: QuoteComponent[]
  /** The row the base rate came from; absent when the cost was declared, local or unknown. */
  rowProvenance?: RowProvenance
}

export interface QuoteComponent {
  component: RateComponent
  tokens: number
  /** The base (list) rate, `null` when the source published none. */
  listRateUSDPer1M: number | null
  /** The rate after a rule, `null` when none. */
  effectiveRateUSDPer1M: number | null
}

export interface RowProvenance {
  key: string | null
  sourceKind: PriceRow['sourceKind']
  sourceUrl?: string
  sourceVersion?: string
  verifiedAt?: string | null
  fetchedAt?: string | null
  publishedFrom?: string | null
  publishedUntil?: string | null
  normalizerRevision?: string | number
}

function neededComponents(u: ModelUsage): RateComponent[] {
  const out: RateComponent[] = []
  if (u.inputTokens > 0) out.push('input')
  if (u.outputTokens > 0) out.push('output')
  if (u.cacheReadInputTokens > 0) out.push('cacheRead')
  const split = u.cacheCreation1hInputTokens !== undefined && u.cacheCreation5mInputTokens !== undefined
  if (split) {
    if ((u.cacheCreation1hInputTokens ?? 0) > 0) out.push('cacheWrite1h')
    if ((u.cacheCreation5mInputTokens ?? 0) > 0) out.push('cacheWrite')
  } else if (u.cacheCreationInputTokens > 0) out.push('cacheWrite')
  return out
}

/** Cost at `rates`, through the one arithmetic `calcCost` uses; plus the needed components with no rate. */
function costAt(u: ModelUsage, rates: Rates): { cost: number; missing: RateComponent[] } {
  const price: ModelPrice = {
    input: rates.input ?? 0, output: rates.output ?? 0, cacheRead: rates.cacheRead ?? 0,
    cacheWrite: rates.cacheWrite ?? 0, cacheWrite1h: rates.cacheWrite1h ?? 0,
  }
  const missing = neededComponents(u).filter(c => rates[c] === null)
  return { cost: rateCost(u, price), missing }
}

const toRates = (p: ModelPrice): Rates => ({ input: p.input, output: p.output, cacheRead: p.cacheRead, cacheWrite: p.cacheWrite, cacheWrite1h: p.cacheWrite1h })

const NO_RATES: Rates = { input: null, output: null, cacheRead: null, cacheWrite: null, cacheWrite1h: null }

function withoutDeclared(u: ModelUsage): ModelUsage {
  const { costSource: _cs, unpricedTokens: _up, ...rest } = u
  return { ...rest, costUSD: 0 }
}

function applyTier(base: PriceRow, promptTokens: number | undefined, gaps: string[]): Rates {
  const rates: Rates = { input: base.input, output: base.output, cacheRead: base.cacheRead, cacheWrite: base.cacheWrite, cacheWrite1h: base.cacheWrite1h }
  if (!base.tiers || base.tiers.length === 0) return rates
  if (promptTokens === undefined || !Number.isFinite(promptTokens)) { gaps.push('tier-undeterminable'); return rates }
  let chosen: PriceTier | null = null
  for (const t of base.tiers) {
    if (promptTokens >= t.minPromptTokens && (chosen === null || t.minPromptTokens > chosen.minPromptTokens)) chosen = t
  }
  if (chosen) for (const c of RATE_COMPONENTS) { const v = chosen.rates[c]; if (v !== undefined) rates[c] = v }
  return rates
}

function applyRule(base: Rates, rule: PricingRule): Rates {
  const out = { ...base }
  if (rule.kind === 'percent') {
    const f = 1 - (rule.percent ?? 0) / 100
    for (const c of RATE_COMPONENTS) if (out[c] !== null) out[c] = (out[c] as number) * f
  } else {
    const o = rule.ratesUSDPer1M ?? {}
    for (const c of RATE_COMPONENTS) { const v = o[c]; if (v !== undefined) out[c] = v }
  }
  return out
}

/** THE function. See the module header for the order of decisions. */
export function quoteUsageCost(input: QuoteInput): CostQuote {
  const { usage, model, basis } = input
  const ctx = input.pricingContext ?? {}
  const snapshotId = ctx.snapshot?.snapshotId ?? BUNDLED_SNAPSHOT_ID
  const policy = input.adjustmentPolicy ?? (basis === 'table-estimate' ? 'none' : 'user-rules')
  const adjustments = policy === 'user-rules' ? ctx.adjustments ?? null : null
  const adjustmentsRevision = adjustments ? adjustments.revision : null
  const gaps: string[] = []
  const select = () => selectRule(adjustments, {
    billingProvider: input.billingProvider, accountKey: input.accountKey ?? null,
    routeModelId: model, occurredAt: input.occurredAt ?? null,
    region: input.region, serviceTier: input.serviceTier, deployment: input.deployment,
  })

  // 1. A declared cost.
  if (basis === 'reported-or-table' && usage.costSource !== undefined) {
    if (usage.costSource === 'mixed' && input.decomposition) {
      const part = quoteUsageCost({ ...input, usage: withoutDeclared(input.decomposition.tabledUsage), decomposition: undefined })
      const total = input.decomposition.declaredCostUSD + (part.costUSD ?? 0)
      const g = part.costUSD === null ? [...part.gaps, 'unpriced-part'] : part.gaps
      return {
        ...part, costUSD: total,
        listCostUSD: part.listCostUSD === null ? null : input.decomposition.declaredCostUSD + part.listCostUSD,
        savingsUSD: part.savingsUSD, source: 'mixed',
        coverage: part.costUSD === null ? 'partial' : part.coverage, gaps: g,
      }
    }
    const sel = select()
    const q: CostQuote = {
      costUSD: usage.costUSD, listCostUSD: usage.costUSD, savingsUSD: 0,
      source: usage.costSource === 'mixed' ? 'mixed' : 'harness',
      coverage: usage.costSource === 'mixed' ? 'partial' : 'full',
      gaps: usage.costSource === 'mixed' ? ['mixed-not-decomposable'] : [], components: [],
      snapshotId, adjustmentsRevision, basis,
    }
    if (sel.kind === 'rule') q.ruleNotApplied = { adjustmentId: sel.rule.id, reason: 'declared-cost' }
    return q
  }

  const counted = basis === 'table-estimate' ? withoutDeclared(usage) : usage

  // 2. The base rate.
  let rateOrigin: NonNullable<CostQuote['rateOrigin']> | undefined
  let base: Rates = NO_RATES
  let known = false
  let rowIsUser = false
  let provenance: RowProvenance | undefined
  let row: PriceRow | undefined
  let rowKey: string | null = null
  if (input.billingProvider !== null && ctx.snapshot) {
    const dims: PriceContextKey = { region: input.region, serviceTier: input.serviceTier, deployment: input.deployment }
    const exact = priceKey(input.billingProvider, model, dims)
    row = ctx.snapshot.rows[exact]; rowKey = exact
    if (!row && exact !== priceKey(input.billingProvider, model)) {
      // The row of a different tariff context is never used silently: only the context-less row, said aloud.
      const plain = priceKey(input.billingProvider, model)
      row = ctx.snapshot.rows[plain]; rowKey = plain
      if (row) gaps.push('price-context-unmatched')
    }
  }
  if (row) {
    base = applyTier(row, input.promptTokens, gaps)
    known = true; rateOrigin = 'snapshot'; rowIsUser = row.sourceKind === 'user-override'
    provenance = {
      key: rowKey, sourceKind: row.sourceKind, sourceUrl: row.sourceUrl, sourceVersion: row.sourceVersion, verifiedAt: row.verifiedAt,
      fetchedAt: row.fetchedAt, publishedFrom: row.publishedFrom, publishedUntil: row.publishedUntil, normalizerRevision: row.normalizerRevision,
    }
  } else {
    const legacy = getModelPrice(model)
    if ((legacy as unknown) === LOCAL_MODEL_PRICE) {
      const sel = select()
      return {
        costUSD: 0, listCostUSD: 0, savingsUSD: 0, source: 'table', coverage: 'full', gaps: [], components: [],
        snapshotId, adjustmentsRevision, basis, rateOrigin: 'local',
        ...(sel.kind === 'rule' ? { ruleNotApplied: { adjustmentId: sel.rule.id, reason: 'local-model' as const } } : {}),
      }
    }
    if (legacy !== UNPRICED_PRICE) {
      base = toRates(legacy); known = true
      // The fallback follows WHO BILLS, never the spelling of the model: the bundled table is the
      // manufacturer's direct list, so it is a compatible base only for the model's own direct biller
      // (or when no biller is stated at all, the legacy reading). Anything else is a labelled estimate.
      const direct = input.billingProvider === null
        ? !MODEL_PRICING[model] && pricingKey(model) === null
        : directBillerOf(model) !== input.billingProvider
      rateOrigin = direct ? 'direct-estimate' : 'bundled'
      provenance = { key: null, sourceKind: 'bundled-manual' }
    }
  }

  // 3. The rule.
  let rule: PricingRule | null = null
  if (rateOrigin === 'direct-estimate') {
    gaps.push('estimated-from-direct-rate')
    const sel = select()
    if (sel.kind === 'rule') {
      if (sel.rule.kind === 'rateOverride') {
        // The user's own tariff for this route replaces the estimate (never a percentage on it).
        rule = sel.rule
      } else {
        const q0 = priceWith(counted, base, null, gaps, true)
        return { ...q0, snapshotId, adjustmentsRevision, basis, rateOrigin, rowProvenance: provenance, ruleNotApplied: { adjustmentId: sel.rule.id, reason: 'direct-estimate' } }
      }
    }
  } else {
    const sel = select()
    for (const g of sel.gaps) if (!gaps.includes(g)) gaps.push(g)
    if (sel.kind === 'rule') {
      // A percentage cannot create a price; an override IS a price.
      if (known || sel.rule.kind === 'rateOverride') rule = sel.rule
    }
  }

  if (!known && rule === null) {
    return {
      costUSD: null, listCostUSD: null, savingsUSD: null, source: 'table', coverage: 'unknown',
      gaps: [...gaps, 'unknown-model'], components: [], snapshotId, adjustmentsRevision, basis,
    }
  }

  const q = priceWith(counted, base, rule, gaps, known)
  const out: CostQuote = { ...q, snapshotId, adjustmentsRevision, basis }
  if (provenance) out.rowProvenance = provenance
  if (rateOrigin) out.rateOrigin = rateOrigin
  if (rule) out.adjustmentId = rule.id
  if (rowIsUser && !rule) out.source = 'user-override'
  return out
}

/** Tokens charged per rate component, as `rateCost` reads them (the TTL split is both-or-neither). */
function componentTokens(u: ModelUsage): Record<RateComponent, number> {
  const split = u.cacheCreation1hInputTokens !== undefined && u.cacheCreation5mInputTokens !== undefined
  return {
    input: u.inputTokens, output: u.outputTokens, cacheRead: u.cacheReadInputTokens,
    cacheWrite: split ? (u.cacheCreation5mInputTokens ?? 0) : u.cacheCreationInputTokens,
    cacheWrite1h: split ? (u.cacheCreation1hInputTokens ?? 0) : 0,
  }
}

function priceWith(u: ModelUsage, base: Rates, rule: PricingRule | null, gaps: string[], known: boolean): Pick<CostQuote, 'costUSD' | 'listCostUSD' | 'savingsUSD' | 'source' | 'coverage' | 'gaps' | 'components'> {
  const eff = rule ? applyRule(base, rule) : base
  const priced = costAt(u, eff)
  const list = known ? costAt(u, base) : null
  const g = [...gaps, ...priced.missing.map(c => `rate-missing:${c}`)]
  // Usage in a unit this function has no rate for (a web-search request) is never silently free.
  const unpricedUnit = u.webSearchRequests > 0
  if (unpricedUnit) g.push('unpriced-unit:webSearchRequests')
  // A price taken from a row of another tariff context is an estimate: neither whole nor a complete list.
  const ctxUnmatched = g.includes('price-context-unmatched')
  const whole = priced.missing.length === 0 && !g.includes('tier-undeterminable') && !unpricedUnit && !ctxUnmatched
  const listWhole = list !== null && list.missing.length === 0 && !unpricedUnit && !ctxUnmatched
  const tokens = componentTokens(u)
  const components: QuoteComponent[] = RATE_COMPONENTS.filter(c => tokens[c] > 0).map(c => ({
    component: c, tokens: tokens[c], listRateUSDPer1M: known ? base[c] : null, effectiveRateUSDPer1M: eff[c],
  }))
  return {
    components,
    costUSD: priced.cost,
    listCostUSD: listWhole ? list!.cost : null,
    savingsUSD: whole && listWhole ? list!.cost - priced.cost : null,
    source: rule?.kind === 'rateOverride' ? 'user-override' : 'table',
    coverage: whole ? 'full' : 'partial',
    gaps: g,
  }
}
