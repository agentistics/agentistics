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
 * with a body to a JSON body; a multipart upload or a bodiless write must prove itself first-party
 * (same-origin, its own Origin, or `X-Agentistics-Request: 1`), else 415.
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

/**
 * The header a non-browser client of this API (agentop CLI, the MCP bridge, the VS Code extension
 * host, the web's own uploads) sends on a state-changing call. It is not a secret: its whole value
 * is that a browser cannot attach a non-safelisted header to a cross-origin request without a CORS
 * preflight, which this server grants only to the explicit allowlist. So a request carrying it was
 * not a "simple" request forged by a page.
 */
export const AGENTISTICS_REQUEST_HEADER = 'x-agentistics-request'

/** The routes that take a multipart upload (a file picked in this server's own pages). */
export function isUploadRoute(method: string, pathname: string): boolean {
  if (method.toUpperCase() !== 'POST') return false
  return pathname === '/api/fleet/attach' || /^\/api\/tasks\/.+\/files$/.test(pathname)
}

/**
 * Whether an unsafe request PROVED it is first-party: `Sec-Fetch-Site: same-origin`, an `Origin`
 * equal to this server's own (or an exact operator-allowlisted one, which may also send the custom
 * header after its preflight, so accepting it here grants nothing new), or
 * `X-Agentistics-Request: 1`. A request that proves none of these could have been a CORS "simple"
 * request a page sent with `mode: 'no-cors'`.
 */
export function provenFirstParty(input: {
  origin: string | null
  secFetchSite: string | null
  ownOrigins: string[]
  allowlist: string[]
  customHeader: string | null
}): boolean {
  if (input.customHeader !== null && input.customHeader.trim() === '1') return true
  if (input.secFetchSite === 'same-origin') return true
  const o = input.origin
  return o !== null && (input.ownOrigins.includes(o.toLowerCase()) || originAllowed(o, input.allowlist, false))
}

export type BodyVerdict = { ok: true } | { ok: false; reason: 'content_type' | 'multipart_unproven' | 'bodyless_unproven' }

/**
 * The body rule (spec 2026-11-30 §6.1, slice S8). An unsafe request passes when ONE of these holds:
 *   - its body is declared `application/json` (cross-origin, that needs a preflight);
 *   - it is a multipart upload on an upload route AND it proved itself first-party (`provenFirstParty`);
 *   - it carries no body at all AND it proved itself first-party.
 * A request with `Authorization` and no browser headers (member push, ci-push) keeps its own format:
 * `Authorization` is not CORS-safelisted either, so a page cannot forge it without a preflight.
 */
export function bodyTypeVerdict(input: {
  method: string
  pathname: string
  contentType: string | null
  hasBody: boolean
  hasBrowserHeaders: boolean
  hasAuthorization: boolean
  /** `provenFirstParty` for this request. */
  proven: boolean
}): BodyVerdict {
  if (SAFE.has(input.method.toUpperCase())) return { ok: true }
  if (input.hasAuthorization && !input.hasBrowserHeaders) return { ok: true }
  if (!input.hasBody) return input.proven ? { ok: true } : { ok: false, reason: 'bodyless_unproven' }
  const type = (input.contentType ?? '').split(';')[0]!.trim().toLowerCase()
  if (type === 'application/json') return { ok: true }
  if (type === 'multipart/form-data' && isUploadRoute(input.method, input.pathname)) {
    return input.proven ? { ok: true } : { ok: false, reason: 'multipart_unproven' }
  }
  return { ok: false, reason: 'content_type' }
}

/** The 415 body: the code, the reason, and the sentence in both languages. */
export function bodyRefusal(reason: 'content_type' | 'multipart_unproven' | 'bodyless_unproven'): {
  error: 'unsupported_media_type'
  reason: string
  sentence: string
  sentencePt: string
} {
  return {
    error: 'unsupported_media_type',
    reason,
    sentence: 'This request changes something, so it must send a JSON body (Content-Type: application/json). ' +
      'An upload or a request without a body must come from the agentistics page itself or carry the header X-Agentistics-Request: 1.',
    sentencePt: 'Este pedido altera algo, então precisa enviar um corpo JSON (Content-Type: application/json). ' +
      'Um envio de arquivo ou um pedido sem corpo precisa vir da própria página do agentistics ou levar o cabeçalho X-Agentistics-Request: 1.',
  }
}

/** Whether a request carries a body: a positive Content-Length or a chunked transfer. */
export function requestHasBody(headers: Headers): boolean {
  if (headers.has('transfer-encoding')) return true
  const len = Number(headers.get('content-length') ?? '0')
  return !Number.isFinite(len) || len > 0
}
