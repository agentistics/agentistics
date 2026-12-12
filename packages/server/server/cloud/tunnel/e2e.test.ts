/**
 * End to end against the REAL Cloud relay (services/cloud, memory stores), served on loopback by the Cloud
 * repository's own test world. The Cloud code is not part of this repository: set AGENTISTICS_CLOUD_REPO to a
 * checkout of it (the run must be able to read it) and these run; without it they are skipped.
 *
 *   agentop run --rm --ro-bind $AGENTISTICS_CLOUD_REPO -- env AGENTISTICS_CLOUD_REPO=$AGENTISTICS_CLOUD_REPO bun test …/e2e.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { FLOW_NAMES } from '@agentistics/contract'
import { MachineClient } from '../client'
import { TunnelClient, type SocketLike } from './client'
import { platformConnect } from './service'
import { SESSION_OPEN_PATH } from './routes'
import { MACHINE_TUNNEL_PATH } from './wire'
import { ViewerStore } from './viewers'
import { TestViewer } from './viewer.testing'
import { backend, memoryStore } from './core.testing'
import { loadOrCreateIdentity } from '../identity'
import { newCh } from './e2e.testing'

const REPO = process.env.AGENTISTICS_CLOUD_REPO
const d = REPO ? describe : describe.skip

const MARKER = 'PLAINTEXT-MARKER-4f9a'
const UUID = '3b241101-e2bb-4255-8caf-4136c566a962'

d('the tunnel client against the real relay', () => {
  let W: any
  let world: any
  let drainWorld: any
  let sockets: SocketLike[] = []
  const stops: (() => void)[] = []

  beforeAll(async () => {
    W = await import(`${REPO}/services/cloud/test/tunnel/world.ts`)
    world = await W.createWorld()
    drainWorld = await W.createWorld({ limits: { drainAtMs: 400, drainGraceMs: 1500 } })
  })
  afterAll(async () => { stops.forEach((s) => s()); await world?.stop(); await drainWorld?.stop() })

  const until = async (fn: () => boolean, ms = 4000) => { const t = Date.now() + ms; while (!fn()) { if (Date.now() > t) throw new Error('timeout'); await Bun.sleep(15) } }

  const this_world = () => world
  /** A paired machine with a running tunnel client; `localCalls` records what reached its local API. */
  async function machine(person: any, opts: { flows?: boolean; backoff?: (n: number) => number; w?: any } = {}) {
    const world = opts.w ?? this_world()
    const store = memoryStore()
    const mc = new MachineClient({ cloudUrl: W.ORIGIN, store, fetch: (req: Request) => world.app.fetch(req, '10.1.1.1') })
    const start = await mc.startPairing({ name: 'laptop' })
    const flows = Object.fromEntries(FLOW_NAMES.map((n) => [n, n === 'remoteAccess' ? opts.flows !== false : false]))
    const decided = await world.call('/v1/machines/pairing', { method: 'POST', cookie: person.cookie, json: { code: start.userCode, decision: 'approve', flows } })
    if (decided.status !== 200) throw new Error(`approve ${decided.status}`)
    const paired = await mc.poll(start.deviceCode)
    if (paired.status !== 'paired') throw new Error(paired.status)
    const me = await mc.getMachine()
    const id = await loadOrCreateIdentity(store)
    const viewers = new ViewerStore(store)
    const localCalls: string[] = []
    const audits: unknown[] = []
    const opened: any[] = []
    const client = new TunnelClient({
      cloudUrl: W.ORIGIN, socketBase: world.wsBase,
      identity: { machineId: paired.machineId, workspaceId: paired.workspaceId, envelopePublicKey: id.envelope.publicKey, envelopePrivateKey: id.envelope.privateKey },
      ownerUserId: me.ownerUserId, backend, viewers, connect: (url, headers) => { const s = platformConnect(url, headers); sockets.push(s); return s },
      upgradeHeaders: () => mc.signedHeaders(MACHINE_TUNNEL_PATH),
      probe: async () => { const r = await mc.request(MACHINE_TUNNEL_PATH); return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> } },
      ports: {
        local: { async fetch(method, path) { localCalls.push(`${method} ${path}`); return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ rows: [MARKER] })) } } },
        stream: () => () => {},
        remoteSessions: () => true,
        openSession: async (req) => { opened.push(req); return { ok: true, sessionId: 's-1', harness: req.harness, model: 'm', permissionMode: 'ask', clamped: false, state: 'working' } },
      },
      agent: 'agentop/e2e',
      backoff: opts.backoff ?? (() => 30),
      capacityEveryMs: 100,
      capacity: () => ({ slotsTotal: 2, slotsUsed: 0, queueDepth: 0, oldestWaitS: 0, basis: 'ram', measuredAt: new Date().toISOString(), harnesses: ['claude'], remoteSessions: true }),
    })
    stops.push(() => client.stop())
    return { client, viewers, paired, localCalls, audits, opened, mc, store }
  }

  /** A viewer registered in the Cloud's directory; `approve` puts its key in the MACHINE's own set. */
  async function viewerFor(person: any, m: Awaited<ReturnType<typeof machine>>, o: { approve?: boolean; scope?: 'read' | 'interact'; w?: any } = {}) {
    const world = o.w ?? this_world()
    const key = await backend.generateKeypair()
    await world.stepUp(person)
    const res = await world.call('/v1/me/viewers', { method: 'POST', cookie: person.cookie, json: { publicKey: key.publicKey, label: 'phone' } })
    const { id } = (await res.json()) as { id: string }
    const me = await m.mc.getMachine()
    const tv = new TestViewer(backend, id, person.userId, key, { id: m.paired.machineId, envelopePublicKey: (await loadOrCreateIdentity(m.store)).envelope.publicKey, workspaceId: m.paired.workspaceId })
    if (o.approve !== false) await m.viewers.add({ viewerId: id, userId: person.userId, publicKey: key.publicKey, scope: o.scope ?? 'interact', label: 'phone', approvedAt: new Date().toISOString() })
    void me
    const socket = await world.connectViewer(person, id)
    return { tv, socket, id }
  }

  async function handshake(v: Awaited<ReturnType<typeof viewerFor>>, machineId: string) {
    const ch = newCh()
    v.socket.send({ t: 'open', ch, machineId, hs: await v.tv.hs1(ch) })
    let next = await v.socket.next()
    while (next.t !== 'accept' && next.t !== 'refuse') next = await v.socket.next()
    return { ch, next }
  }

  async function ask(v: Awaited<ReturnType<typeof viewerFor>>, ch: string, id: string, msg: Record<string, unknown>) {
    const { n, box } = await v.tv.seal(ch, { id, ...msg })
    v.socket.send({ t: 'data', ch, n, box })
    for (;;) {
      const f = await v.socket.next('data')
      const plain = await v.tv.openBox(ch, f.n as number, f.box as string)
      v.socket.send({ t: 'ack', ch, n: f.n })
      if (plain && plain.id === id) return plain
    }
  }

  test('connects, an owner opens a channel, lists, opens a session — and the relay only ever sees ciphertext', async () => {
    const person = await world.signIn()
    const m = await machine(person)
    m.client.start()
    await until(() => m.client.status().state === 'connected')
    const v = await viewerFor(person, m)
    const { ch, next } = await handshake(v, m.paired.machineId)
    expect(next.t).toBe('accept')
    expect(await v.tv.finish(ch, next.hs)).toBe(true)
    expect(m.client.status().viewers).toBe(1)

    const list = await ask(v, ch, 'r1', { t: 'req', method: 'GET', path: '/api/fleet' })
    expect(list.status).toBe(200)
    expect(Buffer.from(list.body as string, 'base64').toString()).toContain(MARKER)
    expect(m.localCalls).toEqual(['GET /api/fleet'])

    const body = Buffer.from(JSON.stringify({ idempotencyKey: UUID, projectId: 'project-marker-7c1e', harness: 'claude', prompt: 'do it' })).toString('base64')
    const opened = await ask(v, ch, 'r2', { t: 'req', method: 'POST', path: SESSION_OPEN_PATH, body })
    expect(opened.status).toBe(201)

    // The Cloud's own audit holds who/where/harness/outcome and nothing of the request.
    await Bun.sleep(200)
    const audit = JSON.stringify(await world.authRepos.audit.list(person.workspaceId, 100))
    expect(audit).toContain('machine.remote_session_opened')
    expect(audit).toContain('harness=claude')
    expect(audit).not.toContain('do it')

    // Everything the relay carried to or from the viewer: no plaintext, no path, no marker.
    const wire = v.socket.raw.join('\n')
    for (const secret of [MARKER, '/api/fleet', '{"rows"', 'do it', 'project-marker-7c1e']) expect(wire).not.toContain(secret)
    expect(wire).toContain('"t":"data"')
    // Channel keys never crossed either (only the two sealed envelopes did).
    expect(wire).not.toContain('"eM"')
  })

  test('a read-scope viewer reads but cannot open a session; refused and audited', async () => {
    const person = await world.signIn()
    const m = await machine(person)
    m.client.start()
    await until(() => m.client.status().state === 'connected')
    const v = await viewerFor(person, m, { scope: 'read' })
    const { ch, next } = await handshake(v, m.paired.machineId)
    await v.tv.finish(ch, next.hs)
    expect((await ask(v, ch, 'r1', { t: 'req', method: 'GET', path: '/api/fleet' })).status).toBe(200)
    const body = Buffer.from(JSON.stringify({ idempotencyKey: UUID, projectId: 'project-marker-7c1e', harness: 'claude' })).toString('base64')
    expect((await ask(v, ch, 'r2', { t: 'req', method: 'POST', path: SESSION_OPEN_PATH, body })).status).toBe(403)
    expect(m.opened).toHaveLength(0)
    await Bun.sleep(200)
    expect(JSON.stringify(await world.authRepos.audit.list(person.workspaceId, 100))).toContain('machine.remote_session_refused')
  })

  test('a viewer the Cloud lists but this machine never approved is refused not_approved', async () => {
    const person = await world.signIn()
    const m = await machine(person)
    m.client.start()
    await until(() => m.client.status().state === 'connected')
    const v = await viewerFor(person, m, { approve: false })
    const { next } = await handshake(v, m.paired.machineId)
    expect(next).toMatchObject({ t: 'refuse', code: 'not_approved' })
    expect(m.client.status().viewers).toBe(0)
  })

  test('another person\'s viewer never reaches the machine (the Cloud refuses; nothing arrives locally)', async () => {
    const owner = await world.signIn()
    const other = await world.signIn()
    const m = await machine(owner)
    m.client.start()
    await until(() => m.client.status().state === 'connected')
    const v = await viewerFor(other, m, { approve: false })
    // Even if a teammate were approved by hand, the machine says consent_required (unit-tested); here the relay answers first.
    await m.viewers.add({ viewerId: v.id, userId: other.userId, publicKey: v.tv.key.publicKey, scope: 'interact', label: 'x', approvedAt: 'now' })
    const { next } = await handshake(v, m.paired.machineId)
    expect(next).toMatchObject({ t: 'refuse', code: 'machine_unavailable' })
    expect(m.localCalls).toEqual([])
  })

  test('the Cloud sees capacity (1.1 fields) from the client', async () => {
    const person = await world.signIn()
    const m = await machine(person)
    m.client.start()
    await until(() => m.client.status().state === 'connected')
    let runner: any
    await until(() => { world.call('/v1/me/runners', { cookie: person.cookie }).then(async (r: Response) => { runner = ((await r.json()) as any).runners?.[0] }); return !!runner?.capacity }, 3000)
    expect(runner).toMatchObject({ capacity: { slotsTotal: 2 }, harnesses: ['claude'], remoteSessions: true })
  })

  test('drain: a replacement socket is welcomed before the old one is closed, and the client stays connected', async () => {
    const person = await drainWorld.signIn()
    const m = await machine(person, { w: drainWorld })
    m.client.start()
    await until(() => m.client.status().state === 'connected')
    const since = m.client.status().connectedSince
    await until(() => m.client.status().connectedSince !== since, 6000) // the replacement's welcome
    expect(m.client.status().state).toBe('connected')
    // Still usable on the new socket.
    const v = await viewerFor(person, m, { w: drainWorld })
    const { next } = await handshake(v, m.paired.machineId)
    expect(next.t).toBe('accept')
  })

  test('a lost connection reconnects with backoff', async () => {
    const person = await world.signIn()
    const delays: number[] = []
    const m = await machine(person, { backoff: (n) => { delays.push(n); return 40 } })
    m.client.start()
    await until(() => m.client.status().state === 'connected')
    sockets.at(-1)!.close(4500, 'test')
    await until(() => m.client.status().reconnects >= 1)
    await until(() => m.client.status().state === 'connected', 6000)
    expect(delays.length).toBeGreaterThan(0)
  })

  test('remote access off in the Cloud: the client is refused, says so, and does not hammer', async () => {
    const person = await world.signIn()
    const m = await machine(person, { flows: false })
    m.client.start()
    await until(() => m.client.status().state === 'blocked', 6000)
    expect(m.client.status().lastError).toContain('Remote access is switched off')
    expect(JSON.stringify(m.client.status())).not.toMatch(/Bearer|DPoP|eyJ/)
  })
})
