/**
 * `/api/remote-viewers` — the HTTP door for E12 viewer approval (V1V.7), used by the MCP tools (and a future
 * screen). Same verbs as `agentop cloud viewers …`; every one lands on the ONE op (`cloud-tunnel`,
 * cloud/tunnel/service.ts), in the service that holds the vault. Nothing here decides who is approved.
 *
 *   GET  /api/remote-viewers                 approved viewers, trusted machines, open pairings (fingerprints, never a key)
 *   POST /api/remote-viewers/revoke          {viewerId}
 *   POST /api/remote-viewers/pair            {request: {kind, id, userId, publicKey, commitment, label}}
 *   POST /api/remote-viewers/pair/reveal     {pairingId, nonce}
 *   POST /api/remote-viewers/pair/confirm    {pairingId, digits}   + the vault's step-up (`cloud-viewer-approve`)
 *   POST /api/remote-viewers/pair/cancel     {pairingId}
 *   GET  /api/remote-viewers/pending         (1.24) the person's devices waiting in the Cloud (fingerprints, states)
 *   POST /api/remote-viewers/pending/offer   {viewerId}  answer its attempt through the Cloud (§5.1 step 2)
 *   POST /api/remote-viewers/pending/reveal  {pairingId} re-read the attempt; check nonceV against the commitment
 *   POST /api/remote-viewers/mailbox/sync    read the sealed mailbox now (§5.2)
 *
 * Host power (capability-guard `localShell`) and THIS computer only: a request from another address, through a
 * proxy, or with a foreign Origin is refused. The confirm's step-up is the person's own proof; an agent driving
 * the MCP cannot produce it, and cannot learn the six digits from this machine either (approval.ts).
 */
import { readJsonLimited } from './limits'

export type Ask = (req: { op: string } & Record<string, unknown>) => Promise<Record<string, unknown> | null>
export type Gate = { ok: true } | { ok: false; code?: string; sentence?: string }

export interface RemoteViewersDeps {
  /** The `cloud-tunnel` op, in-process when this process holds the vault, over vault.sock otherwise. */
  ask: Ask
  /**
   * `pair-confirm` with the HTTP page's step-up, when this process holds the vault; null = not the holder
   * (then the op goes over vault.sock, whose own gate asks the person on this computer).
   */
  confirmHere: (header: Record<string, unknown>, req: Request, peer: string | null) => Promise<Record<string, unknown> | null>
  loopback: (req: Request, peer: string | null) => boolean
}

export const REMOTE_VIEWERS_PREFIX = '/api/remote-viewers'
const MAX_BODY = 4096

export async function handleRemoteViewersRoute(req: Request, url: URL, env: { cors: Record<string, string>; peer: string | null }, deps: RemoteViewersDeps): Promise<Response | null> {
  const path = url.pathname
  if (path !== REMOTE_VIEWERS_PREFIX && !path.startsWith(`${REMOTE_VIEWERS_PREFIX}/`)) return null
  const headers = { ...env.cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  const send = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers })
  if (!deps.loopback(req, env.peer)) {
    await req.body?.cancel().catch(() => {})
    return send({ ok: false, code: 'local_only', sentence: 'Approving or removing remote viewers is only done on this computer.' }, 403)
  }
  const reply = (r: Record<string, unknown> | null) => {
    if (!r) return send({ ok: false, code: 'service-down', sentence: 'The agentop service did not answer.' }, 503)
    if (r.ok === true) return send(r)
    const code = String(r.code ?? '')
    return send(r, code === 'bad-request' || code === 'invalid' ? 400 : code === 'stepup-required' ? 401 : code === 'no_pairing' ? 404 : code === 'tunnel_unavailable' ? 503 : 409)
  }
  const ask = (verb: string, extra: Record<string, unknown> = {}) => deps.ask({ op: 'cloud-tunnel', verb, ...extra })

  if (path === REMOTE_VIEWERS_PREFIX && req.method === 'GET') return reply(await ask('viewers'))
  if (path === `${REMOTE_VIEWERS_PREFIX}/pending` && req.method === 'GET') return reply(await ask('remote-pending'))
  if (req.method !== 'POST') return send({ ok: false, code: 'not_found' }, 404)
  const parsed = await readJsonLimited<Record<string, unknown>>(req, MAX_BODY)
  if (!parsed.ok || !parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) return send({ ok: false, code: 'bad-request' }, 400)
  const b = parsed.value
  const s = (v: unknown, max = 256) => (typeof v === 'string' && v.length <= max ? v : '')

  switch (path) {
    case `${REMOTE_VIEWERS_PREFIX}/revoke`: return reply(await ask('revoke', { viewerId: s(b.viewerId, 64) }))
    case `${REMOTE_VIEWERS_PREFIX}/pair`: return reply(await ask('pair-begin', { request: b.request }))
    case `${REMOTE_VIEWERS_PREFIX}/pair/reveal`: return reply(await ask('pair-reveal', { pairingId: s(b.pairingId, 64), nonce: s(b.nonce, 64) }))
    case `${REMOTE_VIEWERS_PREFIX}/pair/cancel`: return reply(await ask('pair-cancel', { pairingId: s(b.pairingId, 64) }))
    case `${REMOTE_VIEWERS_PREFIX}/pending/offer`: return reply(await ask('remote-offer', { viewerId: s(b.viewerId, 64) }))
    case `${REMOTE_VIEWERS_PREFIX}/pending/reveal`: return reply(await ask('remote-reveal', { pairingId: s(b.pairingId, 64) }))
    case `${REMOTE_VIEWERS_PREFIX}/mailbox/sync`: return reply(await ask('mailbox-sync'))
    case `${REMOTE_VIEWERS_PREFIX}/pair/confirm`: {
      const header = { verb: 'pair-confirm', pairingId: s(b.pairingId, 64), digits: s(b.digits, 16) }
      return reply((await deps.confirmHere(header, req, env.peer)) ?? (await deps.ask({ op: 'cloud-tunnel', ...header })))
    }
    default: return send({ ok: false, code: 'not_found' }, 404)
  }
}
