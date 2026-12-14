// V1V.8 · the remote viewer through the tunnel, public side: the T3 allowlist and its lint (new routes start
// closed), the capability sets announced in `hello`, the `evt.data` framing ({d, e?, lid?}) and the `events`
// topic filter, and the key schedule against contract fixture tunnel-kdf.json (salt over RAW digests).
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { envelopeDigest, fromB64 } from '../../../../contract/src/envelope'
import { Box, evtData, type BoxPorts, type StreamEvent } from './box'
import { channelKeys } from './channel'
import { backend } from './core.testing'
import { CAPS, CAPS_WITHHELD, decide, EVENT_TOPIC_NAMES, NEVER, neverCovers, REMOTE_ROUTES, SESSION_OPEN_PATH, topicEventFilter, topicPath } from './routes'
import { regexSample } from './route-regex.testing'
import { loopbackStream, MAX_SSE_PENDING, parseSseBlock } from './service'

const CONTRACT = join(import.meta.dir, '../../../../contract')
const KDF = JSON.parse(readFileSync(join(CONTRACT, 'fixtures/v1/tunnel-kdf.json'), 'utf8')) as Record<string, any>
const hex = (u: Uint8Array) => Buffer.from(u).toString('hex')

describe('§4.1 step 4 key schedule = fixtures/v1/tunnel-kdf.json', () => {
  test('digests, ikm, salt over the 64 RAW bytes, info and both keys', async () => {
    const i = KDF.inputs
    const d1 = await envelopeDigest(backend, i.hs1)
    const d2 = await envelopeDigest(backend, i.hs2)
    expect(d1).toBe(KDF.expect.digestHs1)
    expect(d2).toBe(KDF.expect.digestHs2)
    const ikm = await backend.x25519(i.eM.privateKey, fromB64(i.eV.publicKey)!)
    expect(hex(ikm)).toBe(KDF.expect.ikm)
    // Both ends of the X25519 agree (the viewer's side computes the same ikm).
    expect(hex(await backend.x25519(i.eV.privateKey, fromB64(i.eM.publicKey)!))).toBe(KDF.expect.ikm)
    expect(`agentistics-tunnel-v1${i.ch}`).toBe(KDF.expect.info)
    const k = await channelKeys(backend, ikm, d1, d2, i.ch)
    expect(hex(k.salt)).toBe(KDF.expect.salt)
    expect(hex(k.kV2M)).toBe(KDF.expect.k_v2m)
    expect(hex(k.kM2V)).toBe(KDF.expect.k_m2v)
    for (const [f, v] of [['salt', k.salt], ['k_v2m', k.kV2M], ['k_m2v', k.kM2V]] as const) expect(hex(v)).not.toBe(KDF.notThis[f])
  })
  test('the hex-salt reading the fixture names under notThis is what a wrong client would get (and we do not)', async () => {
    const i = KDF.inputs
    const ikm = await backend.x25519(i.eM.privateKey, fromB64(i.eV.publicKey)!)
    const wrongSalt = await backend.sha256(new TextEncoder().encode(KDF.expect.digestHs1 + KDF.expect.digestHs2))
    expect(hex(wrongSalt)).toBe(KDF.notThis.salt)
    const wrong = await backend.hkdfSha256(ikm, wrongSalt, new TextEncoder().encode(KDF.expect.info), 64)
    expect(hex(wrong.slice(0, 32))).toBe(KDF.notThis.k_v2m)
  })
  test('a digest that is not 64 lowercase hex is refused, never silently hashed', async () => {
    await expect(channelKeys(backend, new Uint8Array(32), 'AB'.repeat(32), KDF.expect.digestHs2, 'x')).rejects.toThrow()
  })
})

describe('caps announced in hello', () => {
  test('exactly the sets this machine backs; board/1 withheld with a reason', () => {
    expect([...CAPS]).toEqual(['http/1', 'events/1', 'run/1', 'leaders/1', 'usage/1', 'settings/1'])
    expect(Object.keys(CAPS_WITHHELD)).toEqual(['board/1'])
    for (const c of Object.keys(CAPS_WITHHELD)) expect((CAPS as readonly string[]).includes(c)).toBe(false)
  })
  test('every announced set has something behind it, and every route names an announced set', () => {
    for (const r of REMOTE_ROUTES) expect((CAPS as readonly string[]).includes(r.cap)).toBe(true)
    for (const c of CAPS) if (c !== 'events/1') expect(REMOTE_ROUTES.some((r) => r.cap === c)).toBe(true)
    expect(topicPath('fleet', 'read')).not.toBeNull() // events/1 is the topics
  })
  test('leaders/1, usage/1 and settings/1 are READ-only: a write to any of their paths is 405', () => {
    for (const r of REMOTE_ROUTES.filter((x) => ['leaders/1', 'usage/1', 'settings/1'].includes(x.cap))) {
      expect(r).toMatchObject({ method: 'GET', scope: 'read' })
      for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) expect(decide(m, r.path, {}, 'interact')).toMatchObject({ allow: false, status: 405 })
    }
  })
  test('run/1 is session.open only: spawn and POST /api/fleet/new stay closed', () => {
    expect(REMOTE_ROUTES.filter((r) => r.cap === 'run/1').map((r) => [r.method, r.path])).toEqual([['POST', SESSION_OPEN_PATH]])
    expect(decide('POST', '/api/fleet/spawn', {}, 'interact').allow).toBe(false)
    expect(decide('POST', '/api/fleet/new', {}, 'interact').allow).toBe(false)
  })
})

// ── the allowlist lint ───────────────────────────────────────────────────────────────────────────────────────────

/** The exact list, reviewed. Adding a route to REMOTE_ROUTES fails here until this snapshot (and the report) say why. */
const PINNED = [
  'GET /api/fleet http/1', 'GET /api/fleet/closed http/1', 'GET /api/fleet/chat http/1', 'GET /api/fleet/chat-search http/1',
  'GET /api/fleet/conversation http/1', 'GET /api/fleet/subagents http/1', 'GET /api/fleet/artifacts http/1', 'GET /api/fleet/prs http/1',
  'GET /api/fleet/workflows http/1', 'GET /api/fleet/new http/1', 'GET /api/live-sessions http/1', 'GET /api/projects-list http/1',
  'GET /api/tasks http/1', 'GET /api/tasks/ http/1', 'GET /api/deliveries http/1', 'GET /api/deliveries/calendar http/1',
  'GET /api/deliveries/integrity http/1', 'POST /api/fleet/act http/1', `POST ${SESSION_OPEN_PATH} run/1`,
  'GET /api/session-groups leaders/1', 'GET /api/session-roles leaders/1', 'GET /api/checkin leaders/1', 'GET /api/checkin/defaults leaders/1',
  'GET /api/away leaders/1', 'GET /api/flows/waits leaders/1',
  'GET /api/plan-limits usage/1', 'GET /api/hardware-resources usage/1', 'GET /api/resources usage/1', 'GET /api/pricing usage/1',
  'GET /api/rates usage/1', 'GET /api/project-disks usage/1', 'GET /api/billing/plan-prices usage/1',
  'GET /api/accessibility settings/1', 'GET /api/notifications settings/1', 'GET /api/chat-harnesses settings/1',
  'GET /api/experimental settings/1', 'GET /api/fleet/skills settings/1',
]

const SERVER = join(import.meta.dir, '../..')
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sources(p, out)
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.testing.ts') && !name.includes('.generated.')) out.push(p)
  }
  return out
}
/** Every `/api/...` the server compares a pathname against: exact/prefix literals AND anchored route regexes. */
function appRoutes(): Set<string> {
  const out = new Set<string>()
  const re = /pathname\s*(?:===|\.startsWith\()\s*['`](\/api\/[A-Za-z0-9/_.-]*)['`]/g
  const rx = /\/\^(\\\/api\\\/[^\n]*?)\$\/[a-z]*(?:\.(?:exec|test)\(|\))/g
  for (const f of sources(SERVER)) {
    const text = readFileSync(f, 'utf8')
    for (const m of text.matchAll(re)) out.add(m[1]!)
    for (const m of text.matchAll(rx)) { const p = regexSample(m[1]!); if (p) out.add(p) }
  }
  return out
}

describe('T3 allowlist lint (default deny)', () => {
  test('REMOTE_ROUTES is exactly the reviewed list', () => {
    expect(REMOTE_ROUTES.map((r) => `${r.method} ${r.path} ${r.cap}`)).toEqual(PINNED)
  })
  const routes = appRoutes()
  test('the app has hundreds of routes and the scan finds them (a broken scan would prove nothing)', () => {
    expect(routes.size).toBeGreaterThan(150)
    for (const p of ['/api/vault', '/api/fleet', '/api/plan-limits', '/api/remote-viewers']) expect([...routes].some((r) => r === p || r.startsWith(`${p}/`) || r === `${p}/`)).toBe(true)
  })
  test('routes defined by an anchored regex are scanned too (not only `pathname ===`)', () => {
    for (const p of ['/api/tasks/x/evidence', '/api/harnesses/x/install', '/api/sessions/x/handoff-panel', '/api/accounts/roots/x/code', '/api/resources/queue/x']) expect(routes.has(p)).toBe(true)
  })
  test('every app route that is not on the list is unreachable by any method and scope (new routes start closed)', () => {
    const listed = new Set(REMOTE_ROUTES.map((r) => r.path))
    const open: string[] = []
    for (const p of routes) {
      if (listed.has(p) || REMOTE_ROUTES.some((r) => r.path.endsWith('/') && p.startsWith(r.path) && p.length > r.path.length && !p.slice(r.path.length).includes('/'))) continue
      for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) for (const s of ['read', 'interact'] as const) if (decide(m, p, { action: 'prompt' }, s).allow) open.push(`${m} ${p} ${s}`)
    }
    expect(open).toEqual([])
  })
  test('no dead entry: every listed path is a route this server really answers', () => {
    for (const r of REMOTE_ROUTES) {
      if (r.virtual) continue
      expect(routes.has(r.path) || [...routes].some((p) => r.path.endsWith('/') && p.startsWith(r.path))).toBe(true)
    }
  })
  test('the only writes are the composer verbs and session.open; nothing else is interact', () => {
    expect(REMOTE_ROUTES.filter((r) => r.method !== 'GET').map((r) => r.path)).toEqual(['/api/fleet/act', SESSION_OPEN_PATH])
    expect(REMOTE_ROUTES.filter((r) => r.scope === 'interact').map((r) => r.path)).toEqual(['/api/fleet/act', SESSION_OPEN_PATH])
  })
  test('NEVER wins over a list prefix, and approvals, vault, browser, files, credentials stay closed', () => {
    for (const p of ['/api/remote-viewers', '/api/remote-viewers/pair/confirm', '/api/vault/unlock', '/api/browser/navigate', '/api/fleet/stream', '/api/fleet/attachment', '/api/task-files/x', '/api/harness-providers', '/api/opencode/balance', '/api/memory', '/api/fleet/packs', '/api/billing/detect', '/api/config', '/api/accounts'])
      for (const m of ['GET', 'POST']) expect(decide(m, p, { action: 'prompt' }, 'interact').allow).toBe(false)
    for (const p of NEVER) expect(REMOTE_ROUTES.some((r) => r.path === p || r.path.startsWith(`${p}/`))).toBe(false)
  })
  test('the NEVER guard itself: a sub-path is covered, a sibling with a longer name is not; the must-close set is in it', () => {
    expect(neverCovers('/api/remote-viewers')).toBe(true)
    expect(neverCovers('/api/remote-viewers/pair/confirm')).toBe(true)
    expect(neverCovers('/api/fleet/artifact/x')).toBe(true)
    expect(neverCovers('/api/fleet/artifacts')).toBe(false)
    expect(neverCovers('/api/fleet')).toBe(false)
    for (const p of ['/api/vault', '/api/remote-viewers', '/api/browser', '/api/fleet/stream', '/api/fleet/terminal', '/api/fleet/input', '/api/accounts', '/api/harness-providers', '/api/opencode', '/api/memory', '/api/fleet/packs', '/api/backup', '/api/shell', '/api/fs'])
      expect(NEVER).toContain(p)
  })
  test('a write to a leaders/usage/settings page the Cloud table marks `*` is refused by the machine', () => {
    for (const [m, p] of [['POST', '/api/session-groups'], ['PUT', '/api/away'], ['POST', '/api/session-roles'], ['PUT', '/api/experimental'], ['POST', '/api/notifications'], ['POST', '/api/checkin']] as const)
      expect(decide(m, p, {}, 'interact').allow).toBe(false)
  })
})

// ── evt framing and the events topic ─────────────────────────────────────────────────────────────────────────────

function rig(stream: BoxPorts['stream']) {
  const sent: Record<string, any>[] = []
  const ports: BoxPorts = {
    local: { async fetch() { return { status: 200, headers: {}, body: new Uint8Array() } } },
    stream, remoteSessions: () => false, openSession: async () => ({ ok: false, code: 'invalid', reason: '' }), audit: () => {},
  }
  const box = new Box(ports, { viewerId: 'v', label: 'phone', scope: 'read' }, (m) => sent.push(m))
  const call = (m: unknown) => box.handle(new TextEncoder().encode(JSON.stringify(m)))
  return { sent, call, box }
}

describe('evt.data framing ({d, e?, lid?})', () => {
  test('evtData: d always; e only when named and not `message`; lid only when present', () => {
    expect(evtData({ d: '{}' })).toEqual({ d: '{}' })
    expect(evtData({ d: '{}', e: 'message' })).toEqual({ d: '{}' })
    expect(evtData({ d: '{"a":1}', e: 'delta', lid: '7' })).toEqual({ d: '{"a":1}', e: 'delta', lid: '7' })
    expect(evtData({ d: 'x', lid: '' })).toEqual({ d: 'x', lid: '' })
  })
  test('parseSseBlock reads event, id, multi-line data, CRLF and comments; no data → null', () => {
    expect(parseSseBlock('event: snapshot\ndata: {"seq":1}')).toEqual({ d: '{"seq":1}', e: 'snapshot' })
    expect(parseSseBlock('id: 42\r\ndata: a\r\ndata: b')).toEqual({ d: 'a\nb', lid: '42' })
    expect(parseSseBlock(': keepalive')).toBeNull()
    expect(parseSseBlock('event: ping')).toBeNull()
    expect(parseSseBlock('data:no-space')).toEqual({ d: 'no-space' })
  })
  test('a fleet subscription carries the SSE event names (snapshot/delta) — never flattened to message', async () => {
    const r = rig((path, on) => { expect(path).toBe('/api/fleet/events'); on({ d: '{"seq":1}', e: 'snapshot' }); on({ d: '{"seq":2}', e: 'delta', lid: '2' }); return () => {} })
    await r.call({ t: 'sub', id: 's1', topic: 'fleet' })
    expect(r.sent).toEqual([{ t: 'evt', id: 's1', data: { d: '{"seq":1}', e: 'snapshot' } }, { t: 'evt', id: 's1', data: { d: '{"seq":2}', e: 'delta', lid: '2' } }])
  })
  test('the events topic forwards only the allow-listed change signals', async () => {
    const names = ['connected', 'ping', 'change', 'data-patch', 'book', 'plan-limits', 'session-groups', 'away', 'flows', 'checkin', 'notification', 'something-new']
    let ended: () => void = () => {}
    const r = rig((path, on, end) => { expect(path).toBe('/api/events'); for (const e of names) on({ d: '{}', e }); on({ d: '{}' }); ended = end; return () => {} })
    await r.call({ t: 'sub', id: 'e1', topic: 'events' })
    // toStrictEqual: toEqual ignores a trailing `undefined`, which is exactly what an unnamed event (default `message`) leaves behind.
    expect(r.sent.length).toBe(7)
    expect(r.sent.map((m) => m.data.e)).toStrictEqual(['book', 'plan-limits', 'session-groups', 'away', 'flows', 'checkin', 'notification'])
    expect([...EVENT_TOPIC_NAMES].sort()).toEqual(['away', 'book', 'checkin', 'flows', 'notification', 'plan-limits', 'session-groups'])
    ended()
    expect(r.sent.at(-1)).toEqual({ t: 'evt', id: 'e1', end: true })
    expect(topicEventFilter('fleet')).toBeNull()
    expect(topicEventFilter('chat:x')).toBeNull()
  })
  test('a refused topic is {error} + end; other topics (terminal, data-stream) never open', async () => {
    const r = rig(() => { throw new Error('must not open') })
    for (const topic of ['terminal:x', 'data-stream', 'events:x', 'eventsx', '/api/events']) await r.call({ t: 'sub', id: topic, topic })
    expect(r.sent.every((m) => m.t === 'evt' && m.end === true && m.data?.error === 'not_allowed')).toBe(true)
  })
  test('loopbackStream turns a real SSE body into events with names and ids', async () => {
    const body = 'event: connected\ndata: {}\n\nevent: book\nid: 9\ndata: {}\n\n: comment\n\ndata: plain\n\n'
    const got: StreamEvent[] = []
    await new Promise<void>((resolve) => {
      loopbackStream('http://127.0.0.1:1', async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }))('/api/events', (e) => got.push(e), resolve)
    })
    expect(got).toEqual([{ d: '{}', e: 'connected' }, { d: '{}', e: 'book', lid: '9' }, { d: 'plain' }])
  })
  test('an event that never ends past MAX_SSE_PENDING ends the stream (byte ceiling), earlier events still delivered', async () => {
    const big = 'x'.repeat(MAX_SSE_PENDING + 10)
    let pulled = 0
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++
        if (pulled === 1) return c.enqueue(new TextEncoder().encode('event: book\ndata: {}\n\ndata: '))
        if (pulled > 50) return c.close() // a stream that kept going would be read here: the ceiling stops it first
        c.enqueue(new TextEncoder().encode(big))
      },
    })
    const got: StreamEvent[] = []
    await new Promise<void>((resolve) => {
      loopbackStream('http://127.0.0.1:1', async () => new Response(body))('/api/events', (e) => got.push(e), resolve)
    })
    expect(got).toEqual([{ d: '{}', e: 'book' }])
    expect(pulled).toBeLessThan(5)
  })
})
