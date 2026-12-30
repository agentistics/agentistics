import { describe, expect, test } from 'bun:test'
import { memoryStore } from './core.testing'
import { ViewerStore, type ApprovedViewer } from './viewers'

const key = (n: number) => Buffer.alloc(32, n).toString('base64')
const v = (n: number, approvedAt: string): ApprovedViewer => ({ viewerId: 'v1', userId: 'u', publicKey: key(n), label: 'l', scope: 'interact', approvedAt, source: 'sealed' } as ApprovedViewer)

describe('L-11 · a tentative admit and its undo', () => {
  test('P10: a refused admit puts the revocation tombstone back (it used to erase it)', async () => {
    const s = new ViewerStore(memoryStore())
    await s.add(v(7, '2026-12-01T00:00:00.000Z'))
    await s.remove('v1', '2026-12-10T00:00:00.000Z')
    const before = await s.tombstone('v1')
    expect(before).toEqual({ viewerId: 'v1', at: '2026-12-10T00:00:00.000Z' })
    const t = await s.admit(v(9, '2026-12-11T00:00:00.000Z'))
    expect(await s.tombstone('v1')).toBeNull() // while the handshake runs, the admitted key is the approval
    await t.undo()
    expect(await s.tombstone('v1')).toEqual(before)
    expect(await s.get('v1')).toBeNull()
  })
  test('the undo restores the earlier approved entry, and runs once', async () => {
    const s = new ViewerStore(memoryStore())
    const old = v(7, '2026-12-01T00:00:00.000Z')
    await s.add(old)
    const t = await s.admit(v(9, '2026-12-11T00:00:00.000Z'))
    await t.undo(); await t.undo()
    expect(await s.get('v1')).toEqual(old)
  })
  test('two admits of one viewer cannot undo each other: the failed one leaves the newer write standing', async () => {
    const s = new ViewerStore(memoryStore())
    const [a, b] = await Promise.all([s.admit(v(7, '2026-12-11T00:00:00.000Z')), s.admit(v(9, '2026-12-11T00:00:01.000Z'))])
    await a.undo() // a's handshake failed after b's admit landed
    expect((await s.get('v1'))?.publicKey).toBe(key(9))
    await b.undo()
    expect(await s.get('v1')).toBeNull() // b's undo never brings back a's refused key: it reaches past it, to nothing
  })
  test('a raced pair over a revoked viewer: both refused → the tombstone is back', async () => {
    const s = new ViewerStore(memoryStore())
    await s.add(v(5, '2026-12-01T00:00:00.000Z'))
    await s.remove('v1', '2026-12-10T00:00:00.000Z')
    const [a, b] = await Promise.all([s.admit(v(7, '2026-12-11T00:00:00.000Z')), s.admit(v(9, '2026-12-11T00:00:01.000Z'))])
    await a.undo(); await b.undo()
    expect(await s.get('v1')).toBeNull()
    expect(await s.tombstone('v1')).toEqual({ viewerId: 'v1', at: '2026-12-10T00:00:00.000Z' })
  })
})
