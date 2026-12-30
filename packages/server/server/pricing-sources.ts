/**
 * pricing-sources.ts — the ONLY place this server reads a price from the network (PRECOS S2, spec §3–§4).
 *
 * A source here is an OFFICIAL, STRUCTURED, fixed-endpoint contract (a JSON API or a published file). There is
 * no HTML reader, no documentation scraper, no community dataset and no `raw.githubusercontent` anywhere in
 * the automatic path — `pricing-sources.lint.test.ts` fails the build if one appears. The vendors that publish
 * no such contract (Anthropic, OpenAI, Google, DeepSeek, Moonshot…) stay in the bundled table, reviewed by hand
 * at release; a new model there has NO price until that review, or the user's own tariff.
 *
 * What a refresh does (spec §4 "Ciclo de aquisição"):
 *  - reading a cost never waits for this: callers quote from the cached/bundled snapshot;
 *  - one attempt per source at a time (single flight), every 24h + up to 1h of jitter, backing off
 *    1h -> 6h -> 24h (or a bounded Retry-After) after a failure; an explicit refresh is one per source per 5 min;
 *  - fixed HTTPS hosts only, redirects only to an approved host, 10 s per request, 8 MiB of body, 100 pages,
 *    60 s overall; ETag / Last-Modified honoured, a 304 keeps the content and records the check;
 *  - the response is validated BEFORE it touches anything: a bad envelope or a source that lost more than
 *    25% of its models is refused whole; a row that is invalid, repriced >10x or cut by >90% is held back
 *    and keeps its previous version; a router sentinel drops the row; a model that left the feed keeps its price;
 *  - the candidate is built beside the snapshot in use and promoted atomically (see `pricing-cache.ts`);
 *    ANY failure leaves the last valid snapshot untouched, so we keep quoting;
 *  - logs carry the source id, an HTTP status and a short code — never a header, a body or a key.
 */
import {
  snapshotIdOf, type PricingSnapshot, type PriceRow, type QuarantinedPrice, type ShrunkOffer, type AcceptedCatalog, type SourceState,
} from '@agentistics/core'
import { RevisionConflict, type PricingCache, type SourceAttempt } from './pricing-cache'
import {
  OPENROUTER_NORMALIZER_REVISION, OPENROUTER_SOURCE_ID, OPENROUTER_URL, parseOpenRouterModels, type OpenRouterParse,
} from './pricing-openrouter'

export const MAX_BODY_BYTES = 8 * 1024 * 1024
export const REQUEST_TIMEOUT_MS = 10_000
export const MAX_PAGES = 100
export const TOTAL_DEADLINE_MS = 60_000
export const REFRESH_PERIOD_MS = 24 * 3600_000
export const JITTER_MAX_MS = 3600_000
export const MANUAL_MIN_INTERVAL_MS = 5 * 60_000
export const BACKOFF_MS = [3600_000, 6 * 3600_000, 24 * 3600_000] as const
export const MAX_REDIRECTS = 3
const MASS_DISAPPEARANCE = 0.25
/** A feed that keeps offering the SAME shrunken catalogue this many reads in a row is believed (it is the new normal). */
export const MASS_DISAPPEARANCE_CONFIRMATIONS = 3
const EXTREME_FACTOR = 10
const EXTREME_CUT = 0.9

export interface SourceDef {
  /** Source id recorded in snapshot states and attempts. */
  readonly id: string
  /** The fixed first URL. Never supplied by a caller or the UI. */
  readonly url: string
  /** Hosts a request or a redirect may reach. */
  readonly hosts: readonly string[]
  readonly normalizerRevision: number
  /** Rows of this source are the snapshot rows whose key starts with this. */
  readonly rowPrefix: string
  /** The next page's URL (absolute, approved host), or `null` when this was the last page. */
  readonly nextPage?: (page: unknown, currentUrl: string) => string | null
  readonly parse: (pages: unknown[], meta: { fetchedAt: string; sourceVersion?: string }) =>
    | { ok: true; parse: OpenRouterParse }
    | { ok: false; reason: string }
}

export const OPENROUTER: SourceDef = {
  id: OPENROUTER_SOURCE_ID,
  url: OPENROUTER_URL,
  hosts: ['openrouter.ai'],
  normalizerRevision: OPENROUTER_NORMALIZER_REVISION,
  rowPrefix: 'openrouter|',
  parse: (pages, meta) => parseOpenRouterModels(pages[0], meta),
}

/** Every source read automatically. Adding one is a reviewed change to THIS list and to its lint allowlist. */
export const SOURCES: readonly SourceDef[] = [OPENROUTER]

// ── transport ────────────────────────────────────────────────────────────────────────────────────

export interface FetchDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>
  now: () => number
  /** [0,1). Injected so jitter is testable. */
  random?: () => number
  timeoutMs?: number
}

type PageResult =
  | { kind: 'ok'; json: unknown; etag?: string; lastModified?: string }
  | { kind: 'not-modified' }
  | { kind: 'failed'; reason: string; retryAfterMs?: number }

const hostAllowed = (def: SourceDef, url: string): boolean => {
  try { const u = new URL(url); return u.protocol === 'https:' && def.hosts.includes(u.hostname) && u.username === '' && u.password === '' } catch { return false }
}

async function readBounded(res: Response): Promise<string | null> {
  const declared = Number(res.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null
  if (!res.body) { const t = await res.text(); return t.length > MAX_BODY_BYTES ? null : t }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_BODY_BYTES) { try { await reader.cancel() } catch { /* ignore */ } return null }
    chunks.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

async function getPage(def: SourceDef, first: string, deps: FetchDeps, conditional: { etag?: string; lastModified?: string } | null, deadline: number): Promise<PageResult> {
  let url = first
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!hostAllowed(def, url)) return { kind: 'failed', reason: 'host-not-allowed' }
    const remaining = deadline - deps.now()
    if (remaining <= 0) return { kind: 'failed', reason: 'deadline' }
    const headers: Record<string, string> = { accept: 'application/json' }
    if (conditional?.etag) headers['if-none-match'] = conditional.etag
    if (conditional?.lastModified) headers['if-modified-since'] = conditional.lastModified
    let res: Response
    try {
      res = await deps.fetch(url, {
        method: 'GET', headers, redirect: 'manual', credentials: 'omit',
        signal: AbortSignal.timeout(Math.min(deps.timeoutMs ?? REQUEST_TIMEOUT_MS, remaining)),
      })
    } catch (e) {
      const name = (e as { name?: string } | null)?.name
      return { kind: 'failed', reason: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network' }
    }
    if (res.status >= 300 && res.status < 400 && res.status !== 304) {
      const loc = res.headers.get('location')
      if (!loc) return { kind: 'failed', reason: 'bad-redirect' }
      try { url = new URL(loc, url).toString() } catch { return { kind: 'failed', reason: 'bad-redirect' } }
      continue
    }
    if (res.status === 304) return { kind: 'not-modified' }
    if (!res.ok) {
      const ra = Number(res.headers.get('retry-after') ?? '')
      const retryAfterMs = Number.isFinite(ra) && ra > 0 ? Math.min(Math.max(ra * 1000, 60_000), 24 * 3600_000) : undefined
      return { kind: 'failed', reason: `http-${res.status}`, ...(retryAfterMs ? { retryAfterMs } : {}) }
    }
    let text: string | null
    try { text = await readBounded(res) } catch { return { kind: 'failed', reason: 'network' } }
    if (text === null) return { kind: 'failed', reason: 'too-large' }
    try {
      return { kind: 'ok', json: JSON.parse(text) as unknown, etag: res.headers.get('etag') ?? undefined, lastModified: res.headers.get('last-modified') ?? undefined }
    } catch { return { kind: 'failed', reason: 'bad-json' } }
  }
  return { kind: 'failed', reason: 'too-many-redirects' }
}

type FetchResult =
  | { kind: 'ok'; pages: unknown[]; etag?: string; lastModified?: string }
  | { kind: 'not-modified' }
  | { kind: 'failed'; reason: string; retryAfterMs?: number }

/** Read every page of a source. An incomplete or looping pagination refuses the WHOLE source. */
export async function fetchSource(def: SourceDef, deps: FetchDeps, conditional: { etag?: string; lastModified?: string } | null): Promise<FetchResult> {
  const deadline = deps.now() + TOTAL_DEADLINE_MS
  const pages: unknown[] = []
  const seen = new Set<string>()
  let url: string | null = def.url
  let first: PageResult | null = null
  while (url) {
    if (seen.has(url)) return { kind: 'failed', reason: 'pagination-loop' }
    if (pages.length >= MAX_PAGES) return { kind: 'failed', reason: 'too-many-pages' }
    seen.add(url)
    const r = await getPage(def, url, deps, pages.length === 0 ? conditional : null, deadline)
    if (pages.length === 0) first = r
    if (r.kind === 'not-modified') return pages.length === 0 ? r : { kind: 'failed', reason: 'bad-pagination' }
    if (r.kind === 'failed') return r
    pages.push(r.json)
    if (!def.nextPage) break
    let next: string | null
    try { next = def.nextPage(r.json, url) } catch { return { kind: 'failed', reason: 'bad-pagination' } }
    if (next !== null && !hostAllowed(def, next)) return { kind: 'failed', reason: 'host-not-allowed' }
    url = next
  }
  return { kind: 'ok', pages, etag: first?.kind === 'ok' ? first.etag : undefined, lastModified: first?.kind === 'ok' ? first.lastModified : undefined }
}

// ── merging ──────────────────────────────────────────────────────────────────────────────────────

const COMPONENTS = ['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h'] as const

/** `reduced` / `raised` when a component moved by more than the tolerated factor; zero counts as a >90% cut. */
export function extremeChange(prev: PriceRow, next: PriceRow): 'repriced-up' | 'repriced-down' | null {
  for (const c of COMPONENTS) {
    const a = prev[c], b = next[c]
    if (a === null || a === 0 || b === null) continue
    if (b > a * EXTREME_FACTOR) return 'repriced-up'
    if (b < a * (1 - EXTREME_CUT)) return 'repriced-down'
  }
  return null
}

/** Same published price (rates, tiers, extra units)? Provenance times are not part of the price. */
function samePrice(a: PriceRow, b: PriceRow): boolean {
  return COMPONENTS.every(c => a[c] === b[c])
    && JSON.stringify(a.tiers ?? []) === JSON.stringify(b.tiers ?? [])
    && JSON.stringify(a.extraUnits ?? []) === JSON.stringify(b.extraUnits ?? [])
}

/** The offered price as a comparable string (rates, tiers, extra units; never provenance times). */
export const priceFingerprint = (r: PriceRow): string => JSON.stringify([COMPONENTS.map(c => r[c]), r.tiers ?? [], r.extraUnits ?? []])

export interface MergeResult {
  rows: Record<string, PriceRow>
  /** Prices held back this read. A key already held with the SAME offered price is released instead (see below). */
  quarantined: QuarantinedPrice[]
  /** Set when the whole source is refused. */
  refused?: 'mass-disappearance'
  /** The shrunken offer being counted while it is refused; absent once accepted or when the feed is whole again. */
  shrink?: ShrunkOffer
  /** Models listed by the read that was applied (becomes the next baseline). */
  catalogSize?: number
}

/** The offered catalogue (keys and prices) as a comparable string. */
const offerFingerprint = (rows: Readonly<Record<string, PriceRow>>): string =>
  JSON.stringify(Object.keys(rows).sort().map(k => [k, priceFingerprint(rows[k]!)]))

/**
 * Candidate rows = the other sources' rows untouched + this source's rows reconciled with their previous version.
 *
 * QUARANTINE (how a held price comes back): an extreme move is not applied on first sight; it is recorded with
 * the offered price (`held`). The NEXT read that offers the SAME price for that key — the source confirmed it
 * across two successive reads (each one at least `nextAttemptAt` after the last, i.e. a refresh period apart in
 * normal operation; a manual refresh may come sooner) — releases it and the new price takes effect. If the
 * source instead goes back to the price in use the hold is dropped; if it offers yet another extreme price the
 * hold is replaced (and the confirmation starts over, `since` with it). A hold is therefore never permanent
 * and never silent.
 *
 * MASS DISAPPEARANCE follows the same idea: a feed that suddenly lists less than 75% of what it listed is
 * refused whole, and the offer is counted. The SAME shrunken offer on `MASS_DISAPPEARANCE_CONFIRMATIONS`
 * consecutive reads is accepted (survivors are repriced; models that left keep their last price); a different
 * offer restarts the count and a whole feed clears it.
 */
export function mergeSourceRows(
  current: Readonly<Record<string, PriceRow>>, def: SourceDef, parsed: OpenRouterParse,
  held: readonly QuarantinedPrice[] = [], nowIso: string = new Date(0).toISOString(),
  shrunk: ShrunkOffer | null = null,
  accepted: AcceptedCatalog | null = null,
): MergeResult {
  const others: Record<string, PriceRow> = {}
  const previous: Record<string, PriceRow> = {}
  for (const [k, r] of Object.entries(current)) (k.startsWith(def.rowPrefix) ? previous : others)[k] = r
  const prevCount = Object.keys(previous).length
  const incoming = Object.keys(parsed.rows).length
  // The yardstick is the last ACCEPTED catalogue; the rows kept for models that left are history, not an offer.
  const baseline = accepted ? accepted.size : prevCount
  // A feed that suddenly lists a fraction of what it listed is a broken feed, not a market event.
  if (baseline >= 4 && incoming < baseline * (1 - MASS_DISAPPEARANCE)) {
    const fingerprint = offerFingerprint(parsed.rows)
    const count = shrunk && shrunk.fingerprint === fingerprint ? shrunk.count + 1 : 1
    if (count < MASS_DISAPPEARANCE_CONFIRMATIONS) {
      const offer: ShrunkOffer = { fingerprint, count, since: shrunk && shrunk.fingerprint === fingerprint ? shrunk.since : nowIso, from: baseline, to: incoming }
      return { rows: { ...current }, quarantined: [], refused: 'mass-disappearance', shrink: offer }
    }
    // confirmed: fall through and apply it
  }
  const merged: Record<string, PriceRow> = { ...previous }
  const quarantined: QuarantinedPrice[] = []
  const heldByKey = new Map(held.map(h => [h.key, h]))
  for (const [key, row] of Object.entries(parsed.rows)) {
    const prev = previous[key]
    // An unchanged price keeps its row (and its original fetchedAt): a refresh that learned nothing new must
    // not mint a new snapshot id, or every report pinned to the old one would look out of date.
    if (prev && samePrice(prev, row)) continue
    const change = prev ? extremeChange(prev, row) : null
    if (change) {
      const fingerprint = priceFingerprint(row)
      const h = heldByKey.get(key)
      if (h && h.fingerprint === fingerprint) { merged[key] = row; continue } // confirmed by a second read: released
      quarantined.push({ key, reason: change, since: nowIso, fingerprint }) // a new offer restarts `since`
      continue // keeps `prev`
    }
    merged[key] = row
  }
  for (const id of parsed.variable) delete merged[`${def.rowPrefix}${id}`]
  // `rejected` rows and ids absent from the feed keep their previous version (history is not erased).
  // A hold on a key that left the feed keeps no meaning; one whose price returned to the price in use was dropped above.
  return { rows: { ...others, ...merged }, quarantined, catalogSize: incoming }
}

// ── the refresh ──────────────────────────────────────────────────────────────────────────────────

export interface RefreshOutcome {
  source: string
  status: 'updated' | 'unchanged' | 'not-modified' | 'failed' | 'refused' | 'not-due' | 'rate-limited' | 'conflict' | 'in-flight'
  reason?: string
  quarantined?: number
}

/** Source state carrying the holds: `quarantined` is a state of its own so no screen reads it as plain `ok`. */
const okState = (def: SourceDef, fetchedAt: string | null, held: readonly QuarantinedPrice[], reason?: string, accepted?: AcceptedCatalog): SourceState => ({
  ...(accepted ? { accepted } : {}),
  status: held.length > 0 ? 'quarantined' : 'ok', fetchedAt, normalizerRevision: def.normalizerRevision,
  ...(held.length > 0 ? { reason: `quarantined:${held.length}`, quarantined: held } : reason ? { reason } : {}),
})

const inFlight = new Map<string, Promise<RefreshOutcome>>()

const iso = (ms: number) => new Date(ms).toISOString()

export function backoffMs(failures: number): number {
  return BACKOFF_MS[Math.min(Math.max(failures, 1), BACKOFF_MS.length) - 1]!
}

/** Refresh ONE source. Never throws: every failure is an outcome and leaves the last valid snapshot alone. */
export function refreshSource(def: SourceDef, cache: PricingCache, deps: FetchDeps, opts: { force?: boolean } = {}): Promise<RefreshOutcome> {
  const flightKey = `${cache.dir}|${def.id}`
  const running = inFlight.get(flightKey)
  if (running) return running
  const p = doRefresh(def, cache, deps, opts).catch((): RefreshOutcome => ({ source: def.id, status: 'failed', reason: 'internal' }))
    .finally(() => { inFlight.delete(flightKey) })
  inFlight.set(flightKey, p)
  return p
}

async function doRefresh(def: SourceDef, cache: PricingCache, deps: FetchDeps, opts: { force?: boolean }): Promise<RefreshOutcome> {
  const now = deps.now()
  const rand = deps.random ?? Math.random
  const idx = cache.loadIndex()
  const att: SourceAttempt = idx.attempts[def.id] ?? {}
  if (opts.force) {
    if (att.lastManualAt && now - Date.parse(att.lastManualAt) < MANUAL_MIN_INTERVAL_MS) return { source: def.id, status: 'rate-limited' }
  } else if (att.nextAttemptAt && now < Date.parse(att.nextAttemptAt)) {
    return { source: def.id, status: 'not-due' }
  }
  const current = cache.loadCurrent()
  const hasRows = !!current && Object.keys(current.rows).some(k => k.startsWith(def.rowPrefix))
  const heldBefore = current?.sources[def.id]?.quarantined ?? []
  const shrunkBefore = current?.sources[def.id]?.shrink ?? null
  const acceptedBefore = current?.sources[def.id]?.accepted
  // While a price (or a shrunken catalogue) is on hold a 304 would never let the source confirm it: ask for the body again.
  const result = await fetchSource(def, deps, hasRows && heldBefore.length === 0 && !shrunkBefore ?{ etag: att.etag, lastModified: att.lastModified } : null)
  const fetchedAt = iso(deps.now())
  const manual = opts.force ? { lastManualAt: fetchedAt } : {}

  const fail = (reason: string, retryAfterMs?: number, status: RefreshOutcome['status'] = 'failed', shrink: ShrunkOffer | null = shrunkBefore): RefreshOutcome => {
    const failures = (att.failures ?? 0) + 1
    const state: SourceState = {
      status: hasRows ? 'stale' : 'failed', fetchedAt: current?.sources[def.id]?.fetchedAt ?? null, reason, normalizerRevision: def.normalizerRevision,
      ...(heldBefore.length > 0 ? { quarantined: heldBefore } : {}), // a failed read does not forget what is on hold
      ...(shrink ? { shrink } : {}),
      ...(acceptedBefore ? { accepted: acceptedBefore } : {}),
    }
    try {
      cache.recordAttempt(def.id, { ...manual, lastAttemptAt: fetchedAt, failures, nextAttemptAt: iso(deps.now() + (retryAfterMs ?? backoffMs(failures))) })
      cache.recordSourceState({ [def.id]: state })
    } catch { /* bookkeeping only: the price in use is unaffected */ }
    console.warn(`[pricing] source=${def.id} failed reason=${reason}`)
    return { source: def.id, status, reason }
  }

  if (result.kind === 'failed') return fail(result.reason, result.retryAfterMs)
  const nextAt = iso(deps.now() + REFRESH_PERIOD_MS + Math.floor(rand() * JITTER_MAX_MS))

  if (result.kind === 'not-modified') {
    try {
      cache.recordAttempt(def.id, { ...manual, lastAttemptAt: fetchedAt, failures: 0, nextAttemptAt: nextAt })
      // Content and its fetchedAt are kept: a 304 is a check, not a new vigência.
      const prevState = current?.sources[def.id]
      cache.recordSourceState({ [def.id]: okState(def, prevState?.fetchedAt ?? null, prevState?.quarantined ?? [], 'not-modified', prevState?.accepted) })
    } catch { /* ignore */ }
    return { source: def.id, status: 'not-modified' }
  }

  const parsed = def.parse(result.pages, { fetchedAt, sourceVersion: result.etag })
  if (!parsed.ok) return fail(parsed.reason, undefined, 'refused')
  const merge = mergeSourceRows(current?.rows ?? {}, def, parsed.parse, heldBefore, fetchedAt, shrunkBefore, acceptedBefore ?? null)
  if (merge.refused) return fail(merge.refused, undefined, 'refused', merge.shrink ?? null)

  const state = okState(def, fetchedAt, merge.quarantined, undefined, { size: merge.catalogSize ?? 0, at: fetchedAt })
  const sources = { ...(current?.sources ?? {}), [def.id]: state }
  const snapshotId = snapshotIdOf(merge.rows)
  try {
    if (current && current.snapshotId === snapshotId) {
      cache.recordAttempt(def.id, { ...manual, lastAttemptAt: fetchedAt, failures: 0, nextAttemptAt: nextAt, etag: result.etag, lastModified: result.lastModified })
      cache.recordSourceState({ [def.id]: state })
      return { source: def.id, status: 'unchanged', quarantined: merge.quarantined.length }
    }
    const next: PricingSnapshot = { schemaVersion: 1, snapshotId, revision: idx.revision + 1, rows: merge.rows, sources }
    const after = cache.promote(next, idx.revision)
    cache.recordAttempt(def.id, { ...manual, lastAttemptAt: fetchedAt, failures: 0, nextAttemptAt: nextAt, etag: result.etag, lastModified: result.lastModified }, after.revision)
    return { source: def.id, status: 'updated', quarantined: merge.quarantined.length }
  } catch (e) {
    if (e instanceof RevisionConflict) return { source: def.id, status: 'conflict' }
    return fail('write-failed')
  }
}

export async function refreshAll(cache: PricingCache, deps: FetchDeps, opts: { force?: boolean; only?: string } = {}): Promise<RefreshOutcome[]> {
  const defs = SOURCES.filter(s => !opts.only || s.id === opts.only)
  return Promise.all(defs.map(d => refreshSource(d, cache, deps, { force: opts.force })))
}

// ── the cadence in a long-lived server ───────────────────────────────────────────────────────────

/** How often the server asks "is a source due?". Cheap: a not-due source answers from the index, with no network. */
export const REFRESH_CHECK_MS = 15 * 60_000

export interface LoopTimers {
  setInterval: (fn: () => void, ms: number) => unknown
  clearInterval: (h: unknown) => void
}
const realTimers: LoopTimers = {
  setInterval: (fn, ms) => { const h = setInterval(fn, ms); (h as { unref?: () => void }).unref?.(); return h },
  clearInterval: h => clearInterval(h as ReturnType<typeof setInterval>),
}

/**
 * Keep the sources fresh for as long as the process lives: one check at start and one every
 * `REFRESH_CHECK_MS`. The 24h cadence and the 1h -> 6h -> 24h backoff live in the index (`nextAttemptAt`), so
 * this only asks; a check that finds nothing due costs no request. The timer is unref'd (it never keeps the
 * process alive) and a check never throws. Returns a stop function.
 */
export function startRefreshLoop(
  cache: PricingCache, deps: FetchDeps,
  opts: { everyMs?: number; timers?: LoopTimers; onOutcome?: (o: RefreshOutcome[]) => void } = {},
): () => void {
  const reg = loopRegistry()
  const existing = reg.get(cache.dir)
  if (existing) return existing // one loop per cache, however many times (or module copies) ask
  const timers = opts.timers ?? realTimers
  const tick = () => { void refreshAll(cache, deps).then(o => opts.onOutcome?.(o)).catch(() => { /* an outcome, never a crash */ }) }
  tick()
  const handle = timers.setInterval(tick, opts.everyMs ?? REFRESH_CHECK_MS)
  const stop = () => { if (reg.get(cache.dir) === stop) reg.delete(cache.dir); timers.clearInterval(handle) }
  reg.set(cache.dir, stop)
  return stop
}

/** The registry lives on `globalThis`, so a second evaluation of this module in the same process shares it. */
function loopRegistry(): Map<string, () => void> {
  const g = globalThis as { [k: symbol]: unknown }
  const k = Symbol.for('agentistics.pricing.refreshLoops')
  return (g[k] ??= new Map<string, () => void>()) as Map<string, () => void>
}

/** Stop every running loop (tests, server shutdown). */
export function stopAllRefreshLoops(): void {
  for (const stop of [...loopRegistry().values()]) stop()
}
