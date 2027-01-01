/**
 * remote-runner/cloud-http.ts — the runner's two conversations with the hub about checkpoints: the content key and the bytes.
 *
 * The routes are the ones the design names (`POST /v1/runner/checkpoints/key`, §4.2) plus the object routes below. Every call is
 * authenticated as the ephemeral machine (DPoP, `CloudSession.signedHeaders`), so the hub knows which execution is asking and only
 * ever wraps a key for THAT execution's session.
 *
 *   POST /v1/runner/checkpoints/key                              {op:'wrap'|'unwrap', sessionId, name, aad, cek|keyRef+wrapped}
 *   PUT  /v1/runner/{ws}/executions/{id}/checkpoints/{seq}       the sealed bytes (application/octet-stream, streamed)
 *   GET  /v1/runner/{ws}/executions/{id}/checkpoints/latest      200 + `x-checkpoint-seq`, or 404
 *   POST /v1/runner/{ws}/executions/{id}/checkpoints/{seq}/committed   {sha256, size, checkpointId, lost, final?, mode?}
 *   POST /v1/runner/{ws}/executions/{id}/history                        {epoch, turns, card}   (history.ts, contract 1.31)
 *   PUT  /v1/runner/{ws}/executions/{id}/open-turn               {afterSeq, at, prompt|null, mode?} → 204 (RN.9 §3.1)
 *   GET  /v1/runner/{ws}/executions/{id}/open-turn               200 {afterSeq, at, redo, prompt?}, or 404
 */
import type { CheckpointKms } from '../../../vault/src/checkpoint/index'
import type { TakeResult } from './checkpoint-io'
import { createHash } from 'node:crypto'
import { readCappedObject, readCappedObjectOrEmpty } from '../cloud/capped-body'
import { LeaseEndedError, type createCloudSession } from './lease'

type Session = ReturnType<typeof createCloudSession>

/** Every route of an execution's checkpoints and open turn, in one place: the seam with the Cloud (RN.9 §3.1). */
export const executionRoot = (workspaceId: string, executionId: string) => `/v1/runner/${encodeURIComponent(workspaceId)}/executions/${encodeURIComponent(executionId)}`
/** A call of the open turn never holds the loop: a hub that does not answer is a failed `open-turn`, not a stuck run. */
export const OPEN_TURN_TIMEOUT_MS = 10_000

export interface OpenTurnPut { afterSeq: number; at: string; prompt: string | null; mode?: string }
export interface OpenTurnGet { afterSeq: number; at: string; redo: boolean; prompt?: string }
interface Base { hubUrl: string; workspaceId: string; executionId: string; session: Session; fetch?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void>; stop?: { asked(): boolean; signal(): Promise<void> } }
/** A 401 this soon after the identity was issued is the hub not knowing it yet, not a credential that is gone. */
export const FRESH_IDENTITY_MS = 60_000
/** The waits before a `committed` with `resent` that answered 500 is sent again. */
export const RESENT_500_WAITS_MS = [1_000, 2_000]
/** The waits before the same request is sent again, with the same token: never a renewal, never a new pairing. */
export const UNAUTHORIZED_WAITS_MS = [1_000, 2_000, 4_000, 8_000, 16_000]
const freshIdentity = (b: Base): boolean => {
  const at = b.session.issuedAt?.()
  return at != null && (b.now ?? Date.now)() - at < FRESH_IDENTITY_MS
}
/** A refusal the hub answered with a code, for the codes worth acting on (RN.4c). `retryable`: the same call may succeed later. */
export class CloudError extends Error {
  override readonly name = 'CloudError'
  constructor(readonly status: number, readonly code: string, readonly what: string) { super(`${what} refused (${status} ${code})`) }
  /** 503 `kms_unavailable` (the root KMS is down) and an upload that did not land (`no_upload`, `mismatch`): a later, whole attempt can work. */
  get retryable(): boolean { return this.status === 503 || this.code === 'no_upload' || this.code === 'mismatch' }
  /** The checkpoint is behind what the hub already holds (`out_of_order`): the next number is the one to use. */
  get outOfOrder(): boolean { return this.code === 'out_of_order' }
}

/**
 * Turns a non-success answer into the right failure. `410`, `401` and `403 not_this_execution` mean this execution is no longer the
 * hub's (lease over, session key destroyed, the session moved on): a clean end, never retried. Everything else is a `CloudError`.
 */
export async function refusal(r: Response, what: string, fresh = false): Promise<Error> {
  let code = ''
  const o = await readCappedObjectOrEmpty(r.clone()); if (typeof o.error === 'string') code = o.error.slice(0, 64)
  if (r.status === 410) return new LeaseEndedError(code === 'session_key_gone' ? 'session_key_gone' : 'lease_over')
  if (r.status === 403 && code === 'not_this_execution') return new LeaseEndedError('not_this_execution')
  // The credential is gone: the execution was shredded or cancelled (a revoked one answers 401), so the old token is no longer anybody's.
  // Fresh identity: an ordinary failure, which the runner's own retries take up again.
  if (r.status === 401 && fresh) return new CloudError(401, 'identity_settling', what)
  if (r.status === 401) return new LeaseEndedError('credential_gone', code || undefined)
  return new CloudError(r.status, code || `status_${r.status}`, what)
}

/** The heartbeat's answer: 410 → the lease is over; 200 `{state:'suspending'}` → the owner asked to suspend (RN.4c); 401/403 → the token is no longer this execution's: over; anything else is a beat. */
export async function heartbeatOutcome(r: Response): Promise<'ok' | 'lease_over' | 'suspending'> {
  if (r.status === 410 || r.status === 401 || r.status === 403) return 'lease_over'
  if (r.status === 200 && (await readCappedObjectOrEmpty(r)).state === 'suspending') return 'suspending'
  return 'ok'
}

/** `POST …/heartbeat`, with the lease as Bearer. */
export async function heartbeat(b: { hubUrl: string; workspaceId: string; executionId: string; leaseToken: string; fetch?: typeof fetch }): Promise<'ok' | 'lease_over' | 'suspending'> {
  const f = b.fetch ?? fetch
  return heartbeatOutcome(await f(`${b.hubUrl.replace(/\/+$/, '')}/v1/runner/${b.workspaceId}/executions/${b.executionId}/heartbeat`, { method: 'POST', headers: { authorization: `Bearer ${b.leaseToken}` } }))
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'))

async function call(b: Base, method: string, path: string, init: { json?: unknown; body?: BodyInit; headers?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<Response> {
  const f = b.fetch ?? fetch
  const sleep = b.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  for (let n = 0; ; n++) {
  const headers = { ...(await b.session.signedHeaders(path, method)), ...(init.json !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers }
  const signal = init.signal ?? (init.timeoutMs ? AbortSignal.timeout(init.timeoutMs) : undefined)
  const answer = await f(`${b.hubUrl.replace(/\/+$/, '')}${path}`, { method, headers, ...(signal ? { signal } : {}), ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : init.body ? { body: init.body, duplex: 'half' } : {}) } as RequestInit)
    // A streamed upload is spent: its caller takes the whole checkpoint again.
    const wait = UNAUTHORIZED_WAITS_MS[n]
    if (answer.status !== 401 || init.body || wait === undefined || !freshIdentity(b) || b.stop?.asked()) return answer
    // The stop signal cuts the wait short: what is left of the grace is the upload's.
    await (b.stop ? Promise.race([sleep(wait), b.stop.signal()]) : sleep(wait))
  }
}

export function cloudKms(b: Base & { sessionId?: string }): CheckpointKms {
  const refused = (r: Response, what: string) => refusal(r, what, freshIdentity(b))
  const sessionId = (ctx: { name: string }) => b.sessionId ?? ctx.name.split('/')[0]!
  return {
    async wrap(ctx, cek) {
      const r = await call(b, 'POST', '/v1/runner/checkpoints/key', { json: { op: 'wrap', sessionId: sessionId(ctx), name: ctx.name, aad: b64(ctx.aad), cek: b64(cek) } })
      if (r.status !== 200) throw await refused(r, 'key wrap')
      const o = (await readCappedObject(r)) as { keyRef?: string; wrapped?: string }
      if (typeof o.keyRef !== 'string' || typeof o.wrapped !== 'string') throw new Error('key wrap answer malformed')
      return { keyRef: o.keyRef, wrapped: unb64(o.wrapped) }
    },
    async unwrap(ctx, wrapped) {
      const r = await call(b, 'POST', '/v1/runner/checkpoints/key', { json: { op: 'unwrap', sessionId: sessionId(ctx), name: ctx.name, aad: b64(ctx.aad), keyRef: ctx.keyRef, wrapped: b64(wrapped) } })
      if (r.status !== 200) throw await refused(r, 'key unwrap')
      const o = (await readCappedObject(r)) as { cek?: string }
      if (typeof o.cek !== 'string') throw new Error('key unwrap answer malformed')
      return unb64(o.cek)
    },
  }
}

/** `POST …/history` (§12), as the ephemeral machine. The answer is the caller's to read, and the deadline the caller's to set (history.ts). */
export function cloudHistory(b: Base) {
  const path = `/v1/runner/${encodeURIComponent(b.workspaceId)}/executions/${encodeURIComponent(b.executionId)}/history`
  return (body: unknown, signal?: AbortSignal): Promise<Response> => call(b, 'POST', path, { json: body, ...(signal ? { signal } : {}) })
}

export function cloudTransport(b: Base) {
  const refused = (r: Response, what: string) => refusal(r, what, freshIdentity(b))
  const base = executionRoot(b.workspaceId, b.executionId)
  const root = `${base}/checkpoints`
  const openTurnPath = `${base}/open-turn`
  return {
    async putOpenTurn(t: OpenTurnPut): Promise<void> {
      const r = await call(b, 'PUT', openTurnPath, { json: t, timeoutMs: OPEN_TURN_TIMEOUT_MS })
      if (r.status !== 200 && r.status !== 204) throw await refused(r, 'open-turn')
    },
    /** `null`: there is no open turn for the last committed checkpoint. */
    async getOpenTurn(): Promise<OpenTurnGet | null> {
      const r = await call(b, 'GET', openTurnPath, { timeoutMs: OPEN_TURN_TIMEOUT_MS })
      if (r.status === 404) return null
      if (r.status !== 200) throw await refused(r, 'open-turn read')
      const o = (await readCappedObject(r, 128 * 1024)) as Partial<OpenTurnGet>
      if (!Number.isSafeInteger(o.afterSeq) || typeof o.redo !== 'boolean') throw new CloudError(200, 'bad_answer', 'open-turn read')
      return { afterSeq: o.afterSeq!, at: String(o.at ?? ''), redo: o.redo, ...(typeof o.prompt === 'string' ? { prompt: o.prompt } : {}) }
    },
    async put(seq: number, stream: AsyncIterable<Uint8Array>): Promise<void> {
      const it = stream[Symbol.asyncIterator]()
      const body = new ReadableStream<Uint8Array>({ async pull(c) { const n = await it.next(); n.done ? c.close() : c.enqueue(n.value) } })
      const r = await call(b, 'PUT', `${root}/${seq}`, { body, headers: { 'content-type': 'application/octet-stream' } })
      if (r.status !== 200 && r.status !== 201 && r.status !== 204) throw await refused(r, 'checkpoint upload')
    },
    async latest(): Promise<{ seq: number; stream: AsyncIterable<Uint8Array> } | null> {
      const r = await call(b, 'GET', `${root}/latest`)
      if (r.status === 404) return null
      if (r.status !== 200) throw await refused(r, 'checkpoint download')
      const seq = Number(r.headers.get('x-checkpoint-seq'))
      if (!Number.isSafeInteger(seq) || seq < 1 || !r.body) throw new CloudError(r.status, 'bad_answer', 'checkpoint download')
      const want = r.headers.get('x-checkpoint-sha256')
      const body = r.body as unknown as AsyncIterable<Uint8Array>
      if (!want) return { seq, stream: body }
      // The hub names the sha256 of what it holds: what arrives is counted against it, and a stream that differs fails at its end.
      const stream = (async function* () {
        const h = createHash('sha256')
        for await (const c of body) { h.update(c); yield c }
        if (h.digest('hex') !== want.toLowerCase()) throw new CloudError(200, 'download_mismatch', 'checkpoint download')
      })()
      return { seq, stream }
    },
    /** `final: true` is the suspension's own commit: only it releases the lease (RN.4c §4). A plain one never does. */
    async committed(t: TakeResult, o: { final?: boolean; mode?: string; resent?: boolean } = {}): Promise<void> {
      const send = (resent: boolean) => call(b, 'POST', `${root}/${t.seq}/committed`, { json: { sha256: t.sha256, size: t.size, checkpointId: t.checkpointId, lost: t.lost, ...(o.final ? { final: true } : {}), ...(o.mode ? { mode: o.mode } : {}), ...(resent ? { resent: true } : {}) } })
      let r = await send(!!o.resent)
      if (o.resent) {
        // (RN.9-REENVIO) A 500 here may leave the request confirmed or not: sent again. A hub from before `resent` has a closed body.
        for (const ms of RESENT_500_WAITS_MS) {
          if (r.status !== 500) break
          await (b.sleep ?? (n => new Promise<void>(res => setTimeout(res, n))))(ms)
          r = await send(true)
        }
        if (r.status === 400) r = await send(false)
      }
      if (r.status !== 200 && r.status !== 204) throw await refused(r, 'checkpoint.committed')
    },
  }
}
