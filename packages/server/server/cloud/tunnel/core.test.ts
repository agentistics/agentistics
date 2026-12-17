import { describe, expect, test } from 'bun:test'
import { acceptHandshake, ReplaySet } from './channel'
import { Box, parseSessionOpen, type BoxPorts, type SessionOpenOutcome } from './box'
import { cleanHeaders, decide, NEVER, REMOTE_ROUTES, SESSION_OPEN_PATH, topicPath } from './routes'
import { ViewerStore, ViewerStoreError } from './viewers'
import { backend, CH, machineSetup, memoryStore, OWNER } from './core.testing'
import { TestViewer } from './viewer.testing'
import { auditFrame, backoffMs, capacityFrame, parseIncoming } from './wire'

const UUID = '3b241101-e2bb-4255-8caf-4136c566a962'

async function approved(scope: 'read' | 'interact' = 'interact', userId = OWNER) {
  const m = await machineSetup()
  const viewer = await TestViewer.create(backend, 'viewer-1', userId, { id: m.identity.machineId, envelopePublicKey: m.identity.envelopePublicKey, workspaceId: m.identity.workspaceId })
  await m.viewers.add({ viewerId: 'viewer-1', userId, publicKey: viewer.key.publicKey, scope, label: 'phone', approvedAt: new Date().toISOString() })
  const deps = { backend, identity: m.identity, viewers: m.viewers, ownerUserId: OWNER, replay: new ReplaySet() }
  return { ...m, viewer, deps }
}

describe('routes (T3, default deny)', () => {
  test('a listed read route is allowed for read scope, a write one is not', () => {
    expect(decide('GET', '/api/fleet', undefined, 'read').allow).toBe(true)
    const w = decide('POST', '/api/fleet/act', { action: 'prompt', id: 'x', text: 'hi' }, 'read')
    expect(w.allow).toBe(false)
    expect(decide('POST', '/api/fleet/act', { action: 'prompt', id: 'x', text: 'hi' }, 'interact').allow).toBe(true)
  })
  test('only the chat verbs of /api/fleet/act pass, and never with host fields', () => {
    for (const action of ['terminal', 'task', 'deleteTask', 'kill', 'resume', 'forget', 'rename']) expect(decide('POST', '/api/fleet/act', { action }, 'interact').allow).toBe(false)
    expect(decide('POST', '/api/fleet/act', { action: 'prompt', asTask: {} }, 'interact').allow).toBe(false)
    expect(decide('POST', '/api/fleet/act', { action: 'approve', choice: 2 }, 'interact').allow).toBe(true)
    expect(decide('POST', '/api/fleet/act', { action: 'interrupt' }, 'interact').allow).toBe(true)
  })
  test('nothing in NEVER is reachable by any method, scope or sub-path', () => {
    for (const p of NEVER) for (const m of ['GET', 'POST', 'PUT', 'DELETE']) for (const s of ['read', 'interact'] as const) {
      expect(decide(m, p, { action: 'prompt' }, s).allow).toBe(false)
      expect(decide(m, `${p}/x`, { action: 'prompt' }, s).allow).toBe(false)
    }
  })
  test('traversal, encoded separators, absolute URLs and control characters are refused', () => {
    for (const p of ['/api/fleet/../vault', '/api/fleet/%2e%2e/x', '//evil.test/api/fleet', 'http://x/api/fleet', '/api/fleet\\x', '/api/fleet\n', '/api/tasks/a%2fb']) expect(decide('GET', p, undefined, 'read').allow).toBe(false)
  })
  test('an unlisted route is 404 and a wrong method 405', () => {
    expect(decide('GET', '/api/newly-added-route', undefined, 'interact')).toMatchObject({ allow: false, status: 404 })
    expect(decide('DELETE', '/api/fleet', undefined, 'interact')).toMatchObject({ allow: false, status: 405 })
  })
  test('every listed WRITE is a chat-capability route (never host power); host-class paths are READ pages only', async () => {
    const { routeCapability } = await import('../../capability-guard')
    for (const r of REMOTE_ROUTES) {
      if (r.virtual) continue
      const probe = r.path.endsWith('/') ? `${r.path}x` : r.path
      const cap = routeCapability(probe, r.method)
      // V1V.8: the read pages of the app (live, board, leaders, usage, settings) are host-class GETs by design;
      // the local guard still applies on the loopback call, so a profile that denies them denies them remotely too.
      if (r.method === 'GET') expect(r.scope).toBe('read')
      else expect(cap === 'localChat' || cap === null).toBe(true)
    }
  })
  test('topics: fleet, a chat id and the filtered app events only', () => {
    expect(topicPath('fleet', 'read')).toBe('/api/fleet/events')
    expect(topicPath('events', 'read')).toBe('/api/events')
    expect(topicPath('chat:abc', 'read')).toBe('/api/fleet/chat-stream?id=abc')
    expect(topicPath('chat:a/b', 'read')).toBeNull()
    expect(topicPath('terminal:abc', 'read')).toBeNull()
  })
  test('credentials never cross in headers', () => {
    expect(cleanHeaders({ Cookie: 'a=b', Authorization: 'x', 'content-type': 'application/json', 'X-Forwarded-For': '1.1.1.1', Host: 'h' })).toEqual({ 'content-type': 'application/json' })
  })
})

describe('approved viewers', () => {
  test('add / get / remove, sealed through the store', async () => {
    const store = memoryStore()
    const v = new ViewerStore(store)
    expect(await v.list()).toEqual([])
    await v.add({ viewerId: 'v1', userId: 'u1', publicKey: 'A'.repeat(60), scope: 'read', label: 'x', approvedAt: 'now' })
    expect((await new ViewerStore(store).get('v1'))?.scope).toBe('read')
    expect(await v.remove('v1')).toBe(true)
    expect(await v.remove('v1')).toBe(false)
  })
  test('a damaged file refuses instead of reading as empty', async () => {
    const store = memoryStore()
    store.files.set('cloud-viewers.sealed', new TextEncoder().encode('{nope'))
    await expect(new ViewerStore(store).list()).rejects.toBeInstanceOf(ViewerStoreError)
  })
  test('there is no network way in: the module offers add only as a method of the local store', async () => {
    const src = await Bun.file(new URL('./client.ts', import.meta.url)).text() + await Bun.file(new URL('./box.ts', import.meta.url)).text()
    expect(src).not.toMatch(/viewers\.add\(|\.add\(\{ viewerId/)
  })
})

describe('handshake (§4.1)', () => {
  test('an approved viewer completes it and both sides talk', async () => {
    const { viewer, deps } = await approved()
    const hs = await viewer.hs1(CH)
    const r = await acceptHandshake(deps, CH, { viewerId: 'viewer-1', userId: OWNER }, hs as unknown as Record<string, unknown>)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(await viewer.finish(CH, r.hs2)).toBe(true)
    const up = await viewer.seal(CH, { t: 'req', id: '1' })
    const plain = await r.channel.receive(up.n, up.box)
    expect(JSON.parse(new TextDecoder().decode(plain!))).toEqual({ t: 'req', id: '1' })
    const down = await r.channel.seal(new TextEncoder().encode(JSON.stringify({ t: 'res', id: '1' })))
    expect(await viewer.openBox(CH, down.n, down.box)).toEqual({ t: 'res', id: '1' })
  })
  test('no pin → not_approved (never trust on first use)', async () => {
    const m = await machineSetup()
    const v = await TestViewer.create(backend, 'stranger', OWNER, { id: 'machine-1', envelopePublicKey: m.identity.envelopePublicKey, workspaceId: m.identity.workspaceId })
    const r = await acceptHandshake({ backend, identity: m.identity, viewers: m.viewers, ownerUserId: OWNER, replay: new ReplaySet() }, CH, { viewerId: 'stranger', userId: OWNER }, (await v.hs1(CH)) as never)
    expect(r).toEqual({ ok: false, refuse: 'not_approved' })
  })
  test('the Cloud substituting a key (same id, other key) is refused', async () => {
    const { deps, identity } = await approved()
    const evil = await TestViewer.create(backend, 'viewer-1', OWNER, { id: 'machine-1', envelopePublicKey: identity.envelopePublicKey, workspaceId: 'ws-1' })
    const r = await acceptHandshake(deps, CH, { viewerId: 'viewer-1', userId: OWNER }, (await evil.hs1(CH)) as never)
    expect(r).toEqual({ ok: false, refuse: 'not_approved' })
  })
  test('another person\'s viewer is refused (personal machine = its owner only)', async () => {
    const { viewer, deps } = await approved('interact', 'user-other')
    const r = await acceptHandshake(deps, CH, { viewerId: 'viewer-1', userId: 'user-other' }, (await viewer.hs1(CH)) as never)
    expect(r).toEqual({ ok: false, refuse: 'consent_required' })
  })
  test('a `from.userId` the Cloud made up does not match the approval', async () => {
    const { viewer, deps } = await approved()
    const r = await acceptHandshake(deps, CH, { viewerId: 'viewer-1', userId: 'someone-else' }, (await viewer.hs1(CH)) as never)
    expect(r).toEqual({ ok: false, refuse: 'not_approved' })
  })
  test('a replayed hs1 is refused', async () => {
    const { viewer, deps } = await approved()
    const hs = await viewer.hs1(CH)
    expect((await acceptHandshake(deps, CH, { viewerId: 'viewer-1', userId: OWNER }, hs as never)).ok).toBe(true)
    expect(await acceptHandshake(deps, CH, { viewerId: 'viewer-1', userId: OWNER }, hs as never)).toEqual({ ok: false, refuse: 'not_approved' })
  })
  test('a spliced channel id (the sealed ch differs from the frame) is refused', async () => {
    const { viewer, deps } = await approved()
    const hs = await viewer.hs1('BBBBBBBBBBBBBBBBBBBBBB')
    expect(await acceptHandshake(deps, CH, { viewerId: 'viewer-1', userId: OWNER }, hs as never)).toEqual({ ok: false, refuse: 'not_approved' })
  })
  test('another workspace\'s envelope is refused (instance id)', async () => {
    const { viewer, deps } = await approved()
    const hs = await viewer.hs1(CH, {}, { instanceId: 'agentistics-cloud:other' })
    expect(await acceptHandshake(deps, CH, { viewerId: 'viewer-1', userId: OWNER }, hs as never)).toEqual({ ok: false, refuse: 'not_approved' })
  })
  test('an unknown proto answers upgrade_required, from the machine', async () => {
    const { viewer, deps } = await approved()
    const hs = await viewer.hs1(CH, { proto: 'agentistics-tunnel/9.9' })
    expect(await acceptHandshake(deps, CH, { viewerId: 'viewer-1', userId: OWNER }, hs as never)).toEqual({ ok: false, refuse: 'upgrade_required' })
  })
  test('data: a dropped, reordered, replayed or altered frame is detected', async () => {
    const { viewer, deps } = await approved()
    const r = await acceptHandshake(deps, CH, { viewerId: 'viewer-1', userId: OWNER }, (await viewer.hs1(CH)) as never)
    if (!r.ok) throw new Error('hs')
    await viewer.finish(CH, r.hs2)
    const a = await viewer.seal(CH, { t: 'a' }); const b = await viewer.seal(CH, { t: 'b' }); const c = await viewer.seal(CH, { t: 'c' })
    expect(await r.channel.receive(b.n, b.box)).toBeNull() // skipped a
    expect(await r.channel.receive(a.n, a.box)).not.toBeNull()
    expect(await r.channel.receive(a.n, a.box)).toBeNull() // replay
    const flipped = Buffer.from(b.box, 'base64'); flipped[0]! ^= 1
    expect(await r.channel.receive(b.n, flipped.toString('base64'))).toBeNull()
    expect(await r.channel.receive(b.n, b.box)).not.toBeNull()
    void c
  })
  test('QA: the same frame opened twice at once is accepted at most once', async () => {
    const { viewer, deps } = await approved()
    const r = await acceptHandshake(deps, CH, { viewerId: 'viewer-1', userId: OWNER }, (await viewer.hs1(CH)) as never)
    if (!r.ok) throw new Error('hs')
    await viewer.finish(CH, r.hs2)
    const a = await viewer.seal(CH, { t: 'a' })
    const got = await Promise.all([r.channel.receive(a.n, a.box), r.channel.receive(a.n, a.box)])
    expect(got.filter((x) => x !== null)).toHaveLength(1)
  })
  test('QA: the machine and an independent viewer derive the same keys both ways (m2v opens on the viewer)', async () => {
    const { viewer, deps } = await approved()
    const r = await acceptHandshake(deps, CH, { viewerId: 'viewer-1', userId: OWNER }, (await viewer.hs1(CH)) as never)
    if (!r.ok) throw new Error('hs')
    expect(await viewer.finish(CH, r.hs2)).toBe(true)
    const out = await r.channel.seal(new TextEncoder().encode(JSON.stringify({ t: 'res', id: 'x' })))
    expect(await viewer.openBox(CH, out.n, out.box)).toEqual({ t: 'res', id: 'x' })
  })
  test('the relay sees ciphertext only: the box does not contain the plaintext', async () => {
    const { viewer, deps } = await approved()
    const r = await acceptHandshake(deps, CH, { viewerId: 'viewer-1', userId: OWNER }, (await viewer.hs1(CH)) as never)
    if (!r.ok) throw new Error('hs')
    const sealed = await r.channel.seal(new TextEncoder().encode('SECRET-PLAINTEXT-MARKER'))
    expect(JSON.stringify(sealed)).not.toContain('SECRET-PLAINTEXT-MARKER')
    expect(Buffer.from(sealed.box, 'base64').includes(Buffer.from('SECRET-PLAINTEXT-MARKER'))).toBe(false)
    expect(JSON.stringify(r.hs2)).not.toContain('"eM"')
  })
})

describe('inside the box', () => {
  function rig(scope: 'read' | 'interact', over: Partial<BoxPorts> = {}) {
    const sent: Record<string, unknown>[] = []
    const audits: unknown[] = []
    const opened: unknown[] = []
    const ports: BoxPorts = {
      local: { async fetch(method, path) { return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ method, path })) } } },
      stream: () => () => {},
      remoteSessions: () => true,
      openSession: async (req) => { opened.push(req); return { ok: true, sessionId: 's1', harness: req.harness, model: 'm', permissionMode: 'ask', clamped: false, state: 'working' } },
      audit: (o, e) => audits.push({ o, ...e }),
      ...over,
    }
    const box = new Box(ports, { viewerId: 'viewer-1', label: 'phone', scope, userId: 'u1', ownerUserId: 'u1' }, (m) => sent.push(m))
    const call = (m: unknown) => box.handle(new TextEncoder().encode(JSON.stringify(m)))
    const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64')
    return { sent, audits, opened, call, b64, box }
  }
  const open = (extra: Record<string, unknown> = {}) => ({ idempotencyKey: UUID, projectId: 'p1', harness: 'claude', ...extra })

  test('a read forwards to the local API with the viewer\'s headers cleaned', async () => {
    const r = rig('read')
    await r.call({ t: 'req', id: '1', method: 'GET', path: '/api/fleet?x=1', headers: { cookie: 'a' } })
    expect(r.sent[0]).toMatchObject({ t: 'res', id: '1', status: 200, more: false })
    expect(JSON.parse(Buffer.from(r.sent[0]!.body as string, 'base64').toString())).toEqual({ method: 'GET', path: '/api/fleet?x=1' })
  })
  test('a route off the list never reaches the local API', async () => {
    let hit = 0
    const r = rig('interact', { local: { async fetch() { hit++; return { status: 200, headers: {}, body: new Uint8Array() } } } })
    await r.call({ t: 'req', id: '1', method: 'GET', path: '/api/vault/items' })
    expect(r.sent[0]).toMatchObject({ status: 404 })
    expect(hit).toBe(0)
  })
  test('a big answer is chunked under the frame ceiling', async () => {
    const big = new Uint8Array(500_000).fill(97)
    const r = rig('read', { local: { async fetch() { return { status: 200, headers: {}, body: big } } } })
    await r.call({ t: 'req', id: '1', method: 'GET', path: '/api/pricing' }) // not a viewer-text path: those are parsed (and refused when not JSON)
    expect(r.sent[0]).toMatchObject({ t: 'res', more: true })
    const chunks = r.sent.filter((m) => m.t === 'chunk')
    expect(chunks.at(-1)!.end).toBe(true)
    expect(chunks.reduce((n, c) => n + Buffer.from(c.data as string, 'base64').length, 0)).toBe(500_000)
    for (const m of r.sent) expect(JSON.stringify(m).length).toBeLessThan(192_512)
  })
  test('session.open: owner interact opens, answers 201 and audits without content', async () => {
    const r = rig('interact')
    await r.call({ t: 'req', id: '1', method: 'POST', path: SESSION_OPEN_PATH, body: r.b64(open({ prompt: 'secret prompt' })) })
    expect(r.sent[0]).toMatchObject({ status: 201 })
    expect(r.audits).toEqual([{ o: 'opened', harness: 'claude' }])
    expect(JSON.stringify(r.audits)).not.toContain('secret prompt')
  })
  test('session.open by a read-scope viewer is refused not_allowed and audited', async () => {
    const r = rig('read')
    await r.call({ t: 'req', id: '1', method: 'POST', path: SESSION_OPEN_PATH, body: r.b64(open()) })
    expect(r.sent[0]).toMatchObject({ status: 403 })
    expect(r.opened).toHaveLength(0)
    expect(r.audits).toEqual([{ o: 'refused', code: 'not_allowed' }])
  })
  test('session.open: the switch off refuses and leaves reading alone', async () => {
    const r = rig('interact', { remoteSessions: () => false })
    await r.call({ t: 'req', id: '1', method: 'POST', path: SESSION_OPEN_PATH, body: r.b64(open()) })
    expect(r.sent[0]).toMatchObject({ status: 403 })
    expect(r.audits).toEqual([{ o: 'refused', code: 'remote_sessions_off', harness: 'claude' }])
    await r.call({ t: 'req', id: '2', method: 'GET', path: '/api/fleet' })
    expect(r.sent[1]).toMatchObject({ status: 200 })
  })
  test('session.open: a closed body — cwd, command, account, env, vault ref → invalid', async () => {
    for (const extra of [{ cwd: '/' }, { command: 'rm -rf' }, { account: 'x' }, { env: {} }, { prompt: 1 }, { permissionMode: 'root' }, { projectId: '../x' }, { attachments: [{ name: '../a', mime: 'x', data: 'AA==' }] }]) {
      const r = rig('interact')
      await r.call({ t: 'req', id: '1', method: 'POST', path: SESSION_OPEN_PATH, body: r.b64(open(extra)) })
      expect(r.sent[0]).toMatchObject({ status: 400 })
      expect(r.opened).toHaveLength(0)
    }
    expect(parseSessionOpen(open())).not.toBeNull()
  })
  test('session.open: every refusal of the runner maps to its status and is audited', async () => {
    const cases: [SessionOpenOutcome, number][] = [
      [{ ok: false, code: 'unknown_project', reason: 'r' }, 404], [{ ok: false, code: 'harness_missing', reason: 'r' }, 422],
      [{ ok: false, code: 'busy', reason: 'r' }, 429], [{ ok: false, code: 'not_allowed', reason: 'r' }, 403],
    ]
    for (const [out, status] of cases) {
      const r = rig('interact', { openSession: async () => out })
      await r.call({ t: 'req', id: '1', method: 'POST', path: SESSION_OPEN_PATH, body: r.b64(open()) })
      expect(r.sent[0]).toMatchObject({ status })
      expect(r.audits[0]).toMatchObject({ o: 'refused', code: (out as { code: string }).code })
    }
  })
  test('session.open: the same idempotency key answers the same, and opens once', async () => {
    const r = rig('interact')
    for (const id of ['1', '2']) await r.call({ t: 'req', id, method: 'POST', path: SESSION_OPEN_PATH, body: r.b64(open()) })
    expect(r.opened).toHaveLength(1)
    expect(r.sent[1]!.body).toEqual(r.sent[0]!.body)
  })
  test('sub: only an allowed topic opens a stream; unsub stops it', async () => {
    let stopped = 0
    const r = rig('read', { stream: (path, on) => { on({ d: 'hello' }); return () => { stopped++ } } })
    await r.call({ t: 'sub', id: 's1', topic: 'chat:abc' })
    expect(r.sent[0]).toMatchObject({ t: 'evt', id: 's1', data: { d: 'hello' } })
    await r.call({ t: 'sub', id: 's2', topic: 'terminal:abc' })
    expect(r.sent[1]).toMatchObject({ t: 'evt', id: 's2', end: true })
    await r.call({ t: 'unsub', id: 's1' })
    expect(stopped).toBe(1)
  })
})

describe('wire', () => {
  test('backoff is exponential up to 60 s with full jitter', () => {
    expect(backoffMs(0, () => 0.999)).toBeLessThanOrEqual(1000)
    expect(backoffMs(3, () => 0.999)).toBeGreaterThan(4000)
    expect(backoffMs(30, () => 0.999)).toBeLessThanOrEqual(60_000)
    expect(backoffMs(5, () => 0)).toBe(1)
  })
  test('capacity carries the 1.1 fields only for a 1.1 Cloud; audit only for 1.1 and a refusal always names a code', () => {
    const c = { slotsTotal: 2, slotsUsed: 0, queueDepth: 0, oldestWaitS: 0, basis: 'ram' as const, measuredAt: 'x', harnesses: ['claude'], remoteSessions: true }
    expect(capacityFrame(c, '1.0.0')).not.toHaveProperty('harnesses')
    expect(capacityFrame(c, '1.1.0')).toHaveProperty('harnesses')
    expect(auditFrame(CH, 'opened', {}, '1.0.0')).toBeNull()
    expect(auditFrame(CH, 'refused', {}, '1.1.0')).toMatchObject({ code: 'invalid' })
    expect(auditFrame(CH, 'opened', { harness: 'Bad Harness!' }, '1.1.0')).not.toHaveProperty('harness')
  })
  test('unknown frame types are ignored, bad known ones rejected', () => {
    expect(parseIncoming('{"t":"future","x":1}')).toEqual({ ok: 'ignored' })
    expect(parseIncoming('{"t":"data","ch":"short","n":0,"box":"AAAA"}')).toMatchObject({ ok: false })
  })
})
