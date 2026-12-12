import { beforeEach, describe, expect, it } from 'bun:test'
import { LOGO_MISS_MAX, LOGO_MISS_TTL_MS, __resetLogoCache, logoIsCached, logoMisses, logoMissTtlMs, rememberLogo, rememberLogoMiss } from './logo-cache'

beforeEach(() => __resetLogoCache())

describe('logo negative cache', () => {
  it('exempts live misses case-insensitively, but never unknown, expired or evicted ids', () => {
    expect(logoIsCached('unknown')).toBe(false)
    rememberLogoMiss('MiSsInG')
    expect(logoIsCached('MISSING')).toBe(true)
    rememberLogoMiss('expired', Date.now() - LOGO_MISS_TTL_MS)
    expect(logoIsCached('expired')).toBe(false)
    for (let i = 0; i < LOGO_MISS_MAX; i++) rememberLogoMiss(`other${i}`)
    expect(logoIsCached('missing')).toBe(false)
  })
  it('uses the remaining TTL without extending it on a hit (including timestamp zero)', () => {
    rememberLogoMiss('missing', 0)
    expect(logoMissTtlMs('MISSING', 1000)).toBe(LOGO_MISS_TTL_MS - 1000)
    expect(logoMissTtlMs('missing', LOGO_MISS_TTL_MS)).toBe(0)
  })
  it('is bounded: unique miss ids evict the oldest', () => {
    for (let i = 0; i < LOGO_MISS_MAX + 50; i++) rememberLogoMiss(`id${i}`)
    expect(logoMisses.size).toBe(LOGO_MISS_MAX)
    expect(logoMisses.has('id0')).toBe(false)
    expect(logoMisses.has(`id${LOGO_MISS_MAX + 49}`)).toBe(true)
  })
  it('logoIsCached is case-insensitive on hits only', () => {
    rememberLogo('anthropic', new Uint8Array(4))
    expect(logoIsCached('Anthropic')).toBe(true)
    expect(logoIsCached('other')).toBe(false)
  })
})
