/**
 * static-cache.ts — PURE. How long a browser may keep each file the server embeds.
 *
 * Three kinds of file, and the difference is whether the URL changes when the content does:
 *
 * - THE SHELL (`index.html`, the service worker, the manifest): the URL never changes and the
 *   content does, so it must never be cached — it carries the hashed asset URLs.
 * - CONTENT-ADDRESSED files (`/assets/*`, whose file names carry a hash of their content, and the
 *   `/fonts/*` files, which are versioned by name): safe to keep for a year, because a different
 *   content is a different URL.
 * - EVERYTHING ELSE (icons, favicons, logos, marks): the URL is the same whatever the artwork, so a
 *   year-long lifetime pins the browser to whichever version it saw first. That is exactly how a
 *   rebranded logo went on showing the old one, and how an installed PWA kept an icon that had
 *   already been corrected. These are revalidated on every use (`no-cache` + an ETag makes that a
 *   304, not a download).
 */

const SHELL = new Set(['/sw.js', '/manifest.webmanifest', '/registerSW.js', '/index.html'])

export type CacheKind = 'shell' | 'immutable' | 'revalidate'

export function cacheKind(pathname: string): CacheKind {
  if (SHELL.has(pathname)) return 'shell'
  if (pathname.startsWith('/assets/') || pathname.startsWith('/fonts/')) return 'immutable'
  return 'revalidate'
}

export function staticCacheControl(pathname: string): string {
  switch (cacheKind(pathname)) {
    case 'shell': return 'no-cache, no-store, must-revalidate'
    case 'immutable': return 'public, max-age=31536000, immutable'
    case 'revalidate': return 'no-cache'
  }
}

/** A strong ETag for a body. Cheap (a non-cryptographic hash): its only job is "did this change". */
export function etagOf(body: string | Uint8Array): string {
  return `"${Bun.hash(body).toString(36)}"`
}

/**
 * A single `Range: bytes=…` header against a file of `size` bytes. Safari (iOS above all) will not play a
 * `<video>` from a server that ignores ranges. `null` = serve the whole file (absent, malformed, or several
 * ranges, which a server may ignore).
 */
export function byteRange(header: string | null | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '')
  if (!m || (!m[1] && !m[2])) return null
  if (!m[1]) {
    const n = Math.min(Number(m[2]), size)
    return n > 0 ? { start: size - n, end: size - 1 } : 'unsatisfiable'
  }
  const start = Number(m[1])
  const end = m[2] ? Number(m[2]) : size - 1
  if (end < start && m[2]) return null
  return start < size ? { start, end: Math.min(end, size - 1) } : 'unsatisfiable'
}

/** Does an `If-None-Match` header name this ETag? (`*` and a comma-separated list both count.) */
export function etagMatches(ifNoneMatch: string | null | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false
  return ifNoneMatch.split(',').some(t => {
    const v = t.trim().replace(/^W\//, '')
    return v === '*' || v === etag
  })
}

/** The response for one embedded file: cache headers, 304 revalidation and, for video, byte ranges. */
export function staticResponse(
  pathname: string,
  asset: { content: string; contentType: string; encoding: string },
  ifNoneMatch?: string | null,
  range?: string | null,
): Response {
  const body = asset.encoding === 'base64' ? Buffer.from(asset.content, 'base64') : asset.content
  // The shell is never kept, hashed assets and fonts are kept for a year, and everything whose URL stays
  // put while its artwork changes (icons, favicons, logos) is revalidated — a year-long lifetime there
  // pinned a rebranded logo, and an installed PWA's icon, to whichever version the browser saw first.
  const headers: Record<string, string> = {
    'Content-Type': asset.contentType,
    'Cache-Control': staticCacheControl(pathname),
    ...(pathname === '/sw.js' ? { 'Service-Worker-Allowed': '/' } : {}),
  }
  if (cacheKind(pathname) === 'revalidate') {
    const etag = etagOf(body)
    headers['ETag'] = etag
    if (etagMatches(ifNoneMatch, etag)) return new Response(null, { status: 304, headers })
  }
  // Only video asks for ranges here (`byteRange`).
  if (asset.contentType.startsWith('video/') && typeof body !== 'string') {
    headers['Accept-Ranges'] = 'bytes'
    const part = byteRange(range, body.byteLength)
    if (part === 'unsatisfiable') {
      return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${body.byteLength}` } })
    }
    if (part) {
      headers['Content-Range'] = `bytes ${part.start}-${part.end}/${body.byteLength}`
      return new Response(body.subarray(part.start, part.end + 1), { status: 206, headers })
    }
  }
  return new Response(body, { status: 200, headers })
}
