import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createComposerOutbox } from './composerOutbox'
import { composerTabId } from './composerPersistence'
import { randomId } from './uid'

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

// Plain http over a LAN/Tailscale IP: `crypto.randomUUID` is absent, `getRandomValues` stays.
const original = Object.getOwnPropertyDescriptor(crypto, 'randomUUID')
function plainHttp(): void {
  Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true, writable: true })
}
beforeEach(plainHttp)
afterEach(() => {
  if (original) Object.defineProperty(crypto, 'randomUUID', original)
  else delete (crypto as { randomUUID?: unknown }).randomUUID
})

function disk() {
  const data = new Map<string, string>()
  return { get length() { return data.size }, key(i: number) { return [...data.keys()][i] ?? null },
    getItem(k: string) { return data.get(k) ?? null }, setItem(k: string, v: string) { data.set(k, v) }, removeItem(k: string) { data.delete(k) } }
}

test('without randomUUID the helper still mints distinct UUID v4 ids', () => {
  expect(crypto.randomUUID).toBeUndefined()
  const ids = Array.from({ length: 200 }, randomId)
  for (const id of ids) expect(id).toMatch(V4)
  expect(new Set(ids).size).toBe(ids.length)
})

test('over plain http a message is saved in the browser and then delivered', async () => {
  const queue = createComposerOutbox(disk())
  const sent = queue.prepare({ id: 'row', action: 'prompt', text: 'oi' }, 'conv:http')
  expect(sent.messageId).toMatch(V4)
  expect(queue.list()[0]?.request).toEqual(sent)
  const delivered: string[] = []
  const out = await queue.send(queue.list()[0]!, async r => { delivered.push(r.messageId); return { ok: true, delivery: 'confirmed', message: 'ACK' } })
  expect(out.delivery).toBe('confirmed')
  expect(delivered).toEqual([sent.messageId])
  expect(queue.list()).toEqual([])
})

test('over plain http the composer tab still gets a stable id', () => {
  const tab = disk()
  const id = composerTabId(tab)
  expect(id).toMatch(V4)
  expect(composerTabId(tab)).toBe(id)
})
