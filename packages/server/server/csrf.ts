/**
 * csrf.ts — provenance verification for state-changing requests.
 *
 * Rule: an unsafe request that carries browser provenance headers (`Sec-Fetch-Site`, `Origin`)
 * must prove it comes from this server's own origin (exact scheme + host + port) or an exact
 * operator-configured origin (`AGENTISTICS_ALLOWED_ORIGINS`), whether or not it carries a cookie.
 * The rule is the same in dev and in a built binary.
 *
 * Non-browser clients (agentop CLI, member push, ci-push, MCP, the VS Code extension host) send
 * neither header. They pass the provenance check, and `bodyTypeVerdict` then holds every request
 * with a body to a JSON body (multipart only on the upload routes, and only from a proven origin).
 */
import { originAllowed } from './cors'

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])

export type CsrfVerdict = { ok: true } | { ok: false; reason: string }

/**
 * This server's own origins for one request: `<scheme>://<host>` as the request reached it, plus
 * `https://<host>` when the operator declared that TLS is terminated in front of it
 * (`AGENTISTICS_TLS=1`), plus the forwarded scheme when the operator declared the proxy trusted
 * (`AGENTISTICS_TRUST_PROXY=1`). Lowercased.
 */
export function ownOriginsOf(input: {
  protocol: string
  host: string
  tls: boolean
  trustProxy: boolean
  forwardedProto: string | null
}): string[] {
  const host = input.host.toLowerCase()
  if (!host) return []
  const schemes = new Set<string>([input.protocol.replace(/:$/, '').toLowerCase()])
  if (input.tls) schemes.add('https')
  if (input.trustProxy && input.forwardedProto) {
    const fp = input.forwardedProto.split(',')[0]!.trim().toLowerCase()
    if (fp === 'http' || fp === 'https') schemes.add(fp)
  }
  return [...schemes].filter(s => s === 'http' || s === 'https').map(s => `${s}://${host}`)
}

export function csrfVerdict(input: {
  method: string
  origin: string | null
  secFetchSite: string | null
  /** This server's own origins for the request (`ownOriginsOf`). */
  ownOrigins: string[]
  hasCookie: boolean
  allowlist: string[]
}): CsrfVerdict {
  if (SAFE.has(input.method.toUpperCase())) return { ok: true }

  const site = input.secFetchSite
  const origin = input.origin
  if (site === null && origin === null) {
    return input.hasCookie ? { ok: false, reason: 'missing_origin' } : { ok: true }
  }
  const trusted = (o: string | null) =>
    o !== null && (input.ownOrigins.includes(o.toLowerCase()) || originAllowed(o, input.allowlist, false))

  // The browser's own same-origin statement. The Origin a proxy forwards may legitimately name the
  // public address rather than the one this process sees, so it is not re-compared here.
  if (site === 'same-origin') return { ok: true }
  // A navigation the person started (address bar, bookmark): fine with no Origin, and never with
  // one that names another origin.
  if (site === 'none') return origin === null || trusted(origin) ? { ok: true } : { ok: false, reason: 'origin_mismatch' }
  if (site === 'same-site') return trusted(origin) ? { ok: true } : { ok: false, reason: 'same_site' }
  if (site === 'cross-site') {
    return originAllowed(origin, input.allowlist, false) ? { ok: true } : { ok: false, reason: 'cross_site' }
  }
  if (site !== null) return { ok: false, reason: 'bad_fetch_site' }

  if (origin === null) return { ok: false, reason: 'missing_origin' }
  return trusted(origin) ? { ok: true } : { ok: false, reason: 'origin_mismatch' }
}

/** The routes that take a multipart upload (a file picked in this server's own pages). */
export function isUploadRoute(method: string, pathname: string): boolean {
  if (method.toUpperCase() !== 'POST') return false
  return pathname === '/api/fleet/attach' || /^\/api\/tasks\/.+\/files$/.test(pathname)
}

/**
 * The body an unsafe request may carry. Every body must be declared JSON, with two exceptions:
 * the upload routes accept multipart from a request that proved its origin in `csrfVerdict`
 * (browser headers present), and a request with `Authorization` and no browser headers (member
 * push, ci-push) keeps its own format. A bodiless request is left to `csrfVerdict`.
 */
export function bodyTypeVerdict(input: {
  method: string
  pathname: string
  contentType: string | null
  hasBody: boolean
  hasBrowserHeaders: boolean
  hasAuthorization: boolean
}): CsrfVerdict {
  if (SAFE.has(input.method.toUpperCase())) return { ok: true }
  if (!input.hasBody) return { ok: true }
  if (input.hasAuthorization && !input.hasBrowserHeaders) return { ok: true }
  const type = (input.contentType ?? '').split(';')[0]!.trim().toLowerCase()
  if (type === 'application/json') return { ok: true }
  if (type === 'multipart/form-data' && input.hasBrowserHeaders && isUploadRoute(input.method, input.pathname)) {
    return { ok: true }
  }
  return { ok: false, reason: 'content_type' }
}

/** Whether a request carries a body: a positive Content-Length or a chunked transfer. */
export function requestHasBody(headers: Headers): boolean {
  if (headers.has('transfer-encoding')) return true
  const len = Number(headers.get('content-length') ?? '0')
  return !Number.isFinite(len) || len > 0
}
