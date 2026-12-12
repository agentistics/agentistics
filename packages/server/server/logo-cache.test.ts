import { beforeEach, describe, expect, it } from 'bun:test'
import { LOGO_MISS_MAX, __resetLogoCache, logoIsCached, logoMisses, rememberLogo, rememberLogoMiss } from './logo-cache'

beforeEach(() => __resetLogoCache())

describe('logo negative cache', () => {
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
