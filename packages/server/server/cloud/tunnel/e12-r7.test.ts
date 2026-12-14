// V1V.7 r7 · QA r5 minors: a sealed approve queued AFTER a revoke of the same viewer is never sent, and one bad
// outbox item cannot hold its whole chunk (or the chunks after it) hostage. Every Cloud is an in-process fake.
import { afterEach, describe, expect, test } from 'bun:test'
import { PATHS } from '../../../../contract/src/index.ts'
import { memoryStore } from './core.testing.ts'
import { saveCredential } from '../identity.ts'
import { installTunnelSupervisor, TunnelSupervisor } from './service.ts'
import { ViewerStore, type OutboxItem } from './viewers.ts'

afterEach(() => installTunnelSupervisor(null))

const iso = (n = Date.now()) => new Date(n).toISOString()
const item = (key: string, subject: string, t = 'viewer.approve', envelope: Record<string, unknown> = { synthetic: key }): Omit<OutboxItem, 'tries'> =>
  ({ key, to: { kind: 'machine', id: `m-${key}` }, t, subject, envelope, queuedAt: iso() })

describe('an approve enqueued after a revoke of the same viewer', () => {
  test('is not queued (approve and pins), while the revoke and other viewers\' items are', async () => {
    const s = new ViewerStore(memoryStore())
    expect(await s.revoke('viewer-a')).toBe('absent') // the tombstone is written even when the viewer was not here
    await s.outboxAdd([item('a1', 'viewer-a'), item('a2', 'viewer-a', 'viewer.pins'), item('a3', 'viewer-a', 'viewer.revoke'), item('b1', 'viewer-b')])
    expect((await s.outboxList()).map((o) => o.key)).toEqual(['a3', 'b1'])
  })

  test('an item sealed and queued before the revoke leaves the queue too (existing behaviour kept)', async () => {
    const s = new ViewerStore(memoryStore())
    await s.outboxAdd([item('a1', 'viewer-a'), item('b1', 'viewer-b')])
    await s.revoke('viewer-a')
    expect((await s.outboxList()).map((o) => o.key)).toEqual(['b1'])
  })
})

describe('one bad item does not block its chunk', () => {
  async function world(refuse: (envelope: Record<string, unknown>) => boolean) {
    const store = memoryStore()
    await saveCredential(store, { cloudUrl: 'https://r7-cloud.invalid', machineId: 'r7-t', workspaceId: 'r7-ws', refreshToken: 'TEST-ONLY' })
    const posts: Record<string, any>[][] = []
    const s = new TunnelSupervisor({ store, prefs: { enabled: async () => false, set: async () => {} }, mailboxMs: 0, agent: 'r7',
      local: { fetch: async () => ({ status: 200, headers: {}, body: new Uint8Array() }) }, stream: () => () => {},
      connect: () => { throw new Error('no tunnel permitted') },
      fetch: async (req) => {
        const p = new URL(req.url).pathname
        if (p === PATHS.token) return Response.json({ access_token: 'TEST', token_type: 'DPoP', expires_in: 900, machine_id: 'r7-t', workspace_id: 'r7-ws', flows: {} })
        if (p === PATHS.mailbox && req.method === 'POST') {
          const items = ((await req.json()) as { items: Record<string, any>[] }).items
          posts.push(items)
          if (items.some((i) => refuse(i.envelope))) return Response.json({ error: 'bad_item' }, { status: 400 })
          return Response.json({ accepted: items.length, duplicates: 0 }, { status: 202 })
        }
        throw new Error(`unexpected fake request ${p}`)
      },
    })
    installTunnelSupervisor(s)
    return { s, posts }
  }

  test('the good items of its chunk and the later chunks go; only the bad one stays, with a try counted', async () => {
    const w = await world((e) => e.bad === true)
    // 10 items: chunk 1 (8) holds the bad one at position 2, chunk 2 (2) is all good.
    await w.s.viewers.outboxAdd(Array.from({ length: 10 }, (_, i) => item(`k${i}`, `v${i}`, 'viewer.approve', i === 2 ? { bad: true } : { n: i })))
    const r = await w.s.flushOutbox()
    const left = await w.s.viewers.outboxList()
    expect(left.map((o) => [o.key, o.tries])).toEqual([['k2', 1]])
    expect(r.posted).toBe(9)
  })

  test('an item that is never accepted is bounded by its own tries: dropped, never blocking the others again', async () => {
    const w = await world((e) => e.bad === true)
    await w.s.viewers.outboxAdd([item('bad', 'v0', 'viewer.approve', { bad: true }), item('ok', 'v1')])
    for (let n = 0; n < 60; n++) await w.s.flushOutbox()
    expect(await w.s.viewers.outboxList()).toEqual([])
  })

  test('a mailbox that is full (not about the item) still stops after one POST and counts only that chunk', async () => {
    const store = memoryStore()
    await saveCredential(store, { cloudUrl: 'https://r7-cloud.invalid', machineId: 'r7-t', workspaceId: 'r7-ws', refreshToken: 'TEST-ONLY' })
    let posts = 0
    const s = new TunnelSupervisor({ store, prefs: { enabled: async () => false, set: async () => {} }, mailboxMs: 0, agent: 'r7',
      local: { fetch: async () => ({ status: 200, headers: {}, body: new Uint8Array() }) }, stream: () => () => {},
      connect: () => { throw new Error('no tunnel permitted') },
      fetch: async (req) => {
        const p = new URL(req.url).pathname
        if (p === PATHS.token) return Response.json({ access_token: 'TEST', token_type: 'DPoP', expires_in: 900, machine_id: 'r7-t', workspace_id: 'r7-ws', flows: {} })
        posts++
        return Response.json({ error: 'mailbox_full' }, { status: 409 })
      },
    })
    installTunnelSupervisor(s)
    await s.viewers.outboxAdd(Array.from({ length: 10 }, (_, i) => item(`k${i}`, `v${i}`)))
    const r = await s.flushOutbox()
    expect(posts).toBe(1)
    expect(r.error).toBe('mailbox_full')
    expect((await s.viewers.outboxList()).map((o) => o.tries)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 0, 0])
  })
})
