import { afterEach, describe, expect, test } from 'bun:test'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { priceKey, snapshotIdOf, type PriceRow, type PricingSnapshot } from '@agentistics/core'
import { RevisionConflict, createPricingCache, nodeCacheIO, validSnapshot, type CacheIO } from './pricing-cache'

const dirs: string[] = []
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'pricing-cache-')); dirs.push(d); return d }
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }) })

const row = (input: number): PriceRow => ({
  input, output: input * 5, cacheRead: null, cacheWrite: null, cacheWrite1h: null,
  sourceKind: 'official-api', fetchedAt: '2026-12-23T00:00:00.000Z',
})
const snap = (input: number, revision = 1): PricingSnapshot => {
  const rows = { [priceKey('openrouter', 'a/b')]: row(input) }
  return { schemaVersion: 1, snapshotId: snapshotIdOf(rows), revision, rows, sources: { openrouter: { status: 'ok', fetchedAt: '2026-12-23T00:00:00.000Z' } } }
}

describe('pricing cache', () => {
  test('nothing cached -> null (the caller falls back to bundled)', () => {
    expect(createPricingCache(tmp()).loadCurrent()).toBeNull()
  })

  test('promote -> a NEW instance (a restart) reads the same snapshot back', () => {
    const dir = tmp()
    const a = createPricingCache(dir)
    const s = snap(1)
    a.promote(s, 0)
    expect(createPricingCache(dir).loadCurrent()).toEqual(s)
    expect(createPricingCache(dir).loadIndex().revision).toBe(1)
  })

  test('offline restore: a copied directory quotes without any network', () => {
    const a = tmp(), b = tmp()
    createPricingCache(a).promote(snap(2), 0)
    cpSync(a, b, { recursive: true })
    expect(createPricingCache(b).loadCurrent()?.rows[priceKey('openrouter', 'a/b')]?.input).toBe(2)
  })

  test('a stale base revision is a conflict and changes nothing', () => {
    const c = createPricingCache(tmp())
    c.promote(snap(1), 0)
    expect(() => c.promote(snap(2), 0)).toThrow(RevisionConflict)
    expect(c.loadCurrent()?.rows[priceKey('openrouter', 'a/b')]?.input).toBe(1)
  })

  test('two writers: a held lock refuses the second instead of losing an update', () => {
    const dir = tmp()
    const c = createPricingCache(dir)
    c.promote(snap(1), 0)
    writeFileSync(join(dir, 'cache', 'write.lock'), '')
    expect(() => c.promote(snap(2), 1)).toThrow(RevisionConflict)
    rmSync(join(dir, 'cache', 'write.lock'))
    expect(() => c.promote(snap(2), 1)).not.toThrow()
  })

  test('a STALE lock (a crashed writer) is recovered: the next write goes through and leaves no lock behind', () => {
    const dir = tmp()
    const c = createPricingCache(dir)
    c.promote(snap(1), 0)
    const lock = join(dir, 'cache', 'write.lock')
    writeFileSync(lock, '')
    const old = new Date(Date.now() - 5 * 60_000)
    utimesSync(lock, old, old)
    expect(() => c.promote(snap(2), 1)).not.toThrow()
    expect(c.loadCurrent()?.rows[priceKey('openrouter', 'a/b')]?.input).toBe(2)
    expect(existsSync(lock)).toBe(false)
    // …and the other writers recover the same way (attempt bookkeeping, source state).
    writeFileSync(lock, '')
    utimesSync(lock, old, old)
    expect(() => c.recordAttempt('openrouter', { failures: 0 })).not.toThrow()
    expect(existsSync(lock)).toBe(false)
  })

  test('a FRESH lock is not stolen (only an old one is recovered)', () => {
    const dir = tmp()
    const c = createPricingCache(dir)
    c.promote(snap(1), 0)
    const lock = join(dir, 'cache', 'write.lock')
    writeFileSync(lock, '')
    expect(() => c.recordAttempt('openrouter', { failures: 0 })).toThrow(RevisionConflict)
    expect(existsSync(lock)).toBe(true)
  })

  test('a torn / edited / foreign snapshot reads as no cache, never as a price', () => {
    const dir = tmp()
    const c = createPricingCache(dir)
    const s = snap(1)
    c.promote(s, 0)
    const file = join(dir, 'cache', 'snapshots', `${s.snapshotId}.json`)
    writeFileSync(file, readFileSync(file, 'utf8').slice(0, 40)) // torn
    expect(c.loadCurrent()).toBeNull()
    const edited = { ...s, rows: { [priceKey('openrouter', 'a/b')]: row(999) } } // id no longer re-derives
    writeFileSync(file, JSON.stringify(edited))
    expect(c.loadCurrent()).toBeNull()
    writeFileSync(join(dir, 'cache', 'index.v1.json'), '{not json')
    expect(c.loadCurrent()).toBeNull()
    expect(c.loadIndex().revision).toBe(0)
  })

  test('only an accepted origin can be the cached last-good (bundled/user rows are refused)', () => {
    const rows = { [priceKey('openrouter', 'a/b')]: { ...row(1), sourceKind: 'bundled-manual' as const } }
    const s: PricingSnapshot = { schemaVersion: 1, snapshotId: snapshotIdOf(rows), revision: 1, rows, sources: {} }
    expect(validSnapshot(s)).toBe(false)
    expect(() => createPricingCache(tmp()).promote(s, 0)).toThrow()
  })

  describe('atomicity', () => {
    const failing = (failOn: (path: string) => boolean): CacheIO => ({
      ...nodeCacheIO,
      write: (p, d) => { if (failOn(p)) throw new Error('ENOSPC'); nodeCacheIO.write(p, d) },
    })

    test('disk full while writing the snapshot leaves the previous one current', () => {
      const dir = tmp()
      createPricingCache(dir).promote(snap(1), 0)
      const bad = createPricingCache(dir, failing(p => p.includes('snapshots')))
      expect(() => bad.promote(snap(2), 1)).toThrow('ENOSPC')
      const after = createPricingCache(dir)
      expect(after.loadCurrent()?.rows[priceKey('openrouter', 'a/b')]?.input).toBe(1)
      expect(after.loadIndex().revision).toBe(1)
    })

    test('disk full while writing the INDEX leaves the previous index; no temp file survives', () => {
      const dir = tmp()
      createPricingCache(dir).promote(snap(1), 0)
      const bad = createPricingCache(dir, failing(p => p.includes('index.v1.json')))
      expect(() => bad.promote(snap(2), 1)).toThrow('ENOSPC')
      expect(createPricingCache(dir).loadCurrent()?.rows[priceKey('openrouter', 'a/b')]?.input).toBe(1)
      expect(readdirSync(join(dir, 'cache')).filter(f => f.includes('.tmp-'))).toEqual([])
      // The failed attempt left no lock behind either.
      expect(existsSync(join(dir, 'cache', 'write.lock'))).toBe(false)
    })
  })

  describe('pins and GC', () => {
    test('a pin survives GC and restore; the cache keeps only the newest few', () => {
      const dir = tmp()
      const c = createPricingCache(dir)
      const first = snap(1)
      c.promote(first, 0)
      const pinned = c.pin(first.snapshotId)
      expect(pinned).toBe(join(dir, 'pinned', `${first.snapshotId}.json`))
      for (let i = 2; i <= 9; i++) c.promote(snap(i), i - 1)
      expect(readdirSync(join(dir, 'cache', 'snapshots')).length).toBeLessThanOrEqual(5)
      expect(existsSync(join(dir, 'cache', 'snapshots', `${first.snapshotId}.json`))).toBe(false)
      // …but the report that referenced it still reproduces.
      expect(c.readPinned(first.snapshotId)).toEqual(first)
      expect(c.listPinned()).toEqual([first.snapshotId])
      const restored = tmp()
      cpSync(join(dir, 'pinned'), join(restored, 'pinned'), { recursive: true })
      expect(createPricingCache(restored).readPinned(first.snapshotId)).toEqual(first)
      expect(c.gc()).toEqual([]) // gc never touches pinned/
      expect(existsSync(pinned)).toBe(true)
    })

    test('the current snapshot is never collected, even when it is the oldest on disk', () => {
      const dir = tmp()
      const c = createPricingCache(dir)
      const s = snap(1)
      c.promote(s, 0)
      expect(c.gc()).toEqual([])
      expect(c.loadCurrent()).toEqual(s)
    })

    test('pinning an unknown or malformed id fails loudly', () => {
      const c = createPricingCache(tmp())
      expect(() => c.pin('../../etc/passwd')).toThrow()
      expect(() => c.pin('px-0000000000000000')).toThrow()
    })
  })
})
