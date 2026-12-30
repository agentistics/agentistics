import {
  BUNDLED_SNAPSHOT_ID, MODEL_PRICING, snapshotIdOf,
  type PricingSnapshot, type RatesCache,
} from '@agentistics/core'
import { AGENTISTICS_DATA_DIR } from './config'
import { createPricingCache, type PricingCache } from './pricing-cache'
import { refreshAll, startRefreshLoop, type FetchDeps, type RefreshOutcome } from './pricing-sources'
import { join } from 'node:path'

/**
 * rates.ts — the server's view of prices and of the USD→BRL rate.
 *
 * PRICES (PRECOS S2). There is ONE table in the product: the bundled one compiled into `@agentistics/core`
 * plus the last VALID snapshot of the official structured sources (`pricing-sources.ts`, persisted by
 * `pricing-cache.ts`). Nothing here scrapes a page, imports a community dataset or edits `MODEL_PRICING`:
 * the snapshot is a value that is handed out whole and never mutated, and a failed refresh leaves the last
 * valid one in place. Reading a price NEVER waits for the network; a refresh runs in the background.
 *
 * THE BRL RATE is an independent concern (a failed FX call never changes a USD figure) and keeps its own
 * 30-minute TTL. When it falls back to the fixed reference the answer says so (`brlSource: 'fixed'`), so a
 * screen can write "câmbio fixo de referência" instead of "cotação atual".
 */

export const PRICING_DIR = join(AGENTISTICS_DATA_DIR, 'pricing')
const FIXED_BRL_RATE = 5.70

export async function fetchBrlRate(): Promise<{ rate: number; source: 'live' | 'fixed' }> {
  try {
    const res = await fetch('https://economia.awesomeapi.com.br/json/last/USD-BRL', {
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const json = await res.json() as Record<string, { bid: string }>
    const rate = parseFloat(json?.USDBRL?.bid ?? '')
    if (!isNaN(rate) && rate > 1 && rate < 20) return { rate, source: 'live' }
  } catch (err) {
    console.warn('[rates] BRL fetch failed:', String(err))
  }
  return { rate: FIXED_BRL_RATE, source: 'fixed' }
}

// ── the snapshot ─────────────────────────────────────────────────────────────────────────────────

let cache: PricingCache | null = null
const pricingCache = (): PricingCache => (cache ??= createPricingCache(PRICING_DIR))

/** What the product quotes from when no source has been read: the bundled table alone (no official rows). */
export const BUNDLED_ONLY_SNAPSHOT: PricingSnapshot = Object.freeze({
  schemaVersion: 1, snapshotId: BUNDLED_SNAPSHOT_ID, revision: 0, rows: Object.freeze({}), sources: Object.freeze({}),
}) as PricingSnapshot

/**
 * Start the background refresh: one check now and one every 15 minutes for as long as the process lives (24h
 * cadence, backoff on failure: both decided by the index, see `startRefreshLoop`). Called ONCE by the server
 * at boot, never from the read path. Idempotent; a no-op under test.
 */
export function startPricingRefresh(): () => void {
  if (process.env.NODE_ENV === 'test') return () => {}
  try { return startRefreshLoop(pricingCache(), liveDeps()) } catch { return () => {} } // an extra: quoting goes on
}

/**
 * The snapshot every surface quotes from: the last valid cached one, else the bundled table. Synchronous
 * and offline by construction: it only READS; refreshing is `startPricingRefresh`'s job.
 */
export function currentSnapshot(): PricingSnapshot {
  try {
    return pricingCache().loadCurrent() ?? BUNDLED_ONLY_SNAPSHOT
  } catch {
    return BUNDLED_ONLY_SNAPSHOT
  }
}

const liveDeps = (): FetchDeps => ({ fetch: (url, init) => fetch(url, init), now: () => Date.now() })

/** Read every due source (or, with `force`, every source once per 5 minutes). Never throws. */
export function refreshPricingSources(opts: { force?: boolean; only?: string } = {}, deps: FetchDeps = liveDeps()): Promise<RefreshOutcome[]> {
  return refreshAll(pricingCache(), deps, opts)
}

/** Per-source state for the UI: `ok` / `stale` / `failed` / `never-read`, with the code and the time. */
export function pricingSourceStates(): PricingSnapshot['sources'] {
  return currentSnapshot().sources
}

// ── the BRL rate ─────────────────────────────────────────────────────────────────────────────────

let ratesCache: RatesCache | null = null
const RATES_TTL_MS = 30 * 60 * 1000 // 30 minutes

export async function getRates(): Promise<RatesCache> {
  const now = Date.now()
  if (ratesCache && now - ratesCache.fetchedAt < RATES_TTL_MS) return ratesCache
  const brl = await fetchBrlRate()
  ratesCache = { fetchedAt: now, brlRate: brl.rate, brlSource: brl.source }
  console.log(`[rates] BRL=${brl.rate.toFixed(2)} (${brl.source}) snapshot=${currentSnapshot().snapshotId}`)
  return ratesCache
}

/** The bundled table as the `/api/pricing` rows list (kept so the settings table still lists every model). */
export function bundledPricingRows(): Array<{ id: string; input: number; output: number; cacheRead: number; cacheWrite: number }> {
  return Object.entries(MODEL_PRICING)
    .map(([id, p]) => ({ id, input: p.input, output: p.output, cacheRead: p.cacheRead, cacheWrite: p.cacheWrite }))
    .sort((a, b) => a.id.localeCompare(b.id))
}

export { snapshotIdOf }
