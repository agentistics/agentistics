/**
 * V1V.7 r4 — regression tests for the Codex QA r3 findings (qa-v1v7-e12.md §QA r3):
 *  Q1  the mailbox answer is read with a hard byte cap BEFORE it is parsed, and one envelope over the contract ceiling
 *      is never handed to authentication;
 *  Q2  a sealed approval delivery the mailbox refused is kept in a durable outbox and sent again without asking for
 *      presence again;
 *  Q3  the remote pairing index never outlives the live pairing book.
 */
import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { PATHS, VIEWER_APPROVAL } from '@agentistics/contract'
import { backend, memoryStore } from './core.testing'
import { loadOrCreateIdentity, saveCredential } from '../identity'
import { TunnelSupervisor, installTunnelSupervisor, handleTunnelOp } from './service'
import { MailboxError, MAILBOX_PAGE_MAX, SMALL_BODY_MAX, VIEWERS_BODY_MAX, listPersonViewers, readCapped, readMailbox, postMailbox } from './mailbox'
import { ViewerStore, MAX_OUTBOX, OUTBOX_MAX_TRIES } from './viewers'

const OWNER = 'qa-owner', WS = 'qa-ws'
const iso = (n = Date.now()) => new Date(n).toISOString()
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
const hash = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
afterEach(() => installTunnelSupervisor(null))

/** A response whose body is produced in 32 KiB pulls, counting what was pulled. */
function streaming(total: number, headers: Record<string, string> = {}) {
  const state = { pulled: 0, cancelled: false }
  const chunk = new Uint8Array(32768).fill(0x41)
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (state.pulled >= total) { c.close(); return }
      const n = Math.min(chunk.length, total - state.pulled)
      state.pulled += n
      c.enqueue(chunk.slice(0, n))
    },
    cancel() { state.cancelled = true },
  })
  return { state, res: new Response(body, { headers }) }
}

test('Q1 readCapped cuts a 4 MiB stream at the cap with bounded memory, and never parses it', async () => {
  const { state, res } = streaming(4 * 1024 * 1024)
  await expect(readCapped(res, 100_000)).rejects.toMatchObject({ code: 'response_too_large' })
  expect(state.cancelled).toBe(true)
  expect(state.pulled).toBeLessThanOrEqual(100_000 + 3 * 32768) // the reader buffers a little; never the 4 MiB
})

test('Q1 a declared length over the cap is refused unread', async () => {
  const { state, res } = streaming(1024, { 'content-length': String(10 * 1024 * 1024) })
  await expect(readCapped(res, 1000)).rejects.toBeInstanceOf(MailboxError)
  expect(state.pulled).toBe(0)
})

test('Q1 the mailbox page budget holds 100 valid envelopes at the contract ceiling', () => {
  expect(MAILBOX_PAGE_MAX).toBeGreaterThan(VIEWER_APPROVAL.pageSize * VIEWER_APPROVAL.maxEnvelopeBytes)
  expect(MAILBOX_PAGE_MAX).toBeLessThan(VIEWER_APPROVAL.pageSize * VIEWER_APPROVAL.maxEnvelopeBytes * 1.1)
})

test('Q1 (P14) readMailbox stops a 4 MiB page at the budget instead of buffering it', async () => {
  const total = 4 * 1024 * 1024
  const { state, res } = streaming(total)
  await expect(readMailbox(async () => res)).rejects.toMatchObject({ code: 'response_too_large' })
  expect(state.pulled).toBeLessThan(MAILBOX_PAGE_MAX + 4 * 32768)
})

test('Q1 a full page of 100 ceiling-sized envelopes still reads', async () => {
  const envelope = { v: 2, ciphertext: 'A'.repeat(VIEWER_APPROVAL.maxEnvelopeBytes - 200) }
  expect(JSON.stringify(envelope).length).toBeLessThanOrEqual(VIEWER_APPROVAL.maxEnvelopeBytes)
  const items = Array.from({ length: VIEWER_APPROVAL.pageSize }, (_, i) => ({ id: `i${i}`, t: 'viewer.approve', envelope }))
  const page = await readMailbox(async () => Response.json({ items, more: false }))
  expect(page.items).toHaveLength(VIEWER_APPROVAL.pageSize)
  expect(page.items.every((x) => !('unreadable' in x))).toBe(true)
})

test('Q1 one envelope over the contract ceiling is not authenticated: it comes back only as an id to ack', async () => {
  const over = { v: 2, ciphertext: 'A'.repeat(VIEWER_APPROVAL.maxEnvelopeBytes + 1) }
  const page = await readMailbox(async () => Response.json({ items: [{ id: 'big', t: 'viewer.approve', envelope: over }], more: false }))
  expect(page.items).toEqual([{ id: 'big', unreadable: true }])
})

test('Q1 the other r3 reads are capped: viewers list, offer/post/error answers', async () => {
  await expect(listPersonViewers(async () => streaming(VIEWERS_BODY_MAX + 40_000).res)).rejects.toMatchObject({ code: 'response_too_large' })
  await expect(postMailbox(async () => new Response(streaming(SMALL_BODY_MAX + 40_000).res.body, { status: 202 }), [{ to: { kind: 'machine', id: 'm' }, t: 'viewer.approve', subject: 'v', envelope: {} } as never])).rejects.toMatchObject({ code: 'response_too_large' })
  const err = streaming(SMALL_BODY_MAX + 40_000)
  await expect(readMailbox(async () => new Response(err.res.body, { status: 500 }))).rejects.toMatchObject({ code: 'response_too_large' })
})

async function world() {
  const store = memoryStore()
  await saveCredential(store, { cloudUrl: 'https://qa-cloud.invalid', machineId: 'qa-t', workspaceId: WS, refreshToken: 'TEST-ONLY' })
  const t = (await loadOrCreateIdentity(store)).envelope
  const v = await backend.generateKeypair()
  const nV = new Uint8Array(16).fill(71)
  const seen: string[] = [], posts: any[] = []
  let now = Date.now(), mailboxState: 'ok' | 'full' | 'down' = 'ok'
  const pairing: any = { viewerId: 'qa-v', attempt: 'qa-attempt-0000001', commitment: hash(nV), approver: null, nonceT: null, nonceV: null, startedAt: iso(now), expiresAt: iso(now + 600000) }
  const row: any = { viewerId: 'qa-v', publicKey: v.publicKey, label: 'QA phone', fingerprint: 'test-fp', status: 'pending', createdAt: iso(now), pairing }
  const s = new TunnelSupervisor({ store, prefs: { enabled: async () => false, set: async () => {} }, mailboxMs: 0, now: () => now, agent: 'qa',
    local: { fetch: async () => ({ status: 200, headers: {}, body: new Uint8Array() }) }, stream: () => () => {},
    connect: () => { throw new Error('no tunnel permitted') },
    fetch: async req => {
      const p = new URL(req.url).pathname; seen.push(`${req.method} ${p}`)
      if (p === PATHS.token) return Response.json({ access_token: 'TEST', token_type: 'DPoP', expires_in: 900, machine_id: 'qa-t', workspace_id: WS, flows: {} })
      if (p === PATHS.machine) return Response.json({ id: 'qa-t', name: 'qa', workspaceId: WS, ownerUserId: OWNER, flows: { remoteAccess: true } })
      if (p === PATHS.machineViewers) return Response.json({ userId: OWNER, viewers: [row], machines: [] })
      if (p.endsWith('/pairing/offer')) { const o: any = await req.json(); pairing.nonceT = o.nonce; pairing.approver = { kind: 'machine', id: 'qa-t', publicKey: t.publicKey }; return Response.json(pairing) }
      if (p.endsWith('/pairing') && req.method === 'DELETE') return new Response(null, { status: 204 })
      if (p === PATHS.mailbox && req.method === 'POST') {
        if (mailboxState === 'down') throw new TypeError('network down')
        if (mailboxState === 'full') return Response.json({ error: 'mailbox_full' }, { status: 409 })
        const body = await req.json(); posts.push(body)
        return Response.json({ accepted: (body as any).items.length, duplicates: 0 }, { status: 202 })
      }
      if (p === PATHS.mailbox) return Response.json({ items: [], more: false })
      throw new Error(`unexpected fake request ${p}`)
    },
  })
  installTunnelSupervisor(s)
  const m = await backend.generateKeypair() // another machine of the same person, trusted: it gets the viewer.approve copy
  await s.viewers.trustMachine({ machineId: 'qa-m', userId: OWNER, publicKey: m.publicKey, label: '', trustedAt: iso() })
  const digits = (nT = pairing.nonceT) => String(createHash('sha256').update('agentistics-sas-v1').update(Buffer.from(v.publicKey, 'base64')).update(Buffer.from(t.publicKey, 'base64')).update(nV).update(Buffer.from(nT, 'base64')).update(JSON.stringify(['viewer', 'qa-v', OWNER])).digest().readUInt32BE(0) % 1000000).padStart(6, '0')
  return { s, store, t, v, nV, seen, posts, pairing, digits, setNow: (n: number) => { now = n }, mailbox: (m: 'ok' | 'full' | 'down') => { mailboxState = m } }
}

async function approveWith(w: Awaited<ReturnType<typeof world>>, mailbox: 'ok' | 'full' | 'down') {
  w.mailbox(mailbox)
  const r = await w.s.remoteOffer('qa-v'); if (!r.ok) throw Error('offer')
  w.pairing.nonceV = b64(w.nV)
  let stepUps = 0
  const out = await handleTunnelOp({ verb: 'pair-confirm', pairingId: r.pairingId, digits: w.digits() }, async () => { stepUps++; return { ok: true as const } })
  return { out, stepUps: () => stepUps }
}

test('Q2 (P9) a refused delivery is kept; sync sends it later, including viewer.pins, with no second presence', async () => {
  const w = await approveWith(await world(), 'full')
  expect(w.out).toMatchObject({ ok: true, delivery: { posted: 0, error: 'mailbox_full', queued: 2 } })
  expect(w.stepUps()).toBe(1)
})

test('Q2 sync retries the outbox: pins and approve leave in one post, once, and nothing stays', async () => {
  const world0 = await world()
  const a = await approveWith(world0, 'full')
  expect(a.out).toMatchObject({ ok: true })
  expect(await world0.s.viewers.outboxList()).toHaveLength(2)
  world0.mailbox('ok')
  await world0.s.syncMailbox()
  expect(world0.posts).toHaveLength(1)
  const types = world0.posts[0].items.map((i: any) => i.t).sort()
  expect(types).toEqual(['viewer.approve', 'viewer.pins'])
  expect(await world0.s.viewers.outboxList()).toEqual([])
  await world0.s.syncMailbox() // idempotent: nothing left to send
  expect(world0.posts).toHaveLength(1)
})

test('Q2 a network error keeps the delivery too, and a later success clears it', async () => {
  const w = await world()
  const a = await approveWith(w, 'down')
  expect(a.out).toMatchObject({ ok: true, delivery: { posted: 0, error: 'unreachable', queued: 2 } })
  const status = await w.s.syncMailbox() // still down
  expect(status.paired).toBe(true)
  expect(await w.s.viewers.outboxList()).toHaveLength(2)
  w.mailbox('ok')
  await w.s.syncMailbox()
  expect(await w.s.viewers.outboxList()).toEqual([])
  expect(w.posts).toHaveLength(1)
})

test('Q2 the outbox survives a restart (sealed store) and is bounded, expiring and capped in tries', async () => {
  const w = await world()
  await approveWith(w, 'full')
  const reopened = new ViewerStore(w.store)
  expect(await reopened.outboxList()).toHaveLength(2)
  // bounded
  const item = (i: number) => ({ key: `machine:m${i}:viewer.approve:v${i}`, to: { kind: 'machine' as const, id: `m${i}` }, t: 'viewer.approve', subject: `v${i}`, envelope: { v: 2 }, queuedAt: iso() })
  await reopened.outboxAdd(Array.from({ length: MAX_OUTBOX + 20 }, (_, i) => item(i)))
  expect((await reopened.outboxList()).length).toBe(MAX_OUTBOX)
  // expiry
  await reopened.outboxSettle([], [], Date.now() + 8 * 86_400_000)
  expect(await reopened.outboxList()).toEqual([])
  // try cap
  await reopened.outboxAdd([item(1)])
  for (let i = 0; i < OUTBOX_MAX_TRIES; i++) await reopened.outboxSettle([], [item(1).key], Date.now())
  expect(await reopened.outboxList()).toEqual([])
})

test('Q2 a revocation drops the queued approval and pins of that viewer (revocation wins)', async () => {
  const w = await world()
  await approveWith(w, 'full')
  expect(await w.s.viewers.outboxList()).toHaveLength(2)
  await w.s.revokeViewer('qa-v')
  const left = await w.s.viewers.outboxList()
  expect(left.every((o) => o.t === 'viewer.revoke')).toBe(true)
})

test('Q2 the CLI says what is true about a kept delivery', async () => {
  const src = await Bun.file(new URL('../../cli-cloud.ts', import.meta.url)).text()
  expect(src).toContain('sent again by itself')
  expect(src).not.toContain('when it is sent again')
})

test('Q3 (P10) the remote index is bounded to the live pairing book and empties after expiry', async () => {
  const w = await world()
  for (let i = 0; i < 30; i++) { w.pairing.approver = null; w.pairing.attempt = `qa-attempt-${String(i).padStart(8, '0')}`; expect((await w.s.remoteOffer('qa-v')).ok).toBe(true) }
  expect(w.s.pairings.list()).toHaveLength(4)
  expect((w.s as any).remote.size).toBe(4)
  w.setNow(Date.now() + 700000)
  const pending = await w.s.remotePending()
  expect(pending).toMatchObject({ ok: true })
  if (pending.ok) expect(pending.viewers.every((v) => v.pairingId === null)).toBe(true)
  expect((w.s as any).remote.size).toBe(0)
})

test('Q3 a cancelled pairing leaves the remote index', async () => {
  const w = await world()
  const r = await w.s.remoteOffer('qa-v'); if (!r.ok) throw Error('offer')
  expect(w.s.pairings.cancel(r.pairingId)).toBe(true)
  await w.s.remotePending()
  expect((w.s as any).remote.size).toBe(0)
})
