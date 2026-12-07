import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deliverWithQueued, queuedFor, QUEUE_MAX_PER_SESSION, type QueueStore } from './notice-queue'
import { createSessionRegistry, type SessionRegistry } from './registry'

const dir = mkdtempSync(join(tmpdir(), 'notice-queue-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const target = { id: 'row-1', conversationId: 'conv-1' }
const note = (body: string) => ({ header: '[from session ab · notice — no reply needed]', body })
let n = 0
let file = ''
let registry: SessionRegistry
let store: QueueStore
let sent: string[] = []
const ok = async (t: string) => { sent.push(t); return true }

beforeEach(async () => {
  file = join(dir, `reg-${n++}.json`)
  registry = createSessionRegistry(file)
  await registry.add({ id: 'row-1', harness: 'claude', cwd: '/r', createdAt: '2026-12-03T10:00:00.000Z', conversationId: 'conv-1' })
  store = { rows: () => registry.read(), drop: ids => registry.dropNotices(ids) }
  sent = []
})

describe('notice queue', () => {
  test('rides in front of the next prompt once, in order', async () => {
    await registry.queueNotice('row-1', note('one'))
    await registry.queueNotice('row-1', note('two'))
    await deliverWithQueued(store, target, 'do it', ok)
    await deliverWithQueued(store, target, 'again', ok)
    expect(sent[0]).toBe('[avisos enfileirados · 2]\n- [from session ab · notice — no reply needed] one\n- [from session ab · notice — no reply needed] two\n[/avisos enfileirados]\ndo it')
    expect(sent[1]).toBe('again')
  })

  test('survives a restart: a new registry over the same file reads it, also after a heartbeat rewrite', async () => {
    await registry.queueNotice('row-1', note('kept'))
    await registry.patch('row-1', { note: 'rewrite' })
    expect(queuedFor(await createSessionRegistry(file).read(), target).map(q => q.body)).toEqual(['kept'])
  })

  test('a reopened conversation (new row id) still gets it; another session does not', async () => {
    await registry.queueNotice('row-1', note('x'))
    const rows = await registry.read()
    expect(queuedFor(rows, { id: 'row-2', conversationId: 'conv-1' })).toHaveLength(1)
    expect(queuedFor(rows, { id: 'other', conversationId: 'conv-9' })).toHaveLength(0)
  })

  test('an unknown row is refused, and the queue is bounded', async () => {
    expect(await registry.queueNotice('nope', note('x'))).toBe(false)
    for (let i = 0; i < QUEUE_MAX_PER_SESSION + 3; i++) await registry.queueNotice('row-1', { header: `[from session s${i} · notice — no reply needed]`, body: String(i) })
    const queue = queuedFor(await registry.read(), target)
    expect(queue).toHaveLength(QUEUE_MAX_PER_SESSION)
    expect(queue.at(-1)!.body).toBe(String(QUEUE_MAX_PER_SESSION + 2))
  })

  test('a send that did not land keeps the queue', async () => {
    await registry.queueNotice('row-1', note('x'))
    expect(await deliverWithQueued(store, target, 'p', async () => false)).toBe(false)
    await expect(deliverWithQueued(store, target, 'p', async () => { throw new Error('pane') })).rejects.toThrow('pane')
    expect(queuedFor(await registry.read(), target)).toHaveLength(1)
  })

  test('two sends at once do not both carry it', async () => {
    await registry.queueNotice('row-1', note('x'))
    await Promise.all([deliverWithQueued(store, target, 'a', ok), deliverWithQueued(store, target, 'b', ok)])
    expect(sent.filter(t => t.startsWith('[avisos'))).toHaveLength(1)
  })

  test('a slash command or a ! line is typed alone and leaves the queue', async () => {
    await registry.queueNotice('row-1', note('x'))
    await deliverWithQueued(store, target, '/compact', ok)
    await deliverWithQueued(store, target, '!ls', ok)
    expect(sent).toEqual(['/compact', '!ls'])
    expect(queuedFor(await registry.read(), target)).toHaveLength(1)
  })
})
