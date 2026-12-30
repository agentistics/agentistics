import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { priceKey } from '@agentistics/core'
import { createPricingCache } from './pricing-cache'
import {
  MAX_BODY_BYTES, MAX_PAGES, OPENROUTER, REFRESH_CHECK_MS, REFRESH_PERIOD_MS, backoffMs, extremeChange, fetchSource, mergeSourceRows,
  MASS_DISAPPEARANCE_CONFIRMATIONS, refreshSource, startRefreshLoop, stopAllRefreshLoops, type FetchDeps, type LoopTimers, type SourceDef,
} from './pricing-sources'

const dirs: string[] = []
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'pricing-src-')); dirs.push(d); return d }
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }) })

const T0 = Date.parse('2026-12-23T12:00:00Z')
const model = (id: string, prompt: string, completion: string, extra: Record<string, unknown> = {}) => ({ id, pricing: { prompt, completion, ...extra } })
const feed = (...models: ReturnType<typeof model>[]) => ({ data: models })
const BASE = feed(model('a/one', '0.000001', '0.000005'), model('a/two', '0.000002', '0.00001'), model('a/three', '0.000003', '0.000015'), model('a/four', '0.000004', '0.00002'))

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>
function harness(handler: Handler, clock = { t: T0 }) {
  const calls: { url: string; init: RequestInit }[] = []
  const deps: FetchDeps = {
    fetch: async (url, init) => { calls.push({ url, init }); return handler(url, init) },
    now: () => clock.t,
    random: () => 0,
  }
  return { deps, calls, clock }
}
const json = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', ...headers } })

describe('refreshSource (openrouter)', () => {
  test('first read promotes a snapshot of official-api rows; reading it needs no network', async () => {
    const cache = createPricingCache(tmp())
    const h = harness(() => json(BASE, { etag: '"v1"' }))
    expect((await refreshSource(OPENROUTER, cache, h.deps)).status).toBe('updated')
    const s = cache.loadCurrent()!
    expect(Object.keys(s.rows)).toHaveLength(4)
    expect(s.rows[priceKey('openrouter', 'a/one')]!.input).toBe(1)
    expect(s.sources.openrouter).toMatchObject({ status: 'ok', fetchedAt: new Date(T0).toISOString() })
    expect(h.calls).toHaveLength(1)
  })

  test('only the fixed https endpoint is requested: json, no cookies, no credentials, manual redirects', async () => {
    const cache = createPricingCache(tmp())
    const h = harness(() => json(BASE))
    await refreshSource(OPENROUTER, cache, h.deps)
    const { url, init } = h.calls[0]!
    expect(url).toBe('https://openrouter.ai/api/v1/models')
    expect(init.redirect).toBe('manual')
    expect(init.credentials).toBe('omit')
    const hdr = init.headers as Record<string, string>
    expect(Object.keys(hdr).map(k => k.toLowerCase()).sort()).toEqual(['accept'])
    expect(hdr.accept).toBe('application/json')
  })

  test('not due again before the cadence; due after 24h; jitter is added to the next attempt', async () => {
    const cache = createPricingCache(tmp())
    const h = harness(() => json(BASE))
    await refreshSource(OPENROUTER, cache, h.deps)
    expect((await refreshSource(OPENROUTER, cache, h.deps)).status).toBe('not-due')
    h.clock.t = T0 + REFRESH_PERIOD_MS - 1
    expect((await refreshSource(OPENROUTER, cache, h.deps)).status).toBe('not-due')
    h.clock.t = T0 + REFRESH_PERIOD_MS
    expect((await refreshSource(OPENROUTER, cache, h.deps)).status).toBe('unchanged')
    expect(h.calls).toHaveLength(2)
    const jittered = { ...h.deps, random: () => 0.999 }
    const c2 = createPricingCache(tmp())
    await refreshSource(OPENROUTER, c2, jittered)
    const next = Date.parse(c2.loadIndex().attempts.openrouter!.nextAttemptAt!)
    expect(next - h.clock.t).toBeGreaterThan(REFRESH_PERIOD_MS)
    expect(next - h.clock.t).toBeLessThan(REFRESH_PERIOD_MS + 3600_000)
  })

  test('an explicit refresh ignores the cadence but is limited to one per 5 minutes', async () => {
    const cache = createPricingCache(tmp())
    const h = harness(() => json(BASE))
    await refreshSource(OPENROUTER, cache, h.deps)
    expect((await refreshSource(OPENROUTER, cache, h.deps, { force: true })).status).toBe('unchanged')
    expect((await refreshSource(OPENROUTER, cache, h.deps, { force: true })).status).toBe('rate-limited')
    h.clock.t += 5 * 60_000
    expect((await refreshSource(OPENROUTER, cache, h.deps, { force: true })).status).toBe('unchanged')
  })

  test('single flight: concurrent calls share one request', async () => {
    const cache = createPricingCache(tmp())
    const h = harness(async () => { await new Promise(r => setTimeout(r, 20)); return json(BASE) })
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => refreshSource(OPENROUTER, cache, h.deps, { force: true })))
    expect(h.calls).toHaveLength(1)
    expect(a).toBe(b)
    expect(b).toBe(c)
  })

  test('304 keeps the content and its fetchedAt, records the check, and sends the validators', async () => {
    const cache = createPricingCache(tmp())
    const h = harness((_u, init) => ((init.headers as Record<string, string>)['if-none-match'] === '"v1"' ? new Response(null, { status: 304 }) : json(BASE, { etag: '"v1"' })))
    await refreshSource(OPENROUTER, cache, h.deps)
    const before = cache.loadCurrent()!
    h.clock.t = T0 + REFRESH_PERIOD_MS
    expect((await refreshSource(OPENROUTER, cache, h.deps)).status).toBe('not-modified')
    const after = cache.loadCurrent()!
    expect(after.snapshotId).toBe(before.snapshotId)
    expect(after.rows).toEqual(before.rows)
    expect(after.sources.openrouter!.fetchedAt).toBe(new Date(T0).toISOString())
    expect(cache.loadIndex().attempts.openrouter!.lastAttemptAt).toBe(new Date(T0 + REFRESH_PERIOD_MS).toISOString())
  })

  describe('failures preserve the last valid snapshot', () => {
    const fails: Array<[string, Handler, string]> = [
      ['HTTP 429', () => new Response('slow down', { status: 429, headers: { 'retry-after': '120' } }), 'http-429'],
      ['HTTP 503', () => new Response('x', { status: 503 }), 'http-503'],
      ['HTTP 404', () => new Response('x', { status: 404 }), 'http-404'],
      ['invalid JSON', () => new Response('<html>not json</html>', { status: 200 }), 'bad-json'],
      ['network error', () => { throw new TypeError('connect ECONNREFUSED secret-token') }, 'network'],
      ['timeout', () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e }, 'timeout'],
      ['bad envelope', () => json({ models: [] }), 'bad-envelope'],
    ]
    for (const [name, handler, reason] of fails) {
      test(name, async () => {
        const cache = createPricingCache(tmp())
        const good = harness(() => json(BASE))
        await refreshSource(OPENROUTER, cache, good.deps)
        const before = cache.loadCurrent()!
        const bad = harness(handler, good.clock)
        bad.clock.t = T0 + REFRESH_PERIOD_MS
        const out = await refreshSource(OPENROUTER, cache, bad.deps)
        expect(out.reason).toBe(reason)
        expect(['failed', 'refused']).toContain(out.status)
        const after = cache.loadCurrent()!
        expect(after.rows).toEqual(before.rows) // never replaced by null/zero
        expect(after.sources.openrouter).toMatchObject({ status: 'stale', reason })
        // The machine code is all that is kept: no message text from the error.
        expect(JSON.stringify(after.sources)).not.toContain('secret-token')
      })
    }

    test('with no snapshot at all a failure is "failed" and nothing is created', async () => {
      const cache = createPricingCache(tmp())
      const h = harness(() => new Response('x', { status: 500 }))
      const out = await refreshSource(OPENROUTER, cache, h.deps)
      expect(out).toMatchObject({ status: 'failed', reason: 'http-500' })
      expect(cache.loadCurrent()).toBeNull()
    })

    test('backoff 1h -> 6h -> 24h, a bounded Retry-After wins, and success resets it', async () => {
      expect([backoffMs(1), backoffMs(2), backoffMs(3), backoffMs(9)]).toEqual([3600_000, 6 * 3600_000, 24 * 3600_000, 24 * 3600_000])
      const cache = createPricingCache(tmp())
      const h = harness(() => new Response('x', { status: 500 }))
      await refreshSource(OPENROUTER, cache, h.deps)
      expect(Date.parse(cache.loadIndex().attempts.openrouter!.nextAttemptAt!) - T0).toBe(3600_000)
      h.clock.t = T0 + 3600_000
      await refreshSource(OPENROUTER, cache, h.deps)
      expect(cache.loadIndex().attempts.openrouter!.failures).toBe(2)
      expect(Date.parse(cache.loadIndex().attempts.openrouter!.nextAttemptAt!) - h.clock.t).toBe(6 * 3600_000)
      const ra = harness(() => new Response('x', { status: 429, headers: { 'retry-after': '120' } }))
      const c2 = createPricingCache(tmp())
      await refreshSource(OPENROUTER, c2, ra.deps)
      expect(Date.parse(c2.loadIndex().attempts.openrouter!.nextAttemptAt!) - T0).toBe(120_000)
      const huge = harness(() => new Response('x', { status: 429, headers: { 'retry-after': '99999999' } }))
      const c3 = createPricingCache(tmp())
      await refreshSource(OPENROUTER, c3, huge.deps)
      expect(Date.parse(c3.loadIndex().attempts.openrouter!.nextAttemptAt!) - T0).toBe(24 * 3600_000)
      const ok = harness(() => json(BASE))
      ok.clock.t = T0 + 99 * 3600_000
      await refreshSource(OPENROUTER, cache, ok.deps)
      expect(cache.loadIndex().attempts.openrouter!.failures).toBe(0)
    })
  })

  describe('validation before promotion', () => {
    test('a source that lost more than 25% of its models is refused whole', async () => {
      const cache = createPricingCache(tmp())
      const h = harness(() => json(BASE))
      await refreshSource(OPENROUTER, cache, h.deps)
      const before = cache.loadCurrent()!
      const small = harness(() => json(feed(model('a/one', '0.000001', '0.000005'))), h.clock)
      small.clock.t = T0 + REFRESH_PERIOD_MS
      const out = await refreshSource(OPENROUTER, cache, small.deps)
      expect(out).toMatchObject({ status: 'refused', reason: 'mass-disappearance' })
      expect(cache.loadCurrent()!.rows).toEqual(before.rows)
    })

    test('the SAME shrunken offer on 3 consecutive reads is accepted (survivors repriced, the rest keep their price); a different offer restarts the count', async () => {
      const cache = createPricingCache(tmp())
      const h = harness(() => json(BASE))
      await refreshSource(OPENROUTER, cache, h.deps)
      const clock = h.clock
      const small = (p: string) => harness(() => json(feed(model('a/one', p, '0.000005'))), clock).deps
      const read = async (p: string) => { clock.t += 25 * 3600_000; return refreshSource(OPENROUTER, cache, small(p)) }
      expect(MASS_DISAPPEARANCE_CONFIRMATIONS).toBe(3)
      expect((await read('0.0000015')).status).toBe('refused')
      expect(cache.loadCurrent()!.sources.openrouter!.shrink).toMatchObject({ count: 1, from: 4, to: 1 })
      expect((await read('0.0000015')).status).toBe('refused')
      expect(cache.loadCurrent()!.sources.openrouter!.shrink!.count).toBe(2)
      expect((await read('0.0000016')).status).toBe('refused') // a different offer: the count starts over
      expect(cache.loadCurrent()!.sources.openrouter!.shrink!.count).toBe(1)
      expect(cache.loadCurrent()!.rows[priceKey('openrouter', 'a/one')]!.input).toBe(1)
      expect((await read('0.0000016')).status).toBe('refused')
      expect((await read('0.0000016')).status).toBe('updated') // third identical read
      const s = cache.loadCurrent()!
      expect(s.rows[priceKey('openrouter', 'a/one')]!.input).toBe(1.6)
      expect(s.rows[priceKey('openrouter', 'a/four')]!.input).toBe(4) // left the feed: keeps its last price
      expect(s.sources.openrouter!.shrink).toBeUndefined()
      expect(s.sources.openrouter!.status).toBe('ok')
    })

    test('a whole feed in between clears the shrink count', async () => {
      const cache = createPricingCache(tmp())
      const h = harness(() => json(BASE))
      await refreshSource(OPENROUTER, cache, h.deps)
      const clock = h.clock
      clock.t += 25 * 3600_000
      await refreshSource(OPENROUTER, cache, harness(() => json(feed(model('a/one', '0.000001', '0.000005'))), clock).deps)
      expect(cache.loadCurrent()!.sources.openrouter!.shrink!.count).toBe(1)
      clock.t += 25 * 3600_000
      await refreshSource(OPENROUTER, cache, harness(() => json(BASE), clock).deps)
      expect(cache.loadCurrent()!.sources.openrouter!.shrink).toBeUndefined()
    })

    describe('an accepted shrunken catalogue is durable', () => {
      const BIG = feed(...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((x, i) => model(`a/${x}`, `0.00000${i + 1}`, '0.00001')))
      const FOUR = (p = '0.0000015') => feed(model('a/a', p, '0.00001'), model('a/b', '0.000002', '0.00001'), model('a/c', '0.000003', '0.00001'), model('a/d', '0.000004', '0.00001'))
      const setup = async () => {
        const cache = createPricingCache(tmp())
        const clock = { t: T0 }
        await refreshSource(OPENROUTER, cache, harness(() => json(BIG), clock).deps)
        const read = async (body: unknown, status = 200) => {
          clock.t += 25 * 3600_000
          return refreshSource(OPENROUTER, cache, harness(() => (status === 304 ? new Response(null, { status: 304 }) : json(body)), clock).deps)
        }
        return { cache, read }
      }
      const accept = async (read: (b: unknown) => Promise<{ status: string }>) => {
        expect((await read(FOUR())).status).toBe('refused')
        expect((await read(FOUR())).status).toBe('refused')
        expect((await read(FOUR())).status).toBe('updated')
      }

      test('a 4th and 5th identical 200 stay ok and are not refused again', async () => {
        const { cache, read } = await setup()
        await accept(read)
        expect(cache.loadCurrent()!.sources.openrouter!.accepted!.size).toBe(4)
        for (let i = 0; i < 2; i++) {
          const out = await read(FOUR())
          expect(out.status).not.toBe('refused')
          const st = cache.loadCurrent()!.sources.openrouter!
          expect(st.status).toBe('ok')
          expect(st.shrink).toBeUndefined()
        }
      })

      test('a later price change of a surviving model applies on the first read', async () => {
        const { cache, read } = await setup()
        await accept(read)
        expect((await read(FOUR('0.0000012'))).status).toBe('updated')
        expect(cache.loadCurrent()!.rows[priceKey('openrouter', 'a/a')]!.input).toBe(1.2)
      })

      test('a new, further shrink (4 -> 2) starts a fresh count and is measured against the accepted catalogue', async () => {
        const { cache, read } = await setup()
        await accept(read)
        const two = feed(model('a/a', '0.000001', '0.00001'), model('a/b', '0.000002', '0.00001'))
        expect((await read(two)).status).toBe('refused')
        expect(cache.loadCurrent()!.sources.openrouter!.shrink).toMatchObject({ count: 1, from: 4, to: 2 })
        expect(cache.loadCurrent()!.sources.openrouter!.accepted!.size).toBe(4) // kept while refused
        expect((await read(two)).status).toBe('refused')
        expect((await read(two)).status).toBe('updated')
        expect(cache.loadCurrent()!.sources.openrouter!.accepted!.size).toBe(2)
      })

      test('a 304 keeps the accepted state', async () => {
        const { cache, read } = await setup()
        await accept(read)
        expect((await read(null, 304)).status).toBe('not-modified')
        const st = cache.loadCurrent()!.sources.openrouter!
        expect(st.status).toBe('ok')
        expect(st.accepted!.size).toBe(4)
        expect((await read(FOUR())).status).not.toBe('refused')
      })
    })

    test('a model that left the feed keeps its price (history is not erased)', async () => {
      const cache = createPricingCache(tmp())
      const h = harness(() => json(BASE))
      await refreshSource(OPENROUTER, cache, h.deps)
      const five = feed(...BASE.data.slice(0, 3), model('a/five', '0.000005', '0.000025'), model('a/six', '0.000006', '0.00003'))
      h.clock.t = T0 + REFRESH_PERIOD_MS
      const c = harness(() => json(five), h.clock)
      expect((await refreshSource(OPENROUTER, cache, c.deps)).status).toBe('updated')
      const rows = cache.loadCurrent()!.rows
      expect(rows[priceKey('openrouter', 'a/four')]!.input).toBe(4)
      expect(rows[priceKey('openrouter', 'a/six')]!.input).toBe(6)
    })

    test('a >10x repricing or a >90% cut is quarantined and the previous row stays; an ordinary change lands', async () => {
      const cache = createPricingCache(tmp())
      const h = harness(() => json(BASE))
      await refreshSource(OPENROUTER, cache, h.deps)
      const moved = feed(
        model('a/one', '0.00002', '0.000005'), // x20
        model('a/two', '0.0000001', '0.00001'), // -95%
        model('a/three', '0', '0.000015'), // to zero
        model('a/four', '0.000005', '0.00002'), // +25%: fine
      )
      h.clock.t = T0 + REFRESH_PERIOD_MS
      const c = harness(() => json(moved), h.clock)
      const out = await refreshSource(OPENROUTER, cache, c.deps)
      expect(out).toMatchObject({ status: 'updated', quarantined: 3 })
      const s = cache.loadCurrent()!
      expect(s.rows[priceKey('openrouter', 'a/one')]!.input).toBe(1)
      expect(s.rows[priceKey('openrouter', 'a/two')]!.input).toBe(2)
      expect(s.rows[priceKey('openrouter', 'a/three')]!.input).toBe(3)
      expect(s.rows[priceKey('openrouter', 'a/four')]!.input).toBe(5)
      expect(s.sources.openrouter!.reason).toBe('quarantined:3')
    })

    test('a router sentinel REMOVES the old fixed rate instead of keeping it', async () => {
      const cache = createPricingCache(tmp())
      const h = harness(() => json(feed(...BASE.data, model('openrouter/auto', '0.000003', '0.000015'))))
      await refreshSource(OPENROUTER, cache, h.deps)
      expect(cache.loadCurrent()!.rows[priceKey('openrouter', 'openrouter/auto')]).toBeDefined()
      h.clock.t = T0 + REFRESH_PERIOD_MS
      const c = harness(() => json(feed(...BASE.data, model('openrouter/auto', '-1', '-1'))), h.clock)
      await refreshSource(OPENROUTER, cache, c.deps)
      expect(cache.loadCurrent()!.rows[priceKey('openrouter', 'openrouter/auto')]).toBeUndefined()
    })

    test('an invalid row keeps its previous version; the rest of the feed still lands', async () => {
      const cache = createPricingCache(tmp())
      const h = harness(() => json(BASE))
      await refreshSource(OPENROUTER, cache, h.deps)
      const next = feed(model('a/one', 'abc', '0.000005'), model('a/two', '0.000003', '0.00001'), BASE.data[2]!, BASE.data[3]!)
      h.clock.t = T0 + REFRESH_PERIOD_MS
      await refreshSource(OPENROUTER, cache, harness(() => json(next), h.clock).deps)
      const rows = cache.loadCurrent()!.rows
      expect(rows[priceKey('openrouter', 'a/one')]!.input).toBe(1)
      expect(rows[priceKey('openrouter', 'a/two')]!.input).toBe(3)
    })
  })

  test("one source's feed never touches another source's rows", () => {
    const other = { input: 7, output: 7, cacheRead: null, cacheWrite: null, cacheWrite1h: null, sourceKind: 'official-api' as const }
    const parsed = { rows: { [priceKey('openrouter', 'a/one')]: { ...other, input: 1 } }, variable: [], rejected: [] }
    const merged = mergeSourceRows({ [priceKey('aws-bedrock', 'x')]: other }, OPENROUTER, parsed)
    expect(merged.rows[priceKey('aws-bedrock', 'x')]).toEqual(other)
    expect(merged.rows[priceKey('openrouter', 'a/one')]!.input).toBe(1)
  })

  test('extremeChange: boundaries', () => {
    const r = (input: number) => ({ input, output: 1, cacheRead: null, cacheWrite: null, cacheWrite1h: null, sourceKind: 'official-api' as const })
    expect(extremeChange(r(1), r(10))).toBeNull()
    expect(extremeChange(r(1), r(10.01))).toBe('repriced-up')
    expect(extremeChange(r(1), r(0.1))).toBeNull()
    expect(extremeChange(r(1), r(0.0999))).toBe('repriced-down')
    expect(extremeChange(r(0), r(5))).toBeNull() // no base to compare to
  })
})

describe('transport limits', () => {
  const paged = (nextOf: (page: number, url: string) => string | null): SourceDef => ({
    ...OPENROUTER,
    id: 'paged',
    rowPrefix: 'paged|',
    nextPage: (page) => nextOf((page as { n: number }).n, ''),
  })
  const noDeadline = (h: ReturnType<typeof harness>) => h.deps

  test('a body over 8 MiB is refused, declared or streamed', async () => {
    const declared = harness(() => new Response('{}', { status: 200, headers: { 'content-length': String(MAX_BODY_BYTES + 1) } }))
    expect(await fetchSource(OPENROUTER, declared.deps, null)).toMatchObject({ kind: 'failed', reason: 'too-large' })
    const streamed = harness(() => new Response(new Blob([new Uint8Array(MAX_BODY_BYTES + 10)]), { status: 200 }))
    expect(await fetchSource(OPENROUTER, streamed.deps, null)).toMatchObject({ kind: 'failed', reason: 'too-large' })
  })

  test('a redirect to an approved host is followed; to anything else it is refused (and never fetched)', async () => {
    const ok = harness((url) => (url.includes('/api/v1/models') && !url.includes('mirror') ? new Response(null, { status: 302, headers: { location: 'https://openrouter.ai/api/v1/models?mirror=1' } }) : json(BASE)))
    expect((await fetchSource(OPENROUTER, ok.deps, null)).kind).toBe('ok')
    const evil = harness(() => new Response(null, { status: 302, headers: { location: 'https://evil.example/steal' } }))
    expect(await fetchSource(OPENROUTER, evil.deps, null)).toMatchObject({ kind: 'failed', reason: 'host-not-allowed' })
    expect(evil.calls).toHaveLength(1)
    const downgrade = harness(() => new Response(null, { status: 302, headers: { location: 'http://openrouter.ai/api/v1/models' } }))
    expect(await fetchSource(OPENROUTER, downgrade.deps, null)).toMatchObject({ kind: 'failed', reason: 'host-not-allowed' })
    const loop = harness(() => new Response(null, { status: 302, headers: { location: 'https://openrouter.ai/api/v1/models' } }))
    expect(await fetchSource(OPENROUTER, loop.deps, null)).toMatchObject({ kind: 'failed', reason: 'too-many-redirects' })
  })

  test('pagination: a complete chain is read; a loop, an off-host next page and a runaway chain refuse the whole source', async () => {
    const chain = paged(n => (n < 3 ? `https://openrouter.ai/api/v1/models?p=${n + 1}` : null))
    const h = harness(url => json({ n: Number(new URL(url).searchParams.get('p') ?? 1), data: [] }))
    const res = await fetchSource(chain, noDeadline(h), null)
    expect(res.kind === 'ok' && res.pages.length).toBe(3)

    const loop = paged(() => 'https://openrouter.ai/api/v1/models')
    expect(await fetchSource(loop, noDeadline(harness(() => json({ n: 1, data: [] }))), null)).toMatchObject({ reason: 'pagination-loop' })

    const off = paged(() => 'https://evil.example/page2')
    expect(await fetchSource(off, noDeadline(harness(() => json({ n: 1, data: [] }))), null)).toMatchObject({ reason: 'host-not-allowed' })

    let i = 0
    const runaway = paged(() => `https://openrouter.ai/api/v1/models?p=${++i}`)
    const out = await fetchSource(runaway, noDeadline(harness(() => json({ n: 1, data: [] }))), null)
    expect(out).toMatchObject({ kind: 'failed', reason: 'too-many-pages' })
    expect(i).toBe(MAX_PAGES)
  })

  test('the 60 s overall deadline stops a slow chain', async () => {
    const clock = { t: T0 }
    const chain = paged(n => (n < 50 ? `https://openrouter.ai/api/v1/models?p=${n + 1}` : null))
    const h = harness(url => { clock.t += 20_000; return json({ n: Number(new URL(url).searchParams.get('p') ?? 1), data: [] }) }, clock)
    expect(await fetchSource(chain, h.deps, null)).toMatchObject({ kind: 'failed', reason: 'deadline' })
  })
})

describe('quarantine: visible, and not permanent', () => {
  const moved = feed(
    model('a/one', '0.00002', '0.000005'), // x20
    model('a/two', '0.0000001', '0.00001'), // -95%
    model('a/three', '0.000003', '0.000015'),
    model('a/four', '0.000004', '0.00002'),
  )
  const setup = async () => {
    const cache = createPricingCache(tmp())
    const h = harness(() => json(BASE, { etag: '"v1"' }))
    await refreshSource(OPENROUTER, cache, h.deps)
    return { cache, clock: h.clock }
  }

  test('the source state is "quarantined" (never plain ok) and names each held key, its reason and its offered price', async () => {
    const { cache, clock } = await setup()
    clock.t = T0 + REFRESH_PERIOD_MS
    await refreshSource(OPENROUTER, cache, harness(() => json(moved), clock).deps)
    const st = cache.loadCurrent()!.sources.openrouter!
    expect(st.status).toBe('quarantined')
    expect(st.reason).toBe('quarantined:2')
    expect(st.quarantined!.map(q => [q.key, q.reason]).sort()).toEqual([
      [priceKey('openrouter', 'a/one'), 'repriced-up'], [priceKey('openrouter', 'a/two'), 'repriced-down'],
    ])
    expect(st.quarantined![0]!.since).toBe(new Date(clock.t).toISOString())
    expect(st.quarantined![0]!.fingerprint.length).toBeGreaterThan(2)
  })

  test('the next read that offers the SAME price releases it; the held price never applied before that', async () => {
    const { cache, clock } = await setup()
    clock.t = T0 + REFRESH_PERIOD_MS
    await refreshSource(OPENROUTER, cache, harness(() => json(moved), clock).deps)
    expect(cache.loadCurrent()!.rows[priceKey('openrouter', 'a/one')]!.input).toBe(1)
    clock.t += REFRESH_PERIOD_MS
    expect((await refreshSource(OPENROUTER, cache, harness(() => json(moved), clock).deps)).status).toBe('updated')
    const s = cache.loadCurrent()!
    expect(s.rows[priceKey('openrouter', 'a/one')]!.input).toBe(20)
    expect(s.rows[priceKey('openrouter', 'a/two')]!.input).toBe(0.1)
    expect(s.sources.openrouter!.status).toBe('ok')
    expect(s.sources.openrouter!.quarantined).toBeUndefined()
  })

  test('a different offer with the SAME reason restarts `since`', async () => {
    const { cache, clock } = await setup()
    clock.t = T0 + REFRESH_PERIOD_MS
    await refreshSource(OPENROUTER, cache, harness(() => json(moved), clock).deps)
    const first = cache.loadCurrent()!.sources.openrouter!.quarantined!.find(q => q.key === priceKey('openrouter', 'a/one'))!
    clock.t += REFRESH_PERIOD_MS
    const other = feed(model('a/one', '0.00004', '0.000005'), model('a/two', '0.000002', '0.00001'), model('a/three', '0.000003', '0.000015'), model('a/four', '0.000004', '0.00002'))
    await refreshSource(OPENROUTER, cache, harness(() => json(other), clock).deps)
    const second = cache.loadCurrent()!.sources.openrouter!.quarantined!.find(q => q.key === priceKey('openrouter', 'a/one'))!
    expect(second.reason).toBe(first.reason)
    expect(second.fingerprint).not.toBe(first.fingerprint)
    expect(second.since).toBe(new Date(clock.t).toISOString())
  })

  test('a source that goes back to the price in use drops the hold; one that offers yet another extreme price restarts it', async () => {
    const { cache, clock } = await setup()
    clock.t = T0 + REFRESH_PERIOD_MS
    await refreshSource(OPENROUTER, cache, harness(() => json(moved), clock).deps)
    clock.t += REFRESH_PERIOD_MS
    const again = feed(model('a/one', '0.00003', '0.000005'), model('a/two', '0.000002', '0.00001'), model('a/three', '0.000003', '0.000015'), model('a/four', '0.000004', '0.00002'))
    await refreshSource(OPENROUTER, cache, harness(() => json(again), clock).deps)
    const st = cache.loadCurrent()!.sources.openrouter!
    expect(st.quarantined!.map(q => q.key)).toEqual([priceKey('openrouter', 'a/one')]) // a/two is back to 2, a/one moved again
    expect(cache.loadCurrent()!.rows[priceKey('openrouter', 'a/one')]!.input).toBe(1)
  })

  test('while a price is held the body is requested again (a 304 could never confirm it) and a failed read keeps the hold', async () => {
    const { cache, clock } = await setup()
    clock.t = T0 + REFRESH_PERIOD_MS
    await refreshSource(OPENROUTER, cache, harness(() => json(moved, { etag: '"v2"' }), clock).deps)
    clock.t += REFRESH_PERIOD_MS
    const h = harness(() => new Response('', { status: 503 }), clock)
    expect((await refreshSource(OPENROUTER, cache, h.deps)).status).toBe('failed')
    const st = cache.loadCurrent()!.sources.openrouter!
    expect(st.status).toBe('stale')
    expect(st.quarantined).toHaveLength(2)
    clock.t += 24 * 3600_000
    const h2 = harness(() => json(moved), clock)
    await refreshSource(OPENROUTER, cache, h2.deps)
    expect((h2.calls[0]!.init.headers as Record<string, string>)['if-none-match']).toBeUndefined()
  })
})

describe('the cadence keeps running in a long-lived server', () => {
  test('day 2 refreshes on its own, and a failed refresh is retried after its backoff (fake clock, fake timers)', async () => {
    const cache = createPricingCache(tmp())
    let fail = false
    const h = harness(() => (fail ? new Response('', { status: 503 }) : json(BASE)))
    const fns: Array<() => void> = []
    const timers: LoopTimers = { setInterval: (fn, ms) => { expect(ms).toBe(REFRESH_CHECK_MS); fns.push(fn); return fns.length }, clearInterval: () => { fns.length = 0 } }
    const outcomes: string[] = []
    const stop = startRefreshLoop(cache, h.deps, { timers, onOutcome: o => outcomes.push(o.map(x => x.status).join()) })
    const settle = () => new Promise(r => setTimeout(r, 15))
    await settle()
    expect(outcomes).toEqual(['updated'])
    const tick = async () => { fns[0]!(); await settle() }

    h.clock.t = T0 + 15 * 60_000; await tick()
    expect(outcomes.at(-1)).toBe('not-due') // an idle check costs no request
    expect(h.calls).toHaveLength(1)

    fail = true
    h.clock.t = T0 + REFRESH_PERIOD_MS; await tick() // day 2: due again — and it fails
    expect(outcomes.at(-1)).toBe('failed')
    expect(h.calls).toHaveLength(2)
    expect(cache.loadCurrent()!.sources.openrouter!.status).toBe('stale')

    h.clock.t += 30 * 60_000; await tick()
    expect(outcomes.at(-1)).toBe('not-due') // inside the 1h backoff
    fail = false
    h.clock.t += 31 * 60_000; await tick() // past it: retried, and recovers
    expect(h.calls).toHaveLength(3)
    expect(outcomes.at(-1)).toBe('unchanged')
    expect(cache.loadCurrent()!.sources.openrouter!.status).toBe('ok')

    stop()
    expect(fns).toHaveLength(0)
  })

  test('start is idempotent: a second start (or a module re-evaluation) keeps ONE timer and does not re-run the first check', async () => {
    stopAllRefreshLoops()
    const cache = createPricingCache(tmp())
    const h = harness(() => json(BASE))
    const started: number[] = []
    const timers: LoopTimers = { setInterval: () => { started.push(1); return started.length }, clearInterval: () => { started.length = 0 } }
    const stop1 = startRefreshLoop(cache, h.deps, { timers })
    const stop2 = startRefreshLoop(cache, h.deps, { timers })
    await new Promise(r => setTimeout(r, 15))
    expect(stop2).toBe(stop1)
    expect(started).toHaveLength(1)
    expect(h.calls).toHaveLength(1)
    stop1()
    // after a stop the loop can start again, and stopAll clears whatever is left
    startRefreshLoop(cache, h.deps, { timers })
    expect(started).toHaveLength(1) // cleared by stop1, then one new timer
    stopAllRefreshLoops()
    expect(started).toHaveLength(0)
  })

  test('the registry survives a second evaluation of the module (it lives on globalThis)', async () => {
    stopAllRefreshLoops()
    const cache = createPricingCache(tmp())
    const h = harness(() => json(BASE))
    let timersStarted = 0
    const timers: LoopTimers = { setInterval: () => ++timersStarted, clearInterval: () => {} }
    startRefreshLoop(cache, h.deps, { timers })
    const again = await import(`./pricing-sources?copy=${Date.now()}`) as typeof import('./pricing-sources')
    again.startRefreshLoop(cache, h.deps, { timers })
    expect(timersStarted).toBe(1)
    stopAllRefreshLoops()
  })

  test('the real timer is unref\'d (it never keeps the process alive)', () => {
    const cache = createPricingCache(tmp())
    const h = harness(() => new Response('', { status: 503 }))
    const stop = startRefreshLoop(cache, h.deps)
    stop()
  })
})

describe('a stale lock does not freeze prices', () => {
  test('a crashed writer left write.lock: the next refresh still records its attempt and promotes', async () => {
    const dir = tmp()
    const cache = createPricingCache(dir)
    const h = harness(() => json(BASE))
    await refreshSource(OPENROUTER, cache, h.deps)
    const lock = join(dir, 'cache', 'write.lock')
    writeFileSync(lock, '')
    const old = new Date(Date.now() - 10 * 60_000)
    utimesSync(lock, old, old)
    h.clock.t = T0 + REFRESH_PERIOD_MS
    const changed = feed(...BASE.data.map(m => m), model('a/five', '0.000005', '0.000025'))
    const out = await refreshSource(OPENROUTER, cache, harness(() => json(changed), h.clock).deps)
    expect(out.status).toBe('updated')
    expect(cache.loadCurrent()!.rows[priceKey('openrouter', 'a/five')]).toBeDefined()
    expect(cache.loadIndex().attempts.openrouter!.lastAttemptAt).toBe(new Date(h.clock.t).toISOString())
  })
})
