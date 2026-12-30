/**
 * cloud/proxy.ts — PURE: the rules of `/api/cloud/proxy/v1/*` (cloud-routes.ts walks them, proxy-forward.ts
 * sends). Which calls may be repeated at all is the ENGINE's list (`cloudProxyAllows`); these are the limits
 * around it. Nothing here knows a Cloud route.
 */

import { callerNeedsVaultFallback, type CallerVerdict } from '../browser/browser-caller'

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

/**
 * Who is on the other end of one request: the socket reader of the vault and the browser (`identifyCaller`),
 * handed the sessions the server knows about. Read only when a `/api/cloud` write asks (`CloudRouteEnv.caller`).
 * Reader and list are handed in: this module stays pure and imports no store (delivery/doors.lint.test.ts).
 */
export function socketCaller(
  peer: { address: string; port: number } | null,
  serverPorts: readonly number[],
  sessions: () => readonly { pid?: unknown }[],
  identify: (input: { peer: { address: string; port: number } | null; serverPorts: readonly number[]; sessionPids: ReadonlySet<number> }) => CallerVerdict,
): () => CallerVerdict {
  return () => {
    const sessionPids = new Set<number>()
    for (const r of sessions()) if (typeof r.pid === 'number') sessionPids.add(r.pid)
    return identify({ peer: peer ? { address: peer.address, port: peer.port } : null, serverPorts, sessionPids })
  }
}

export interface ProxyCallerRefusal { code: 'session_cannot_write' | 'caller_unidentified'; sentence: string; why?: string }

/**
 * A-1: may a WRITE (anything but GET under `/api/cloud`) be made as the machine's owner? The CSRF rules only
 * stop another site's page — a session with a terminal forges `Origin` with one `curl` — so the SOCKET says who
 * is calling (`identifyCaller`, the vault's and the browser's reader). `null` = proceed. A session and a caller
 * that cannot be identified are refused, and so is a missing verdict (identification failed). The one
 * exception is the browser's own (`callerNeedsVaultFallback`): macOS and native Windows have no /proc, so
 * nobody there can be named and refusing would take the screens from the person; on Linux `no-proc` is a
 * failed read and is refused like any other. Not a barrier against a hostile process of the same user
 * (docs/security.md §8c): it stops an agent's accident.
 */
export function proxyCallerRefusal(v: CallerVerdict | null, lang: 'en' | 'pt', platform: NodeJS.Platform = process.platform): ProxyCallerRefusal | null {
  if (v?.kind === 'person') return null
  if (platform !== 'linux' && callerNeedsVaultFallback(v)) return null
  const pt = lang === 'pt'
  if (v?.kind === 'session') {
    return {
      code: 'session_cannot_write',
      sentence: pt ? 'Uma sessão não pode mudar nada na Nuvem. Faça isso na tela do agentistics.' : 'A session cannot change anything in the Cloud. Do this on the agentistics screen.',
    }
  }
  if (v?.kind === 'unknown' && v.reason === 'wsl-relay-ambiguous') {
    // The person IS on the agentistics screen here: say what is in the way and what to do about it.
    return {
      code: 'caller_unidentified', why: v.reason,
      sentence: pt
        ? 'Uma sessão está rodando um programa do Windows (.exe), e não dá para separar o seu navegador dele; nada mudou. Espere o programa terminar, ou encerre essa sessão, e tente de novo.'
        : 'A session is running a Windows program (.exe) and your browser cannot be told apart from it, so nothing changed. Wait for the program to finish, or close that session, and try again.',
    }
  }
  return {
    code: 'caller_unidentified', ...(v ? { why: v.reason } : {}),
    sentence: pt ? 'Não foi possível confirmar que o pedido vem de você (e não de uma sessão), então nada mudou. Use a tela do agentistics.' : 'Could not confirm that this request comes from you (not from a session), so nothing changed. Use the agentistics screen.',
  }
}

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
