// V1V.7 r6 · E12.MITM, T side (tunnel contract 02 §5 step 2/4, §5.5 — tunnel 1.4.0, machine HTTP 1.25.0).
// The code back: T shows a second code only after the person typed the candidate's digits AND presence passed; the
// candidate trusts the offer's pubT (and opens what it sealed) only once that code was typed. T pins the candidate key
// it read in step 1. Vectors from the Cloud's fixture; a malicious Cloud that offers its own key gets nothing.
// Every Cloud here is an in-process fake; nothing dials, remote access stays off.
import { afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { CONTRACT_VERSION, PATHS, VIEWER_APPROVAL } from '../../../../contract/src/index.ts'
import { runCloud } from '../../cli-cloud.ts'
import { loadOrCreateIdentity, saveCredential } from '../identity.ts'
import { CodeBackGate, CONFIRM_ENTRIES, CONFIRM_LABEL, confirmOf, PairingBook, SAS_LABEL, sasOf, type ConfirmedApprover } from './approval.ts'
import { acceptHandshake, ReplaySet } from './channel.ts'
import { backend, CH, memoryStore } from './core.testing.ts'
import { applyInstruction, sealInstruction, type InstructionIdentity } from './instructions.ts'
import { buildPins, openPins, sealPins } from './pins.ts'
import { handleTunnelOp, installTunnelSupervisor, TunnelSupervisor } from './service.ts'
import { TestViewer } from './viewer.testing.ts'
import { ViewerStore } from './viewers.ts'
import { TUNNEL_CONTRACT } from './wire.ts'

const CONTRACT = join(import.meta.dir, '../../../../contract')
const SPEC = Bun.YAML.parse(await Bun.file(join(CONTRACT, 'openapi/machine-v1.yaml')).text()) as Record<string, any>
const FX = (await Bun.file(join(CONTRACT, 'fixtures/v1/viewer-approval.json')).json()) as Record<string, any>
const OWNER = 'r6-owner', WS = 'r6-ws'
const iso = (n = Date.now()) => new Date(n).toISOString()
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'))
const hash = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const OK = async () => ({ ok: true as const })
afterEach(() => installTunnelSupervisor(null))

// ── 1. the contract and the Cloud's vectors (T list item 7, item 9) ───────────────────────────────────────────────

describe('contract 1.26.0 / tunnel 1.4.0', () => {
  test('the constants this machine uses are the spec\'s', () => {
    const K = SPEC['x-agentistics-constants']
    expect(CONTRACT_VERSION).toBe('1.26.0')
    expect(TUNNEL_CONTRACT).toBe('1.4.0')
    // The spec is at tunnel 1.5.0 (RN.5 adds only the OPTIONAL `runnerCert`); this machine still speaks 1.4.0.
    expect(K.tunnel.contract).toBe('1.5.0')
    expect(K.viewerApproval.confirmLabel).toBe(CONFIRM_LABEL)
    expect(K.viewerApproval.confirmEntries).toBe(CONFIRM_ENTRIES)
    expect(VIEWER_APPROVAL.confirmLabel).toBe(CONFIRM_LABEL)
    expect(VIEWER_APPROVAL.confirmEntries).toBe(CONFIRM_ENTRIES)
    expect(FX.confirm.label).toBe(CONFIRM_LABEL)
    expect(FX.sas.label).toBe(SAS_LABEL)
  })

  test('confirm 791212 and every notThis, recomputed with confirmOf/sasOf', async () => {
    const s = FX.sas, c = FX.confirm
    const nV = unb64(s.nV), nT = unb64(s.nT)
    expect(c.confirm).toBe('791212')
    expect(await confirmOf(backend, s.pubV, s.pubT, nV, nT, s.candidate)).toBe(c.confirm)
    expect(await sasOf(backend, s.pubV, s.pubT, nV, nT, s.candidate)).toBe(c.notThis.sasItself)
    expect(await confirmOf(backend, s.pubT, s.pubV, nV, nT, s.candidate)).toBe(c.notThis.keysSwapped)
    expect(await confirmOf(backend, s.pubV, s.pubT, nV, nT, { ...s.candidate, userId: 'user_other_example' })).toBe(c.notThis.otherPerson)
    for (const n of Object.values(c.notThis)) expect(n).not.toBe(c.confirm)
  })

  test('maliciousOffer: the digits and the code V would expect from a Cloud posing as T', async () => {
    const s = FX.sas, m = FX.confirm.maliciousOffer
    const nV = unb64(s.nV)
    expect(await sasOf(backend, s.pubV, m.pubT, nV, unb64(m.nT), s.candidate)).toBe(m.sasOnV)
    expect(await confirmOf(backend, s.pubV, m.pubT, nV, unb64(m.nT), s.candidate)).toBe(m.confirmOnV)
    expect(m.confirmOnV).toBe(FX.confirm.notThis.maliciousOffer)
    // The real T's code for the real transcript is not the one V expects from the malicious offer.
    expect(m.confirmOnV).not.toBe(FX.confirm.confirm)
  })
})

// ── 2. PairingBook: the code back exists only after a successful confirm (item 1), the pinned key (item 1b) ───────

async function local() {
  const t = await backend.generateKeypair()
  const x = await backend.generateKeypair()
  const nX = new Uint8Array(16).fill(9)
  const pb = new PairingBook(backend, async () => ({ id: 'r6-t', publicKey: t.publicKey }))
  const req = { kind: 'viewer' as const, id: 'r6-v', userId: OWNER, publicKey: x.publicKey, commitment: hash(nX), label: 'phone' }
  const begun = await pb.begin(req)
  if (!begun.ok) throw new Error(begun.refuse)
  const nT = unb64(begun.answer.nonce)
  return { pb, t, x, nX, nT, req, id: begun.answer.pairingId, answer: begun.answer }
}

describe('PairingBook (T)', () => {
  test('a right code returns the candidate AND the code back; it equals what the candidate computes', async () => {
    const w = await local()
    expect(await w.pb.reveal(w.id, b64(w.nX))).toEqual({ ok: true })
    const digits = await sasOf(backend, w.x.publicKey, w.t.publicKey, w.nX, w.nT, w.req)
    const r = w.pb.confirm(w.id, digits)
    if (!r.ok) throw new Error(r.refuse)
    expect(r.confirmCode).toMatch(/^\d{6}$/)
    expect(r.confirmCode).toBe(await confirmOf(backend, w.x.publicKey, w.t.publicKey, w.nX, w.nT, w.req))
    expect(r.confirmCode).not.toBe(digits)
  })

  test('nothing before success carries it: begin, reveal, list, ready, a wrong code', async () => {
    const w = await local()
    await w.pb.reveal(w.id, b64(w.nX))
    const code = await confirmOf(backend, w.x.publicKey, w.t.publicKey, w.nX, w.nT, w.req)
    const seen = JSON.stringify([w.answer, w.pb.list(), w.pb.ready(w.id)])
    expect(seen).not.toContain(code)
    const wrong = w.pb.confirm(w.id, '000000' === code ? '111111' : '000000')
    expect(wrong).toEqual({ ok: false, refuse: 'code_mismatch' })
    expect(JSON.stringify(wrong)).not.toContain(code)
  })

  test('the key read in step 1 is pinned: the same key passes, another one ends the attempt', async () => {
    const w = await local()
    expect(w.pb.sameCandidateKey(w.id, w.x.publicKey)).toBe(true)
    const other = await backend.generateKeypair()
    const failed = w.pb.failed
    expect(w.pb.sameCandidateKey(w.id, other.publicKey)).toBe(false)
    expect(w.pb.failed).toBe(failed + 1)
    expect(w.pb.list()).toEqual([])
    expect(w.pb.ready(w.id)).toBe(false)
  })
})

// ── 3. the remote T over a fake Cloud: pubV pinned, code back after presence, never sent (items 1b, 2, 3) ─────────

async function world() {
  const store = memoryStore()
  await saveCredential(store, { cloudUrl: 'https://r6-cloud.invalid', machineId: 'r6-t', workspaceId: WS, refreshToken: 'TEST-ONLY' })
  const t = (await loadOrCreateIdentity(store)).envelope
  const v = await backend.generateKeypair()
  const nV = new Uint8Array(16).fill(71)
  const bodies: string[] = [], deleted: string[] = [], posts: any[] = []
  let listFails = false
  const pairing: any = { viewerId: 'r6-v', attempt: 'r6-attempt-00000001', commitment: hash(nV), approver: null, nonceT: null, nonceV: null, startedAt: iso(), expiresAt: iso(Date.now() + 600000) }
  const row: any = { viewerId: 'r6-v', publicKey: v.publicKey, label: 'phone', fingerprint: 'test-fp', status: 'pending', createdAt: iso(), pairing }
  const s = new TunnelSupervisor({ store, prefs: { enabled: async () => false, set: async () => {} }, mailboxMs: 0, agent: 'r6',
    local: { fetch: async () => ({ status: 200, headers: {}, body: new Uint8Array() }) }, stream: () => () => {},
    connect: () => { throw new Error('no tunnel permitted') },
    fetch: async (req) => {
      const u = new URL(req.url), p = u.pathname
      const body = req.method === 'GET' || req.method === 'DELETE' ? '' : await req.clone().text()
      const hs: string[] = []
      req.headers.forEach((value, key) => { hs.push(`${key}: ${value}`) })
      bodies.push(`${req.method} ${p}${u.search} ${hs.join('\n')} ${body}`)
      if (p === PATHS.token) return Response.json({ access_token: 'TEST', token_type: 'DPoP', expires_in: 900, machine_id: 'r6-t', workspace_id: WS, flows: {} })
      if (p === PATHS.machine) return Response.json({ id: 'r6-t', name: 'r6', workspaceId: WS, ownerUserId: OWNER, flows: { remoteAccess: true } })
      if (p === PATHS.machineViewers) return listFails ? Response.json({ error: 'internal' }, { status: 500 }) : Response.json({ userId: OWNER, viewers: [row], machines: [] })
      if (p.endsWith('/pairing/offer')) { const o = JSON.parse(body); pairing.nonceT = o.nonce; pairing.approver = { kind: 'machine', id: 'r6-t', publicKey: t.publicKey, label: 'r6' }; return Response.json(pairing) }
      if (p.endsWith('/pairing') && req.method === 'DELETE') { deleted.push(u.searchParams.get('attempt') ?? ''); return new Response(null, { status: 204 }) }
      if (p === PATHS.mailbox && req.method === 'POST') { posts.push(JSON.parse(body)); return Response.json({ accepted: posts.at(-1).items.length, duplicates: 0 }, { status: 202 }) }
      if (p === PATHS.mailbox) return Response.json({ items: [], more: false })
      throw new Error(`unexpected fake request ${p}`)
    },
  })
  installTunnelSupervisor(s)
  const ctx = { kind: 'viewer' as const, id: 'r6-v', userId: OWNER }
  const digits = () => sasOf(backend, v.publicKey, t.publicKey, nV, unb64(pairing.nonceT), ctx)
  const codeOnV = () => confirmOf(backend, v.publicKey, t.publicKey, nV, unb64(pairing.nonceT), ctx)
  const offer = async () => { const r = await s.remoteOffer('r6-v'); if (!r.ok) throw new Error(r.refuse); return r.pairingId }
  return { s, t, v, nV, row, pairing, bodies, deleted, posts, digits, codeOnV, offer, ctx, failList: (f: boolean) => { listFails = f } }
}

describe('T over the Cloud', () => {
  test('pubV changed after the offer: remote-reveal ends the attempt (DELETE) and nothing can be confirmed', async () => {
    const w = await world()
    const id = await w.offer()
    w.row.publicKey = (await backend.generateKeypair()).publicKey
    w.pairing.nonceV = b64(w.nV)
    expect(await w.s.remoteReveal(id)).toEqual({ ok: false, refuse: 'key_changed' })
    expect(w.deleted).toEqual([w.pairing.attempt])
    expect(await w.s.confirmPairing(id, await w.digits(), OK)).toEqual({ ok: false, refuse: 'no_pairing' })
    expect(await w.s.viewers.get('r6-v')).toBeNull()
    expect(w.posts).toEqual([])
  })

  test('pubV changed after the reveal: confirm re-reads before spending, ends it, approves nothing, shows no code', async () => {
    const w = await world()
    const id = await w.offer()
    w.pairing.nonceV = b64(w.nV)
    expect(await w.s.remoteReveal(id)).toEqual({ ok: true, revealed: true })
    w.row.publicKey = (await backend.generateKeypair()).publicKey
    const r = await w.s.confirmPairing(id, await w.digits(), OK)
    expect(r).toEqual({ ok: false, refuse: 'key_changed' })
    expect(w.deleted).toEqual([w.pairing.attempt])
    expect(await w.s.viewers.get('r6-v')).toBeNull()
    expect(w.posts).toEqual([])
    expect(JSON.stringify(r)).not.toContain(await w.codeOnV())
  })

  test('an unreadable directory at confirm refuses WITHOUT spending the attempt', async () => {
    const w = await world()
    const id = await w.offer()
    w.pairing.nonceV = b64(w.nV)
    await w.s.remoteReveal(id)
    w.failList(true)
    expect(await w.s.confirmPairing(id, await w.digits(), OK)).toEqual({ ok: false, refuse: 'unreachable' })
    w.failList(false)
    const r = await w.s.confirmPairing(id, await w.digits(), OK)
    expect(r).toMatchObject({ ok: true, kind: 'viewer', id: 'r6-v', confirmCode: await w.codeOnV() })
  })

  test('presence refused: no code back and the attempt is not spent; presence ok: the code, never sent to the Cloud', async () => {
    const w = await world()
    const id = await w.offer()
    w.pairing.nonceV = b64(w.nV)
    await w.s.remoteReveal(id)
    const code = await w.codeOnV()
    const refused = await handleTunnelOp({ verb: 'pair-confirm', pairingId: id, digits: await w.digits() }, async () => ({ ok: false, code: 'no-presence', sentence: 'no' }))
    expect(refused).toMatchObject({ ok: false, code: 'no-presence' })
    expect(JSON.stringify(refused)).not.toContain(code)
    const ok = await handleTunnelOp({ verb: 'pair-confirm', pairingId: id, digits: await w.digits() }, OK)
    expect(ok).toMatchObject({ ok: true, kind: 'viewer', confirmCode: code })
    expect(String(ok.confirmSentence)).toContain(`Type this code on the browser: ${code.slice(0, 3)} ${code.slice(3)}`)
    expect(w.posts.length).toBe(1)
    // The code back travels in no request to the Cloud: no body, no query, no header carries it.
    for (const b of w.bodies) expect(b).not.toContain(code)
    for (const b of w.bodies) expect(b).not.toContain(`${code.slice(0, 3)} ${code.slice(3)}`)
  })

  test('the CLI prints the code back grouped, with the sentence the person reads', async () => {
    const lines: string[] = []
    const code = await runCloud(['viewers', 'confirm', 'pid', '123456'], {
      prefs: async () => ({}),
      ask: async () => ({ ok: true, kind: 'viewer', id: 'r6-v', sealedFor: [], confirmCode: '042137' }),
      serviceDown: 'down', out: (l: string) => lines.push(l), err: (l: string) => lines.push(`ERR ${l}`),
    })
    expect(code).toBe(0)
    expect(lines.join('\n')).toContain('Type this code on the browser: 042 137')
  })
})

// ── 4. the candidate's side (items 4, 5, 6) ──────────────────────────────────────────────────────────────────────

async function gateFor(code?: string) {
  const s = FX.sas
  const g = await CodeBackGate.create(backend, { pubX: s.pubV, pubT: s.pubT, nX: unb64(s.nV), nT: unb64(s.nT), candidate: s.candidate, approverId: 'machine_t_example' })
  return { g, code: code ?? FX.confirm.confirm as string }
}

describe('CodeBackGate (the candidate)', () => {
  test('no approver until the code back matched; then T\'s key, confirmed', async () => {
    const { g } = await gateFor()
    expect(g.approver()).toBeNull()
    expect(g.type('791 212')).toEqual({ ok: true })
    expect(g.approver()).toEqual({ id: 'machine_t_example', publicKey: FX.sas.pubT, confirmed: true })
  })

  test('three entries: two wrong then right is accepted; the third wrong ends it, after which the right one is refused', async () => {
    const a = (await gateFor()).g
    expect(a.type('000000')).toEqual({ ok: false, left: 2, ended: false })
    expect(a.type(FX.sas.sas)).toEqual({ ok: false, left: 1, ended: false }) // the SAS itself is not the code
    expect(a.type('791212')).toEqual({ ok: true })
    const b = (await gateFor()).g
    b.type('1'); b.type('abcdef')
    expect(b.type(FX.confirm.notThis.maliciousOffer)).toEqual({ ok: false, left: 0, ended: true })
    expect(b.ended).toBe(true)
    expect(b.type('791212')).toEqual({ ok: false, left: 0, ended: true })
    expect(b.approver()).toBeNull()
  })

  test('an empty, non-string or wrong-length code never confirms and each counts as one entry', async () => {
    for (const bad of ['', null, undefined, 791212, '79121', '7912120', '791 21', {}, ['791212'], true] as unknown[]) {
      const { g } = await gateFor()
      expect(g.type(bad as string)).toEqual({ ok: false, left: 2, ended: false })
      expect(g.approver()).toBeNull()
      expect(g.ended).toBe(false)
      expect(g.type('791212')).toEqual({ ok: true }) // still within the three entries, so the right one works
    }
    const { g } = await gateFor()
    for (const bad of ['', null, 791212] as unknown[]) g.type(bad as string)
    expect(g.ended).toBe(true)
    expect(g.type('791212')).toEqual({ ok: false, left: 0, ended: true })
    expect(g.approver()).toBeNull()
  })

  test('typings in flight cannot share one entry', async () => {
    const { g } = await gateFor()
    const r = await Promise.all(Array.from({ length: 6 }, async () => g.type('000000')))
    expect(r.filter((x) => !x.ok && x.ended).length).toBe(4)
    expect(g.ended).toBe(true)
  })

  test('openPins refuses any approver not built by the gate, before looking at the envelope', async () => {
    const v = await backend.generateKeypair()
    const base = { viewerId: 'v', userId: 'u', workspaceId: WS, publicKey: v.publicKey, privateKey: v.privateKey }
    for (const approver of [{ id: 'm', publicKey: v.publicKey }, { id: 'm', publicKey: v.publicKey, confirmed: false }, { id: 'm', publicKey: v.publicKey, confirmed: 'true' }, null]) {
      expect(await openPins(backend, { ...base, approver: approver as unknown as ConfirmedApprover }, { not: 'an envelope' })).toEqual({ ok: false, refuse: 'not_confirmed' })
    }
  })

  test('T4: a machine candidate keeps nothing of the offer — a key an offer named is never trusted to approve', async () => {
    const m = await backend.generateKeypair()
    const offerKey = await backend.generateKeypair()
    const M: InstructionIdentity = { machineId: 'm-cand', workspaceId: WS, envelopePublicKey: m.publicKey, envelopePrivateKey: m.privateKey }
    const viewers = new ViewerStore(memoryStore())
    // The offer named `t-offer` with `offerKey`; nothing stored it. A viewer.approve sealed by that key is refused.
    const env = await sealInstruction(backend, { machineId: 't-offer', workspaceId: WS, envelopePublicKey: offerKey.publicKey, envelopePrivateKey: offerKey.privateKey }, { id: M.machineId, publicKey: m.publicKey },
      { t: 'viewer.approve', viewerId: 'evil-v', userId: OWNER, envelopeKey: (await backend.generateKeypair()).publicKey, at: iso(Date.now() - 1000) })
    const r = await applyInstruction({ backend, identity: M, viewers, ownerUserId: OWNER }, env)
    expect(r.ok).toBe(false)
    expect(await viewers.trustedMachines()).toEqual([])
    expect(await viewers.get('evil-v')).toBeNull()
  })
})

// ── 5. the attack (item 8): a Cloud posing as T toward V ─────────────────────────────────────────────────────────

describe('attack: a malicious Cloud offers its own key and seals its own viewer.pins', () => {
  test('V opens no pins and is approved nowhere; the real T\'s code does not unlock it; no channel', async () => {
    // The real T and its pairing with V through the Cloud: the person did it right on the real T.
    const w = await world()
    const id = await w.offer()
    w.pairing.nonceV = b64(w.nV)
    await w.s.remoteReveal(id)
    const real = await w.s.confirmPairing(id, await w.digits(), OK)
    if (!real.ok) throw new Error(real.refuse)

    // Meanwhile the Cloud showed V ANOTHER offer: its own key and nonce under the real machine's id.
    const evil = await backend.generateKeypair()
    const nEvil = new Uint8Array(16).fill(13)
    const gate = await CodeBackGate.create(backend, { pubX: w.v.publicKey, pubT: evil.publicKey, nX: w.nV, nT: nEvil, candidate: w.ctx, approverId: 'r6-t' })
    const EVIL: InstructionIdentity = { machineId: 'r6-t', workspaceId: WS, envelopePublicKey: evil.publicKey, envelopePrivateKey: evil.privateKey }
    const at = iso(Date.now() - 1000)
    const evilPins = await sealPins(backend, EVIL, { viewerId: 'r6-v', publicKey: w.v.publicKey }, await buildPins(EVIL, new ViewerStore(memoryStore()), { viewerId: 'r6-v', userId: OWNER }, at))
    const vSide = { viewerId: 'r6-v', userId: OWNER, workspaceId: WS, publicKey: w.v.publicKey, privateKey: w.v.privateKey }

    // No code typed: no approver, so the pins cannot even be offered to openPins as confirmed.
    expect(gate.approver()).toBeNull()
    expect(await openPins(backend, { ...vSide, approver: { id: 'r6-t', publicKey: evil.publicKey } as unknown as ConfirmedApprover }, evilPins)).toEqual({ ok: false, refuse: 'not_confirmed' })
    // The person types the code the REAL T showed (another transcript): refused, three times, the attempt ends.
    for (let i = 0; i < 3; i++) expect(gate.type(real.confirmCode).ok).toBe(false)
    expect(gate.ended).toBe(true)
    expect(gate.approver()).toBeNull()

    // The real T sealed V's pins to V's real key with ITS key: a V that confirmed the evil key could not open them, and
    // V holding the gate's (absent) approver has nothing to pin: no machine key, no channel to anyone.
    const realPins = w.posts[0].items.find((i: any) => i.t === 'viewer.pins').envelope
    const evilApprover = { id: 'r6-t', publicKey: evil.publicKey, confirmed: true as const }
    expect(await openPins(backend, { ...vSide, approver: evilApprover }, realPins)).toEqual({ ok: false, refuse: 'not_trusted' })

    // And the machine the Cloud impersonated never approved V on the strength of the evil offer: a fresh T with no
    // confirmed attempt refuses V's handshake (no pin → not_approved).
    const freshViewers = new ViewerStore(memoryStore())
    const tv = await TestViewer.create(backend, 'r6-v', OWNER, { id: 'r6-t', envelopePublicKey: w.t.publicKey, workspaceId: WS })
    const hs = await acceptHandshake({ backend, identity: { machineId: 'r6-t', workspaceId: WS, envelopePublicKey: w.t.publicKey, envelopePrivateKey: w.t.privateKey }, viewers: freshViewers, ownerUserId: OWNER, replay: new ReplaySet() }, CH, { viewerId: 'r6-v', userId: OWNER }, (await tv.hs1(CH)) as never)
    expect(hs).toEqual({ ok: false, refuse: 'not_approved' })
  })

  test('with the real code back, V opens exactly the real T\'s pins — the happy path the attack could not reach', async () => {
    const w = await world()
    const id = await w.offer()
    w.pairing.nonceV = b64(w.nV)
    await w.s.remoteReveal(id)
    const real = await w.s.confirmPairing(id, await w.digits(), OK)
    if (!real.ok) throw new Error(real.refuse)
    const gate = await CodeBackGate.create(backend, { pubX: w.v.publicKey, pubT: w.pairing.approver.publicKey, nX: w.nV, nT: unb64(w.pairing.nonceT), candidate: w.ctx, approverId: 'r6-t' })
    expect(gate.type(real.confirmCode)).toEqual({ ok: true })
    const realPins = w.posts[0].items.find((i: any) => i.t === 'viewer.pins').envelope
    const opened = await openPins(backend, { viewerId: 'r6-v', userId: OWNER, workspaceId: WS, publicKey: w.v.publicKey, privateKey: w.v.privateKey, approver: gate.approver()! }, realPins)
    expect(opened).toMatchObject({ ok: true, outcome: 'replaced' })
    expect(opened.ok && opened.pins.machines.map((m) => [m.machineId, m.envelopeKey])).toEqual([['r6-t', w.t.publicKey]])
  })
})
