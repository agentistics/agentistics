// Independent read-only QA probes. All keys are synthetic; all Cloud responses stay in process.
import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { __resetVaultForTests, ensureVaultOpen } from '../../vault/service.ts'
import { __resetGateForTests, requireVaultStepUp } from '../../vault/gate.ts'
import { PATHS, VIEWER_APPROVAL } from '../../../../contract/src/index.ts'
import { backend, memoryStore } from './core.testing.ts'
import { loadOrCreateIdentity, saveCredential } from '../identity.ts'
import { TunnelSupervisor, installTunnelSupervisor, handleTunnelOp } from './service.ts'
import { drainMailbox, MailboxPoller, readMailbox } from './mailbox.ts'
import { openPins, buildPins } from './pins.ts'
import { sealInstruction, applyInstruction } from './instructions.ts'
import { ViewerStore } from './viewers.ts'
import { runCloud } from '../../cli-cloud.ts'
import { handleRemoteViewersRoute } from '../../remote-viewers-routes.ts'

const OWNER = 'qa-owner', WS = 'qa-ws'
const iso = (n = Date.now()) => new Date(n).toISOString()
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
const hash = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const OK = async () => ({ ok: true as const })
afterEach(() => installTunnelSupervisor(null))

async function world() {
  const store = memoryStore()
  await saveCredential(store, { cloudUrl: 'https://qa-cloud.invalid', machineId: 'qa-t', workspaceId: WS, refreshToken: 'TEST-ONLY' })
  const t = (await loadOrCreateIdentity(store)).envelope
  const v = await backend.generateKeypair()
  const nV = new Uint8Array(16).fill(71)
  const seen: string[] = [], posts: any[] = []
  let now = Date.now(), failPost = false, offered: any = null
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
      if (p.endsWith('/pairing/offer')) { offered = await req.json(); pairing.nonceT = offered.nonce; pairing.approver = { kind: 'machine', id: 'qa-t', publicKey: t.publicKey }; return Response.json(pairing) }
      if (p.endsWith('/pairing') && req.method === 'DELETE') return new Response(null, { status: 204 })
      if (p === PATHS.mailbox && req.method === 'POST') { posts.push(await req.json()); return failPost ? Response.json({ error: 'mailbox_full' }, { status: 409 }) : Response.json({ accepted: posts.at(-1).items.length, duplicates: 0 }, { status: 202 }) }
      if (p === PATHS.mailbox) return Response.json({ items: [], more: false })
      throw new Error(`unexpected fake request ${p}`)
    },
  })
  installTunnelSupervisor(s)
  const digits = (nT = pairing.nonceT) => String(createHash('sha256').update('agentistics-sas-v1').update(Buffer.from(v.publicKey, 'base64')).update(Buffer.from(t.publicKey, 'base64')).update(nV).update(Buffer.from(nT, 'base64')).update(JSON.stringify(['viewer', 'qa-v', OWNER])).digest().readUInt32BE(0) % 1000000).padStart(6, '0')
  return { s, store, t, v, nV, seen, posts, pairing, row, digits, setNow: (n: number) => { now = n }, failPosts: () => { failPost = true }, allowPosts: () => { failPost = false } }
}


import { MachineClient } from '../client.ts'
import { MAILBOX_PAGE_MAX, drainMailbox as drain } from './mailbox.ts'
const intercept = (w: Awaited<ReturnType<typeof world>>, hook: (r: Request) => Promise<Response | undefined>) => {
  const d = (w.s as any).d, original = d.fetch
  d.fetch = async (r: Request) => await hook(r) ?? original(r)
}
async function approve(w: Awaited<ReturnType<typeof world>>) {
  w.pairing.approver = null; w.pairing.nonceV = null
  const r = await w.s.remoteOffer('qa-v'); if (!r.ok) throw Error('offer')
  w.pairing.nonceV = b64(w.nV)
  return w.s.confirmPairing(r.pairingId, w.digits(), OK)
}

test('D1 required: byte cap includes MachineClient token response on the mailbox path', async () => {
  const w = await world()
  let consumed = 0, cancelled = false
  const bytes = new TextEncoder().encode(JSON.stringify({access_token:'TEST',expires_in:900,padding:'A'.repeat(4*1024*1024)}))
  const mc = new MachineClient({cloudUrl:'https://qa-cloud.invalid',store:w.store, fetch:async () => new Response(new ReadableStream<Uint8Array>({
    pull(c){ if(consumed === bytes.length){c.close();return};const part=bytes.slice(consumed,consumed+32768);consumed+=part.length;c.enqueue(part) },
    cancel(){cancelled=true},
  }))})
  await mc.accessToken().catch(() => null)
  console.log('D1 bytes consumed',consumed,'cancelled',cancelled)
  expect(consumed).toBeLessThanOrEqual(MAILBOX_PAGE_MAX+65536)
  expect(cancelled).toBe(true)
})

test('D2 required: 16,384 limit counts UTF-8 bytes before the auth callback', async () => {
  const w=await world(), m=await backend.generateKeypair()
  await w.s.viewers.trustMachine({machineId:'qa-m',userId:OWNER,publicKey:m.publicKey,label:'',trustedAt:iso()})
  const valid=await sealInstruction(backend,{machineId:'qa-m',workspaceId:WS,envelopePublicKey:m.publicKey,envelopePrivateKey:m.privateKey},{id:'qa-t',publicKey:w.t.publicKey},{t:'viewer.approve',viewerId:'qa-v',userId:OWNER,envelopeKey:w.v.publicKey,at:iso()})
  const envelope = {...valid,padding:'é'.repeat(9000)}
  expect(JSON.stringify(envelope).length).toBeLessThan(16384)
  expect(Buffer.byteLength(JSON.stringify(envelope))).toBeGreaterThan(16384)
  let auth = 0
  await drain(async (_p,init) => init?.method === 'POST' ? Response.json({removed:1}) : Response.json({items:[{id:'unicode',envelope}],more:false}), async e => {auth++;return w.s.applySealed(e)})
  console.log('D2 bytes',Buffer.byteLength(JSON.stringify(envelope)),'auth calls',auth,'viewer present',!!await w.s.viewers.get('qa-v'))
  expect(auth).toBe(0)
})

test.each(['zero', 'empty', 'broken'])('D3 required: a 202 without accepted items must retain pending ciphertext (%s)', async mode => {
  const w=await world()
  intercept(w, async req => {
    if(new URL(req.url).pathname !== PATHS.mailbox || req.method !== 'POST')return
    if(mode==='broken')return new Response(new ReadableStream<Uint8Array>({start(c){c.error(new TypeError('synthetic dropped response'))}}),{status:202})
    return Response.json(mode==='empty'?{}:{accepted:0,duplicates:0},{status:202})
  })
  const result=await approve(w)
  console.log('D3 result',JSON.stringify(result),'remaining',(await w.s.viewers.outboxList()).length)
  expect(result.ok).toBe(true)
  expect(await w.s.viewers.outboxList()).toHaveLength(1)
})

test('D8 required: try limit counts only items actually POSTed, not later unsent chunks', async () => {
  const w=await world();w.failPosts()
  await w.s.viewers.outboxAdd(Array.from({length:10},(_,i)=>({
    key:`test-${i}`,to:{kind:'machine' as const,id:`m${i}`},t:'viewer.approve',subject:'qa-v',envelope:{synthetic:true},queuedAt:iso(),
  })))
  const r=await w.s.flushOutbox(), queued=await w.s.viewers.outboxList()
  console.log('D8 result',r,'tries',queued.map(o=>o.tries),'post length',w.posts[0].items.length)
  expect(w.posts).toHaveLength(1);expect(w.posts[0].items).toHaveLength(8)
  expect(queued.slice(8).map(o=>o.tries)).toEqual([0,0])
})


test('D7 required: 401 mailbox body is capped before MachineClient parses its clone', async () => {
  const w = await world();let consumed=0
  const bytes=new TextEncoder().encode(JSON.stringify({error:'refused',padding:'A'.repeat(4*1024*1024)}))
  const mc=new MachineClient({cloudUrl:'https://qa-cloud.invalid',store:w.store,fetch:async req=>{
    if(new URL(req.url).pathname===PATHS.token)return Response.json({access_token:'TEST',expires_in:900})
    return new Response(new ReadableStream<Uint8Array>({pull(c){
      if(consumed===bytes.length){c.close();return};const part=bytes.slice(consumed,consumed+32768);consumed+=part.length;c.enqueue(part)
    }}),{status:401})
  }})
  await expect(readMailbox((p,init)=>mc.request(p,init))).rejects.toMatchObject({code:'response_too_large'})
  console.log('D7 bytes consumed before outer cap',consumed)
  expect(consumed).toBeLessThanOrEqual(MAILBOX_PAGE_MAX+65536)
})


test('D4 required: local revoke with no trusted peer still drops queued viewer.pins', async () => {
  const w=await world();w.failPosts()
  await approve(w)
  expect(await w.s.viewers.outboxList()).toHaveLength(1)
  await w.s.revokeViewer('qa-v')
  console.log('D4 queued types',(await w.s.viewers.outboxList()).map(o=>o.t))
  expect(await w.s.viewers.get('qa-v')).toBeNull()
  expect(await w.s.viewers.outboxList()).toEqual([])
})

test('D5 required: authenticated inbound revoke discards the queued approve/pins for the same viewer', async () => {
  const w=await world(), m=await backend.generateKeypair()
  await w.s.viewers.trustMachine({machineId:'qa-m',userId:OWNER,publicKey:m.publicKey,label:'',trustedAt:iso()})
  w.failPosts();await approve(w)
  expect(await w.s.viewers.outboxList()).toHaveLength(2)
  const at=iso(Date.now()+1000);w.setNow(Date.now()+1000)
  const revoke=await sealInstruction(backend,{machineId:'qa-m',workspaceId:WS,envelopePublicKey:m.publicKey,envelopePrivateKey:m.privateKey},{id:'qa-t',publicKey:w.t.publicKey},{t:'viewer.revoke',viewerId:'qa-v',userId:OWNER,at})
  expect(await w.s.applySealed(revoke)).toMatchObject({ok:true,outcome:'removed'})
  console.log('D5 queued types',(await w.s.viewers.outboxList()).map(o=>o.t))
  expect(await w.s.viewers.outboxList()).toEqual([])
})

test('D6 required: acceptance of an in-flight generation cannot erase a newer authorised replacement', async () => {
  const w=await world()
  let resolve!: (v:Response)=>void, entered!:()=>void
  const started=new Promise<void>(r=>entered=r)
  intercept(w, async req => {
    if(new URL(req.url).pathname!==PATHS.mailbox || req.method!=='POST')return
    const body:any=await req.json();w.posts.push(body);entered()
    return new Promise<Response>(r=>resolve=r)
  })
  const first=approve(w);await started
  const original=(await w.s.viewers.outboxList())[0]!
  w.setNow(Date.now()+2000)
  const rotated=await backend.generateKeypair();Object.assign(w.v,rotated);w.row.publicKey=rotated.publicKey
  const second=approve(w)
  for(let n=0;n<500;n++){if((await w.s.viewers.outboxList())[0]?.envelope!==original.envelope)break;await new Promise(r=>setTimeout(r,1))}
  const replaced=(await w.s.viewers.outboxList())[0]!
  expect(replaced.envelope).not.toEqual(original.envelope)
  resolve(Response.json({accepted:1,duplicates:0},{status:202}))
  const outcomes=await Promise.all([first,second])
  expect(outcomes.every(o=>o.ok)).toBe(true)
  expect((await w.s.viewers.get('qa-v'))?.publicKey).toBe(rotated.publicKey)
  console.log('D6 posts',w.posts.length,'remaining',(await w.s.viewers.outboxList()).length)
  expect(await w.s.viewers.outboxList()).toHaveLength(1)
})

import { readCappedBytes, CappedBodyError } from '../capped-body.ts'
test('D3 reader: a stream that breaks is an error (stream_error), never an empty answer', async () => {
  const res = new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([1])); c.error(new TypeError('dropped')) } }), { status: 202 })
  await expect(readCappedBytes(res, 1024)).rejects.toMatchObject({ code: 'stream_error' })
  await expect(readCappedBytes(new Response(new ReadableStream<Uint8Array>({ start(c) { c.error(new TypeError('x')) } })), 1024)).rejects.toBeInstanceOf(CappedBodyError)
})
