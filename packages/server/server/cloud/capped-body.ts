/**
 * cloud/capped-body.ts — the ONE reader of a Cloud (or loopback) response body.
 *
 * Every answer the Cloud sends is untrusted input: its size is read BEFORE it is parsed, and a stream is cancelled the
 * moment it passes the cap. Nothing else under `cloud/**` may call `.json()`, `.text()`, `.arrayBuffer()` or `.blob()`
 * on a response — `capped-body.lint.test.ts` fails the build when something does.
 */

type CappedCode = 'response_too_large' | 'stream_error' | 'encoded_body'

export class CappedBodyError extends Error {
  override readonly name = 'CappedBodyError'
  constructor(readonly code: CappedCode, readonly status: number) { super(`${code} (HTTP ${status})`) }
}

/**
 * Cancel without waiting: on a `clone()`d (teed) body the cancel promise settles only when the OTHER branch has also
 * been read or cancelled, so awaiting it would deadlock a reader that is the first to give up.
 */
function cancelQuietly(c: { cancel: () => Promise<void> } | null | undefined): void { void c?.cancel().catch(() => {}) }

/**
 * The ONE `fetch` every Cloud call goes through: `decompress: false` (Bun would otherwise inflate gzip BEFORE the cap sees a
 * byte) and `accept-encoding: identity`. It takes a built `Request` — `decompress` is a fetch option, not a Request one.
 */
export function cloudFetch(req: Request): Promise<Response> {
  if (!req.headers.has('accept-encoding')) req.headers.set('accept-encoding', 'identity')
  return fetch(req, { decompress: false } as RequestInit)
}

/** Most bytes read from a small answer (errors, tokens, post/ack/offer results). */
export const SMALL_BODY_MAX = 64 * 1024

/**
 * Reads at most `max` bytes: a declared length over the cap is refused unread, a stream is cancelled the moment it
 * passes the cap, and a stream that BREAKS is an error (`stream_error`) — never an empty answer.
 */
export async function readCappedBytes(res: Response, max: number): Promise<Uint8Array> {
  // The Cloud is asked for `identity` and the fetch never inflates (`cloudFetch`). A compressed reply anyway is refused unread:
  // the cap below counts bytes ON THE WIRE and a ~300 KB gzip can inflate to over a gigabyte.
  const encoding = (res.headers.get('content-encoding') ?? '').trim().toLowerCase()
  if (encoding !== '' && encoding !== 'identity') { cancelQuietly(res.body); throw new CappedBodyError('encoded_body', res.status) }
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > max) { cancelQuietly(res.body); throw new CappedBodyError('response_too_large', res.status) }
  if (!res.body) return new Uint8Array()
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > max) { cancelQuietly(reader); throw new CappedBodyError('response_too_large', res.status) }
      chunks.push(value)
    }
  } catch (err) {
    if (err instanceof CappedBodyError) throw err
    cancelQuietly(reader)
    throw new CappedBodyError('stream_error', res.status)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) { out.set(c, at); at += c.byteLength }
  return out
}

/** The same rules for a body too large to hold (a sealed checkpoint): its chunks as they come, stopped the moment they pass `max`. */
export async function* streamCapped(res: Response, max: number): AsyncGenerator<Uint8Array> {
  const encoding = (res.headers.get('content-encoding') ?? '').trim().toLowerCase()
  if (encoding !== '' && encoding !== 'identity') { cancelQuietly(res.body); throw new CappedBodyError('encoded_body', res.status) }
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > max) { cancelQuietly(res.body); throw new CappedBodyError('response_too_large', res.status) }
  if (!res.body) return
  const reader = res.body.getReader()
  let total = 0
  let ended = false
  try {
    for (;;) {
      const r = await reader.read().catch(() => { throw new CappedBodyError('stream_error', res.status) })
      if (r.done) { ended = true; return }
      total += r.value.byteLength
      if (total > max) throw new CappedBodyError('response_too_large', res.status)
      yield r.value
    }
  } finally {
    if (!ended) cancelQuietly(reader)
  }
}

/** A JSON object body, capped. Unparseable or non-object reads as `{}`; an oversized or broken stream THROWS. */
export async function readCappedObject(res: Response, max: number = SMALL_BODY_MAX): Promise<Record<string, unknown>> {
  const bytes = await readCappedBytes(res, max)
  let v: unknown = {}
  try { v = JSON.parse(new TextDecoder().decode(bytes)) } catch { v = {} }
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/** Like `readCappedObject` but it never throws: an oversized, broken or unparseable body reads as `{}`. */
export async function readCappedObjectOrEmpty(res: Response, max: number = SMALL_BODY_MAX): Promise<Record<string, unknown>> {
  try { return await readCappedObject(res, max) } catch { return {} }
}

/** Any JSON value, capped: an unparseable body reads as `undefined`; an oversized or broken stream THROWS. */
export async function readCappedJson(res: Response, max: number): Promise<unknown> {
  const bytes = await readCappedBytes(res, max)
  if (bytes.byteLength === 0) return undefined
  try { return JSON.parse(new TextDecoder().decode(bytes)) } catch { return undefined }
}
