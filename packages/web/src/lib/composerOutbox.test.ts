import { expect, test } from 'bun:test'
import { createComposerOutbox } from './composerOutbox'
import { lazyPersistentScratch, persistentScratch } from './composerPersistence'
import { createSessionScratch } from './sessionScratch'

function disk() {
  const data = new Map<string, string>()
  return { get length() { return data.size }, key(i: number) { return [...data.keys()][i] ?? null },
    getItem(k: string) { return data.get(k) ?? null }, setItem(k: string, v: string) { data.set(k, v) }, removeItem(k: string) { data.delete(k) } }
}
const request = { id: 'row', action: 'prompt' as const, text: '/uploads/audio.wav\n'.repeat(300), packs: ['site-builder'], asTask: { priority: 'high' as const, dueDate: '2026-12-15' } }

test('loading before browser storage exists does not permanently disable later composer gestures', () => {
  let available: ReturnType<typeof disk> | null = null
  const queue = createComposerOutbox(() => available)
  expect(queue.list()).toEqual([])
  expect(() => queue.prepare(request, 'conv:late')).toThrow()
  available = disk()
  queue.prepare(request, 'conv:late')
  expect(queue.list()[0]?.request.text).toBe(request.text)
})

test('draft storage also resolves after hydration and persists the complete next composition', () => {
  let available: ReturnType<typeof disk> | null = null
  const scratch = lazyPersistentScratch(() => ({ tab: null, disk: available }))
  expect(scratch.getItem('agentistics:draft:conv:late')).toBeNull()
  available = disk()
  scratch.setItem('agentistics:draft:conv:late', 'hydrated words')
  scratch.setItem('agentistics:attached:conv:late', 'attachment')
  const reboot = persistentScratch(null, available, 'reboot')
  expect(reboot.getItem('agentistics:draft:conv:late')).toBe('hydrated words')
  expect(reboot.getItem('agentistics:attached:conv:late')).toBe('attachment')
})

test('full payload is durable before any network request; reload retries the same ID, including metadata', async () => {
  const storage = disk()
  const first = createComposerOutbox(storage)
  const saved = first.prepare(request, 'conv:one')
  // Simulate closing the tab after optimistic clear but before invoking fetch.
  const reopened = createComposerOutbox(storage)
  expect(reopened.list()[0]?.request).toEqual(saved)
  expect(reopened.list()[0]?.request.asTask).toEqual({ priority: 'high', dueDate: '2026-12-15' })
  const ids: string[] = []
  await reopened.send(reopened.list()[0]!, async r => { ids.push(r.messageId); throw new Error('offline') })
  expect(reopened.list()[0]?.state).toBe('queued')
  const afterRestart = createComposerOutbox(storage)
  await afterRestart.send(afterRestart.list()[0]!, async r => { ids.push(r.messageId); expect(r.text).toBe(request.text); expect(r.packs).toEqual(['site-builder']); return { ok: true, delivery: 'confirmed', message: 'ACK' } })
  expect(ids).toEqual([saved.messageId, saved.messageId]); expect(afterRestart.list()).toEqual([])
})

test('queued and ambiguous responses keep the only recovery copy; same-text prompts have distinct IDs', async () => {
  const storage = disk(); const queue = createComposerOutbox(storage)
  const a = queue.prepare({ ...request, asTask: undefined }, 'conv:one')
  const b = queue.prepare({ ...request, asTask: undefined }, 'conv:two')
  expect(a.messageId).not.toBe(b.messageId)
  await queue.send(queue.list()[0]!, async () => ({ ok: false, delivery: 'unconfirmed', message: 'check' }))
  const restored = createComposerOutbox(storage).list()
  expect(restored).toHaveLength(2); expect(restored[0]?.state).toBe('unconfirmed')
  expect(restored[1]?.conversation).toBe('conv:two')
})

test('a legacy successful response without a session receipt keeps recovery; a refusal preserves its terminal action', async () => {
  const storage = disk(), queue = createComposerOutbox(storage)
  queue.prepare(request, 'conv:one')
  const legacy = await queue.send(queue.list()[0]!, async () => ({ ok: true, message: '' }))
  expect(legacy.delivery).toBe('unconfirmed')
  expect(legacy.ok).toBe(false)
  expect(queue.list()[0]?.request).toMatchObject(request)
  const refused = await queue.send(queue.list()[0]!, async () => ({ ok: false, failure: 'prompt', message: 'answer the terminal question' }))
  expect(refused.failure).toBe('prompt')
  expect(refused.delivery).toBe('blocked')
  expect(queue.list()[0]?.request.text).toBe(request.text)
})

test('quota or blocked storage refuses preparation before the composer can clear; concurrent tabs do not overwrite entries', () => {
  const storage = disk()
  const a = createComposerOutbox(storage); const b = createComposerOutbox(storage)
  a.prepare({ ...request, asTask: undefined }, 'conv:one'); b.prepare({ ...request, asTask: undefined }, 'conv:one')
  expect(a.list()).toHaveLength(2)
  expect(() => createComposerOutbox(null).prepare({ ...request, asTask: undefined }, 'conv:one')).toThrow()
  expect(() => createComposerOutbox({ ...storage, setItem() { throw new Error('quota') } }).prepare({ ...request, asTask: undefined }, 'conv:one')).toThrow('quota')
})

test('a native send interrupted by a restart is retained for conscious resend, never automatically queued', async () => {
  const storage = disk(); const queue = createComposerOutbox(storage)
  queue.prepare({ ...request, asTask: undefined }, 'conv:native', true)
  await queue.send(queue.list()[0]!, async () => { throw new Error('response lost') })
  expect(createComposerOutbox(storage).list()[0]?.state).toBe('unconfirmed')
})

test('draft migrates from sessionStorage; tabs remain independent and a fresh browser recovers the full draft', () => {
  const local = disk(), oldTab = disk(), otherTab = disk()
  oldTab.setItem('draft:conv', 'old draft')
  const a = persistentScratch(oldTab, local, 'a')
  expect(a.getItem('draft:conv')).toBe('old draft')
  const b = persistentScratch(otherTab, local, 'b')
  b.setItem('draft:conv', 'another tab')
  expect(a.getItem('draft:conv')).toBe('old draft')
  const full = 'Full paragraph\n'.repeat(1000)
  a.setItem('draft:conv', full)
  expect(b.getItem('draft:conv')).toBe('another tab')
  expect(persistentScratch(disk(), local, 'after-reboot').getItem('draft:conv')).toBe(full)
  a.removeItem('draft:conv')
  expect(persistentScratch(disk(), local, 'new-tab').getItem('draft:conv')).toBe('')
})

test('a draft persistence failure is surfaced while editing remains available', () => {
  let failures = 0
  const scratch = persistentScratch(disk(), null, 'tab', () => { failures++ })
  expect(() => scratch.setItem('draft', 'work')).toThrow()
  expect(failures).toBe(1)
})

test('recovery keeps words, quotes and attachments from ONE tab even if another tab writes between field reads', () => {
  const storage = disk(), tabA = disk(), tabB = disk()
  const a = persistentScratch(tabA, storage, 'a'), b = persistentScratch(tabB, storage, 'b')
  a.setItem('agentistics:draft:conv:x', 'A words')
  a.setItem('agentistics:reply:conv:x', 'A quote')
  a.setItem('agentistics:attached:conv:x', 'A attachment')
  b.setItem('agentistics:draft:conv:x', 'B words')
  b.setItem('agentistics:reply:conv:x', 'B quote')
  a.setItem('agentistics:draft:conv:x', 'A revised words')
  b.setItem('agentistics:echo:conv:x', 'an old B echo retired in the background')
  const afterReboot = persistentScratch(disk(), storage, 'fresh')
  expect(afterReboot.getItem('agentistics:draft:conv:x')).toBe('A revised words')
  b.setItem('agentistics:reply:conv:x', 'B revised quote')
  expect(afterReboot.getItem('agentistics:reply:conv:x')).toBe('A quote')
  expect(afterReboot.getItem('agentistics:attached:conv:x')).toBe('A attachment')
  afterReboot.setItem('agentistics:draft:conv:x', 'A next paragraph')
  const anotherRestart = persistentScratch(disk(), storage, 'fresh-again')
  expect(anotherRestart.getItem('agentistics:draft:conv:x')).toBe('A next paragraph')
  expect(anotherRestart.getItem('agentistics:reply:conv:x')).toBe('A quote')
  expect(anotherRestart.getItem('agentistics:attached:conv:x')).toBe('A attachment')
})

test('a row learning its conversation carries its OWN composition, without borrowing a different tab recovery draft', () => {
  const storage = disk(), a = persistentScratch(disk(), storage, 'a'), b = persistentScratch(disk(), storage, 'b')
  b.setItem('agentistics:draft:conv:x', 'B conversation draft')
  b.setItem('agentistics:reply:conv:x', 'B quote')
  a.setItem('agentistics:draft:row:a', 'A live row draft')
  a.setItem('agentistics:reply:row:a', 'A quote')
  a.setItem('agentistics:attached:row:a', 'A attachment')
  const scratch = createSessionScratch(a)
  scratch.migrate('row:a', 'conv:x')
  expect(scratch.readDraft('conv:x')).toBe('A live row draft')
  expect(a.getItem('agentistics:reply:conv:x')).toBe('A quote')
  expect(a.getItem('agentistics:attached:conv:x')).toBe('A attachment')
  expect(b.getItem('agentistics:draft:conv:x')).toBe('B conversation draft')
})

test('external Continue keeps recovery through dialog restoration; explicit resend flags are not persisted for auto-replay', async () => {
  const storage = disk(), queue = createComposerOutbox(storage)
  queue.prepare({ ...request, retryDelivery: true }, 'conv:external')
  expect(queue.list()[0]?.request.retryDelivery).toBeUndefined()
  const out = await queue.send(queue.list()[0]!, async () => ({ ok: false, confirm: true, delivery: 'blocked', message: 'Continue here?' }))
  expect(out.confirm).toBe(true); expect(out.delivery).toBeUndefined()
  expect(createComposerOutbox(storage).list()[0]?.request.text).toBe(request.text)
  expect(queue.list()[0]?.state).toBe('blocked')
})
