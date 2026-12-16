/**
 * cloud/proxy-forward.ts — the SERVICE half of `/api/cloud/proxy`: it holds the machine credential, trades it
 * for the owner's short person token (`POST /v1/machine/person-token`, contract 1.20) and sends ONE request it
 * builds from scratch. Nothing of the browser's headers but three travels, and nothing but status, body and
 * four headers comes back. Tokens stay in this process, in memory.
 */
import { PATHS } from '@agentistics/contract'
import { createProof } from './dpop'
import { CappedBodyError, cloudFetch, readCappedBytes, readCappedObjectOrEmpty, SMALL_BODY_MAX } from './capped-body'
import { MachineClient, PairingRequiredError, type CloudFetch } from './client'
import { loadCredential, onCredentialChange, type SealedStore, type StoredCredential } from './identity'
import {
  isProxyMethod, validProxyPath, MAX_DOWNLOAD_BYTES, MAX_PROXY_QUERY, MAX_RESPONSE_BYTES, PROXY_TIMEOUT_MS,
  type ProxyFailureCode, type ProxyRequest, type ProxyResult,
} from './proxy'

/** Ask for the next person token this long before the current one ends. */
const PERSON_MARGIN_MS = 30_000
const PERSON_MAX_S = 300

export interface PersonToken { token: string }

export interface ProxyForwarderDeps {
  store: SealedStore
  fetch?: CloudFetch
  now?: () => number
  /** The engine's own list, asked again here: this is where the credential is. */
  allows: (method: string, path: string) => Promise<boolean | 'download'>
}

export interface ProxyForwarder {
  forward: (req: ProxyRequest) => Promise<ProxyResult>
}

class Refused extends Error {
  constructor(readonly code: ProxyFailureCode, readonly status: number, readonly retryAfter?: number) {
    super(code)
  }
}

interface Session {
  client: MachineClient
  token: { value: string; expiresAt: number } | null
  asking: Promise<string> | null
  /** Until when the Cloud asked us not to ask for a token again. */
  coolUntil: number
}

export function createProxyForwarder(deps: ProxyForwarderDeps): ProxyForwarder {
  const now = deps.now ?? Date.now
  const fetchImpl: CloudFetch = deps.fetch ?? cloudFetch
  let session: (Session & { key: string }) | null = null
  // A sign-out or a new pairing ends everything held for the old one.
  onCredentialChange(() => { session = null })

  function sessionFor(c: StoredCredential): Session {
    const key = `${c.cloudUrl}|${c.machineId}`
    if (session?.key !== key) {
      session = { key, client: new MachineClient({ cloudUrl: c.cloudUrl, store: deps.store, fetch: fetchImpl, now }), token: null, asking: null, coolUntil: 0 }
    }
    return session
  }

  async function ask(s: Session): Promise<string> {
    if (now() < s.coolUntil) throw new Refused('rate_limited', 429, Math.ceil((s.coolUntil - now()) / 1000))
    const res = await s.client.request(PATHS.personToken, { method: 'POST' })
    const body = await readCappedObjectOrEmpty(res, SMALL_BODY_MAX) as { error?: unknown; access_token?: unknown; token_type?: unknown; expires_in?: unknown }
    if (res.status === 401 && body.error === 'invalid_token') throw new Refused('pair_again', 409)
    if (res.status === 429) {
      const retry = Math.min(3600, Math.max(1, Number(res.headers.get('retry-after')) || 60))
      s.coolUntil = now() + retry * 1000
      throw new Refused('rate_limited', 429, retry)
    }
    if (res.status === 404) throw new Refused('not_ready', 409)
    const expiresIn = Number(body.expires_in)
    if (res.status !== 200 || typeof body.access_token !== 'string' || body.token_type !== 'DPoP' || !(expiresIn > 0)) throw new Refused('cloud_error', 502)
    s.token = { value: body.access_token, expiresAt: now() + Math.min(expiresIn, PERSON_MAX_S) * 1000 }
    return body.access_token
  }

  /** One request for a token at a time: the Cloud allows 5 a minute. */
  function personToken(s: Session): Promise<string> {
    if (s.token && s.token.expiresAt - PERSON_MARGIN_MS > now()) return Promise.resolve(s.token.value)
    s.asking ??= ask(s).finally(() => { s.asking = null })
    return s.asking
  }

  async function send(s: Session, base: string, req: ProxyRequest, token: string): Promise<Response> {
    const identity = await s.client.loadIdentity()
    const url = `${base}${req.path}${req.search}`
    const headers = new Headers({
      authorization: `DPoP ${token}`,
      dpop: createProof({ privateKey: identity.signingKey, publicJwk: identity.signingJwk, method: req.method, url, now: now(), accessToken: token }),
    })
    if (req.accept) headers.set('accept', req.accept)
    if (req.acceptLanguage) headers.set('accept-language', req.acceptLanguage)
    if (req.ifNoneMatch) headers.set('if-none-match', req.ifNoneMatch)
    if (req.body) headers.set('content-type', 'application/json')
    return fetchImpl(new Request(url, {
      method: req.method, headers, redirect: 'error', signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
      ...(req.body ? { body: req.body as unknown as BodyInit } : {}),
    }))
  }

  /** The whole body, or `too_large` as soon as it passes the cap (the shared capped reader). */
  async function readCapped(res: Response, max: number): Promise<Uint8Array> {
    try { return await readCappedBytes(res, max) } catch (err) {
      if (err instanceof CappedBodyError) throw new Refused(err.code === 'response_too_large' ? 'too_large' : 'cloud_unreachable', 502)
      throw err
    }
  }

  async function invalidTokenAnswer(clone: Response): Promise<unknown> {
    const b = await readCappedObjectOrEmpty(clone, SMALL_BODY_MAX)
    void clone.body?.cancel().catch(() => {})
    return b.error
  }

  async function run(req: ProxyRequest): Promise<ProxyResult> {
    // The caller already checked; the credential is here, so it is checked here too.
    if (!isProxyMethod(req.method) || !validProxyPath(req.path) || req.search.length > MAX_PROXY_QUERY || (req.search !== '' && !req.search.startsWith('?'))) throw new Refused('not_proxied', 404)
    const allowed = await deps.allows(req.method, req.path)
    if (!allowed) throw new Refused('not_proxied', 404)
    const credential = await loadCredential(deps.store)
    if (!credential) throw new Refused('not_connected', 409)
    const s = sessionFor(credential)
    const token = await personToken(s)
    let res = await send(s, credential.cloudUrl, req, token)
    if (res.status === 401 && (await invalidTokenAnswer(res.clone())) === 'invalid_token') {
      // A token the Cloud no longer takes was never acted on: one new one, one retry.
      if (s.token?.value === token) s.token = null
      res = await send(s, credential.cloudUrl, req, await personToken(s))
    }
    // A redirect would carry the call somewhere else; `redirect: 'error'` throws on a real fetch.
    if (res.status >= 300 && res.status < 400 && res.status !== 304) throw new Refused('cloud_unreachable', 502)
    const body = await readCapped(res, allowed === 'download' ? MAX_DOWNLOAD_BYTES : MAX_RESPONSE_BYTES)
    const h = (name: string) => res.headers.get(name) ?? undefined
    return {
      ok: true, status: res.status, body,
      headers: {
        ...(h('content-type') ? { contentType: h('content-type') } : {}),
        ...(h('etag') ? { etag: h('etag') } : {}),        ...(h('retry-after') ? { retryAfter: h('retry-after') } : {}),
        ...(h('content-disposition') ? { contentDisposition: h('content-disposition') } : {}),
      },
    }
  }

  return {
    forward: async (req) => {
      try {
        return await run(req)
      } catch (err) {
        if (err instanceof Refused) return { ok: false, code: err.code, status: err.status, ...(err.retryAfter ? { retryAfter: err.retryAfter } : {}) }
        if (err instanceof PairingRequiredError) return { ok: false, code: 'pair_again', status: 409 }
        // By name: importing the class would pull the vault's file writers into this module.
        if (err instanceof Error && (err.name === 'VaultRefusalError' || err.name === 'CloudStoreError')) return { ok: false, code: 'vault_locked', status: 503 }
        // Never the transport's own text: it can quote the request.
        return { ok: false, code: 'cloud_unreachable', status: 502 }
      }
    },
  }
}
