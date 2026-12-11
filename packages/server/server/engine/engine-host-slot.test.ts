// What `GET /api/engine` announces as the host slot, and the `host.cloud` an engine is handed.
import { describe, expect, test } from 'bun:test'
import { hostSlotFor } from './engine-host-slot'
import { createHostCloud } from './host-cloud'

describe('hostSlotFor', () => {
  test('the module the engine names, re-judged on every read', () => {
    expect(hostSlotFor({ hostSlot: () => ({ module: '/api/engine/x/ui/entry.js' }) })).toEqual({ module: '/api/engine/x/ui/entry.js' })
  })
  test('nothing for no engine, no hook, no module, a bad module or a throwing hook', () => {
    expect(hostSlotFor(null)).toBeUndefined()
    expect(hostSlotFor({})).toBeUndefined()
    expect(hostSlotFor({ hostSlot: () => null })).toBeUndefined()
    expect(hostSlotFor({ hostSlot: () => ({ module: 'https://evil.example/e.js' }) })).toBeUndefined()
    expect(hostSlotFor({ hostSlot: () => { throw new Error('boom') } })).toBeUndefined()
  })
  test('only the module crosses, whatever else the engine put beside it', () => {
    expect(hostSlotFor({ hostSlot: () => ({ module: '/api/engine/x/e.js', token: 't' } as { module: string }) })).toEqual({ module: '/api/engine/x/e.js' })
  })
})

describe('host.cloud', () => {
  test('status is the connection, the Cloud URL and the app version, and nothing else', async () => {
    const cloud = createHostCloud({
      readStatus: async () => ({ connected: true, cloudUrl: 'https://c.example', account: { email: 'a@b.c' }, machine: { id: 'm' } }),
      version: '9.9.9',
      forget: () => {},
      subscribe: () => () => {},
    })
    expect(await cloud.status()).toEqual({ connected: true, cloudUrl: 'https://c.example', appVersion: '9.9.9' })
  })
  test('a status that cannot be read is not connected', async () => {
    const cloud = createHostCloud({ readStatus: async () => { throw new Error('no service') }, version: '1', forget: () => {}, subscribe: () => () => {} })
    expect(await cloud.status()).toEqual({ connected: false, appVersion: '1' })
  })
  test('a change forgets the cached status first, and unsubscribing stops it', () => {
    const order: string[] = []
    let listener: (() => void) | null = null
    const cloud = createHostCloud({
      readStatus: async () => ({ connected: false }),
      version: '1',
      forget: () => order.push('forget'),
      subscribe: (cb) => { listener = cb; return () => { listener = null } },
    })
    const off = cloud.onChange(() => order.push('changed'))
    listener!()
    expect(order).toEqual(['forget', 'changed'])
    off()
    expect(listener).toBeNull()
  })
})
