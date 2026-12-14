// V1V.7 r3 · the transport of viewer approval over the Cloud (tunnel contract 02 §5.1–§5.3, machine HTTP 1.24.0, 1.25.0 since r6):
// T reads a pending viewer, offers its nonce, reads the reveal, the person types V's digits (+ step-up), T posts the
// sealed approve to its pinned machines and `viewer.pins` to V; every machine drains its mailbox (apply → ack).
// The Cloud here is a FAKE written from the contract (order, once-per-attempt, header checks, digest duplicates,
// idempotent ack); no network, no real Cloud. Remote access stays OFF on every machine and nothing dials.
import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'bun:test'
import { PATHS, VIEWER_APPROVAL } from '@agentistics/contract'
import { validate, type Schema } from '../../../../contract/src/json-schema'
import { cloudInstanceId, envelopeDigest, seal } from '../../../../contract/src/envelope'
import { runCloud } from '../../cli-cloud'
import { handleRemoteViewersRoute } from '../../remote-viewers-routes'
import { loadOrCreateIdentity, saveCredential } from '../identity'
import { commitmentOf, sasOf } from './approval'
import { backend, memoryStore } from './core.testing'
import { applyInstruction, sealInstruction, type InstructionIdentity } from './instructions'
import { ackMailbox, drainMailbox, listPersonViewers, MailboxPoller, readMailbox, type DrainResult } from './mailbox'
import { openPins } from './pins'
import { handleTunnelOp, installTunnelSupervisor, TunnelSupervisor } from './service'
import { ViewerStore } from './viewers'
import { Box } from './box'
import { acceptHandshake, ReplaySet } from './channel'
import { TestViewer } from './viewer.testing'

const CONTRACT = join(import.meta.dir, '../../../../contract')
const spec = Bun.YAML.parse(await Bun.file(join(CONTRACT, 'openapi/machine-v1.yaml')).text()) as Record<string, any>
const FX = (await Bun.file(join(CONTRACT, 'fixtures/v1/viewer-approval.json')).json()) as Record<string, any>
const CLOUD = 'https://cloud.example.test'
const OWNER = 'user-owner'
const WS = 'ws-1'
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64')
const schema = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` })

// ── the fake Cloud ───────────────────────────────────────────────────────────────────────────────────────────────

interface Attempt { attempt: string; commitment: string; approver: { kind: 'machine'; id: string; publicKey: string; label: string } | null; nonceT: string | null; nonceV: string | null; startedAt: string; expiresAt: string }
interface Held { id: string; from: { kind: string; id: string }; t: string; subject: string; envelope: any; createdAt: string; digest: string }

function fakeCloud(o: { owner?: string; listedUserId?: string; remoteAccess?: boolean } = {}) {
  const seen: string[] = []
  const machines = new Map<string, { publicKey: string; name: string }>()
  const viewers = new Map<string, { publicKey: string; label: string; status: 'pending' | 'approved'; pairing: Attempt | null }>()
  const boxes = new Map<string, Held[]>()
  const deleted: string[] = []
  const problems: string[] = []
  let seq = 0
  const err = (status: number, error: string) => Response.json({ error }, { status })
  const pairingOut = (id: string, p: Attempt) => ({ viewerId: id, ...p })

  const fetchFor = (machineId: string) => async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    const path = url.pathname
    seen.push(`${machineId} ${req.method} ${path}${url.search}`)
    if (path === PATHS.token) return Response.json({ access_token: 'ACCESS', token_type: 'DPoP', expires_in: 900, machine_id: machineId, workspace_id: WS, flows: {} })
    if (path === PATHS.machine) return Response.json({ id: machineId, name: machines.get(machineId)?.name ?? 'm', workspaceId: WS, ownerUserId: o.owner ?? OWNER, flows: { metrics: false, sessionTitles: false, sessionSync: false, remoteAccess: o.remoteAccess ?? true, backup: false } })
    if (path === PATHS.machineViewers && req.method === 'GET') {
      if (o.remoteAccess === false) return err(403, 'flow_disabled')
      const body = {
        userId: o.listedUserId ?? o.owner ?? OWNER,
        viewers: [...viewers].map(([viewerId, v]) => ({ viewerId, label: v.label, publicKey: v.publicKey, fingerprint: 'aaaa bbbb cccc dddd eeee ffff 0000 1111', status: v.status, createdAt: '2026-12-12T10:00:00.000Z', pairing: v.pairing ? pairingOut(viewerId, v.pairing) : null })),
        machines: [...machines].map(([id, m]) => ({ machineId: id, name: m.name, envelopeKey: m.publicKey, envelopeFingerprint: 'aaaa bbbb cccc dddd eeee ffff 0000 1111', remoteAccess: true })),
      }
      problems.push(...validate(spec, schema('MachineViewers'), body, 'list'))
      return Response.json(body)
    }
    const offer = path.match(/^\/v1\/machine\/viewers\/([^/]+)\/pairing\/offer$/)
    if (offer && req.method === 'POST') {
      const b = await req.json()
      problems.push(...validate(spec, schema('PairingOffer'), b, 'offer'))
      const v = viewers.get(offer[1]!)
      if (!v || v.status !== 'pending') return err(404, 'viewer_not_found')
      if (!v.pairing) return err(409, 'no_pairing')
      if (b.attempt !== v.pairing.attempt) return err(409, 'attempt_changed')
      if (v.pairing.approver) return err(409, 'pairing_taken')
      v.pairing.approver = { kind: 'machine', id: machineId, publicKey: machines.get(machineId)!.publicKey, label: 'laptop' }
      v.pairing.nonceT = b.nonce
      return Response.json(pairingOut(offer[1]!, v.pairing))
    }
    const end = path.match(/^\/v1\/machine\/viewers\/([^/]+)\/pairing$/)
    if (end && req.method === 'DELETE') {
      const v = viewers.get(end[1]!)
      deleted.push(`${end[1]}?attempt=${url.searchParams.get('attempt')}`)
      if (!v?.pairing || v.pairing.attempt !== url.searchParams.get('attempt')) return err(404, 'no_pairing')
      v.pairing = null
      return new Response(null, { status: 204 })
    }
    if (path === PATHS.mailbox && req.method === 'POST') {
      if (o.remoteAccess === false) return err(403, 'flow_disabled')
      const b = await req.json()
      problems.push(...validate(spec, schema('MailboxPost'), b, 'post'))
      let accepted = 0; let duplicates = 0
      for (const it of b.items) {
        const e = it.envelope
        if (e.senderMachineId !== machineId || e.senderPublicKey !== machines.get(machineId)!.publicKey || e.recipientMachineId !== it.to.id || e.instanceId !== cloudInstanceId(WS)) return err(400, 'envelope_mismatch')
        if (it.t === 'viewer.pins' && (it.to.kind !== 'viewer' || it.to.id !== it.subject)) return err(400, 'invalid_body')
        const v = viewers.get(it.subject)
        if (v?.status === 'pending' && (v.pairing?.approver?.id !== machineId || !v.pairing?.nonceV)) return err(409, 'pairing_incomplete')
        const key = `${it.to.kind}:${it.to.id}`
        const box = boxes.get(key) ?? []
        const digest = await envelopeDigest(backend, e)
        if (box.some((h) => h.digest === digest)) { duplicates++; continue }
        box.push({ id: `m${++seq}`, from: { kind: 'machine', id: machineId }, t: it.t, subject: it.subject, envelope: e, createdAt: new Date().toISOString(), digest })
        boxes.set(key, box)
        accepted++
      }
      for (const it of b.items) if (it.t === 'viewer.approve' && viewers.get(it.subject)) { viewers.get(it.subject)!.status = 'approved'; viewers.get(it.subject)!.pairing = null }
      return Response.json({ accepted, duplicates }, { status: 202 })
    }
    if (path === PATHS.mailbox && req.method === 'GET') {
      const box = boxes.get(`machine:${machineId}`) ?? []
      const body = { items: box.slice(0, VIEWER_APPROVAL.pageSize).map(({ digest: _d, ...h }) => h), more: box.length > VIEWER_APPROVAL.pageSize }
      problems.push(...validate(spec, schema('MailboxPage'), body, 'read'))
      return Response.json(body)
    }
    if (path === PATHS.mailboxAck && req.method === 'POST') {
      const b = await req.json()
      problems.push(...validate(spec, schema('MailboxAck'), b, 'ack'))
      const box = boxes.get(`machine:${machineId}`) ?? []
      const rest = box.filter((h) => !b.ids.includes(h.id))
      boxes.set(`machine:${machineId}`, rest)
      return Response.json({ removed: box.length - rest.length })
    }
    return new Response('', { status: 404 })
  }

  /** V registers with a commitment (browser route, not the machine's): a new pending viewer and a live attempt. */
  function register(viewerId: string, publicKey: string, commitment: string, label = 'phone') {
    const now = Date.now()
    viewers.set(viewerId, { publicKey, label, status: 'pending', pairing: { attempt: `att${viewerId}`.padEnd(16, '0'), commitment, approver: null, nonceT: null, nonceV: null, startedAt: new Date(now).toISOString(), expiresAt: new Date(now + 600_000).toISOString() } })
  }
  /** V reveals (browser route): only after an offer, once. */
  function reveal(viewerId: string, nonce: string) {
    const p = viewers.get(viewerId)!.pairing!
    if (!p.approver || p.nonceV) throw new Error('reveal out of order')
    p.nonceV = nonce
  }
  return { fetchFor, seen, machines, viewers, boxes, deleted, problems, register, reveal }
}

type Cloud = ReturnType<typeof fakeCloud>

async function machineOn(cloud: Cloud, machineId: string, o: { paired?: boolean; name?: string } = {}) {
  const store = memoryStore()
  if (o.paired !== false) {
    await saveCredential(store, { cloudUrl: CLOUD, machineId, workspaceId: WS, refreshToken: 'REFRESH' })
    cloud.machines.set(machineId, { publicKey: (await loadOrCreateIdentity(store)).envelope.publicKey, name: o.name ?? machineId })
  }
  const dials: string[] = []
  const s = new TunnelSupervisor({
    store, prefs: { enabled: async () => false, set: async () => {} }, fetch: cloud.fetchFor(machineId), agent: 'agentop/test',
    reconcileMs: 3_600_000, mailboxMs: 0,
    connect: (url) => { dials.push(url); throw new Error('no dial in these tests') },
    local: { async fetch() { return { status: 200, headers: {}, body: new Uint8Array() } } }, stream: () => () => {},
  })
  return { s, store, dials, machineId }
}

/** T and M2 already trust each other (T4, done earlier by the same six-digit comparison). */
async function trustEachOther(a: Awaited<ReturnType<typeof machineOn>>, b: Awaited<ReturnType<typeof machineOn>>) {
  const at = new Date().toISOString()
  const ka = (await loadOrCreateIdentity(a.store)).envelope.publicKey
  const kb = (await loadOrCreateIdentity(b.store)).envelope.publicKey
  await a.s.viewers.trustMachine({ machineId: b.machineId, userId: OWNER, publicKey: kb, label: 'desktop', trustedAt: at })
  await b.s.viewers.trustMachine({ machineId: a.machineId, userId: OWNER, publicKey: ka, label: 'laptop', trustedAt: at })
}

async function newViewer(cloud: Cloud, viewerId: string) {
  const key = await backend.generateKeypair()
  const nV = new Uint8Array(randomBytes(16))
  cloud.register(viewerId, key.publicKey, createHash('sha256').update(nV).digest('hex'))
  return { viewerId, key, nV }
}

/** What V shows: computed on V's side from what the Cloud carried. */
async function digitsOnV(cloud: Cloud, v: Awaited<ReturnType<typeof newViewer>>) {
  const p = cloud.viewers.get(v.viewerId)!.pairing!
  return sasOf(backend, v.key.publicKey, p.approver!.publicKey, v.nV, Buffer.from(p.nonceT!, 'base64'), { kind: 'viewer', id: v.viewerId, userId: OWNER })
}

const OK = async () => ({ ok: true as const })

afterEach(() => installTunnelSupervisor(null))

describe('contract 1.25.0 fixture viewer-approval.json', () => {
  test('the SAS vector and every `notThis` (keys swapped, nonces swapped, other person, no context)', async () => {
    const s = FX.sas
    const nV = Buffer.from(s.nV, 'base64'); const nT = Buffer.from(s.nT, 'base64')
    expect(await commitmentOf(backend, nV)).toBe(s.commitment)
    expect(JSON.stringify([s.candidate.kind, s.candidate.id, s.candidate.userId])).toBe(s.context)
    expect(await sasOf(backend, s.pubV, s.pubT, nV, nT, s.candidate)).toBe(s.sas)
    expect(await sasOf(backend, s.pubT, s.pubV, nV, nT, s.candidate)).toBe(s.notThis.keysSwapped)
    expect(await sasOf(backend, s.pubV, s.pubT, nT, nV, s.candidate)).toBe(s.notThis.noncesSwapped)
    // The Cloud's own suite derives `otherPerson` with userId `user_other_example` (wire-v1.test.ts).
    expect(await sasOf(backend, s.pubV, s.pubT, nV, nT, { ...s.candidate, userId: 'user_other_example' })).toBe(s.notThis.otherPerson)
    const noContext = createHash('sha256').update(s.label).update(Buffer.from(s.pubV, 'base64')).update(Buffer.from(s.pubT, 'base64')).update(nV).update(nT).digest()
    expect(String(noContext.readUInt32BE(0) % 1_000_000).padStart(6, '0')).toBe(s.notThis.noContext)
    for (const n of Object.values(s.notThis)) expect(n).not.toBe(s.sas)
  })

  test('the machine exchanges of the fixture read as this client reads them', async () => {
    const answer = (body: unknown, status = 200) => async () => Response.json(body, { status })
    const list = await listPersonViewers(answer(FX.machine.list.response))
    expect(list.userId).toBe('user_example')
    expect(list.viewers[0]).toMatchObject({ viewerId: 'viewer_example', status: 'pending', pairing: { attempt: 'attempt0example0000000', nonceT: null, nonceV: null, approver: null } })
    expect(list.machines.map((m) => m.machineId)).toEqual(['machine_t_example', 'machine_2_example'])
    const page = await readMailbox(answer(FX.machine.read.response))
    expect(page.items.map((i) => i.id)).toEqual(['m_approve_example'])
    expect(await ackMailbox(answer(FX.machine.ack.response), FX.machine.ack.request.ids)).toBe(1)
    // The request bodies this client sends are the fixture's and validate against the spec.
    expect(validate(spec, schema('PairingOffer'), FX.machine.offer.request)).toEqual([])
    expect(validate(spec, schema('MailboxPost'), FX.machine.post.request)).toEqual([])
    expect(validate(spec, schema('MailboxAck'), FX.machine.ack.request)).toEqual([])
  })

  test('the plaintexts of the fixture are applied (approve with label, full revoke) and pins open on V', async () => {
    const t = await backend.generateKeypair()
    const m2 = await backend.generateKeypair()
    const v = await backend.generateKeypair()
    const T: InstructionIdentity = { machineId: 'machine_t_example', workspaceId: WS, envelopePublicKey: t.publicKey, envelopePrivateKey: t.privateKey }
    const M2: InstructionIdentity = { machineId: 'machine_2_example', workspaceId: WS, envelopePublicKey: m2.publicKey, envelopePrivateKey: m2.privateKey }
    const viewers = new ViewerStore(memoryStore())
    await viewers.trustMachine({ machineId: T.machineId, userId: 'user_example', publicKey: t.publicKey, label: 'laptop', trustedAt: new Date().toISOString() })
    const at = new Date(Date.now() - 60_000).toISOString()
    const to = { id: M2.machineId, publicKey: m2.publicKey }
    const apply = (env: unknown) => applyInstruction({ backend, identity: M2, viewers, ownerUserId: 'user_example' }, env)
    expect(await apply(await sealInstruction(backend, T, to, { ...FX.plaintexts['viewer.approve'], envelopeKey: v.publicKey, at }))).toMatchObject({ ok: true, outcome: 'added' })
    expect((await viewers.get('viewer_example'))!.label).toBe('phone')
    expect(await apply(await sealInstruction(backend, T, to, { ...FX.plaintexts['viewer.revoke'], at: new Date().toISOString() }))).toMatchObject({ ok: true, outcome: 'removed' })
    // `viewer.pins` addressed to a machine and the reserved `backupkey.share`: unsupported_type (still decided).
    const pinsToMachine = await seal(backend, { plaintext: JSON.stringify({ ...FX.plaintexts['viewer.pins'], at }), senderMachineId: T.machineId, senderPrivateKey: t.privateKey, senderPublicKey: t.publicKey, recipientMachineId: M2.machineId, recipientPublicKey: m2.publicKey, instanceId: cloudInstanceId(WS) })
    expect(await apply(pinsToMachine)).toEqual({ ok: false, refuse: 'unsupported_type' })
    const share = await seal(backend, { plaintext: JSON.stringify({ t: 'backupkey.share', viewerId: 'viewer_example', userId: 'user_example', at }), senderMachineId: T.machineId, senderPrivateKey: t.privateKey, senderPublicKey: t.publicKey, recipientMachineId: M2.machineId, recipientPublicKey: m2.publicKey, instanceId: cloudInstanceId(WS) })
    expect(await apply(share)).toEqual({ ok: false, refuse: 'unsupported_type' })
    // V opens the fixture's pins plaintext against pubT.
    const pinsEnv = await sealInstruction(backend, T, { id: 'viewer_example', publicKey: v.publicKey }, { ...FX.plaintexts['viewer.pins'], at })
    const base = { viewerId: 'viewer_example', userId: 'user_example', workspaceId: WS, publicKey: v.publicKey, privateKey: v.privateKey }
    const opened = await openPins(backend, { ...base, approver: { id: T.machineId, publicKey: t.publicKey, confirmed: true as const } }, pinsEnv)
    expect(opened).toMatchObject({ ok: true, outcome: 'replaced' })
    expect(opened.ok && opened.pins.machines.map((m) => m.machineId)).toEqual(['machine_t_example', 'machine_2_example'])
    // An older or equal set changes nothing; another approver key, another viewer, another person: refused.
    expect(await openPins(backend, { ...base, approver: { id: T.machineId, publicKey: t.publicKey, confirmed: true as const }, current: { at } }, pinsEnv)).toMatchObject({ ok: true, outcome: 'unchanged' })
    expect(await openPins(backend, { ...base, approver: { id: T.machineId, publicKey: m2.publicKey, confirmed: true as const } }, pinsEnv)).toEqual({ ok: false, refuse: 'not_trusted' })
    expect(await openPins(backend, { ...base, userId: 'user_other', approver: { id: T.machineId, publicKey: t.publicKey, confirmed: true as const } }, pinsEnv)).toEqual({ ok: false, refuse: 'wrong_person' })
    const forOther = await sealInstruction(backend, T, { id: 'viewer_example', publicKey: v.publicKey }, { ...FX.plaintexts['viewer.pins'], viewerId: 'viewer_other', at })
    expect(await openPins(backend, { ...base, approver: { id: T.machineId, publicKey: t.publicKey, confirmed: true as const } }, forOther)).toEqual({ ok: false, refuse: 'wrong_viewer' })
  })
})

describe('§5.1–§5.3 over a fake Cloud: T approves V, M2 learns it from its mailbox', () => {
  test('pending → offer → reveal → the person types V\'s digits → approve to M2 + pins to V; M2 drains and acks', async () => {
    const cloud = fakeCloud()
    const T = await machineOn(cloud, 'machine-t', { name: 'laptop' })
    const M2 = await machineOn(cloud, 'machine-2', { name: 'desktop' })
    await trustEachOther(T, M2)
    installTunnelSupervisor(T.s)
    const V = await newViewer(cloud, 'viewer-1')

    const pending = await handleTunnelOp({ verb: 'remote-pending' })
    expect(pending).toMatchObject({ ok: true, viewers: [{ viewerId: 'viewer-1', attempt: { answered: false, revealed: false }, pairingId: null }] })
    expect(JSON.stringify(pending)).not.toContain(V.key.publicKey)

    const offered = await handleTunnelOp({ verb: 'remote-offer', viewerId: 'viewer-1' })
    expect(offered).toMatchObject({ ok: true, viewerId: 'viewer-1' })
    const pairingId = offered.pairingId as string
    // Not revealed yet: the attempt is re-read, nothing is shown.
    expect(await handleTunnelOp({ verb: 'remote-reveal', pairingId })).toEqual({ ok: true, revealed: false })
    cloud.reveal('viewer-1', b64(V.nV))
    expect(await handleTunnelOp({ verb: 'remote-reveal', pairingId })).toEqual({ ok: true, revealed: true })

    const digits = await digitsOnV(cloud, V)
    let asked = 0
    const r = await handleTunnelOp({ verb: 'pair-confirm', pairingId, digits }, async () => { asked++; return { ok: true } })
    expect(r).toMatchObject({ ok: true, kind: 'viewer', id: 'viewer-1', sealedFor: ['machine-2'], delivery: { posted: 2 } })
    expect(asked).toBe(1)
    expect(await T.s.viewers.get('viewer-1')).toMatchObject({ publicKey: V.key.publicKey, userId: OWNER })

    // V's pins: opened against pubT (the key the digits confirmed): T itself and M2.
    const vBox = cloud.boxes.get('viewer:viewer-1')!
    expect(vBox.map((h) => h.t)).toEqual(['viewer.pins'])
    const tKey = (await loadOrCreateIdentity(T.store)).envelope.publicKey
    const pins = await openPins(backend, { viewerId: 'viewer-1', userId: OWNER, workspaceId: WS, publicKey: V.key.publicKey, privateKey: V.key.privateKey, approver: { id: 'machine-t', publicKey: tKey, confirmed: true as const } }, vBox[0]!.envelope)
    expect(pins.ok && pins.pins.machines.map((m) => [m.machineId, m.envelopeKey])).toEqual([['machine-t', tKey], ['machine-2', (await loadOrCreateIdentity(M2.store)).envelope.publicKey]])

    // M2: one drain applies the approve and acknowledges it; the next finds nothing.
    expect(await M2.s.viewers.get('viewer-1')).toBeNull()
    const first = await M2.s.syncMailbox()
    expect(first.last).toEqual({ read: 1, applied: 1, refused: 0, acked: 1, held: 0, more: false })
    expect(await M2.s.viewers.get('viewer-1')).toMatchObject({ publicKey: V.key.publicKey, source: 'sealed' })
    expect(cloud.boxes.get('machine:machine-2')).toEqual([])
    expect((await M2.s.syncMailbox()).last).toEqual({ read: 0, applied: 0, refused: 0, acked: 0, held: 0, more: false })

    // Remote access OFF everywhere: nothing dialled; the Cloud saw only contract routes; every body validated.
    expect([...T.dials, ...M2.dials]).toEqual([])
    expect(cloud.problems).toEqual([])
    expect(cloud.deleted).toEqual([])
  })

  test('a wrong code ends the attempt in the Cloud (DELETE …/pairing?attempt=), approves nothing and posts nothing', async () => {
    const cloud = fakeCloud()
    const T = await machineOn(cloud, 'machine-t')
    installTunnelSupervisor(T.s)
    const V = await newViewer(cloud, 'viewer-1')
    const { pairingId } = await handleTunnelOp({ verb: 'remote-offer', viewerId: 'viewer-1' }) as { pairingId: string }
    cloud.reveal('viewer-1', b64(V.nV))
    const right = await digitsOnV(cloud, V)
    const wrong = String((Number(right) + 1) % 1_000_000).padStart(6, '0')
    // The reveal is read by the confirm itself (no separate reveal call).
    expect(await handleTunnelOp({ verb: 'pair-confirm', pairingId, digits: wrong }, OK)).toMatchObject({ ok: false, code: 'code_mismatch' })
    expect(cloud.deleted).toEqual([`viewer-1?attempt=${'attviewer-1'.padEnd(16, '0')}`])
    expect(await T.s.viewers.get('viewer-1')).toBeNull()
    expect(cloud.seen.some((l) => l.includes(`POST ${PATHS.mailbox}`))).toBe(false)
    // One guess: the right code afterwards finds no pairing.
    expect(await handleTunnelOp({ verb: 'pair-confirm', pairingId, digits: right }, OK)).toMatchObject({ ok: false, code: 'no_pairing' })
  })

  test('a reveal that does not open the commitment ends the attempt and is counted', async () => {
    const cloud = fakeCloud()
    const T = await machineOn(cloud, 'machine-t')
    installTunnelSupervisor(T.s)
    await newViewer(cloud, 'viewer-1')
    const { pairingId } = await handleTunnelOp({ verb: 'remote-offer', viewerId: 'viewer-1' }) as { pairingId: string }
    cloud.reveal('viewer-1', b64(new Uint8Array(randomBytes(16))))
    expect(await handleTunnelOp({ verb: 'remote-reveal', pairingId })).toMatchObject({ ok: false, code: 'commitment_mismatch' })
    expect(cloud.deleted).toHaveLength(1)
    expect(T.s.pairings.failed).toBe(1)
  })

  test('a refused step-up does not spend the attempt nor end it in the Cloud', async () => {
    const cloud = fakeCloud()
    const T = await machineOn(cloud, 'machine-t')
    installTunnelSupervisor(T.s)
    const V = await newViewer(cloud, 'viewer-1')
    const { pairingId } = await handleTunnelOp({ verb: 'remote-offer', viewerId: 'viewer-1' }) as { pairingId: string }
    cloud.reveal('viewer-1', b64(V.nV))
    const digits = await digitsOnV(cloud, V)
    expect(await handleTunnelOp({ verb: 'pair-confirm', pairingId, digits }, async () => ({ ok: false, code: 'no-presence', sentence: 'presence' }))).toMatchObject({ ok: false, code: 'no-presence' })
    expect(cloud.deleted).toEqual([])
    expect(await handleTunnelOp({ verb: 'pair-confirm', pairingId, digits }, OK)).toMatchObject({ ok: true, kind: 'viewer' })
  })

  test('another device already answered → pairing_taken; a list for another person → wrong_person; Cloud off → flow_disabled', async () => {
    const cloud = fakeCloud()
    const T = await machineOn(cloud, 'machine-t')
    const M2 = await machineOn(cloud, 'machine-2')
    await newViewer(cloud, 'viewer-1')
    installTunnelSupervisor(M2.s)
    expect(await handleTunnelOp({ verb: 'remote-offer', viewerId: 'viewer-1' })).toMatchObject({ ok: true })
    installTunnelSupervisor(T.s)
    expect(await handleTunnelOp({ verb: 'remote-offer', viewerId: 'viewer-1' })).toMatchObject({ ok: false, code: 'pairing_taken' })
    expect(await handleTunnelOp({ verb: 'remote-offer', viewerId: 'nobody' })).toMatchObject({ ok: false, code: 'viewer_not_found' })
    expect(T.s.pairings.list()).toEqual([])

    const other = fakeCloud({ listedUserId: 'someone-else' })
    const T2 = await machineOn(other, 'machine-t')
    await newViewer(other, 'viewer-9')
    installTunnelSupervisor(T2.s)
    expect(await handleTunnelOp({ verb: 'remote-offer', viewerId: 'viewer-9' })).toMatchObject({ ok: false, code: 'wrong_person' })
    expect(await handleTunnelOp({ verb: 'remote-pending' })).toMatchObject({ ok: false, code: 'wrong_person' })

    const off = fakeCloud({ remoteAccess: false })
    const T3 = await machineOn(off, 'machine-t')
    installTunnelSupervisor(T3.s)
    expect(await handleTunnelOp({ verb: 'remote-pending' })).toMatchObject({ ok: false, code: 'flow_disabled' })
  })

  test('revoke seals {viewerId, userId, at} to each trusted machine and posts it; M2 applies it', async () => {
    const cloud = fakeCloud()
    const T = await machineOn(cloud, 'machine-t')
    const M2 = await machineOn(cloud, 'machine-2')
    await trustEachOther(T, M2)
    const k = (await backend.generateKeypair()).publicKey
    const at = new Date(Date.now() - 60_000).toISOString()
    for (const m of [T, M2]) await m.s.viewers.add({ viewerId: 'viewer-1', userId: OWNER, publicKey: k, scope: 'interact', label: '', approvedAt: at, source: 'local', sourceAt: at })
    installTunnelSupervisor(T.s)
    const r = await handleTunnelOp({ verb: 'revoke', viewerId: 'viewer-1' })
    expect(r).toMatchObject({ ok: true, removed: true, sealedFor: ['machine-2'], delivery: { posted: 1 } })
    expect(cloud.boxes.get('machine:machine-2')!.map((h) => [h.t, h.subject])).toEqual([['viewer.revoke', 'viewer-1']])
    expect((await M2.s.syncMailbox()).last).toMatchObject({ applied: 1, acked: 1 })
    expect(await M2.s.viewers.get('viewer-1')).toBeNull()
    expect(cloud.problems).toEqual([])
  })
})

describe('§5.2 the mailbox drain: ack, replay, refusals, nothing unpaired', () => {
  async function seeded() {
    const cloud = fakeCloud()
    const T = await machineOn(cloud, 'machine-t')
    const M2 = await machineOn(cloud, 'machine-2')
    await trustEachOther(T, M2)
    const tId = await loadOrCreateIdentity(T.store)
    const me: InstructionIdentity = { machineId: 'machine-t', workspaceId: WS, envelopePublicKey: tId.envelope.publicKey, envelopePrivateKey: tId.envelope.privateKey }
    const to = { id: 'machine-2', publicKey: (await loadOrCreateIdentity(M2.store)).envelope.publicKey }
    const put = (t: string, envelope: unknown, id: string) => {
      const box = cloud.boxes.get('machine:machine-2') ?? []
      box.push({ id, from: { kind: 'machine', id: 'machine-t' }, t, subject: 'viewer-1', envelope, createdAt: new Date().toISOString(), digest: id })
      cloud.boxes.set('machine:machine-2', box)
    }
    return { cloud, T, M2, me, to, put }
  }

  test('a replayed approve is decided again (unchanged) and acked; acking an id twice is harmless', async () => {
    const { cloud, M2, me, to, put } = await seeded()
    const k = (await backend.generateKeypair()).publicKey
    const env = await sealInstruction(backend, me, to, { t: 'viewer.approve', viewerId: 'viewer-1', userId: OWNER, envelopeKey: k, at: new Date(Date.now() - 1000).toISOString() })
    put('viewer.approve', env, 'a1')
    put('viewer.approve', env, 'a2')
    expect((await M2.s.syncMailbox()).last).toEqual({ read: 2, applied: 2, refused: 0, acked: 2, held: 0, more: false })
    expect((await M2.s.viewers.list()).length).toBe(1)
    const request = (path: string, init?: RequestInit) => cloud.fetchFor('machine-2')(new Request(`${CLOUD}${path}`, init))
    expect(await ackMailbox(request, ['a1'])).toBe(0)
    expect(cloud.problems).toEqual([])
  })

  test('refused items (unknown sender, forged, pins, malformed) are acked; owner unknown is kept for later', async () => {
    const { cloud, M2, me, to, put } = await seeded()
    const stranger = await backend.generateKeypair()
    const forged = await sealInstruction(backend, { ...me, machineId: 'machine-x', envelopePublicKey: stranger.publicKey, envelopePrivateKey: stranger.privateKey }, to, { t: 'viewer.revoke', viewerId: 'viewer-1', userId: OWNER, at: new Date().toISOString() })
    put('viewer.revoke', forged, 'r1')
    put('viewer.pins', await sealInstruction(backend, me, to, { t: 'viewer.pins', viewerId: 'viewer-1', userId: OWNER, machines: [{ machineId: 'machine-t', envelopeKey: me.envelopePublicKey }], at: new Date().toISOString() }), 'r2')
    put('viewer.approve', { v: 2, nope: true }, 'r3')
    expect((await M2.s.syncMailbox()).last).toEqual({ read: 3, applied: 0, refused: 3, acked: 3, held: 0, more: false })
    expect(cloud.boxes.get('machine:machine-2')).toEqual([])

    // The owner cannot be read (the Cloud's /v1/machine answers 503): the item is not decided, so it stays.
    let applied = 0
    const held = await drainMailbox(async (path, init) => {
      if (path === PATHS.mailbox && (!init?.method || init.method === 'GET')) return Response.json({ items: [{ id: 'h1', from: { kind: 'machine', id: 'machine-t' }, t: 'viewer.approve', subject: 'v', envelope: { v: 2 }, createdAt: '2026-12-12T10:00:00.000Z' }], more: true })
      throw new Error(`unexpected ${path}`)
    }, async () => { applied++; return { ok: false, refuse: 'owner_unknown' } })
    expect(held).toEqual({ read: 1, applied: 0, refused: 0, acked: 0, held: 1, more: true })
    expect(applied).toBe(1) // `more` with nothing acked does not loop: one page per tick.
  })

  test('UNPAIRED: a tick makes no request and writes no file; a sync says so', async () => {
    const cloud = fakeCloud()
    const M = await machineOn(cloud, 'machine-u', { paired: false })
    expect((await M.s.syncMailbox())).toMatchObject({ paired: false, last: null, lastError: null })
    expect(cloud.seen).toEqual([])
    expect(M.store.files.size).toBe(0)
    installTunnelSupervisor(M.s)
    expect(await handleTunnelOp({ verb: 'remote-pending' })).toMatchObject({ ok: false, code: 'not_paired' })
    expect(cloud.seen).toEqual([])
    expect(M.store.files.size).toBe(0)
    const out: string[] = []
    expect(await runCloud(['viewers', 'sync'], { prefs: async () => ({}), ask: (req) => handleTunnelOp(req), serviceDown: 'down', out: (l) => out.push(l), err: (l) => out.push(l) })).toBe(0)
    expect(out.join('\n')).toContain('not connected')
    expect(cloud.seen).toEqual([])
    expect(M.store.files.size).toBe(0)
  })

  test('REMOTE ACCESS OFF: the mailbox still drains and the tunnel never dials', async () => {
    const { cloud, T, M2, me, to, put } = await seeded()
    put('viewer.approve', await sealInstruction(backend, me, to, { t: 'viewer.approve', viewerId: 'viewer-1', userId: OWNER, envelopeKey: (await backend.generateKeypair()).publicKey, at: new Date().toISOString() }), 'a1')
    await M2.s.reconcile()
    expect((await M2.s.summary())).toMatchObject({ enabled: false, running: false, why: 'disabled' })
    expect((await M2.s.syncMailbox()).last).toMatchObject({ applied: 1 })
    expect([...T.dials, ...M2.dials]).toEqual([])
    expect(cloud.seen.some((l) => l.includes(PATHS.tunnel))).toBe(false)
  })
})

describe('the poller: interval, bounded backoff, no busy loop', () => {
  test('failures double the wait up to the cap; a success resets it; unpaired never drains', async () => {
    let paired = true
    let fail = true
    let drains = 0
    const p = new MailboxPoller({ paired: async () => paired, drain: async (): Promise<DrainResult> => { drains++; if (fail) throw new Error('down'); return { read: 0, applied: 0, refused: 0, acked: 0, held: 0, more: false } }, intervalMs: 1000, maxBackoffMs: 8000 })
    expect(p.delay()).toBe(1000)
    const waits: number[] = []
    for (let i = 0; i < 5; i++) { await p.tick(); waits.push(p.delay()) }
    expect(waits).toEqual([2000, 4000, 8000, 8000, 8000])
    expect(p.status()).toMatchObject({ lastError: 'Error', failures: 5 })
    fail = false
    await p.tick()
    expect(p.delay()).toBe(1000)
    paired = false
    const before = drains
    await p.tick(); await p.tick()
    expect(drains).toBe(before)
  })

  test('the loop is armed by setTimeout only (start/stop), never re-entered while a tick runs', async () => {
    const scheduled: number[] = []
    let release!: () => void
    let drains = 0
    const p = new MailboxPoller({
      paired: async () => true,
      drain: async () => { drains++; await new Promise<void>((r) => { release = r }); return { read: 0, applied: 0, refused: 0, acked: 0, held: 0, more: false } },
      intervalMs: 60_000,
      schedule: (fn, ms) => { scheduled.push(ms); if (ms === 0) queueMicrotask(fn); return 0 as unknown as ReturnType<typeof setTimeout> },
    })
    p.start()
    await new Promise((r) => setTimeout(r, 5))
    const second = p.tick()
    expect(drains).toBe(1)
    release()
    await second
    await new Promise((r) => setTimeout(r, 5))
    expect(scheduled).toEqual([0, 60_000])
    p.stop()
  })
})

describe('the doors: CLI and HTTP for the Cloud-carried pairing', () => {
  test('`viewers pending`, `viewers offer` (waits for the reveal), then confirm; HTTP pending is loopback only', async () => {
    const cloud = fakeCloud()
    const T = await machineOn(cloud, 'machine-t')
    installTunnelSupervisor(T.s)
    const V = await newViewer(cloud, 'viewer-1')
    const out: string[] = []
    const deps = { prefs: async () => ({}), ask: (req: { op: string } & Record<string, unknown>) => handleTunnelOp(req, OK), serviceDown: 'down', out: (l: string) => out.push(l), err: (l: string) => out.push(`ERR ${l}`) }
    expect(await runCloud(['viewers', 'pending'], deps)).toBe(0)
    expect(out.join('\n')).toContain('viewer-1')
    let polls = 0
    expect(await runCloud(['viewers', 'offer', 'viewer-1'], { ...deps, sleep: async () => { if (++polls === 2) cloud.reveal('viewer-1', b64(V.nV)) } })).toBe(0)
    expect(out.join('\n')).toContain('It revealed')
    const pairingId = out.find((l) => l.startsWith('pairing'))!.split(/\s+/)[1]!
    expect(await runCloud(['viewers', 'confirm', pairingId, await digitsOnV(cloud, V)], deps)).toBe(0)
    expect(out.join('\n')).toContain('Approved: the viewer viewer-1')
    expect(out.join('\n')).not.toContain(V.key.publicKey)

    const local = { ask: (r: { op: string } & Record<string, unknown>) => handleTunnelOp(r), confirmHere: async () => null, loopback: (_r: Request, peer: string | null) => peer === '127.0.0.1' }
    const get = (peer: string) => handleRemoteViewersRoute(new Request('http://127.0.0.1/api/remote-viewers/pending'), new URL('http://127.0.0.1/api/remote-viewers/pending'), { cors: {}, peer }, local)
    expect((await get('10.0.0.9'))!.status).toBe(403)
    expect((await get('127.0.0.1'))!.status).toBe(200)
  })
})

// V1V.8 · the whole road for the remote viewer: T (presence) approves V, V opens the pins against the key the digits
// confirmed, then opens an E2E channel to EVERY pinned machine with the pinned key and reaches the read pages and the
// filtered `events` topic. The viewer side is `TestViewer`, written from the contract independently of channel.ts.
describe('V1V.8 · approve → pins → channel to each pinned machine → read pages and events', () => {
  async function identityOf(m: Awaited<ReturnType<typeof machineOn>>) {
    const env = (await loadOrCreateIdentity(m.store)).envelope
    return { machineId: m.machineId, workspaceId: WS, envelopePublicKey: env.publicKey, envelopePrivateKey: env.privateKey }
  }
  /** One channel between a TestViewer and a machine, with a Box on the machine end; returns a request/subscribe client. */
  async function connect(m: Awaited<ReturnType<typeof machineOn>>, viewer: TestViewer, ch: string, local: { paths: string[] }, events: Array<{ d: string; e?: string }>) {
    const hs = await viewer.hs1(ch)
    const r = await acceptHandshake({ backend, identity: await identityOf(m), viewers: m.s.viewers, ownerUserId: OWNER, replay: new ReplaySet() }, ch, { viewerId: viewer.viewerId, userId: OWNER }, hs as unknown as Record<string, unknown>)
    if (!r.ok) return { refused: r.refuse } as const
    if (!(await viewer.finish(ch, r.hs2))) return { refused: 'hs2_not_verified' } as const
    const out: Promise<{ n: number; box: string }>[] = []
    const box = new Box({
      local: { async fetch(method, path) { local.paths.push(`${method} ${path}`); return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"ok":true}') } } },
      stream: (_path, on) => { for (const e of events) on(e); return () => {} },
      remoteSessions: () => false, openSession: async () => ({ ok: false, code: 'invalid', reason: '' }), audit: () => {},
    }, { viewerId: viewer.viewerId, label: 'phone', scope: r.scope }, (msg) => { out.push(r.channel.seal(new TextEncoder().encode(JSON.stringify(msg)))) })
    const call = async (msg: Record<string, unknown>) => {
      const sealed = await viewer.seal(ch, msg)
      const plain = await r.channel.receive(sealed.n, sealed.box)
      expect(plain).not.toBeNull()
      await box.handle(plain!)
      const got: Record<string, any>[] = []
      for (const p of out.splice(0)) { const s = await p; got.push((await viewer.openBox(ch, s.n, s.box))!) }
      return got
    }
    return { call } as const
  }

  test('V reaches T and M2 (both pinned), new read routes answer, writes/approvals refused, events filtered', async () => {
    const cloud = fakeCloud()
    const T = await machineOn(cloud, 'machine-t', { name: 'laptop' })
    const M2 = await machineOn(cloud, 'machine-2', { name: 'desktop' })
    await trustEachOther(T, M2)
    installTunnelSupervisor(T.s)
    const V = await newViewer(cloud, 'viewer-1')
    const { pairingId } = await handleTunnelOp({ verb: 'remote-offer', viewerId: 'viewer-1' }) as { pairingId: string }
    cloud.reveal('viewer-1', b64(V.nV))
    expect(await handleTunnelOp({ verb: 'pair-confirm', pairingId, digits: await digitsOnV(cloud, V) }, OK)).toMatchObject({ ok: true, delivery: { posted: 2 } })
    await M2.s.syncMailbox()

    // V opens its pins against the key the six digits confirmed (the approver T): BOTH machines, with their keys.
    const tKey = (await identityOf(T)).envelopePublicKey
    const opened = await openPins(backend, { viewerId: 'viewer-1', userId: OWNER, workspaceId: WS, publicKey: V.key.publicKey, privateKey: V.key.privateKey, approver: { id: 'machine-t', publicKey: tKey, confirmed: true } }, cloud.boxes.get('viewer:viewer-1')![0]!.envelope)
    if (!opened.ok) throw new Error('pins did not open')
    expect(opened.pins.machines.map((m) => m.machineId).sort()).toEqual(['machine-2', 'machine-t'])

    for (const [m, ch] of [[T, 'AAAAAAAAAAAAAAAAAAAAAA'], [M2, 'BBBBBBBBBBBBBBBBBBBBBB']] as const) {
      const pin = opened.pins.machines.find((x) => x.machineId === m.machineId)!
      const viewer = new TestViewer(backend, 'viewer-1', OWNER, V.key, { id: m.machineId, envelopePublicKey: pin.envelopeKey, workspaceId: WS })
      const local = { paths: [] as string[] }
      const c = await connect(m, viewer, ch, local, [{ d: '{}', e: 'data-patch' }, { d: '{}', e: 'plan-limits' }, { d: '{}', e: 'connected' }])
      if ('refused' in c) throw new Error(`refused ${c.refused}`)
      const ok = await c.call({ t: 'req', id: 'r1', method: 'GET', path: '/api/plan-limits' })
      expect(ok[0]).toMatchObject({ t: 'res', id: 'r1', status: 200 })
      expect((await c.call({ t: 'req', id: 'r2', method: 'GET', path: '/api/session-groups' }))[0]).toMatchObject({ status: 200 })
      expect((await c.call({ t: 'req', id: 'r3', method: 'POST', path: '/api/session-groups', body: b64(new TextEncoder().encode('{}')) }))[0]).toMatchObject({ status: 405 })
      expect((await c.call({ t: 'req', id: 'r4', method: 'POST', path: '/api/remote-viewers/pair/confirm', body: b64(new TextEncoder().encode('{}')) }))[0]).toMatchObject({ status: 404 })
      expect((await c.call({ t: 'req', id: 'r5', method: 'GET', path: '/api/vault/status' }))[0]).toMatchObject({ status: 404 })
      expect(local.paths).toEqual(['GET /api/plan-limits', 'GET /api/session-groups'])
      const evts = await c.call({ t: 'sub', id: 's1', topic: 'events' })
      expect(evts).toEqual([{ t: 'evt', id: 's1', data: { d: '{}', e: 'plan-limits' } }])
    }

    // A machine V holds no pin for is never reached with a guessed key: hs2 signed by the real M3 does not verify
    // against a wrong pin, and M3 itself has not approved V.
    const M3 = await machineOn(cloud, 'machine-3')
    const wrongPin = new TestViewer(backend, 'viewer-1', OWNER, V.key, { id: 'machine-3', envelopePublicKey: tKey, workspaceId: WS })
    expect(await connect(M3, wrongPin, 'CCCCCCCCCCCCCCCCCCCCCC', { paths: [] }, [])).toEqual({ refused: 'not_approved' })
    expect([...T.dials, ...M2.dials, ...M3.dials]).toEqual([])
    expect(cloud.problems).toEqual([])
  })
})
