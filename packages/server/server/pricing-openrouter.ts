/**
 * pricing-openrouter.ts — PURE. OpenRouter's public `GET /api/v1/models` -> price rows (PRECOS S2, spec §4).
 *
 * OpenRouter publishes a real, structured, anonymous price list, so it is the one source this entrega reads
 * automatically. The mapping is exact and unforgiving:
 *
 *  - `pricing.prompt / completion / input_cache_read / input_cache_write / input_cache_write_1h` (strings, USD
 *    per TOKEN) -> `input / output / cacheRead / cacheWrite / cacheWrite1h` (USD per 1M). `cacheWrite1h` is
 *    NEVER derived from `input`: absent stays `null`.
 *  - `pricing.overrides[]` are long-context tiers chosen PER REQUEST by `min_prompt_tokens`; they become
 *    `PriceRow.tiers` and are never summed. A tier that cannot be read refuses the row.
 *  - a NEGATIVE value (`-1` on routers such as `openrouter/auto`) is a "price varies" sentinel: the row is
 *    reported in `variable` (so the merge DROPS any older fixed rate) and is never a tariff.
 *  - `web_search`, `request`, `image`, `internal_reasoning`, audio and the rest are not token prices: a model
 *    that charges them keeps its token row but names the units in `extraUnits`, so a use of them is partial.
 *  - the key keeps the whole OpenRouter id (`anthropic/claude-opus-5`): OpenRouter's rate is the rate of
 *    BILLING THROUGH OpenRouter and never certifies the manufacturer's direct price.
 *
 * Nothing here reads a clock, the disk or the network; the caller passes `fetchedAt`.
 */
import {
  RATE_COMPONENTS, normalizePriceRow, priceKey,
  type PartialRates, type PriceRow, type PriceTier, type RateComponent,
} from '@agentistics/core'

export const OPENROUTER_SOURCE_ID = 'openrouter'
export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/models'
/** Bump when the mapping below changes: it is recorded on every row and on the source state. */
export const OPENROUTER_NORMALIZER_REVISION = 1

/** pricing key (OpenRouter) -> rate component. */
const TOKEN_KEYS: Readonly<Record<string, RateComponent>> = {
  prompt: 'input',
  completion: 'output',
  input_cache_read: 'cacheRead',
  input_cache_write: 'cacheWrite',
  input_cache_write_1h: 'cacheWrite1h',
}

/** Keys that are known not to be token prices. Any unknown key with a non-zero value is treated the same way. */
const NON_TOKEN_KEYS = new Set(['request', 'image', 'audio', 'web_search', 'internal_reasoning', 'image_output', 'audio_output'])

export interface OpenRouterRejection { id: string; reason: 'invalid' | 'invalid-tier' | 'duplicate-id' }

export interface OpenRouterParse {
  /** Keyed by {@link priceKey}`('openrouter', id)`. */
  rows: Record<string, PriceRow>
  /** Ids whose price is a variable-price sentinel: the previous fixed rate (if any) must be removed. */
  variable: string[]
  rejected: OpenRouterRejection[]
}

export type OpenRouterEnvelope =
  | { ok: true; parse: OpenRouterParse }
  | { ok: false; reason: 'bad-envelope' }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** USD per token (string or number) -> USD per 1M, without float noise. `undefined` for absent, NaN for junk. */
function perMillion(v: unknown): unknown {
  if (v === undefined || v === null) return undefined
  if (typeof v === 'string' && v.trim() === '') return undefined
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  if (!Number.isFinite(n)) return Number.NaN
  if (n < 0) return n // the sentinel stays negative; normalizePriceRow decides
  return Number((n * 1e6).toPrecision(12))
}

function rawRates(pricing: Record<string, unknown>): Partial<Record<RateComponent, unknown>> {
  const raw: Partial<Record<RateComponent, unknown>> = {}
  for (const [k, c] of Object.entries(TOKEN_KEYS)) {
    const v = perMillion(pricing[k])
    if (v !== undefined) raw[c] = v
  }
  return raw
}

/** Units charged by something other than tokens (non-zero, finite or not: an unreadable price still is a charge). */
function extraUnitsOf(pricing: Record<string, unknown>): string[] {
  const out: string[] = []
  for (const [k, v] of Object.entries(pricing)) {
    if (k in TOKEN_KEYS || k === 'overrides') continue
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
    const charged = NON_TOKEN_KEYS.has(k) ? !(Number.isFinite(n) && n === 0) && v !== undefined && v !== null && v !== '' : Number.isFinite(n) && n !== 0
    if (charged) out.push(k)
  }
  return out.sort()
}

function tiersOf(overrides: unknown): PriceTier[] | 'invalid' {
  if (overrides === undefined || overrides === null) return []
  if (!Array.isArray(overrides)) return 'invalid'
  const tiers: PriceTier[] = []
  for (const o of overrides) {
    if (!isObject(o)) return 'invalid'
    const min = o.min_prompt_tokens
    if (typeof min !== 'number' || !Number.isFinite(min) || min < 0) return 'invalid'
    const body = isObject(o.pricing) ? o.pricing : o
    const rates: PartialRates = {}
    for (const [k, c] of Object.entries(TOKEN_KEYS)) {
      const v = perMillion(body[k])
      if (v === undefined) continue
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return 'invalid'
      rates[c] = v
    }
    if (RATE_COMPONENTS.every(c => rates[c] === undefined)) return 'invalid'
    tiers.push({ minPromptTokens: min, rates })
  }
  const mins = tiers.map(t => t.minPromptTokens)
  if (new Set(mins).size !== mins.length) return 'invalid'
  return tiers.sort((a, b) => a.minPromptTokens - b.minPromptTokens)
}

/** Parse one response body. Envelope problems refuse the WHOLE source; row problems refuse only that row. */
export function parseOpenRouterModels(json: unknown, meta: { fetchedAt: string; sourceVersion?: string }): OpenRouterEnvelope {
  if (!isObject(json) || !Array.isArray(json.data)) return { ok: false, reason: 'bad-envelope' }
  const rows: Record<string, PriceRow> = {}
  const variable: string[] = []
  const rejected: OpenRouterRejection[] = []
  const seen = new Set<string>()
  for (const m of json.data) {
    if (!isObject(m) || typeof m.id !== 'string' || m.id === '') return { ok: false, reason: 'bad-envelope' }
    const id = m.id
    if (seen.has(id)) { rejected.push({ id, reason: 'duplicate-id' }); continue }
    seen.add(id)
    if (!isObject(m.pricing)) { rejected.push({ id, reason: 'invalid' }); continue }
    const pricing = m.pricing
    const n = normalizePriceRow(rawRates(pricing))
    if (!n.ok) {
      if (n.reason === 'variable-price-sentinel') variable.push(id)
      else rejected.push({ id, reason: 'invalid' })
      continue
    }
    const tiers = tiersOf(pricing.overrides)
    if (tiers === 'invalid') { rejected.push({ id, reason: 'invalid-tier' }); continue }
    const extra = extraUnitsOf(pricing)
    rows[priceKey('openrouter', id)] = {
      ...n.row,
      ...(tiers.length > 0 ? { tiers } : {}),
      ...(extra.length > 0 ? { extraUnits: extra } : {}),
      sourceKind: 'official-api',
      sourceUrl: OPENROUTER_URL,
      ...(meta.sourceVersion ? { sourceVersion: meta.sourceVersion } : {}),
      verifiedAt: meta.fetchedAt,
      fetchedAt: meta.fetchedAt,
      normalizerRevision: OPENROUTER_NORMALIZER_REVISION,
      currency: 'USD',
      unit: 'usd-per-1m-tokens',
    }
  }
  return { ok: true, parse: { rows, variable, rejected } }
}
