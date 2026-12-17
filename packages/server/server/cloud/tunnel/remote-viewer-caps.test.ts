// V1V.8 r2 · the ceilings of the remote viewer and the lint that sees regex routes: a stream event that cannot fit one
// frame is reported (never lost), the frame ceiling is exact, at most MAX_SUBS live streams per channel, the local
// response ceiling (8 MiB) is exact, a NEVER path is closed even under a listed prefix, and a route defined by a
// regex is as closed as one defined by a literal.
import { describe, expect, test } from 'bun:test'
import { Box, MAX_SUBS, type BoxPorts, type StreamEvent } from './box'
import { decide, NEVER, REMOTE_ROUTES } from './routes'
import { LOCAL_MAX_BYTES, loopbackApi } from './service'
import { MAX_PLAINTEXT_BYTES } from './wire'
import { isPurpose } from '@agentistics/vault'
import { cloudPurpose } from '../../data-dir'
import { regexSample } from './route-regex.testing'

function rig(stream: BoxPorts['stream'], truncated?: BoxPorts['truncated']) {
  const sent: Record<string, any>[] = []
  const ports: BoxPorts = {
    local: { async fetch() { return { status: 200, headers: {}, body: new Uint8Array() } } },
    stream, remoteSessions: () => false, openSession: async () => ({ ok: false, code: 'invalid', reason: '' }), audit: () => {}, truncated,
  }
  const box = new Box(ports, { viewerId: 'v', label: 'phone', scope: 'read' }, (m) => sent.push(m))
  const call = (m: unknown) => box.handle(new TextEncoder().encode(JSON.stringify(m)))
  return { sent, call, box }
}
const bytes = (m: unknown) => new TextEncoder().encode(JSON.stringify(m)).length

describe('a stream event larger than one frame (evt has no chunking in the contract)', () => {
  test('it is reported as {truncated, size, e, lid} — counted, logged, never dropped silently, never sent half', async () => {
    const logs: { topic: string; bytes: number }[] = []
    const big = 'x'.repeat(MAX_PLAINTEXT_BYTES + 1)
    const r = rig((_p, on) => { on({ d: '{"small":1}', e: 'delta' }); on({ d: big, e: 'snapshot', lid: '9' }); on({ d: '{"after":1}', e: 'delta' }); return () => {} }, (i) => logs.push(i))
    await r.call({ t: 'sub', id: 's1', topic: 'chat:abc' })
    expect(r.sent).toStrictEqual([
      { t: 'evt', id: 's1', data: { d: '{"small":1}', e: 'delta' } },
      { t: 'evt', id: 's1', data: { truncated: true, size: big.length, e: 'snapshot', lid: '9' } },
      { t: 'evt', id: 's1', data: { d: '{"after":1}', e: 'delta' } },
    ])
    expect(r.box.truncated).toBe(1)
    expect(logs).toStrictEqual([{ topic: 'chat:abc', bytes: big.length }])
    for (const m of r.sent) expect(bytes(m)).toBeLessThanOrEqual(MAX_PLAINTEXT_BYTES)
  })
  test('the ceiling is exact: a message of exactly MAX_PLAINTEXT_BYTES goes whole, one byte more is truncated', async () => {
    const base = bytes({ t: 'evt', id: 's1', data: { d: '' } })
    const exact = 'y'.repeat(MAX_PLAINTEXT_BYTES - base)
    expect(bytes({ t: 'evt', id: 's1', data: { d: exact } })).toBe(MAX_PLAINTEXT_BYTES)
    const r = rig((_p, on) => { on({ d: exact }); on({ d: `${exact}z` }); return () => {} })
    await r.call({ t: 'sub', id: 's1', topic: 'chat:abc' })
    expect(r.sent.length).toBe(2)
    expect(r.sent[0]!.data.d).toBe(exact)
    expect(r.sent[1]!.data).toStrictEqual({ truncated: true, size: exact.length + 1 })
    expect(r.box.truncated).toBe(1)
  })
})

describe('MAX_SUBS live streams per channel', () => {
  test('the 9th subscription is refused with {error} + end; an unsub frees a place', async () => {
    let opened = 0
    const r = rig(() => { opened++; return () => {} })
    for (let i = 0; i < MAX_SUBS; i++) await r.call({ t: 'sub', id: `s${i}`, topic: 'fleet' })
    expect(opened).toBe(MAX_SUBS)
    expect(r.sent).toStrictEqual([])
    await r.call({ t: 'sub', id: 'over', topic: 'fleet' })
    expect(opened).toBe(MAX_SUBS)
    expect(r.sent).toStrictEqual([{ t: 'evt', id: 'over', data: { error: 'not_allowed' }, end: true }])
    await r.call({ t: 'unsub', id: 's0' })
    await r.call({ t: 'sub', id: 'again', topic: 'fleet' })
    expect(opened).toBe(MAX_SUBS + 1)
    expect(MAX_SUBS).toBe(8)
  })
})

describe('the local response ceiling (8 MiB)', () => {
  const api = (n: number) => loopbackApi('http://127.0.0.1:1', async () => new Response(new Uint8Array(n), { headers: { 'content-type': 'application/octet-stream' } }))
  test('exactly LOCAL_MAX_BYTES passes; one byte more is a 502 too_large', async () => {
    expect(LOCAL_MAX_BYTES).toBe(8 * 1024 * 1024)
    const ok = await api(LOCAL_MAX_BYTES).fetch('GET', '/api/fleet', {}, undefined)
    expect(ok.status).toBe(200)
    expect(ok.body.length).toBe(LOCAL_MAX_BYTES)
    const over = await api(LOCAL_MAX_BYTES + 1).fetch('GET', '/api/fleet', {}, undefined)
    expect(over.status).toBe(502)
    expect(new TextDecoder().decode(over.body)).toBe('{"error":"too_large"}')
  })
})

describe('the approved-viewers file seals under a purpose the vault knows (V1V.8)', () => {
  test('cloudPurpose(\'viewers\') is a valid purpose, so approving a browser cannot fail with "not sealed under the human scope"', () => {
    expect(cloudPurpose('viewers')).toBe('cloud-viewers')
    expect(isPurpose(cloudPurpose('viewers'))).toBe(true)
  })
})

describe('the local request asks for an UNCOMPRESSED body (V1V.8)', () => {
  test('loopbackApi sends accept-encoding: identity, overriding a caller-supplied value, so a big /api/fleet is not refused as encoded', async () => {
    const seen: (string | null)[] = []
    const api = loopbackApi('http://127.0.0.1:1', async req => { seen.push(req.headers.get('accept-encoding')); return new Response('{}', { headers: { 'content-type': 'application/json' } }) })
    await api.fetch('GET', '/api/fleet', {}, undefined)
    await api.fetch('GET', '/api/fleet', { 'accept-encoding': 'gzip, br' }, undefined)
    expect(seen).toEqual(['identity', 'identity'])
  })
  test('identity replaces every caller header casing without merging compression values', async () => {
    const seen: (string | null)[] = []
    const api = loopbackApi('http://127.0.0.1:1', async req => {
      seen.push(req.headers.get('accept-encoding'))
      expect(req.headers.get('x-test')).toBe('kept')
      return new Response('{}')
    })
    const callers: Record<string, string>[] = [
      { 'Accept-Encoding': 'gzip' },
      { 'ACCEPT-ENCODING': 'br' },
      { 'aCcEpT-EnCoDiNg': 'deflate' },
      { 'Accept-Encoding': 'gzip', 'ACCEPT-ENCODING': 'br', 'accept-encoding': 'deflate' },
    ]
    for (const headers of callers) {
      await api.fetch('GET', '/api/fleet', { ...headers, 'x-test': 'kept' }, undefined)
    }
    expect(seen).toEqual(['identity', 'identity', 'identity', 'identity'])
  })
})

describe('decide(): a NEVER path is closed even under a listed prefix', () => {
  test('a prefix entry that would cover /api/vault/status still answers 404', () => {
    const entry = { method: 'GET', path: '/api/vault/', cap: 'http/1', scope: 'read' } as unknown as (typeof REMOTE_ROUTES)[number]
    ;(REMOTE_ROUTES as unknown as unknown[]).push(entry)
    try {
      expect(NEVER).toContain('/api/vault')
      expect(decide('GET', '/api/vault/status', {}, 'interact')).toStrictEqual({ allow: false, status: 404, code: 'not_found' })
    } finally {
      ;(REMOTE_ROUTES as unknown as unknown[]).splice((REMOTE_ROUTES as unknown as unknown[]).indexOf(entry), 1)
    }
    expect(decide('GET', '/api/vault/status', {}, 'interact')).toMatchObject({ allow: false, status: 404 })
  })
})

describe('the lint sees routes defined by a regex', () => {
  test('regexSample turns an anchored route regex into a concrete path (optionals vanish, alternations take the first)', () => {
    expect(regexSample('\\/api\\/accounts\\/roots\\/relogin\\/([^/]+)(\\/code)?')).toBe('/api/accounts/roots/relogin/x')
    expect(regexSample('\\/api\\/harnesses\\/([^/]+)\\/(install|update)')).toBe('/api/harnesses/x/install')
    expect(regexSample('\\/api\\/tasks\\/([^/]+)\\/evidence')).toBe('/api/tasks/x/evidence')
    expect(regexSample('\\/api\\/tasks\\/.+\\/files')).toBe('/api/tasks/x/files')
    expect(regexSample('\\/api\\/[A-Za-z0-9._~\\/%:,=&?-]*')).toBeNull()
  })
  test('a regex route that is not listed is closed for every method and scope', () => {
    for (const p of ['/api/tasks/x/evidence', '/api/tasks/x/criteria', '/api/tasks/x/files', '/api/harnesses/x/install', '/api/sessions/x/handoff-panel', '/api/accounts/roots/x/code', '/api/resources/queue/x', '/api/runtime/sessions/x/stream'])
      for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) for (const s of ['read', 'interact'] as const) expect(decide(m, p, { action: 'prompt' }, s).allow).toBe(false)
  })
})
