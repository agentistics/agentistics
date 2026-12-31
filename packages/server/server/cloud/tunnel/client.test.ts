import { describe, expect, test } from 'bun:test'
import { TunnelClient, type SocketLike, type TunnelDeps } from './client'
import { TestViewer } from './viewer.testing'
import { backend, CH, machineSetup, OWNER } from './core.testing'
import { backoffMs, parseIncoming } from './wire'

class FakeSocket implements SocketLike {
  sent: Record<string, any>[] = []
  closedWith: number | null = null
  onopen: (() => void) | null = null
  onmessage: ((d: string | Uint8Array) => void) | null = null
  onclose: ((c: number, r: string) => void) | null = null
  onerror: (() => void) | null = null
  send(d: string) { this.sent.push(JSON.parse(d)) }
  close(code = 1000) { this.closedWith = code; queueMicrotask(() => this.onclose?.(code, '')) }
  // the relay's side
  open() { this.onopen?.() }
  push(frame: unknown) { this.onmessage?.(JSON.stringify(frame)) }
  drop(code = 1006) { this.onclose?.(code, '') }
  of(t: string) { return this.sent.filter((f) => f.t === t) }
}

const welcome = (over: Record<string, unknown> = {}) => ({ t: 'welcome', contract: '1.1.0', min: '1.0.0', maxFrameBytes: 262144, heartbeatS: 20, drainAtS: 3300, ...over })
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
const until = async (fn: () => boolean, ms = 2000) => { const t = Date.now() + ms; while (!fn()) { if (Date.now() > t) throw new Error('timeout'); await tick(2) } }

async function rig(over: Partial<TunnelDeps> = {}) {
  const m = await machineSetup()
  const sockets: FakeSocket[] = []
  const delays: number[] = []
  const calls: string[] = []
  let timers: { fn: () => void; ms: number }[] = []
  const probes: { status: number; body: Record<string, unknown> }[] = []
  const client = new TunnelClient({
    cloudUrl: 'https://cloud.example', identity: m.identity, ownerUserId: OWNER, backend, viewers: m.viewers,
    connect: () => { const s = new FakeSocket(); sockets.push(s); return s },
    upgradeHeaders: async () => ({ authorization: 'DPoP t', dpop: 'p' }),
    probe: async () => probes.shift() ?? { status: 400, body: {} },
    ports: {
      local: { async fetch(method, path) { calls.push(`${method} ${path}`); return { status: 200, headers: {}, body: new TextEncoder().encode('{}') } } },
      stream: () => () => {}, remoteSessions: () => true,
      openSession: async (r) => ({ ok: true, sessionId: 's', harness: r.harness, model: 'm', permissionMode: 'ask', clamped: false, state: 'x' }),
    },
    agent: 'agentop/test',
    backoff: (n) => { delays.push(n); return 5 },
    blockedRetryMs: 60_000,
    setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); if (ms <= 50) setTimeout(() => { if (timers.includes(t)) { timers = timers.filter((x) => x !== t); fn() } }, ms); return t },
    clearTimer: (t) => { timers = timers.filter((x) => x !== t) },
    ...over,
  })
  const connect = async (s = sockets.at(-1)!, w = welcome()) => { s.open(); s.push(w); await tick() }
  return { client, sockets, delays, calls, probes, m, connect, timers: () => timers }
}

async function withChannel(r: Awaited<ReturnType<typeof rig>>, scope: 'read' | 'interact' = 'interact') {
  const viewer = await TestViewer.create(backend, 'viewer-1', OWNER, { id: r.m.identity.machineId, envelopePublicKey: r.m.identity.envelopePublicKey, workspaceId: r.m.identity.workspaceId })
  await r.m.viewers.add({ viewerId: 'viewer-1', userId: OWNER, publicKey: viewer.key.publicKey, scope, label: 'p', approvedAt: 'x' })
  const s = r.sockets.at(-1)!
  s.push({ t: 'open', ch: CH, from: { viewerId: 'viewer-1', userId: OWNER }, hs: await viewer.hs1(CH) })
  await until(() => s.of('accept').length + s.of('refuse').length > 0)
  const acc = s.of('accept')[0]
  if (acc) await viewer.finish(CH, acc.hs)
  return { viewer, s }
}

describe('connection', () => {
  test('says hello with the contract and caps, then reports connected; capacity only 1.1', async () => {
    const r = await rig({ capacity: () => ({ slotsTotal: 1, slotsUsed: 0, queueDepth: 0, oldestWaitS: 0, basis: 'ram', measuredAt: 'x', harnesses: ['claude'] }) })
    r.client.start()
    await until(() => r.sockets.length === 1)
    r.sockets[0]!.open()
    expect(r.sockets[0]!.sent[0]).toMatchObject({ t: 'hello', contract: '1.6.0', agent: 'agentop/test', caps: ['http/1', 'events/1', 'run/1', 'leaders/1', 'usage/1', 'settings/1'] })
    r.sockets[0]!.push(welcome({ contract: '1.0.0' }))
    await until(() => r.sockets[0]!.of('capacity').length === 1)
    expect(r.sockets[0]!.of('capacity')[0]).not.toHaveProperty('harnesses')
    expect(r.client.status().state).toBe('connected')
    r.client.stop()
  })
  test('backoff grows across failures and resets after a welcome', async () => {
    const r = await rig()
    r.client.start()
    for (let i = 0; i < 3; i++) { await until(() => r.sockets.length === i + 1); r.sockets[i]!.drop() }
    await until(() => r.sockets.length === 4)
    expect(r.delays).toEqual([0, 1, 2])
    await r.connect()
    r.sockets[3]!.drop(1006)
    await until(() => r.sockets.length === 5)
    expect(r.delays.at(-1)).toBe(0)
    r.client.stop()
  })
  test('the default backoff really waits: ≥ 1 ms and growing to 60 s (not a tight loop)', () => {
    for (let n = 0; n < 8; n++) expect(backoffMs(n, () => 0.5)).toBeGreaterThan(0)
    expect(backoffMs(6, () => 0.99)).toBeGreaterThan(backoffMs(1, () => 0.99))
  })
  test('4503 reconnects at once without counting a failure', async () => {
    const r = await rig()
    r.client.start()
    await until(() => r.sockets.length === 1)
    await r.connect()
    r.sockets[0]!.drop(4503)
    await until(() => r.sockets.length === 2)
    expect(r.delays).toEqual([])
    r.client.stop()
  })
  test('a binary frame ends the socket', async () => {
    const r = await rig()
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    r.sockets[0]!.onmessage?.(new Uint8Array([1]))
    expect(r.sockets[0]!.closedWith).toBe(4400)
    r.client.stop()
  })
  test('stop closes the socket and says bye to every channel', async () => {
    const r = await rig()
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    const { s } = await withChannel(r)
    r.client.stop()
    expect(s.of('close')[0]).toMatchObject({ ch: CH, code: 'bye' })
    expect(r.client.status().state).toBe('off')
  })
})

describe('version gate (§6)', () => {
  test('a welcome whose min is above this build blocks, says update, and stops dialling fast', async () => {
    const r = await rig()
    r.client.start(); await until(() => r.sockets.length === 1)
    await r.connect(r.sockets[0], welcome({ min: '9.0.0' }))
    await tick(30)
    expect(r.client.status().state).toBe('blocked')
    expect(r.client.status().lastError).toContain('Update agentistics')
    expect(r.sockets.length).toBe(1)
    r.client.stop()
  })
  test('error upgrade_required (4426) blocks with the Cloud\'s sentence', async () => {
    const r = await rig()
    r.client.start(); await until(() => r.sockets.length === 1)
    r.sockets[0]!.open()
    r.sockets[0]!.push({ t: 'error', code: 'upgrade_required', min: '2.0.0', reason: 'Update agentistics to 2.0.0' })
    r.sockets[0]!.drop(4426)
    await tick(30)
    expect(r.client.status().state).toBe('blocked')
    expect(r.client.status().lastError).toContain('Update agentistics')
    expect(r.sockets.length).toBe(1)
    r.client.stop()
  })
  test('a 426 before the upgrade (found by the probe) blocks instead of retrying in a loop', async () => {
    const r = await rig()
    r.probes.push({ status: 426, body: { error: 'upgrade_required', min: '1.2.0' } })
    r.client.start(); await until(() => r.sockets.length === 1)
    r.sockets[0]!.drop(1006) // never opened
    await until(() => r.client.status().state === 'blocked')
    expect(r.client.status().lastError).toContain('1.2.0')
    await tick(30)
    expect(r.sockets.length).toBe(1)
    r.client.stop()
  })
  test('a 403 flow_disabled before the upgrade says remote access is off', async () => {
    const r = await rig()
    r.probes.push({ status: 403, body: { error: 'flow_disabled' } })
    r.client.start(); await until(() => r.sockets.length === 1)
    r.sockets[0]!.drop(1006)
    await until(() => r.client.status().state === 'blocked')
    expect(r.client.status().lastError).toContain('Remote access is switched off')
    r.client.stop()
  })
})

describe('channels', () => {
  test('an unapproved viewer is refused with not_approved over the relay', async () => {
    const r = await rig()
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    const v = await TestViewer.create(backend, 'ghost', OWNER, { id: r.m.identity.machineId, envelopePublicKey: r.m.identity.envelopePublicKey, workspaceId: 'ws-1' })
    r.sockets[0]!.push({ t: 'open', ch: CH, from: { viewerId: 'ghost', userId: OWNER }, hs: await v.hs1(CH) })
    await until(() => r.sockets[0]!.of('refuse').length === 1)
    expect(r.sockets[0]!.of('refuse')[0]).toMatchObject({ code: 'not_approved' })
    expect(r.client.status().viewers).toBe(0)
    r.client.stop()
  })
  test('a hostile relay: a replayed hs1 on a new channel is refused', async () => {
    const r = await rig()
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    const viewer = await TestViewer.create(backend, 'viewer-1', OWNER, { id: r.m.identity.machineId, envelopePublicKey: r.m.identity.envelopePublicKey, workspaceId: 'ws-1' })
    await r.m.viewers.add({ viewerId: 'viewer-1', userId: OWNER, publicKey: viewer.key.publicKey, scope: 'interact', label: 'p', approvedAt: 'x' })
    const s = r.sockets[0]!
    const hs = await viewer.hs1(CH)
    s.push({ t: 'open', ch: CH, from: { viewerId: 'viewer-1', userId: OWNER }, hs })
    await until(() => s.of('accept').length === 1)
    s.push({ t: 'open', ch: CH, from: { viewerId: 'viewer-1', userId: OWNER }, hs })
    await until(() => s.of('refuse').length === 1)
    expect(s.of('refuse')[0]).toMatchObject({ code: 'busy' })
    s.push({ t: 'open', ch: 'BBBBBBBBBBBBBBBBBBBBBB', from: { viewerId: 'viewer-1', userId: OWNER }, hs })
    await until(() => s.of('refuse').length === 2)
    expect(s.of('refuse')[1]).toMatchObject({ code: 'not_approved' })
    r.client.stop()
  })
  test('a hostile relay: data out of order or altered closes the channel with integrity', async () => {
    const r = await rig()
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    const { viewer, s } = await withChannel(r)
    const skipped = await viewer.seal(CH, { t: 'req', id: '1', method: 'GET', path: '/api/fleet' }, 5)
    s.push({ t: 'data', ch: CH, n: skipped.n, box: skipped.box })
    await until(() => s.of('close').length === 1)
    expect(s.of('close')[0]).toMatchObject({ code: 'integrity' })
    expect(r.calls).toEqual([])
    expect(r.client.status().viewers).toBe(0)
    r.client.stop()
  })
  test('an ack ahead of what was sent closes with integrity', async () => {
    const r = await rig()
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    const { s } = await withChannel(r)
    s.push({ t: 'ack', ch: CH, n: 40 })
    await until(() => s.of('close').length === 1)
    expect(s.of('close')[0]).toMatchObject({ code: 'integrity' })
    r.client.stop()
  })
  test('a request on the channel reaches the local API and the reply is sealed and counted', async () => {
    const r = await rig()
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    const { viewer, s } = await withChannel(r)
    const q = await viewer.seal(CH, { t: 'req', id: '1', method: 'GET', path: '/api/fleet' })
    s.push({ t: 'data', ch: CH, n: q.n, box: q.box })
    await until(() => s.of('data').length === 1)
    expect(s.of('ack')[0]).toMatchObject({ n: 0 })
    expect(await viewer.openBox(CH, 0, s.of('data')[0]!.box)).toMatchObject({ t: 'res', id: '1', status: 200 })
    r.client.stop()
  })
  test('flow control: no more than 64 unacknowledged data frames', async () => {
    const r = await rig({ ports: {
      local: { async fetch() { return { status: 200, headers: {}, body: new Uint8Array() } } },
      stream: (_p, on) => { for (let i = 0; i < 100; i++) on({ d: `e${i}` }); return () => {} }, remoteSessions: () => true,
      openSession: async () => ({ ok: false, code: 'invalid', reason: '' }),
    } })
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    const { viewer, s } = await withChannel(r)
    const q = await viewer.seal(CH, { t: 'sub', id: 'a', topic: 'chat:abc' })
    s.push({ t: 'data', ch: CH, n: q.n, box: q.box })
    await tick(100)
    expect(s.of('data').length).toBe(64)
    s.push({ t: 'ack', ch: CH, n: 63 })
    await until(() => s.of('data').length === 100)
    r.client.stop()
  })
  test('an event too large for one frame reaches the viewer as {truncated}, and is counted; nothing is dropped silently', async () => {
    const big = 'x'.repeat(200_000)
    const r = await rig({ ports: {
      local: { async fetch() { return { status: 200, headers: {}, body: new Uint8Array() } } },
      stream: (_p, on) => { on({ d: big, e: 'snapshot', lid: '3' }); on({ d: '{"ok":1}', e: 'delta' }); return () => {} }, remoteSessions: () => true,
      openSession: async () => ({ ok: false, code: 'invalid', reason: '' }),
    } })
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    const { viewer, s } = await withChannel(r)
    const q = await viewer.seal(CH, { t: 'sub', id: 'a', topic: 'chat:abc' })
    s.push({ t: 'data', ch: CH, n: q.n, box: q.box })
    await until(() => s.of('data').length === 2)
    expect(await viewer.openBox(CH, 0, s.of('data')[0]!.box)).toStrictEqual({ t: 'evt', id: 'a', data: { truncated: true, size: big.length, e: 'snapshot', lid: '3' } })
    expect(await viewer.openBox(CH, 1, s.of('data')[1]!.box)).toStrictEqual({ t: 'evt', id: 'a', data: { d: '{"ok":1}', e: 'delta' } })
    expect(r.client.status().truncatedEvents).toBe(1)
    expect(r.client.status().droppedOversize).toBe(0)
    r.client.stop()
  })
  test('the frame ceiling holds at the client too: an oversized message is not sent, and the count says so', async () => {
    const r = await rig({ ports: {
      local: { async fetch() { return { status: 200, headers: { 'x-big': 'a'.repeat(200_000) }, body: new Uint8Array() } } },
      stream: () => () => {}, remoteSessions: () => true,
      openSession: async () => ({ ok: false, code: 'invalid', reason: '' }),
    } })
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    const { viewer, s } = await withChannel(r)
    const q = await viewer.seal(CH, { t: 'req', id: '1', method: 'GET', path: '/api/fleet' })
    s.push({ t: 'data', ch: CH, n: q.n, box: q.box })
    await until(() => r.client.status().droppedOversize === 1)
    expect(s.of('data').length).toBe(0)
    expect(r.client.status().lastError).not.toBeNull()
    r.client.stop()
  })
  test('an idle channel is closed', async () => {
    const r = await rig({ idleChannelMs: 20 })
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    const { s } = await withChannel(r)
    await until(() => s.of('close').length === 1)
    expect(s.of('close')[0]).toMatchObject({ code: 'idle' })
    r.client.stop()
  })
  test('a viewer removed locally loses its channel at once', async () => {
    const r = await rig()
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    const { s } = await withChannel(r)
    await r.client.revoke('viewer-1')
    expect(s.of('close')[0]).toMatchObject({ code: 'revoked' })
    expect(r.client.status().viewers).toBe(0)
    r.client.stop()
  })
})

describe('audit frames', () => {
  const openBody = (n: number) => Buffer.from(JSON.stringify({ idempotencyKey: `3b241101-e2bb-4255-8caf-4136c566a9${String(n).padStart(2, '0')}`, projectId: 'p', harness: 'claude' })).toString('base64')
  test('one per session.open, content-free; none for a 1.0 Cloud; capped at 30 a minute', async () => {
    const r = await rig()
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    const { viewer, s } = await withChannel(r)
    for (let i = 0; i < 35; i++) {
      const q = await viewer.seal(CH, { t: 'req', id: `r${i}`, method: 'POST', path: '/api/remote/session-open', body: openBody(i) })
      s.push({ t: 'data', ch: CH, n: q.n, box: q.box })
    }
    await until(() => s.of('audit').length >= 30)
    await tick(100)
    expect(s.of('audit').length).toBe(30)
    expect(s.of('audit')[0]).toEqual({ t: 'audit', ch: CH, event: 'session.open', outcome: 'opened', harness: 'claude' })
    r.client.stop()

    const old = await rig()
    old.client.start(); await until(() => old.sockets.length === 1); await old.connect(old.sockets[0], welcome({ contract: '1.0.0' }))
    const c = await withChannel(old)
    const q = await c.viewer.seal(CH, { t: 'req', id: 'x', method: 'POST', path: '/api/remote/session-open', body: openBody(1) })
    c.s.push({ t: 'data', ch: CH, n: q.n, box: q.box })
    await until(() => c.s.of('data').length === 1)
    expect(c.s.of('audit')).toHaveLength(0)
    old.client.stop()
  })
})

describe('drain (make before break)', () => {
  test('the replacement says hello and is welcomed before the old socket is closed; channels live on the old one', async () => {
    const r = await rig()
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    const { viewer, s: old } = await withChannel(r)
    old.push({ t: 'drain', inS: 300 })
    await until(() => r.sockets.length === 2)
    expect(old.closedWith).toBeNull()
    // The old channel still works on the old socket until the Cloud ends it.
    const q = await viewer.seal(CH, { t: 'req', id: '1', method: 'GET', path: '/api/fleet' })
    old.push({ t: 'data', ch: CH, n: q.n, box: q.box })
    await until(() => old.of('data').length === 1)
    await r.connect(r.sockets[1])
    expect(r.client.status().state).toBe('connected')
    // The channel closes → the drained socket is let go.
    old.push({ t: 'close', ch: CH, code: 'bye' })
    await until(() => old.closedWith === 1000)
    expect(r.sockets.length).toBe(2)
    r.client.stop()
  })
})

describe('QA: frames that arrive together', () => {
  test('two data frames pushed back to back are both served, in order (no false integrity close)', async () => {
    const r = await rig()
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    const { viewer, s } = await withChannel(r)
    const a = await viewer.seal(CH, { t: 'req', id: '1', method: 'GET', path: '/api/fleet' })
    const b = await viewer.seal(CH, { t: 'req', id: '2', method: 'GET', path: '/api/fleet/closed' })
    s.push({ t: 'data', ch: CH, n: a.n, box: a.box })
    s.push({ t: 'data', ch: CH, n: b.n, box: b.box })
    await until(() => s.of('data').length === 2)
    expect(s.of('close')).toHaveLength(0)
    expect(s.of('ack').map((x) => x.n)).toEqual([0, 1])
    expect(r.calls).toEqual(['GET /api/fleet', 'GET /api/fleet/closed'])
    r.client.stop()
  })
  test('a data frame the relay replays at once is acted on ONCE and ends the channel', async () => {
    const r = await rig()
    r.client.start(); await until(() => r.sockets.length === 1); await r.connect()
    const { viewer, s } = await withChannel(r)
    const a = await viewer.seal(CH, { t: 'req', id: '1', method: 'GET', path: '/api/fleet' })
    s.push({ t: 'data', ch: CH, n: a.n, box: a.box })
    s.push({ t: 'data', ch: CH, n: a.n, box: a.box })
    await until(() => s.of('close').length === 1)
    await tick(30)
    expect(s.of('close')[0]).toMatchObject({ code: 'integrity' })
    expect(r.calls).toEqual(['GET /api/fleet'])
    r.client.stop()
  })
})

describe('admit on open (tunnel 1.6.0, the Cloud\'s ephemeral machine only)', () => {
  /** The runner's wiring: the client calls `admitViewer`, which puts the key in the (in-memory) store the handshake reads. */
  const rigAdmit = async () => {
    let store: { admit(v: never): Promise<{ undo(): Promise<void> }> } | null = null
    const r = await rig({ admitViewer: v => store!.admit({ ...v, scope: 'interact', approvedAt: 'now', source: 'sealed' } as never) })
    store = r.m.viewers
    return r
  }
  const admitOf = (publicKey: string) => ({ publicKey, fingerprint: 'fp', label: 'laptop' })
  async function open(r: Awaited<ReturnType<typeof rig>>, o: { userId?: string; admit?: unknown; viewerId?: string } = {}) {
    const viewer = await TestViewer.create(backend, 'viewer-9', OWNER, { id: r.m.identity.machineId, envelopePublicKey: r.m.identity.envelopePublicKey, workspaceId: r.m.identity.workspaceId })
    r.client.start()
    await until(() => r.sockets.length === 1)
    await r.connect()
    const s = r.sockets.at(-1)!
    const admit = o.admit === undefined ? admitOf(viewer.key.publicKey) : o.admit
    s.push({ t: 'open', ch: CH, from: { viewerId: o.viewerId ?? 'viewer-9', userId: o.userId ?? OWNER }, hs: await viewer.hs1(CH), ...(admit ? { admit } : {}) })
    await until(() => s.of('accept').length + s.of('refuse').length > 0)
    return { s, viewer }
  }
  test('with `admitFromOpen`, the owner\'s viewer named by `admit` is put in the (in-memory) store and the handshake is accepted', async () => {
    const r = await rigAdmit()
    const { s } = await open(r)
    expect(s.of('accept')).toHaveLength(1)
    expect(await r.m.viewers.get('viewer-9')).toMatchObject({ userId: OWNER, scope: 'interact', label: 'laptop' })
    r.client.stop()
  })
  test('an ordinary machine ignores `admit`: it accepts only the keys it approved itself (E12)', async () => {
    const r = await rig()
    const { s } = await open(r)
    expect(s.of('refuse')[0]).toMatchObject({ code: 'not_approved' })
    expect(await r.m.viewers.get('viewer-9')).toBeNull()
    r.client.stop()
  })
  test('a viewer of ANOTHER person, or with no `admit`, or an unknown one, is refused and never stored', async () => {
    for (const o of [{ userId: 'someone-else' }, { admit: null }]) {
      const r = await rigAdmit()
      const { s } = await open(r, o as never)
      expect(s.of('refuse')).toHaveLength(1)
      expect(await r.m.viewers.get('viewer-9')).toBeNull()
      r.client.stop()
    }
  })
  test('the owner check comes BEFORE any admission: another person\'s `admit` never reaches the store at all', async () => {
    let calls = 0
    let store: { admit(v: never): Promise<{ undo(): Promise<void> }> } | null = null
    const r = await rig({ admitViewer: v => { calls++; return store!.admit({ ...v, scope: 'interact', approvedAt: 'now', source: 'sealed' } as never) } })
    store = r.m.viewers
    await open(r, { userId: 'someone-else' })
    expect(calls).toBe(0)
    r.client.stop()
  })
  test('L-9: a handshake that cannot even be read leaves nothing admitted either', async () => {
    const r = await rigAdmit()
    const viewer = await TestViewer.create(backend, 'viewer-9', OWNER, { id: r.m.identity.machineId, envelopePublicKey: r.m.identity.envelopePublicKey, workspaceId: r.m.identity.workspaceId })
    r.client.start()
    await until(() => r.sockets.length === 1)
    await r.connect()
    const s = r.sockets.at(-1)!
    s.push({ t: 'open', ch: CH, from: { viewerId: 'viewer-9', userId: OWNER }, hs: {}, admit: admitOf(viewer.key.publicKey) })
    await until(() => s.of('accept').length + s.of('refuse').length > 0)
    expect(s.of('accept')).toHaveLength(0)
    expect(await r.m.viewers.get('viewer-9')).toBeNull()
    r.client.stop()
  })
  test('a malformed `admit` is no admission', async () => {
    const r = await rigAdmit()
    const { s } = await open(r, { admit: { publicKey: 'not base64 !!', fingerprint: 'fp', label: 'x' } })
    expect(s.of('refuse')).toHaveLength(1)
    expect(await r.m.viewers.get('viewer-9')).toBeNull()
    r.client.stop()
  })
  test('the key `admit` carries must be the one the handshake was sealed with: another key does not open the channel', async () => {
    const r = await rigAdmit()
    const other = await TestViewer.create(backend, 'x', OWNER, { id: r.m.identity.machineId, envelopePublicKey: r.m.identity.envelopePublicKey, workspaceId: r.m.identity.workspaceId })
    const { s } = await open(r, { admit: admitOf(other.key.publicKey) })
    expect(s.of('accept')).toHaveLength(0)
    expect(s.of('refuse')).toHaveLength(1)
    expect(await r.m.viewers.get('viewer-9')).toBeNull() // L-9: the wrong key does not stay in the store
    r.client.stop()
  })
})

describe('parseIncoming: `admit` on open', () => {
  const open = (admit: unknown) => JSON.stringify({ t: 'open', ch: CH, from: { viewerId: 'v', userId: 'u' }, hs: {}, ...(admit === undefined ? {} : { admit }) })
  test('a well-formed admit is carried; a malformed one is dropped (the open itself stays valid)', () => {
    const ok = parseIncoming(open({ publicKey: 'QUJDRA==', fingerprint: 'fp', label: 'laptop' }))
    expect(ok).toMatchObject({ ok: true, frame: { t: 'open', admit: { publicKey: 'QUJDRA==', fingerprint: 'fp', label: 'laptop' } } })
    for (const bad of [{ publicKey: 'not base64 !!', fingerprint: 'fp', label: 'x' }, { publicKey: '', fingerprint: 'fp' }, { publicKey: 'QUJDRA==', fingerprint: 5 }, 'x']) {
      const r = parseIncoming(open(bad))
      expect(r.ok).toBe(true)
      expect((r as { frame: object }).frame).not.toHaveProperty('admit')
    }
    expect((parseIncoming(open(undefined)) as { frame: object }).frame).not.toHaveProperty('admit')
  })
})
