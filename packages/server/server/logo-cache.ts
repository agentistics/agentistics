/**
 * logo-cache.ts — the bounded in-memory provider-logo cache and its bounded negative cache. Its own tiny module so
 * `index.ts` can ask "is this logo cached?" (the rate-limit exemption) without loading the whole provider route.
 */

/** In-memory logo cache bound: at most this many logos and this many bytes in total (oldest dropped first). */
export const LOGO_CACHE_MAX = 300
export const LOGO_CACHE_MAX_BYTES = 8 * 1024 * 1024
/** Negative cache bound: a unique id per request must not grow memory without limit (oldest dropped first). */
export const LOGO_MISS_MAX = 500

export const logoMisses = new Map<string, number>()
const logoCache = new Map<string, Uint8Array>()
let logoCacheBytes = 0

/** Bounded in-memory logo cache (insertion order = age). */
export function rememberLogo(id: string, buf: Uint8Array): void {
  const prev = logoCache.get(id)
  if (prev) { logoCacheBytes -= prev.byteLength; logoCache.delete(id) }
  logoCache.set(id, buf)
  logoCacheBytes += buf.byteLength
  for (const [k, v] of logoCache) {
    if (logoCache.size <= LOGO_CACHE_MAX && logoCacheBytes <= LOGO_CACHE_MAX_BYTES) break
    logoCache.delete(k); logoCacheBytes -= v.byteLength
  }
}
export const cachedLogo = (id: string): Uint8Array | undefined => logoCache.get(id)
/** Cache keys are lower-cased ids; this is the question the rate-limit exemption asks. */
export const logoIsCached = (rawId: string): boolean => logoCache.has(rawId.toLowerCase())

/** Remember a miss, evicting the oldest entries past `LOGO_MISS_MAX`. */
export function rememberLogoMiss(id: string, at: number = Date.now()): void {
  logoMisses.delete(id)
  logoMisses.set(id, at)
  while (logoMisses.size > LOGO_MISS_MAX) {
    const oldest = logoMisses.keys().next().value
    if (oldest === undefined) break
    logoMisses.delete(oldest)
  }
}
export function __resetLogoCache(): void { logoCache.clear(); logoMisses.clear(); logoCacheBytes = 0 }
