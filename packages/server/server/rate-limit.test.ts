/**
 * rate-limit.test.ts — the window/lockout math, driven by an explicit clock so nothing
 * depends on wall time.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test'

// Real board stores, file locks and fsync: each test is tens-to-hundreds of ms alone and several times that on a loaded machine. A bound well above the quiet cost keeps the 5 s default from judging the machine instead of the code; a real hang still fails.
setDefaultTimeout(30_000)
import { __resetLogoCache, logoIsCached, rememberLogoMiss } from './logo-cache'
import {
  evaluate,
  registerFailure,
  MemoryLimiter,
  RULES,
  rateExempt,
  gateRate,
  rateRuleFor,
  tooManyRequests,
  type Bucket,
  type RateRule,
} from './rate-limit'

const rule: RateRule = { limit: 3, windowMs: 60_000, blockMs: 300_000, backoff: true }
const t0 = 1_000_000

describe('evaluate', () => {
  it('allows the first request and starts a window', () => {
    const r = evaluate(undefined, rule, t0)
    expect(r.allowed).toBe(true)
    expect(r.next.count).toBe(1)
    expect(r.next.windowStart).toBe(t0)
  })

  it('allows up to the limit inside one window', () => {
    let b: Bucket | undefined
    for (let i = 0; i < rule.limit; i++) {
      const r = evaluate(b, rule, t0)
      expect(r.allowed).toBe(true)
      b = r.next
    }
    expect(b!.count).toBe(3)
  })

  it('blocks the request past the limit and reports Retry-After', () => {
    let b: Bucket | undefined
    for (let i = 0; i < rule.limit; i++) b = evaluate(b, rule, t0).next
    const r = evaluate(b, rule, t0)
    expect(r.allowed).toBe(false)
    expect(r.retryAfterSec).toBeGreaterThan(0)
  })

  it('starts a fresh window once the old one elapsed', () => {
    let b: Bucket | undefined
    for (let i = 0; i < rule.limit; i++) b = evaluate(b, rule, t0).next
    const r = evaluate(b, rule, t0 + rule.windowMs + 1)
    expect(r.allowed).toBe(true)
    expect(r.next.count).toBe(1)
  })

  it('keeps blocking while blockedUntil is in the future', () => {
    const blocked: Bucket = { count: 0, windowStart: t0, strikes: 1, blockedUntil: t0 + 10_000 }
    const r = evaluate(blocked, rule, t0 + 5_000)
    expect(r.allowed).toBe(false)
    expect(r.retryAfterSec).toBe(5)
  })

  it('releases the block once it expires', () => {
    const blocked: Bucket = { count: 99, windowStart: t0, strikes: 1, blockedUntil: t0 + 10_000 }
    const r = evaluate(blocked, rule, t0 + 10_001)
    expect(r.allowed).toBe(true)
  })

  it('never mutates the bucket it was given', () => {
    const b: Bucket = { count: 1, windowStart: t0, strikes: 0, blockedUntil: 0 }
    evaluate(b, rule, t0)
    expect(b.count).toBe(1)
  })
})

describe('registerFailure', () => {
  const fresh = (): Bucket => ({ count: 0, windowStart: t0, strikes: 0, blockedUntil: 0, fails: 0, failWindowStart: t0 })

  it('does NOT block before the allowance is spent — a typo is not an attack', () => {
    // The whole point: rule.limit failures are free. This used to block on the first one, so an
    // owner who mistyped their password twice was locked out for half an hour.
    let b = fresh()
    for (let i = 1; i < rule.limit; i++) {
      b = registerFailure(b, rule, t0 + i * 1000)
      expect(b.blockedUntil).toBe(0)
      expect(evaluate(b, rule, t0 + i * 1000 + 1).allowed).toBe(true)
    }
  })

  it('blocks once the allowance IS spent', () => {
    let b = fresh()
    for (let i = 0; i < rule.limit; i++) b = registerFailure(b, rule, t0 + i * 1000)
    expect(b.blockedUntil).toBeGreaterThan(t0)
    expect(evaluate(b, rule, t0 + rule.limit * 1000).allowed).toBe(false)
  })

  it('doubles the block on each further round of failures when backoff is on', () => {
    const spend = (b: Bucket, at: number): Bucket => {
      for (let i = 0; i < rule.limit; i++) b = registerFailure(b, rule, at)
      return b
    }
    let b = spend(fresh(), t0)
    const first = b.blockedUntil - t0
    b = spend(b, t0)
    expect(b.blockedUntil - t0).toBe(first * 2)
  })

  it('keeps a flat block when backoff is off', () => {
    const flat: RateRule = { ...rule, backoff: false }
    const spend = (b: Bucket, at: number): Bucket => {
      for (let i = 0; i < flat.limit; i++) b = registerFailure(b, flat, at)
      return b
    }
    let b = spend(fresh(), t0)
    const first = b.blockedUntil - t0
    b = spend(b, t0)
    expect(b.blockedUntil - t0).toBe(first)
  })

  it('caps the block at 24h', () => {
    let b = fresh()
    for (let i = 0; i < 40 * rule.limit; i++) b = registerFailure(b, rule, t0)
    expect(b.blockedUntil - t0).toBeLessThanOrEqual(24 * 60 * 60 * 1000)
  })

  it('forgets the failures once the window passes, so mistakes do not accumulate for ever', () => {
    let b = fresh()
    for (let i = 0; i < rule.limit - 1; i++) b = registerFailure(b, rule, t0)
    // One more, a full window later: it opens a fresh tally instead of tipping the old one over.
    b = registerFailure(b, rule, t0 + rule.windowMs + 1)
    expect(b.blockedUntil).toBe(0)
  })

  it('decays the strike history after a quiet day, so backoff punishes a burst and not a memory', () => {
    const spend = (b: Bucket, at: number): Bucket => {
      for (let i = 0; i < rule.limit; i++) b = registerFailure(b, rule, at)
      return b
    }
    let b = spend(fresh(), t0)
    const first = b.blockedUntil - t0
    const muchLater = t0 + 25 * 60 * 60 * 1000
    b = spend(b, muchLater)
    expect(b.blockedUntil - muchLater).toBe(first) // back to the base block, not double
  })

  it('clears the failure tally when a served block expires', () => {
    let b = fresh()
    for (let i = 0; i < rule.limit; i++) b = registerFailure(b, rule, t0)
    const after = evaluate(b, rule, b.blockedUntil + 1)
    expect(after.allowed).toBe(true)
    expect(after.next.fails).toBe(0)
  })
})

describe('MemoryLimiter.blocked — the per-account read that spends nothing', () => {
  it('answers "not blocked" without consuming the attempt budget', () => {
    const lim = new MemoryLimiter()
    // The whole allowance, read a hundred times: reading is not attempting.
    for (let i = 0; i < 100; i++) expect(lim.blocked('acct:a', t0).allowed).toBe(true)
    for (let i = 0; i < rule.limit; i++) lim.fail('acct:a', rule, t0)
    expect(lim.blocked('acct:a', t0).allowed).toBe(false)
  })

  it('lets exactly `limit` failures through before blocking', () => {
    const lim = new MemoryLimiter()
    for (let i = 1; i < rule.limit; i++) {
      lim.fail('acct:b', rule, t0)
      expect(lim.blocked('acct:b', t0).allowed).toBe(true)
    }
    lim.fail('acct:b', rule, t0)
    expect(lim.blocked('acct:b', t0).allowed).toBe(false)
  })

  it('opens again when the block expires', () => {
    const lim = new MemoryLimiter()
    for (let i = 0; i < rule.limit; i++) lim.fail('acct:c', rule, t0)
    const wait = lim.blocked('acct:c', t0).retryAfterSec
    expect(lim.blocked('acct:c', t0 + wait * 1000 + 1).allowed).toBe(true)
  })
})

describe('MemoryLimiter', () => {
  it('isolates keys from each other', () => {
    const l = new MemoryLimiter()
    for (let i = 0; i < rule.limit; i++) l.check('a', rule, t0)
    expect(l.check('a', rule, t0).allowed).toBe(false)
    expect(l.check('b', rule, t0).allowed).toBe(true)
  })

  it('clears a key on reset (successful login)', () => {
    const l = new MemoryLimiter()
    l.fail('a', rule, t0)
    l.reset('a')
    expect(l.check('a', rule, t0).allowed).toBe(true)
  })

  it('sweeps expired buckets so memory cannot grow without bound', () => {
    const l = new MemoryLimiter()
    l.check('a', rule, t0)
    expect(l.size()).toBe(1)
    l.sweep(t0 + 25 * 60 * 60 * 1000)
    expect(l.size()).toBe(0)
  })

  it('never sweeps a bucket that is still blocked', () => {
    const l = new MemoryLimiter()
    l.fail('a', rule, t0 + 25 * 60 * 60 * 1000)
    l.sweep(t0 + 25 * 60 * 60 * 1000)
    expect(l.size()).toBe(1)
  })
})

describe('RULES', () => {
  it('the generic API ceiling is generous — it only blunts scraping', () => {
    expect(RULES.api.limit).toBeGreaterThanOrEqual(300)
  })
})

describe('rateRuleFor', () => {
  it('every path is governed by the generic API ceiling', () => {
    expect(rateRuleFor('/api/data')).toBe(RULES.api)
    expect(rateRuleFor('/api/tags/abc')).toBe(RULES.api)
  })
})

describe('rateExempt', () => {
  const cached = (id: string) => id === 'anthropic'
  it('exempts only GETs of CACHED provider logos', () => {
    expect(rateExempt('GET', '/api/harness-providers/logo/anthropic', cached)).toBe(true)
    expect(rateExempt('GET', '/api/harness-providers/logo/unknown-id', cached)).toBe(false)
    expect(rateExempt('GET', '/api/harness-providers/logo/anthropic')).toBe(false)
    expect(rateExempt('POST', '/api/harness-providers/logo/anthropic', cached)).toBe(false)
    expect(rateExempt('GET', '/api/harness-providers/connect', () => true)).toBe(false)
    expect(rateExempt('GET', '/api/data', () => true)).toBe(false)
    expect(rateExempt('GET', '/api/harness-providers/logo/a%2Fb', () => true)).toBe(false)
  })
})

describe('gateRate (the gate index.ts calls, through the real limiter)', () => {
  it('12 openings of 45 missing logos leave budget for the catalog, vault, health and preferences', () => {
    __resetLogoCache()
    const lim = new MemoryLimiter()
    let blocked = 0
    for (let opening = 0; opening < 12; opening++) {
      for (let i = 0; i < 45; i++) {
        const id = `missing${i}`
        const verdict = gateRate(lim, 'GET', `/api/harness-providers/logo/${id}`, 'modal', logoIsCached)
        if (opening === 0) expect(verdict?.allowed).toBe(true)
        else expect(verdict).toBeNull()
        if (verdict?.allowed === false) blocked++
        rememberLogoMiss(id)
      }
      for (const path of ['catalog', '/api/vault', '/api/health', '/api/preferences']) {
        if (gateRate(lim, 'GET', path, 'modal', logoIsCached)?.allowed === false) blocked++
      }
    }
    expect(blocked).toBe(0)
    // Only the 45 cold misses and 48 other API calls spent budget.
    for (let i = 0; i < RULES.api.limit - 93; i++) expect(lim.check('ip:modal:api', RULES.api).allowed).toBe(true)
    expect(lim.check('ip:modal:api', RULES.api).allowed).toBe(false)
    __resetLogoCache()
  })
  it('700 unique misses through the real bounded cache still receive 100 rate limits', () => {
    __resetLogoCache()
    const lim = new MemoryLimiter()
    let blocked = 0
    for (let i = 0; i < 700; i++) {
      const id = `unique${i}`
      const verdict = gateRate(lim, 'GET', `/api/harness-providers/logo/${id}`, 'flood', logoIsCached)
      if (verdict?.allowed === false) blocked++
      else rememberLogoMiss(id)
    }
    expect(blocked).toBe(100)
    __resetLogoCache()
  })
  it('cached logo GETs never spend the budget, so connect is not starved', () => {
    const lim = new MemoryLimiter()
    for (let i = 0; i < 700; i++) expect(gateRate(lim, 'GET', '/api/harness-providers/logo/anthropic', '1.1.1.1', () => true)).toBeNull()
    expect(gateRate(lim, 'POST', '/api/harness-providers/connect', '1.1.1.1', () => true)?.allowed).toBe(true)
  })
  it('logo MISSES stay under the limiter: unique ids cannot be an unbounded path', () => {
    const lim = new MemoryLimiter()
    let blocked = 0
    for (let i = 0; i < 700; i++) if (gateRate(lim, 'GET', `/api/harness-providers/logo/id${i}`, '2.2.2.2', () => false)?.allowed === false) blocked++
    expect(blocked).toBe(100)
  })
  it('index.ts goes through gateRate (the wiring)', async () => {
    const src = await Bun.file(new URL('./index.ts', import.meta.url)).text()
    expect(src).toContain('gateRate(limiter, req.method, url.pathname, clientIp, logoIsCached)')
    expect(src).toContain('applyBaselineHeaders(res, { tls: TLS, dev: !SERVE_STATIC, isApi, embed, pathname, method: req.method })')
  })
})

describe('tooManyRequests', () => {
  it('is a 429 carrying Retry-After and a stable code', async () => {
    const res = tooManyRequests(42)
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('42')
    expect(await res.json()).toEqual({ error: 'rate_limited', retryAfterSec: 42 })
  })
})
