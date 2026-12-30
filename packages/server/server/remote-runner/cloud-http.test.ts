import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { CloudError, cloudKms, cloudTransport, heartbeatOutcome, refusal } from './cloud-http'
import { LeaseEndedError } from './lease'

const session = { signedHeaders: async () => ({ authorization: 'DPoP t', dpop: 'p' }) } as never
const base = (f: typeof fetch) => ({ hubUrl: 'https://hub.example/', workspaceId: 'ws 1', executionId: 'ex_1', session, fetch: f })
const reply = (status: number, error?: string, headers: Record<string, string> = {}, body?: BodyInit) => new Response(body ?? (error ? JSON.stringify({ error }) : '{}'), { status, headers })
const result = { seq: 3, sha256: 'ab', size: 5, checkpointId: 'c1', excluded: [], lost: ['bun run dev'] }

describe('routes and bodies (RN.4c §2-§4)', () => {
  test('the four routes, with their methods and bodies', async () => {
    const seen: { url: string; method: string; body: unknown; ct: string | null }[] = []
    const f = (async (url: string, init: RequestInit) => {
      seen.push({ url, method: String(init.method), body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body ? 'stream' : null, ct: new Headers(init.headers).get('content-type') })
      if (url.endsWith('/key')) return reply(200, undefined, {}, JSON.stringify({ keyRef: 'session-dek/v1', wrapped: Buffer.from('w').toString('base64'), cek: Buffer.from('c').toString('base64') }))
      if (url.endsWith('/latest')) return reply(404, 'no_checkpoint')
      return reply(200)
    }) as unknown as typeof fetch
    const kms = cloudKms({ ...base(f), sessionId: 'rs_1' })
    await kms.wrap({ name: 'rs_1/3', aad: new Uint8Array([1]) } as never, new Uint8Array([2]))
    await kms.unwrap({ name: 'rs_1/3', aad: new Uint8Array([1]), keyRef: 'session-dek/v1' } as never, new Uint8Array([3]))
    const t = cloudTransport(base(f))
    await t.put(3, (async function* () { yield new Uint8Array([1]) })())
    expect(await t.latest()).toBeNull()
    await t.committed(result)
    await t.committed(result, { final: true })
    expect(seen.map(s => `${s.method} ${s.url}`)).toEqual([
      'POST https://hub.example/v1/runner/checkpoints/key', 'POST https://hub.example/v1/runner/checkpoints/key',
      'PUT https://hub.example/v1/runner/ws%201/executions/ex_1/checkpoints/3', 'GET https://hub.example/v1/runner/ws%201/executions/ex_1/checkpoints/latest',
      'POST https://hub.example/v1/runner/ws%201/executions/ex_1/checkpoints/3/committed', 'POST https://hub.example/v1/runner/ws%201/executions/ex_1/checkpoints/3/committed',
    ])
    expect(seen[0]!.body).toMatchObject({ op: 'wrap', sessionId: 'rs_1', name: 'rs_1/3' }); expect(seen[1]!.body).toMatchObject({ op: 'unwrap', keyRef: 'session-dek/v1' })
    expect(seen[2]!.ct).toBe('application/octet-stream')
    expect(seen[4]!.body).toEqual({ sha256: 'ab', size: 5, checkpointId: 'c1', lost: ['bun run dev'] }) // a plain commit says nothing about `final`
    expect(seen[5]!.body).toEqual({ sha256: 'ab', size: 5, checkpointId: 'c1', lost: ['bun run dev'], final: true })
  })
})

describe('what each refusal means', () => {
  const classify = async (status: number, error?: string) => refusal(reply(status, error), 'x')
  test('410 (any code) and 403 not_this_execution end the run cleanly: LeaseEndedError, never retried', async () => {
    for (const [s, c, why] of [[410, 'lease_over', 'lease_over'], [410, 'session_key_gone', 'session_key_gone'], [410, undefined, 'lease_over'], [403, 'not_this_execution', 'not_this_execution'], [401, 'unauthorized', 'credential_gone'], [401, undefined, 'credential_gone']] as const) {
      const e = await classify(s, c)
      expect(e).toBeInstanceOf(LeaseEndedError); expect((e as LeaseEndedError).why).toBe(why)
    }
  })
  test('INFO: a 401 keeps which credential was refused (invalid_token against invalid_dpop_proof), for the log only', async () => {
    for (const c of ['invalid_token', 'invalid_dpop_proof']) {
      const e = (await classify(401, c)) as LeaseEndedError
      expect([e.why, e.detail]).toEqual(['credential_gone', c])
    }
    expect(((await classify(401)) as LeaseEndedError).detail).toBeUndefined()
  })
  test('503 kms_unavailable, 404 no_upload and 409 mismatch are retryable; 409 out_of_order says so; the rest are plain refusals', async () => {
    const retry = async (s: number, c: string) => (await classify(s, c)) as CloudError
    expect((await retry(503, 'kms_unavailable')).retryable).toBe(true)
    expect((await retry(404, 'no_upload')).retryable).toBe(true)
    expect((await retry(409, 'mismatch')).retryable).toBe(true)
    expect((await retry(409, 'out_of_order')).outOfOrder).toBe(true)
    for (const [s, c] of [[409, 'conflict'], [413, 'too_large'], [415, 'octet_stream_required'], [404, 'no_checkpoint'], [403, 'forbidden']] as const) {
      const e = await retry(s, c); expect(e).toBeInstanceOf(CloudError); expect(e.retryable).toBe(false); expect(e.outOfOrder).toBe(false); expect(e.code).toBe(c)
    }
  })
  test('the calls throw the classified failure', async () => {
    const t = (s: number, c: string) => cloudTransport(base((async () => reply(s, c)) as unknown as typeof fetch))
    await expect(t(410, 'lease_over').committed(result)).rejects.toBeInstanceOf(LeaseEndedError)
    await expect(t(413, 'too_large').put(1, (async function* () { yield new Uint8Array([1]) })())).rejects.toMatchObject({ code: 'too_large', status: 413 })
    await expect(t(404, 'no_upload').committed(result)).rejects.toMatchObject({ code: 'no_upload', retryable: true })
    await expect(cloudKms({ ...base((async () => reply(503, 'kms_unavailable')) as unknown as typeof fetch), sessionId: 'rs_1' }).wrap({ name: 'rs_1/1', aad: new Uint8Array() } as never, new Uint8Array(32))).rejects.toMatchObject({ code: 'kms_unavailable', retryable: true })
    await expect(cloudKms({ ...base((async () => reply(410, 'session_key_gone')) as unknown as typeof fetch), sessionId: 'rs_1' }).unwrap({ name: 'rs_1/1', aad: new Uint8Array(), keyRef: 'k' } as never, new Uint8Array())).rejects.toBeInstanceOf(LeaseEndedError)
  })
})

describe('GET latest carries x-checkpoint-sha256, and what arrives is held to it', () => {
  const drain = async (s: AsyncIterable<Uint8Array>) => { const o: number[] = []; for await (const c of s) o.push(...c); return o }
  const bytes = new Uint8Array([1, 2, 3])
  const sha = createHash('sha256').update(bytes).digest('hex')
  const get = (hdr: Record<string, string>) => cloudTransport(base((async () => reply(200, undefined, { 'x-checkpoint-seq': '4', ...hdr }, bytes)) as unknown as typeof fetch)).latest()
  test('the right hash passes; a wrong one fails at the end of the stream; no hash header is accepted as before', async () => {
    expect(await drain((await get({ 'x-checkpoint-sha256': sha }))!.stream)).toEqual([1, 2, 3])
    await expect(drain((await get({ 'x-checkpoint-sha256': 'f'.repeat(64) }))!.stream)).rejects.toMatchObject({ code: 'download_mismatch' })
    expect((await get({}))!.seq).toBe(4)
  })
  test('410 on the download ends cleanly', async () => {
    await expect(cloudTransport(base((async () => reply(410, 'lease_over')) as unknown as typeof fetch)).latest()).rejects.toBeInstanceOf(LeaseEndedError)
  })
})

describe('the heartbeat answer', () => {
  const out = (status: number, body?: unknown) => heartbeatOutcome(new Response(body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body), { status }))
  test('`state:"suspending"` asks for the final checkpoint; 410 is the end; everything else is an ordinary beat', async () => {
    expect(await out(200, { state: 'suspending' })).toBe('suspending')
    expect(await out(200, { state: 'running' })).toBe('ok')
    expect(await out(200, 'not json')).toBe('ok')
    expect(await out(204)).toBe('ok')
    expect(await out(410, { error: 'lease_over' })).toBe('lease_over')
    expect(await out(401, { error: 'x' })).toBe('lease_over')
    expect(await out(403, { error: 'not_this_execution' })).toBe('lease_over')
    expect(await out(500)).toBe('ok')
  })
})
