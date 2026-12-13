// V1V.7 · E12 (tunnel contract §5, §9, §11): the six-digit comparison with commitment, sealed approvals and
// revocations, the approved-viewer store v2 — and the handshake gate they feed. The viewer side is written
// here independently from the contract (node:crypto), so a test proves both halves agree.
import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, test } from 'bun:test'
import { cloudInstanceId, seal } from '../../../../contract/src/envelope'
import { commitmentOf, MAX_PENDING, PAIRING_TTL_MS, PairingBook, sasOf, type PairingRequest } from './approval'
import { acceptHandshake, ReplaySet } from './channel'
import { applyInstruction, sealForTrustedMachines, sealInstruction, type Instruction, type InstructionIdentity } from './instructions'
import { backend, CH, memoryStore, OWNER, WORKSPACE } from './core.testing'
import { TestViewer } from './viewer.testing'
import { MAX_TOMBSTONES, VIEWERS_FILE, ViewerStore, ViewerStoreError } from './viewers'

const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64')
/** Independent SHA-256 calculation, including r2's identity context extension. */
const contractSas = (pubX: string, pubT: string, nX: Uint8Array, nT: Uint8Array, ctx: Pick<PairingRequest, 'kind' | 'id' | 'userId'>) => {
  const h = createHash('sha256').update('agentistics-sas-v1').update(Buffer.from(pubX, 'base64')).update(Buffer.from(pubT, 'base64')).update(nX).update(nT).update(JSON.stringify([ctx.kind, ctx.id, ctx.userId])).digest()
  return String(h.readUInt32BE(0) % 1_000_000).padStart(6, '0')
}

async function machine(id: string, userId = OWNER, workspaceId = WORKSPACE) {
  const k = await backend.generateKeypair()
  const identity: InstructionIdentity = { machineId: id, workspaceId, envelopePublicKey: k.publicKey, envelopePrivateKey: k.privateKey }
  return { identity, userId, viewers: new ViewerStore(memoryStore()) }
}

/** A candidate device X: key, nonce, commitment. */
async function candidate(kind: 'viewer' | 'machine', id: string, userId = OWNER) {
  const key = await backend.generateKeypair()
  const nX = new Uint8Array(randomBytes(16))
  const request: PairingRequest = { kind, id, userId, publicKey: key.publicKey, commitment: createHash('sha256').update(nX).digest('hex'), label: 'phone' }
  return { key, nX, request }
}

function book(t: { identity: InstructionIdentity }, now = () => Date.now()) {
  return new PairingBook(backend, async () => ({ id: t.identity.machineId, publicKey: t.identity.envelopePublicKey }), now)
}

describe('§5 steps 1–4: numeric comparison with commitment', () => {
  test('the SAS includes identity context and produces six zero-padded digits', async () => {
    const nX = new Uint8Array(16).fill(1); const nT = new Uint8Array(16).fill(2)
    const a = (await backend.generateKeypair()).publicKey; const t = (await backend.generateKeypair()).publicKey
    const ctx = { kind: 'viewer' as const, id: 'viewer-9', userId: OWNER }
    const sas = await sasOf(backend, a, t, nX, nT, ctx)
    expect(sas).toMatch(/^\d{6}$/)
    expect(sas).toBe(contractSas(a, t, nX, nT, ctx))
    // Order matters: pubX ‖ pubT, nX ‖ nT.
    expect(await sasOf(backend, t, a, nX, nT, ctx)).toBe(contractSas(t, a, nX, nT, ctx))
    expect(await commitmentOf(backend, nX)).toBe(createHash('sha256').update(nX).digest('hex'))
  })

  test('relabeling kind, id or person cannot confirm the original candidate', async () => {
    const t = await machine('machine-1')
    const x = await candidate('viewer', 'viewer-9')
    for (const change of [{ kind: 'machine' as const }, { id: 'other-id' }, { userId: 'other-person' }]) {
      const pb = book(t)
      const b = await pb.begin({ ...x.request, ...change })
      if (!b.ok) throw new Error(b.refuse)
      await pb.reveal(b.answer.pairingId, b64(x.nX))
      const original = contractSas(x.key.publicKey, b.answer.publicKey, x.nX, Buffer.from(b.answer.nonce, 'base64'), x.request)
      expect(pb.confirm(b.answer.pairingId, original)).toEqual({ ok: false, refuse: 'code_mismatch' })
    }
  })

  test('happy path: begin → reveal → the digits the other device shows → the candidate', async () => {
    const t = await machine('machine-1')
    const pb = book(t)
    const x = await candidate('viewer', 'viewer-9')
    const begun = await pb.begin(x.request)
    if (!begun.ok) throw new Error(begun.refuse)
    expect(begun.answer.publicKey).toBe(t.identity.envelopePublicKey)
    const nT = Buffer.from(begun.answer.nonce, 'base64')
    expect(nT.length).toBe(16)
    expect(await pb.reveal(begun.answer.pairingId, b64(x.nX))).toEqual({ ok: true })
    const shownOnX = contractSas(x.request.publicKey, begun.answer.publicKey, x.nX, nT, x.request)
    const r = pb.confirm(begun.answer.pairingId, shownOnX)
    expect(r).toMatchObject({ ok: true, candidate: { id: 'viewer-9', publicKey: x.request.publicKey } })
    // Used once.
    expect(pb.confirm(begun.answer.pairingId, shownOnX)).toEqual({ ok: false, refuse: 'no_pairing' })
  })

  test('T never hands its own SAS out: begin/reveal/list carry no six digits', async () => {
    const t = await machine('machine-1')
    const pb = book(t)
    const x = await candidate('viewer', 'viewer-9')
    const begun = await pb.begin(x.request)
    if (!begun.ok) throw new Error('begin')
    const revealed = await pb.reveal(begun.answer.pairingId, b64(x.nX))
    const sas = contractSas(x.request.publicKey, begun.answer.publicKey, x.nX, Buffer.from(begun.answer.nonce, 'base64'), x.request)
    expect(JSON.stringify([begun, revealed, pb.list()])).not.toContain(sas)
  })

  test('§9 the Cloud substitutes keys: its own key under V\'s commitment fails the commitment', async () => {
    const t = await machine('machine-1')
    const pb = book(t)
    const v = await candidate('viewer', 'viewer-9')
    const cloudKey = await backend.generateKeypair()
    const begun = await pb.begin({ ...v.request, publicKey: cloudKey.publicKey }) // V's commitment, the Cloud's key
    if (!begun.ok) throw new Error('begin')
    // The Cloud cannot reveal a nonce for V's commitment other than V's own; revealing V's own gives V's digits…
    expect(await pb.reveal(begun.answer.pairingId, b64(v.nX))).toEqual({ ok: true })
    // …but the SAS now binds the Cloud's key, so the digits V shows (over V's own key) do not match.
    const shownOnV = contractSas(v.request.publicKey, begun.answer.publicKey, v.nX, Buffer.from(begun.answer.nonce, 'base64'), v.request)
    expect(pb.confirm(begun.answer.pairingId, shownOnV)).toEqual({ ok: false, refuse: 'code_mismatch' })
    expect(pb.failed).toBe(1)
  })

  test('§9 a nonce that does not open the commitment ends the attempt and is counted', async () => {
    const t = await machine('machine-1')
    const pb = book(t)
    const x = await candidate('viewer', 'viewer-9')
    const begun = await pb.begin(x.request)
    if (!begun.ok) throw new Error('begin')
    expect(await pb.reveal(begun.answer.pairingId, b64(new Uint8Array(randomBytes(16))))).toEqual({ ok: false, refuse: 'commitment_mismatch' })
    expect(await pb.reveal(begun.answer.pairingId, b64(x.nX))).toEqual({ ok: false, refuse: 'no_pairing' })
    expect(pb.failed).toBe(1)
  })

  test('one guess: a wrong code ends the attempt, the right one afterwards is too late', async () => {
    const t = await machine('machine-1')
    const pb = book(t)
    const x = await candidate('viewer', 'viewer-9')
    const begun = await pb.begin(x.request)
    if (!begun.ok) throw new Error('begin')
    await pb.reveal(begun.answer.pairingId, b64(x.nX))
    const right = contractSas(x.request.publicKey, begun.answer.publicKey, x.nX, Buffer.from(begun.answer.nonce, 'base64'), x.request)
    const wrong = String((Number(right) + 1) % 1_000_000).padStart(6, '0')
    expect(pb.confirm(begun.answer.pairingId, wrong)).toEqual({ ok: false, refuse: 'code_mismatch' })
    expect(pb.confirm(begun.answer.pairingId, right)).toEqual({ ok: false, refuse: 'no_pairing' })
  })

  test('confirm before reveal is refused and does NOT spend the attempt', async () => {
    const t = await machine('machine-1')
    const pb = book(t)
    const x = await candidate('viewer', 'viewer-9')
    const begun = await pb.begin(x.request)
    if (!begun.ok) throw new Error('begin')
    expect(pb.confirm(begun.answer.pairingId, '000000')).toEqual({ ok: false, refuse: 'not_revealed' })
    expect(await pb.reveal(begun.answer.pairingId, b64(x.nX))).toEqual({ ok: true })
  })

  test('a pairing expires after its TTL; a fifth one pushes out the oldest', async () => {
    let now = 1_000_000
    const t = await machine('machine-1')
    const pb = book(t, () => now)
    const first = await pb.begin((await candidate('viewer', 'v-0')).request)
    if (!first.ok) throw new Error('begin')
    for (let i = 1; i <= MAX_PENDING; i++) await pb.begin((await candidate('viewer', `v-${i}`)).request)
    expect(pb.list()).toHaveLength(MAX_PENDING)
    expect(pb.list().some((p) => p.pairingId === first.answer.pairingId)).toBe(false)
    now += PAIRING_TTL_MS
    expect(pb.list()).toHaveLength(0)
  })

  test('invalid requests and approving itself are refused', async () => {
    const t = await machine('machine-1')
    const pb = book(t)
    const x = await candidate('viewer', 'viewer-9')
    for (const bad of [null, {}, { ...x.request, kind: 'admin' }, { ...x.request, id: 'a/b' }, { ...x.request, commitment: 'zz' }, { ...x.request, publicKey: 'not base64!' }, { ...x.request, label: 'x'.repeat(81) }]) {
      expect(await pb.begin(bad)).toEqual({ ok: false, refuse: 'invalid' })
    }
    expect(await pb.begin({ ...x.request, publicKey: t.identity.envelopePublicKey })).toEqual({ ok: false, refuse: 'self' })
    expect(await pb.begin({ ...x.request, kind: 'machine', id: 'machine-1' })).toEqual({ ok: false, refuse: 'self' })
  })
})

/** T (machine-2, trusted by machine-1) and the receiving machine-1. */
async function pair() {
  const m1 = await machine('machine-1')
  const t = await machine('machine-2')
  await m1.viewers.trustMachine({ machineId: 'machine-2', userId: OWNER, publicKey: t.identity.envelopePublicKey, label: 'desktop', trustedAt: new Date().toISOString() })
  const removed: string[] = []
  const apply = (env: unknown, owner: string | null = OWNER, now?: () => number) => applyInstruction({ backend, identity: m1.identity, viewers: m1.viewers, ownerUserId: owner, onRemoved: (id) => { removed.push(id) }, ...(now ? { now } : {}) }, env)
  return { m1, t, apply, removed }
}

const approve = (viewerId: string, envelopeKey: string, over: Partial<Instruction> = {}): Instruction =>
  ({ t: 'viewer.approve', viewerId, userId: OWNER, envelopeKey, at: new Date().toISOString(), ...over } as Instruction)

async function handshake(m: { identity: InstructionIdentity; viewers: ViewerStore }, v: TestViewer) {
  return acceptHandshake({ backend, identity: m.identity, viewers: m.viewers, ownerUserId: OWNER, replay: new ReplaySet() }, CH, { viewerId: v.viewerId, userId: v.userId }, await v.hs1(CH) as unknown as Record<string, unknown>)
}

describe('§5 step 5: a sealed viewer.approve from a trusted device', () => {
  test('contract-today revoke defaults to the authenticated sender person and envelope time', async () => {
    const { m1, t, apply, removed } = await pair()
    const at = new Date(Date.now() - 1000).toISOString()
    await m1.viewers.add({ viewerId: 'v-1', userId: OWNER, publicKey: t.identity.envelopePublicKey, scope: 'interact', label: '', approvedAt: at, sourceAt: at })
    const send = (body: unknown) => seal(backend, {
      plaintext: JSON.stringify(body), senderMachineId: t.identity.machineId,
      senderPrivateKey: t.identity.envelopePrivateKey, senderPublicKey: t.identity.envelopePublicKey,
      recipientMachineId: m1.identity.machineId, recipientPublicKey: m1.identity.envelopePublicKey,
      instanceId: cloudInstanceId(WORKSPACE),
    })
    const env = await send({ t: 'viewer.revoke', viewerId: 'v-1' })
    expect(await apply(env)).toMatchObject({ ok: true, outcome: 'removed' })
    expect((await m1.viewers.tombstone('v-1'))!.at).toBe(env.createdAt)
    expect(await m1.viewers.get('v-1')).toBeNull()
    expect(removed).toEqual(['v-1'])
    expect(await apply(await send({ t: 'viewer.revoke', viewerId: 'v-1', userId: null }))).toMatchObject({ refuse: 'malformed' })
    expect(await apply(await send({ t: 'viewer.revoke', viewerId: 'v-1', at: null }))).toMatchObject({ refuse: 'malformed' })
    await m1.viewers.trustMachine({ machineId: t.identity.machineId, userId: 'other-person', publicKey: t.identity.envelopePublicKey, label: '', trustedAt: at })
    expect(await apply(env)).toMatchObject({ refuse: 'wrong_person' })
  })

  test('an old revoke cannot remove a later approval, including renewal of the same pin', async () => {
    const { m1, t, apply, removed } = await pair()
    const to = { id: m1.identity.machineId, publicKey: m1.identity.envelopePublicKey }
    const now = Date.now()
    const at = (delta: number) => new Date(now + delta).toISOString()
    const send = (instr: Instruction) => sealInstruction(backend, t.identity, to, instr)
    const rev = await send({ t: 'viewer.revoke', viewerId: 'v-1', userId: OWNER, at: at(-2000) })
    await apply(await send(approve('v-1', t.identity.envelopePublicKey, { at: at(-3000) })))
    await apply(await send(approve('v-1', t.identity.envelopePublicKey, { at: at(-1000) })))
    // r3: an ignored old revoke says so (`superseded`), never `already_removed` while the viewer stays approved.
    expect(await apply(rev)).toMatchObject({ ok: true, outcome: 'superseded' })
    expect(await m1.viewers.get('v-1')).not.toBeNull()
    expect(removed).toEqual([])
    // Local re-approval is also newer than this replay.
    await m1.viewers.remove('v-1', at(-500))
    await m1.viewers.add({ viewerId: 'v-1', userId: OWNER, publicKey: t.identity.envelopePublicKey, scope: 'interact', label: '', approvedAt: at(0), source: 'local', sourceAt: at(0) })
    await apply(rev)
    expect(await m1.viewers.get('v-1')).not.toBeNull()
  })

  test('tombstone compaction survives a reload and refuses replay at or below its floor', async () => {
    const store = memoryStore()
    const viewers = new ViewerStore(store)
    const { m1, t } = await pair()
    const at = new Date(Date.now() - 2000).toISOString()
    await viewers.trustMachine((await m1.viewers.trustedMachine('machine-2'))!)
    await viewers.remove('v-1', at)
    for (let i = 0; i < MAX_TOMBSTONES; i++) await viewers.remove(`evict-${i}`, new Date(Date.now() - 1000).toISOString())
    const saved = JSON.parse(new TextDecoder().decode(store.files.get(VIEWERS_FILE)!))
    expect(saved.revoked).toHaveLength(MAX_TOMBSTONES)
    expect(saved.revoked.find((t: { viewerId: string }) => t.viewerId === 'v-1')).toBeUndefined()
    const reloaded = new ViewerStore(store)
    const env = await sealInstruction(backend, t.identity, { id: m1.identity.machineId, publicKey: m1.identity.envelopePublicKey }, approve('v-1', t.identity.envelopePublicKey, { at }))
    expect(await applyInstruction({ backend, identity: m1.identity, viewers: reloaded, ownerUserId: OWNER }, env)).toEqual({ ok: false, refuse: 'revoked' })
    expect(await reloaded.get('v-1')).toBeNull()
  })
  test('golden: T seals, machine-1 applies, and the viewer\'s handshake is now accepted', async () => {
    const { m1, t, apply } = await pair()
    const v = await TestViewer.create(backend, 'viewer-9', OWNER, { id: 'machine-1', envelopePublicKey: m1.identity.envelopePublicKey, workspaceId: WORKSPACE })
    expect(await handshake(m1, v)).toEqual({ ok: false, refuse: 'not_approved' })
    const env = await sealInstruction(backend, t.identity, { id: 'machine-1', publicKey: m1.identity.envelopePublicKey }, approve('viewer-9', v.key.publicKey, { label: 'phone' }))
    expect(await apply(env)).toEqual({ ok: true, t: 'viewer.approve', viewerId: 'viewer-9', outcome: 'added' })
    expect(await m1.viewers.get('viewer-9')).toMatchObject({ publicKey: v.key.publicKey, scope: 'interact', source: 'sealed', label: 'phone' })
    expect((await handshake(m1, v)).ok).toBe(true)
  })

  test('§9 the Cloud registers its own viewer key: no pin anywhere → not_approved', async () => {
    const { m1 } = await pair()
    const cloudViewer = await TestViewer.create(backend, 'viewer-cloud', OWNER, { id: 'machine-1', envelopePublicKey: m1.identity.envelopePublicKey, workspaceId: WORKSPACE })
    expect(await handshake(m1, cloudViewer)).toEqual({ ok: false, refuse: 'not_approved' })
  })

  test('§9 forged approve: the Cloud seals it under a trusted machine\'s id with its own key → refused, nothing added', async () => {
    const { m1, apply } = await pair()
    const cloud = await backend.generateKeypair()
    const forged = await seal(backend, {
      plaintext: JSON.stringify(approve('viewer-x', cloud.publicKey)),
      senderMachineId: 'machine-2', senderPrivateKey: cloud.privateKey, senderPublicKey: cloud.publicKey,
      recipientMachineId: 'machine-1', recipientPublicKey: m1.identity.envelopePublicKey, instanceId: cloudInstanceId(WORKSPACE),
    })
    expect(await apply(forged)).toEqual({ ok: false, refuse: 'not_trusted' })
    // Same, but the forger also swaps in the trusted machine's PUBLIC key in the header: the DH fails.
    const swapped = { ...forged, senderPublicKey: (await m1.viewers.trustedMachine('machine-2'))!.publicKey }
    expect(await apply(swapped)).toEqual({ ok: false, refuse: 'not_trusted' })
    expect(await m1.viewers.list()).toHaveLength(0)
  })

  test('a sender this machine never paired with is refused before anything is opened (no TOFU)', async () => {
    const { m1, apply } = await pair()
    const stranger = await machine('machine-9')
    const env = await sealInstruction(backend, stranger.identity, { id: 'machine-1', publicKey: m1.identity.envelopePublicKey }, approve('viewer-x', stranger.identity.envelopePublicKey))
    expect(await apply(env)).toEqual({ ok: false, refuse: 'unknown_sender' })
  })

  test('addressed to another machine, or under another workspace → refused', async () => {
    const { m1, t, apply } = await pair()
    const other = await machine('machine-3')
    const toOther = await sealInstruction(backend, t.identity, { id: 'machine-3', publicKey: other.identity.envelopePublicKey }, approve('v-1', other.identity.envelopePublicKey))
    expect(await apply(toOther)).toEqual({ ok: false, refuse: 'not_trusted' })
    const otherWs = await sealInstruction(backend, { ...t.identity, workspaceId: 'ws-2' }, { id: 'machine-1', publicKey: m1.identity.envelopePublicKey }, approve('v-1', other.identity.envelopePublicKey))
    expect(await apply(otherWs)).toEqual({ ok: false, refuse: 'not_trusted' })
  })

  test('§9 wrong person: a viewer of someone else, or this machine owned by someone else → wrong_person', async () => {
    const { m1, t, apply } = await pair()
    const to = { id: 'machine-1', publicKey: m1.identity.envelopePublicKey }
    const k = (await backend.generateKeypair()).publicKey
    expect(await apply(await sealInstruction(backend, t.identity, to, approve('v-1', k, { userId: 'user-other' })))).toEqual({ ok: false, refuse: 'wrong_person' })
    expect(await apply(await sealInstruction(backend, t.identity, to, approve('v-1', k)), 'user-other')).toEqual({ ok: false, refuse: 'wrong_person' })
    // A trusted machine of ANOTHER person cannot approve for this owner either.
    await m1.viewers.trustMachine({ machineId: 'machine-2', userId: 'user-other', publicKey: t.identity.envelopePublicKey, label: 'x', trustedAt: new Date().toISOString() })
    expect(await apply(await sealInstruction(backend, t.identity, to, approve('v-1', k)))).toEqual({ ok: false, refuse: 'wrong_person' })
    expect(await m1.viewers.list()).toHaveLength(0)
  })

  test('owner not known yet → refused, never guessed', async () => {
    const { m1, t, apply } = await pair()
    const env = await sealInstruction(backend, t.identity, { id: 'machine-1', publicKey: m1.identity.envelopePublicKey }, approve('v-1', t.identity.envelopePublicKey))
    expect(await apply(env, null)).toEqual({ ok: false, refuse: 'owner_unknown' })
  })

  test('`at` freshness: in the future of the seal, or older than the window → stale', async () => {
    const { m1, t, apply } = await pair()
    const to = { id: 'machine-1', publicKey: m1.identity.envelopePublicKey }
    const k = (await backend.generateKeypair()).publicKey
    expect(await apply(await sealInstruction(backend, t.identity, to, approve('v-1', k, { at: new Date(Date.now() + 3 * 3600_000).toISOString() })))).toEqual({ ok: false, refuse: 'stale' })
    expect(await apply(await sealInstruction(backend, t.identity, to, approve('v-1', k, { at: new Date(Date.now() - 8 * 24 * 3600_000).toISOString() })))).toEqual({ ok: false, refuse: 'stale' })
    // An `at` written after the seal is refused even when it is no longer in the future of the applier.
    const late = await sealInstruction(backend, t.identity, to, approve('v-1', k, { at: new Date(Date.now() + 3 * 3600_000).toISOString() }))
    expect(await apply(late, OWNER, () => Date.now() + 4 * 3600_000)).toEqual({ ok: false, refuse: 'stale' })
    // The envelope itself, applied 8 days later (an offline laptop that waited too long) → stale.
    const env = await sealInstruction(backend, t.identity, to, approve('v-1', k))
    expect(await apply(env, OWNER, () => Date.now() + 8 * 24 * 3600_000)).toEqual({ ok: false, refuse: 'stale' })
    // …and 6 days later it still applies (mailbox).
    expect(await apply(env, OWNER, () => Date.now() + 6 * 24 * 3600_000)).toMatchObject({ ok: true, outcome: 'added' })
  })

  test('§9 replay: the same approve twice is idempotent; replayed after a revoke it cannot resurrect the viewer', async () => {
    const { m1, t, apply, removed } = await pair()
    const to = { id: 'machine-1', publicKey: m1.identity.envelopePublicKey }
    const k = (await backend.generateKeypair()).publicKey
    const at = new Date(Date.now() - 60_000).toISOString()
    const env = await sealInstruction(backend, t.identity, to, approve('v-1', k, { at }))
    expect(await apply(env)).toMatchObject({ ok: true, outcome: 'added' })
    expect(await apply(env)).toMatchObject({ ok: true, outcome: 'unchanged' })
    const rev = await sealInstruction(backend, t.identity, to, { t: 'viewer.revoke', viewerId: 'v-1', userId: OWNER, at: new Date().toISOString() })
    expect(await apply(rev)).toMatchObject({ ok: true, outcome: 'removed' })
    expect(removed).toEqual(['v-1'])
    expect(await apply(rev)).toMatchObject({ ok: true, outcome: 'already_removed' })
    expect(await apply(env)).toEqual({ ok: false, refuse: 'revoked' })
    expect(await m1.viewers.get('v-1')).toBeNull()
    // A NEWER approval (a person approving the device again) wins over the tombstone.
    const again = await sealInstruction(backend, t.identity, to, approve('v-1', k, { at: new Date(Date.now() + 1000).toISOString() }))
    expect(await apply(again)).toMatchObject({ ok: true, outcome: 'added' })
  })

  test('an older approve with a different key does not roll back a newer one; a newer one replaces and closes channels', async () => {
    const { m1, t, apply, removed } = await pair()
    const to = { id: 'machine-1', publicKey: m1.identity.envelopePublicKey }
    const k1 = (await backend.generateKeypair()).publicKey
    const k2 = (await backend.generateKeypair()).publicKey
    const now = Date.now()
    expect(await apply(await sealInstruction(backend, t.identity, to, approve('v-1', k2, { at: new Date(now - 1000).toISOString() })))).toMatchObject({ outcome: 'added' })
    expect(await apply(await sealInstruction(backend, t.identity, to, approve('v-1', k1, { at: new Date(now - 5000).toISOString() })))).toMatchObject({ outcome: 'unchanged' })
    expect((await m1.viewers.get('v-1'))!.publicKey).toBe(k2)
    expect(await apply(await sealInstruction(backend, t.identity, to, approve('v-1', k1, { at: new Date(now).toISOString() })))).toMatchObject({ outcome: 'replaced' })
    expect((await m1.viewers.get('v-1'))!.publicKey).toBe(k1)
    expect(removed).toEqual(['v-1'])
  })

  test('§9 a revoked viewer\'s handshake is refused at once', async () => {
    const { m1, t, apply } = await pair()
    const v = await TestViewer.create(backend, 'viewer-9', OWNER, { id: 'machine-1', envelopePublicKey: m1.identity.envelopePublicKey, workspaceId: WORKSPACE })
    const to = { id: 'machine-1', publicKey: m1.identity.envelopePublicKey }
    await apply(await sealInstruction(backend, t.identity, to, approve('viewer-9', v.key.publicKey, { at: new Date(Date.now() - 1000).toISOString() })))
    expect((await handshake(m1, v)).ok).toBe(true)
    await apply(await sealInstruction(backend, t.identity, to, { t: 'viewer.revoke', viewerId: 'viewer-9', userId: OWNER, at: new Date().toISOString() }))
    expect(await handshake(m1, v)).toEqual({ ok: false, refuse: 'not_approved' })
  })

  test('an approved viewer is a trusted device too: it can approve another viewer (§5 "or an approved viewer")', async () => {
    const m1 = await machine('machine-1')
    const phone = await backend.generateKeypair()
    await m1.viewers.add({ viewerId: 'viewer-phone', userId: OWNER, publicKey: phone.publicKey, scope: 'interact', label: 'phone', approvedAt: new Date().toISOString() })
    const laptop = (await backend.generateKeypair()).publicKey
    const env = await seal(backend, {
      plaintext: JSON.stringify(approve('viewer-laptop', laptop)),
      senderMachineId: 'viewer-phone', senderPrivateKey: phone.privateKey, senderPublicKey: phone.publicKey,
      recipientMachineId: 'machine-1', recipientPublicKey: m1.identity.envelopePublicKey, instanceId: cloudInstanceId(WORKSPACE),
    })
    expect(await applyInstruction({ backend, identity: m1.identity, viewers: m1.viewers, ownerUserId: OWNER }, env)).toMatchObject({ ok: true, outcome: 'added' })
  })

  test('malformed plaintexts and envelopes are refused', async () => {
    const { m1, t, apply } = await pair()
    expect(await apply(null)).toEqual({ ok: false, refuse: 'malformed' })
    expect(await apply({ v: 2 })).toEqual({ ok: false, refuse: 'malformed' })
    for (const body of ['not json', '{"t":"viewer.admin","viewerId":"v","userId":"user-owner","at":"2026-01-01T00:00:00Z"}', JSON.stringify({ t: 'viewer.approve', viewerId: 'v', userId: OWNER, envelopeKey: 'short', at: new Date().toISOString() })]) {
      const env = await seal(backend, { plaintext: body, senderMachineId: 'machine-2', senderPrivateKey: t.identity.envelopePrivateKey, senderPublicKey: t.identity.envelopePublicKey, recipientMachineId: 'machine-1', recipientPublicKey: m1.identity.envelopePublicKey, instanceId: cloudInstanceId(WORKSPACE) })
      expect(await apply(env)).toEqual({ ok: false, refuse: 'malformed' })
    }
  })

  test('sealing goes to the PINNED trusted machines of that person only, never itself', async () => {
    const m1 = await machine('machine-1')
    const m2 = await machine('machine-2')
    const m3 = await machine('machine-3')
    await m1.viewers.trustMachine({ machineId: 'machine-2', userId: OWNER, publicKey: m2.identity.envelopePublicKey, label: 'a', trustedAt: new Date().toISOString() })
    await m1.viewers.trustMachine({ machineId: 'machine-3', userId: 'user-other', publicKey: m3.identity.envelopePublicKey, label: 'b', trustedAt: new Date().toISOString() })
    await m1.viewers.trustMachine({ machineId: 'machine-1', userId: OWNER, publicKey: m1.identity.envelopePublicKey, label: 'self', trustedAt: new Date().toISOString() })
    const out = await sealForTrustedMachines(backend, m1.identity, m1.viewers, approve('v-1', m3.identity.envelopePublicKey))
    expect(out.map((o) => o.to)).toEqual(['machine-2'])
    // …and machine-2, trusting machine-1, applies it.
    await m2.viewers.trustMachine({ machineId: 'machine-1', userId: OWNER, publicKey: m1.identity.envelopePublicKey, label: 'c', trustedAt: new Date().toISOString() })
    expect(await applyInstruction({ backend, identity: m2.identity, viewers: m2.viewers, ownerUserId: OWNER }, out[0]!.envelope)).toMatchObject({ ok: true, outcome: 'added' })
  })
})

describe('the store, v2', () => {
  test('a v1 file reads as v2 with no trusted machines and no tombstones, and is written back as v2', async () => {
    const store = memoryStore()
    const v1 = { version: 1, viewers: [{ viewerId: 'v-1', userId: OWNER, publicKey: 'A'.repeat(60), scope: 'read', label: 'p', approvedAt: '2026-11-01T00:00:00Z' }] }
    store.files.set(VIEWERS_FILE, new TextEncoder().encode(JSON.stringify(v1)))
    const s = new ViewerStore(store)
    expect(await s.list()).toHaveLength(1)
    expect(await s.trustedMachines()).toEqual([])
    await s.remove('v-1', '2026-12-01T00:00:00.000Z')
    const back = JSON.parse(new TextDecoder().decode(store.files.get(VIEWERS_FILE)!))
    expect(back).toMatchObject({ version: 2, viewers: [], trusted: [], revoked: [{ viewerId: 'v-1', at: '2026-12-01T00:00:00.000Z' }] })
  })
  test('a damaged v2 file is a refusal, never an empty set', async () => {
    const store = memoryStore()
    store.files.set(VIEWERS_FILE, new TextEncoder().encode(JSON.stringify({ version: 2, viewers: [], trusted: [{ machineId: 'x' }], revoked: [] })))
    await expect(new ViewerStore(store).list()).rejects.toBeInstanceOf(ViewerStoreError)
  })
  test('a tombstone keeps the LATER time, an add clears it, and tombstones are bounded', async () => {
    const s = new ViewerStore(memoryStore())
    await s.remove('v-1', '2026-12-02T00:00:00.000Z')
    await s.remove('v-1', '2026-12-01T00:00:00.000Z')
    expect((await s.tombstone('v-1'))!.at).toBe('2026-12-02T00:00:00.000Z')
    await s.add({ viewerId: 'v-1', userId: OWNER, publicKey: 'A'.repeat(60), scope: 'interact', label: '', approvedAt: '2026-12-03T00:00:00Z' })
    expect(await s.tombstone('v-1')).toBeNull()
    for (let i = 0; i < MAX_TOMBSTONES + 5; i++) await s.remove(`x-${i}`, '2026-12-01T00:00:00.000Z')
    expect(await s.tombstone('x-0')).not.toBeNull() // persisted compaction floor
    expect(await s.tombstone(`x-${MAX_TOMBSTONES + 4}`)).not.toBeNull()
  })
  test('trust and untrust a machine', async () => {
    const s = new ViewerStore(memoryStore())
    await s.trustMachine({ machineId: 'm-2', userId: OWNER, publicKey: 'B'.repeat(60), label: 'desk', trustedAt: '2026-12-01T00:00:00Z' })
    expect(await s.trustedMachine('m-2')).not.toBeNull()
    expect(await s.untrustMachine('m-2')).toBe(true)
    expect(await s.untrustMachine('m-2')).toBe(false)
    expect(() => s.trustMachine({ machineId: 'a/b', userId: OWNER, publicKey: 'B'.repeat(60), label: '', trustedAt: 'x' })).toThrow(ViewerStoreError)
  })
})
