// V1V.7: the doors (op `cloud-tunnel` verbs, the CLI, the HTTP route) over a real supervisor and a fake Cloud.
// Remote access stays OFF in every test here: approving viewers dials nothing and asks the Cloud only who owns
// this machine.
import { createHash, randomBytes } from 'node:crypto'
import { afterEach, describe, expect, test } from 'bun:test'
import { PATHS } from '@agentistics/contract'
import { runCloud, parseCloudArgs } from '../../cli-cloud'
import { handleRemoteViewersRoute, type RemoteViewersDeps } from '../../remote-viewers-routes'
import { saveCredential, loadOrCreateIdentity } from '../identity'
import { backend, memoryStore } from './core.testing'
import { handleTunnelOp, installTunnelSupervisor, TunnelSupervisor } from './service'

const CLOUD = 'https://cloud.example.test'
const OWNER = 'owner-1'

function fakeCloud(owner = OWNER) {
  const seen: string[] = []
  const fetch = async (req: Request): Promise<Response> => {
    const path = new URL(req.url).pathname
    seen.push(`${req.method} ${path}`)
    if (path === PATHS.token) return Response.json({ access_token: 'ACCESS', token_type: 'DPoP', expires_in: 900, machine_id: 'm-1', workspace_id: 'ws-1', flows: {} })
    if (path === PATHS.machine) return Response.json({ id: 'm-1', name: 'laptop', workspaceId: 'ws-1', ownerUserId: owner, flows: { metrics: false, sessionTitles: false, sessionSync: false, remoteAccess: true, backup: false } })
    return new Response('', { status: 404 })
  }
  return { fetch, seen }
}

async function setup(o: { owner?: string; paired?: boolean } = {}) {
  const store = memoryStore()
  if (o.paired !== false) await saveCredential(store, { cloudUrl: CLOUD, machineId: 'm-1', workspaceId: 'ws-1', refreshToken: 'REFRESH' })
  const cloud = fakeCloud(o.owner)
  const dials: string[] = []
  const s = new TunnelSupervisor({
    store, prefs: { enabled: async () => false, set: async () => {} }, fetch: cloud.fetch, agent: 'agentop/test', reconcileMs: 3_600_000,
    connect: (url) => { dials.push(url); throw new Error('no dial in these tests') },
    local: { async fetch() { return { status: 200, headers: {}, body: new Uint8Array() } } }, stream: () => () => {},
  })
  installTunnelSupervisor(s)
  return { s, store, cloud, dials }
}

afterEach(() => installTunnelSupervisor(null))

async function device(id: string, userId = OWNER, kind: 'viewer' | 'machine' = 'viewer') {
  const key = await backend.generateKeypair()
  const nX = new Uint8Array(randomBytes(16))
  return { key, nX, request: { kind, id, userId, publicKey: key.publicKey, commitment: createHash('sha256').update(nX).digest('hex'), label: 'phone' } }
}
const sasFor = (pubX: string, pubT: string, nX: Uint8Array, nT: string, ctx: { kind: string; id: string; userId: string }) =>
  String(createHash('sha256').update('agentistics-sas-v1').update(Buffer.from(pubX, 'base64')).update(Buffer.from(pubT, 'base64')).update(nX).update(Buffer.from(nT, 'base64')).update(JSON.stringify([ctx.kind, ctx.id, ctx.userId])).digest().readUInt32BE(0) % 1_000_000).padStart(6, '0')

const OK = async () => ({ ok: true as const })

async function begunAndRevealed(d: Awaited<ReturnType<typeof device>>) {
  const b = await handleTunnelOp({ verb: 'pair-begin', request: d.request })
  expect(b.ok).toBe(true)
  expect(await handleTunnelOp({ verb: 'pair-reveal', pairingId: b.pairingId, nonce: Buffer.from(d.nX).toString('base64') })).toEqual({ ok: true, revealed: true })
  return { pairingId: b.pairingId as string, digits: sasFor(d.request.publicKey, b.publicKey as string, d.nX, b.nonce as string, d.request) }
}

describe('op cloud-tunnel: the first viewer, approved on this machine', () => {
  test('pair → reveal → confirm (+ step-up) adds the viewer; nothing dials with remote access off', async () => {
    const { s, dials, store } = await setup()
    const d = await device('viewer-1')
    const { pairingId, digits } = await begunAndRevealed(d)
    let asked = 0
    const r = await handleTunnelOp({ verb: 'pair-confirm', pairingId, digits }, async () => { asked++; return { ok: true } })
    expect(r).toMatchObject({ ok: true, kind: 'viewer', id: 'viewer-1', sealedFor: [] })
    expect(asked).toBe(1)
    expect(await s.viewers.get('viewer-1')).toMatchObject({ publicKey: d.key.publicKey, source: 'local', userId: OWNER })
    expect(dials).toEqual([])
    // The listing carries a fingerprint, never the key.
    const list = await handleTunnelOp({ verb: 'viewers' })
    expect(JSON.stringify(list)).not.toContain(d.key.publicKey)
    expect((list.viewers as { fingerprint: string }[])[0]!.fingerprint).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){7}$/)
    // The pin is what the handshake opens against: this machine's own key matches.
    expect((await loadOrCreateIdentity(store)).envelope.publicKey).toBeTruthy()
  })

  test('no step-up wired → refused, and the attempt is NOT spent (the person can still confirm)', async () => {
    const { s } = await setup()
    const d = await device('viewer-1')
    const { pairingId, digits } = await begunAndRevealed(d)
    expect(await handleTunnelOp({ verb: 'pair-confirm', pairingId, digits })).toMatchObject({ ok: false, code: 'refused' })
    expect(await handleTunnelOp({ verb: 'pair-confirm', pairingId, digits }, async () => ({ ok: false, code: 'stepup-required', sentence: 'confirm it' }))).toMatchObject({ ok: false, code: 'stepup-required' })
    expect(await s.viewers.get('viewer-1')).toBeNull()
    expect(await handleTunnelOp({ verb: 'pair-confirm', pairingId, digits }, OK)).toMatchObject({ ok: true })
  })

  test('a wrong code ends the attempt even with the step-up', async () => {
    const { s } = await setup()
    const d = await device('viewer-1')
    const { pairingId, digits } = await begunAndRevealed(d)
    const wrong = digits === '000000' ? '000001' : '000000'
    expect(await handleTunnelOp({ verb: 'pair-confirm', pairingId, digits: wrong }, OK)).toMatchObject({ ok: false, code: 'code_mismatch' })
    expect(await handleTunnelOp({ verb: 'pair-confirm', pairingId, digits }, OK)).toMatchObject({ ok: false, code: 'no_pairing' })
    expect(await s.viewers.list()).toEqual([])
    expect((await handleTunnelOp({ verb: 'viewers' })).failedAttempts).toBe(1)
  })

  test('another person\'s device (E13) is refused after the comparison', async () => {
    const { s } = await setup()
    const d = await device('viewer-1', 'someone-else')
    const { pairingId, digits } = await begunAndRevealed(d)
    expect(await handleTunnelOp({ verb: 'pair-confirm', pairingId, digits }, OK)).toMatchObject({ ok: false, code: 'wrong_person' })
    expect(await s.viewers.list()).toEqual([])
  })

  test('T4: a machine becomes a trusted approver by the same comparison; then a local approval is sealed to it', async () => {
    const { s } = await setup()
    const m2 = await device('machine-2', OWNER, 'machine')
    let p = await begunAndRevealed(m2)
    expect(await handleTunnelOp({ verb: 'pair-confirm', ...p }, OK)).toMatchObject({ ok: true, kind: 'machine', id: 'machine-2' })
    expect(await s.viewers.trustedMachine('machine-2')).toMatchObject({ publicKey: m2.key.publicKey })
    const v = await device('viewer-1')
    p = await begunAndRevealed(v)
    const r = await handleTunnelOp({ verb: 'pair-confirm', ...p }, OK)
    expect(r).toMatchObject({ ok: true, sealedFor: ['machine-2'] })
    // Revoking seals the revocation to it too.
    expect(await handleTunnelOp({ verb: 'revoke', viewerId: 'viewer-1' })).toMatchObject({ ok: true, removed: true, sealedFor: ['machine-2'] })
    expect(await handleTunnelOp({ verb: 'untrust', machineId: 'machine-2' })).toEqual({ ok: true, removed: true })
  })

  test('not paired: pairing is refused in a sentence', async () => {
    await setup({ paired: false })
    const d = await device('viewer-1')
    expect(await handleTunnelOp({ verb: 'pair-begin', request: d.request })).toMatchObject({ ok: false, code: 'not_paired' })
  })

  test('apply: a sealed instruction from an UNKNOWN sender is refused (the mailbox path cannot add on the Cloud\'s word)', async () => {
    await setup()
    const k = await backend.generateKeypair()
    const { seal, cloudInstanceId } = await import('../../../../contract/src/envelope')
    const identity = await loadOrCreateIdentity((await setup()).store)
    const env = await seal(backend, { plaintext: '{}', senderMachineId: 'cloud', senderPrivateKey: k.privateKey, senderPublicKey: k.publicKey, recipientMachineId: 'm-1', recipientPublicKey: identity.envelope.publicKey, instanceId: cloudInstanceId('ws-1') })
    expect(await handleTunnelOp({ verb: 'apply', envelope: env })).toMatchObject({ ok: false, code: 'unknown_sender' })
  })
})

describe('the CLI door', () => {
  test('parses every viewers verb with its argument count', () => {
    expect(parseCloudArgs(['viewers', 'list'])).toEqual({ kind: 'viewers', verb: 'list', args: [] })
    expect(parseCloudArgs(['viewers', 'confirm', 'p', '123456'])).toEqual({ kind: 'viewers', verb: 'confirm', args: ['p', '123456'] })
    expect(parseCloudArgs(['viewers', 'confirm', 'p']).kind).toBe('error')
    expect(parseCloudArgs(['viewers', 'list', 'x']).kind).toBe('error')
  })
  test('the whole flow through `agentop cloud viewers`, printing no key', async () => {
    await setup()
    const d = await device('viewer-7')
    const lines: string[] = []
    const deps = { prefs: async () => ({}), ask: (req: Record<string, unknown>) => handleTunnelOp(req, OK), serviceDown: 'down', out: (l: string) => lines.push(l), err: (l: string) => lines.push(`ERR ${l}`) }
    expect(await runCloud(['viewers', 'pair', JSON.stringify(d.request)], deps)).toBe(0)
    const pairingId = lines.find((l) => l.startsWith('pairing'))!.split(/\s+/)[1]!
    const answer = JSON.parse(lines.find((l) => l.startsWith('answer'))!.slice('answer'.length).trim()) as { publicKey: string; nonce: string }
    expect(await runCloud(['viewers', 'reveal', pairingId, Buffer.from(d.nX).toString('base64')], deps)).toBe(0)
    expect(await runCloud(['viewers', 'confirm', pairingId, sasFor(d.request.publicKey, answer.publicKey, d.nX, answer.nonce, d.request)], deps)).toBe(0)
    lines.length = 0
    expect(await runCloud(['viewers', 'list'], deps)).toBe(0)
    expect(lines.join('\n')).toContain('viewer-7')
    expect(lines.join('\n')).not.toContain(d.key.publicKey)
    expect(await runCloud(['viewers', 'confirm', pairingId, '000000'], deps)).toBe(1)
  })
})

describe('the HTTP door (/api/remote-viewers)', () => {
  const env = { cors: {}, peer: '127.0.0.1' }
  const deps = (calls: Record<string, unknown>[], loopback = true, confirmHere: RemoteViewersDeps['confirmHere'] = async () => null): RemoteViewersDeps => ({
    ask: async (req) => { calls.push(req); return { ok: true, echo: req.verb } },
    confirmHere, loopback: () => loopback,
  })
  const post = (path: string, body: unknown) => new Request(`http://127.0.0.1${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  test('only this computer: anything else is refused before the op', async () => {
    const calls: Record<string, unknown>[] = []
    const r = await handleRemoteViewersRoute(post('/api/remote-viewers/revoke', { viewerId: 'v' }), new URL('http://x/api/remote-viewers/revoke'), env, deps(calls, false))
    expect(r!.status).toBe(403)
    expect(calls).toEqual([])
  })
  test('each path maps to its verb; confirm goes to the step-up door first', async () => {
    const calls: Record<string, unknown>[] = []
    let here = 0
    const d = deps(calls, true, async (h) => { here++; return { ok: false, code: 'stepup-required', sentence: 's', verb: h.verb } })
    const go = (path: string, body?: unknown) => handleRemoteViewersRoute(body === undefined ? new Request(`http://127.0.0.1${path}`) : post(path, body), new URL(`http://x${path}`), env, d)
    expect((await go('/api/remote-viewers'))!.status).toBe(200)
    await go('/api/remote-viewers/revoke', { viewerId: 'v-1' })
    await go('/api/remote-viewers/pair', { request: { kind: 'viewer' } })
    await go('/api/remote-viewers/pair/reveal', { pairingId: 'p', nonce: 'n' })
    await go('/api/remote-viewers/pair/cancel', { pairingId: 'p' })
    const c = await go('/api/remote-viewers/pair/confirm', { pairingId: 'p', digits: '123456' })
    expect(c!.status).toBe(401)
    expect(here).toBe(1)
    expect(calls.map((x) => x.verb)).toEqual(['viewers', 'revoke', 'pair-begin', 'pair-reveal', 'pair-cancel'])
    expect((await go('/api/remote-viewers/nope', {}))!.status).toBe(404)
    expect(await handleRemoteViewersRoute(new Request('http://127.0.0.1/api/other'), new URL('http://x/api/other'), env, d)).toBeNull()
  })
  test('not the vault holder: confirm goes over the socket (whose own gate asks the person)', async () => {
    const calls: Record<string, unknown>[] = []
    await handleRemoteViewersRoute(post('/api/remote-viewers/pair/confirm', { pairingId: 'p', digits: '1' }), new URL('http://x/api/remote-viewers/pair/confirm'), env, deps(calls))
    expect(calls).toEqual([{ op: 'cloud-tunnel', verb: 'pair-confirm', pairingId: 'p', digits: '1' }])
  })
  test('the route is host power in the capability guard', async () => {
    const { routeCapability } = await import('../../capability-guard')
    expect(routeCapability('/api/remote-viewers', 'GET')).toBe('localShell')
    expect(routeCapability('/api/remote-viewers/pair/confirm', 'POST')).toBe('localShell')
  })
})
