/**
 * cloud/proxy.ts — PURE: the rules of `/api/cloud/proxy/v1/*` (cloud-routes.ts walks them, proxy-forward.ts
 * sends). Which calls may be repeated at all is the ENGINE's list (`cloudProxyAllows`); these are the limits
 * around it. Nothing here knows a Cloud route.
 */

export const PROXY_PREFIX = '/api/cloud/proxy'
export const PROXY_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
export type ProxyMethod = (typeof PROXY_METHODS)[number]

export const MAX_PROXY_QUERY = 2048
export const MAX_REQUEST_BYTES = 64 * 1024
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
/** For the calls the engine marks as a download. */
export const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024
export const PROXY_TIMEOUT_MS = 20_000
export const PROXY_RATE = { perSecond: 30, burst: 60 } as const

const SEGMENTS = /^\/v1\/[A-Za-z0-9._~:@/-]{1,200}$/

/** `/v1/…` as it may be forwarded, or null: no escape, no `\`, no empty or dot segment. */
export function validProxyPath(path: string): boolean {
  if (!SEGMENTS.test(path) || path.includes('//')) return false
  return path.slice(1).split('/').every((s) => s !== '.' && s !== '..')
}

/** The Cloud path a local `/api/cloud/proxy/…` pathname asks for, or null. */
export function proxyPath(pathname: string): string | null {
  if (!pathname.startsWith(`${PROXY_PREFIX}/`)) return null
  const rest = pathname.slice(PROXY_PREFIX.length)
  return validProxyPath(rest) ? rest : null
}

export const isProxyMethod = (m: string): m is ProxyMethod => (PROXY_METHODS as readonly string[]).includes(m)

/** A token bucket for one process. */
export function createRateLimit(o: { perSecond: number; burst: number; now?: () => number }): () => { ok: true } | { ok: false; retryAfter: number } {
  const now = o.now ?? Date.now
  let tokens = o.burst
  let at = now()
  return () => {
    const t = now()
    tokens = Math.min(o.burst, tokens + (Math.max(0, t - at) / 1000) * o.perSecond)
    at = t
    if (tokens < 1) return { ok: false, retryAfter: Math.max(1, Math.ceil((1 - tokens) / o.perSecond)) }
    tokens -= 1
    return { ok: true }
  }
}

export interface ProxyRequest {
  method: ProxyMethod
  /** `/v1/…` */
  path: string
  /** '' or `?…`, repeated as it came. */
  search: string
  accept?: string
  acceptLanguage?: string
  ifNoneMatch?: string
  /** JSON bytes of a write. */
  body?: Uint8Array
  download: boolean
}

/** The only response headers that cross back. */
export interface ProxyHeaders {
  contentType?: string
  etag?: string
  retryAfter?: string
  contentDisposition?: string
}

export type ProxyFailureCode = 'not_proxied' | 'not_connected' | 'pair_again' | 'not_ready' | 'rate_limited' | 'too_large' | 'cloud_unreachable' | 'cloud_error' | 'vault_locked' | 'service-down'

export type ProxyResult =
  | { ok: true; status: number; headers: ProxyHeaders; body: Uint8Array }
  | { ok: false; code: ProxyFailureCode; status: number; retryAfter?: number }

/** Types a Cloud answer may keep: nothing a browser would run as a page of this origin. */
const KEPT_TYPES = new Set(['application/json', 'application/problem+json', 'application/x-ndjson', 'text/csv', 'text/plain'])

export function safeContentType(raw: string | undefined): string {
  const type = (raw ?? '').split(';')[0]!.trim().toLowerCase()
  return KEPT_TYPES.has(type) ? raw! : 'application/octet-stream'
}

/** The headers a proxied answer is sent with. */
export function proxyResponseHeaders(h: ProxyHeaders, download: boolean): Record<string, string> {
  return {
    'Content-Type': safeContentType(h.contentType),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(h.etag ? { ETag: h.etag } : {}),
    ...(h.retryAfter ? { 'Retry-After': h.retryAfter } : {}),
    ...(download ? { 'Content-Disposition': h.contentDisposition && /^attachment\b/i.test(h.contentDisposition) ? h.contentDisposition : 'attachment' } : {}),
  }
}
