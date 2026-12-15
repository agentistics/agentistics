import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createPromptOutbox } from './prompt-outbox'
import { __setDurableOpsForTest } from '../durable-file'
import { rename } from 'node:fs/promises'

const roots: string[] = []
function setup() { const root = mkdtempSync(join(tmpdir(), 'prompt-outbox-')); roots.push(root); return { root, queue: createPromptOutbox(root) } }
afterEach(() => { __setDurableOpsForTest(null); for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }) })
const req = (messageId = 'message-1') => ({ id: 'session-1', action: 'prompt' as const, text: 'do the work\n'.repeat(500), messageId, packs: ['site-builder'] })
const yes = async () => true

test('acceptance is on disk before dispatch; lost HTTP response and restart return receipt without another write', async () => {
  const { root, queue } = setup()
  let writes = 0
  const deliver = async () => {
    const saved = JSON.parse(readFileSync(join(root, 'message-1.json'), 'utf8'))
    expect(saved.state).toBe('sending'); expect(saved.request.text).toBe(req().text)
    writes++; return { ok: true, message: 'ACK' }
  }
  expect((await queue.submit(req(), 'pt', true, yes, deliver)).delivery).toBe('confirmed')
  const receipt = JSON.parse(readFileSync(join(root, 'message-1.json'), 'utf8'))
  expect(receipt.request.text).toBe(req().text) // pane ACK is not proof the transcript has recorded it
  expect((await createPromptOutbox(root).submit(req(), 'pt', true, yes, deliver)).delivery).toBe('confirmed')
  expect(writes).toBe(1)
})

test('never-attempted offline message survives restart and drains only after the same row becomes eligible', async () => {
  const { root, queue } = setup()
  let writes = 0
  const deliver = async () => { writes++; return { ok: true, message: 'ACK' } }
  expect((await queue.submit(req(), 'en', false, async () => false, deliver)).delivery).toBe('queued')
  expect(writes).toBe(0)
  const restarted = createPromptOutbox(root)
  expect(restarted.queued()[0]?.request?.packs).toEqual(['site-builder'])
  expect((await restarted.submit(req(), 'en', false, yes, deliver)).delivery).toBe('confirmed')
  expect(writes).toBe(1)
})

test('crash during a pane write is ambiguous; only an explicit resend authorizes another attempt', async () => {
  const { root, queue } = setup()
  let started!: () => void
  const ready = new Promise<void>(r => { started = r })
  let finish!: (v: { ok: boolean; message: string }) => void
  const first = queue.submit(req(), 'en', true, yes, () => { started(); return new Promise(r => { finish = r }) })
  await ready
  let writes = 0
  const deliver = async () => { writes++; return { ok: true, message: 'ACK' } }
  const restarted = createPromptOutbox(root)
  expect((await restarted.submit(req(), 'en', true, yes, deliver)).delivery).toBe('unconfirmed')
  expect(writes).toBe(0)
  finish({ ok: false, message: 'unconfirmed', ...{ failure: 'unconfirmed' } }); await first
  expect((await restarted.submit({ ...req(), retryDelivery: true }, 'en', true, yes, deliver)).delivery).toBe('confirmed')
  expect(writes).toBe(1)
})

test('same ID coalesces, equal words with different IDs remain two ordered deliveries', async () => {
  const { queue } = setup()
  const seen: string[] = []
  let finish!: () => void
  let started!: () => void
  const ready = new Promise<void>(r => { started = r })
  const a = queue.submit(req('a'), 'en', true, yes, async () => { seen.push('a'); started(); await new Promise<void>(r => { finish = r }); return { ok: true, message: 'ACK' } })
  await ready
  const duplicate = queue.submit(req('a'), 'en', true, yes, async () => { throw new Error('duplicate') })
  const b = queue.submit(req('b'), 'en', true, yes, async () => { seen.push('b'); return { ok: true, message: 'ACK' } })
  expect(seen).toEqual(['a']); finish()
  expect((await a).ok).toBe(true); expect((await duplicate).ok).toBe(true); await b
  expect(seen).toEqual(['a', 'b'])
  expect((await queue.submit({ ...req('a'), text: 'different' }, 'en', true, yes, async () => ({ ok: true, message: '' }))).ok).toBe(false)
})

test('a disk failure prevents side effects; corruption never reads as an empty queue', async () => {
  const { root } = setup()
  const file = join(root, 'not-directory'); writeFileSync(file, 'x')
  let writes = 0
  const deliver = async () => { writes++; return { ok: true, message: 'ACK' } }
  expect((await createPromptOutbox(file).submit(req(), 'en', true, yes, deliver)).ok).toBe(false)
  writeFileSync(join(root, 'message-1.json'), '{broken')
  expect((await createPromptOutbox(root).submit(req(), 'en', true, yes, deliver)).ok).toBe(false)
  expect(writes).toBe(0)
})

test('an ended-session refusal does not become an automatic resend; external continuation is only initially explicit', async () => {
  const { root, queue } = setup()
  let writes = 0
  const blocked = async () => { writes++; return { ok: false, message: 'ended', failure: 'ended' as const } }
  await queue.submit(req(), 'en', true, yes, blocked)
  await createPromptOutbox(root).submit(req(), 'en', true, yes, blocked)
  expect(writes).toBe(1)
  const external = { ...req('external'), confirm: true }
  await queue.submit(external, 'en', true, async () => false, blocked)
  await createPromptOutbox(root).submit(external, 'en', true, async explicit => explicit, blocked)
  expect(writes).toBe(1)
})

test('disk failure after host ACK leaves an ambiguous restart record, never permission to auto-write twice', async () => {
  const { root, queue } = setup()
  let renames = 0, writes = 0
  __setDurableOpsForTest({ rename: async (from, to) => {
    if (++renames === 3) throw new Error('disk failed after ACK')
    return rename(from, to)
  } })
  const deliver = async () => { writes++; return { ok: true, message: 'ACK' } }
  expect((await queue.submit(req(), 'en', true, yes, deliver)).delivery).toBe('unconfirmed')
  __setDurableOpsForTest(null)
  expect((await createPromptOutbox(root).submit(req(), 'en', true, yes, deliver)).delivery).toBe('unconfirmed')
  expect(writes).toBe(1)
})
