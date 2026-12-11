/**
 * cloud/proxy-op.ts — the `cloud-proxy` service op: how a proxied call crosses `vault.sock` (the web server
 * asks it only when it does not hold the vault itself) and the one forwarder the service keeps, so the person
 * token is asked for once and reused. The request body is the frame's body; so is the answer's.
 */
import { createProxyForwarder, type ProxyForwarder } from './proxy-forward'
import type { CloudFetch } from './client'
import type { SealedStore } from './identity'
import { isProxyMethod, type ProxyRequest, type ProxyResult } from './proxy'

export const PROXY_OP = 'cloud-proxy'

export interface ProxyOpDeps {
  store: SealedStore
  fetch?: CloudFetch
  /** The engine's list (`engine/load.ts` engineProxyAllows), handed in. */
  allows: (method: string, path: string) => Promise<boolean | 'download'>
}

let shared: { dir: string; fetch?: CloudFetch; allows: ProxyOpDeps['allows']; forwarder: ProxyForwarder } | null = null

/** One forwarder per process, so the person token is asked for once. */
function forwarderFor(deps: ProxyOpDeps): ProxyForwarder {
  if (shared?.dir !== deps.store.dir || shared.fetch !== deps.fetch || shared.allows !== deps.allows) {
    shared = { dir: deps.store.dir, fetch: deps.fetch, allows: deps.allows, forwarder: createProxyForwarder({ store: deps.store, allows: deps.allows, ...(deps.fetch ? { fetch: deps.fetch } : {}) }) }
  }
  return shared.forwarder
}

/** In-process (the service holds the vault). */
export function forwardProxy(req: ProxyRequest, deps: ProxyOpDeps): Promise<ProxyResult> {
  return forwarderFor(deps).forward(req)
}

/** The header the op travels with; the body goes beside it. */
export function proxyOpHeader(req: ProxyRequest): { op: typeof PROXY_OP } & Record<string, unknown> {
  const { body: _body, ...rest } = req
  return { op: PROXY_OP, ...rest }
}

const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.length <= max && !/[\r\n]/.test(v) ? v : undefined)

export async function handleProxyOp(header: Record<string, unknown>, body: Uint8Array | null, deps: ProxyOpDeps): Promise<{ reply: { ok: true } & Record<string, unknown>; body?: Uint8Array }> {
  const method = typeof header.method === 'string' ? header.method : ''
  const accept = text(header.accept, 1024)
  const acceptLanguage = text(header.acceptLanguage, 256)
  const ifNoneMatch = text(header.ifNoneMatch, 1024)
  const out: ProxyResult = isProxyMethod(method) && typeof header.path === 'string' && typeof header.search === 'string'
    ? await forwardProxy({
        method, path: header.path, search: header.search, download: false,
        ...(accept ? { accept } : {}),
        ...(acceptLanguage ? { acceptLanguage } : {}),
        ...(ifNoneMatch ? { ifNoneMatch } : {}),
        ...(body && body.length ? { body } : {}),
      }, deps)
    : { ok: false, code: 'not_proxied', status: 404 }
  // `ok` is the SOCKET's answer; whether the call went through is `result`.
  if (!out.ok) return { reply: { ok: true, result: out } }
  const { body: answer, ...result } = out
  return { reply: { ok: true, result }, body: answer }
}

/** The caller's side: what `handleProxyOp` answered, back as a result. */
export function readProxyReply(r: { reply: Record<string, unknown>; body: Uint8Array | null } | null): ProxyResult | null {
  const result = r?.reply.result as ProxyResult | undefined
  if (!result || typeof result.ok !== 'boolean') return null
  return result.ok ? { ...result, body: r!.body ?? new Uint8Array() } : result
}
