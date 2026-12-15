import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CONFIRMED_KEEP_MAX, OUTBOX_PENDING_CAP, QUEUE_TTL_MS, createPromptOutbox } from './prompt-outbox'

const roots: string[] = []
function setup() { const root = mkdtempSync(join(tmpdir(), 'prompt-outbox-r2-')); roots.push(root); return root }
afterEach(() => { for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }) })
const yes = async () => true
const ack = async () => ({ ok: true, message: 'ACK' })
const fresh = (messageId: string, id = 'session-1') => ({ id, action: 'prompt' as const, text: `words ${messageId}`, messageId })
function seed(root: string, id: string, state: string, at: number, extra: object = {}) {
  writeFileSync(join(root, `${id}.json`), JSON.stringify({ version: 1, messageId: id, digest: 'x', state,
    request: { id: 'session-1', action: 'prompt', text: 'old', messageId: id }, lang: 'pt', localShell: true, at, order: at, ...extra }))
}

/** Make an accepted message look a given age: the receipt is the real one the outbox wrote. */
function age(root: string, id: string, ms: number) {
  const path = join(root, id + '.json'); const e = JSON.parse(readFileSync(path, 'utf8')); e.at = Date.now() - ms
  writeFileSync(path, JSON.stringify(e))
}

test('10,000 old confirmed receipts never become a permanent refusal: they are pruned and the new prompt is delivered', async () => {
  const root = setup()
  for (let i = 0; i < OUTBOX_PENDING_CAP; i++) seed(root, `old-${i}`, 'confirmed', i, { confirmedAt: i })
  let writes = 0
  const out = await createPromptOutbox(root).submit(fresh('fresh-1'), 'pt', true, yes, async () => { writes++; return { ok: true, message: 'ACK' } })
  expect(out.delivery).toBe('confirmed'); expect(writes).toBe(1)
  expect(readdirSync(root).filter(f => f.startsWith('old-'))).toHaveLength(0)
})

test('recent confirmed receipts are bounded by count and only confirmed ones are ever pruned', async () => {
  const root = setup()
  const now = Date.now()
  for (let i = 0; i < CONFIRMED_KEEP_MAX + 25; i++) seed(root, `recent-${i}`, 'confirmed', now - 10_000 + i, { confirmedAt: now })
  seed(root, 'waiting-1', 'queued', 1) // very old, but pending: never discarded by pruning
  seed(root, 'unsure-1', 'unconfirmed', now - 1000) // recent: only a WEEK-old refused/unconfirmed one is pruned (prompt-outbox-r3.test.ts)
  await createPromptOutbox(root).submit(fresh('fresh-2'), 'pt', true, async () => false, ack)
  const files = readdirSync(root)
  expect(files.filter(f => f.startsWith('recent-'))).toHaveLength(CONFIRMED_KEEP_MAX)
  expect(files).toContain('recent-' + (CONFIRMED_KEEP_MAX + 24) + '.json') // newest kept
  expect(files).not.toContain('recent-0.json') // oldest dropped
  expect(files).toContain('waiting-1.json'); expect(files).toContain('unsure-1.json')
})

test('when the cap is truly reached by PENDING messages the refusal says so, not "could not save to disk"', async () => {
  const root = setup()
  for (let i = 0; i < OUTBOX_PENDING_CAP; i++) seed(root, `pending-${i}`, 'queued', Date.now())
  let writes = 0
  for (const lang of ['pt', 'en'] as const) {
    const out = await createPromptOutbox(root).submit(fresh(`over-${lang}`), lang, true, yes, async () => { writes++; return { ok: true, message: 'ACK' } })
    expect(out.ok).toBe(false); expect(out.delivery).toBe('blocked')
    expect(out.message).toContain(String(OUTBOX_PENDING_CAP))
    expect(out.message).not.toMatch(/disco|disk/i)
  }
  expect(writes).toBe(0)
  expect(readdirSync(root).some(f => f.startsWith('over-'))).toBe(false)
})

test('the cap counts only pending messages: recent confirmed receipts never take a pending slot', async () => {
  const root = setup()
  for (let i = 0; i < OUTBOX_PENDING_CAP - 1; i++) seed(root, `pending-${i}`, 'queued', Date.now())
  for (let i = 0; i < 20; i++) seed(root, `receipt-${i}`, 'confirmed', Date.now(), { confirmedAt: Date.now() })
  let writes = 0
  const out = await createPromptOutbox(root).submit(fresh('last-slot'), 'en', true, yes, async () => { writes++; return { ok: true, message: 'ACK' } })
  expect(out.delivery).toBe('confirmed'); expect(writes).toBe(1)
})

test('a refusal by the pane guard is transient: the message stays queued and is tried again, and delivered once the guard lets go', async () => {
  const root = setup()
  const queue = createPromptOutbox(root)
  let attempts = 0
  const guard = async () => { attempts++; return attempts < 3 ? { ok: false, message: 'dialog open', failure: 'prompt' as const } : { ok: true, message: 'ACK' } }
  expect((await queue.submit(fresh('t-1'), 'en', true, yes, guard)).delivery).toBe('queued')
  expect(queue.queued().map(e => e.messageId)).toEqual(['t-1'])
  expect((await queue.submit(fresh('t-1'), 'en', true, yes, guard)).delivery).toBe('queued')
  expect((await createPromptOutbox(root).submit(fresh('t-1'), 'en', true, yes, guard)).delivery).toBe('confirmed')
  expect(attempts).toBe(3)
})

test('a transient refusal does not retry forever: after a day it is blocked and waits for an explicit resend', async () => {
  const root = setup()
  const queue = createPromptOutbox(root)
  const dialog = async () => ({ ok: false, message: 'dialog open', failure: 'prompt' as const })
  await queue.submit(fresh('stale-1'), 'en', true, async () => false, ack)
  age(root, 'stale-1', QUEUE_TTL_MS + 1000)
  const out = await queue.submit(fresh('stale-1'), 'en', true, yes, dialog)
  expect(out.delivery).toBe('blocked')
  expect(queue.queued()).toEqual([])
})

test('an ENDED session stops being retried: blocked at the first background pass, never written to, even if the row returns', async () => {
  const root = setup()
  const queue = createPromptOutbox(root)
  let writes = 0
  const deliver = async () => { writes++; return { ok: true, message: 'ACK' } }
  let row: { ready: boolean; ended: boolean } = { ready: false, ended: true }
  // The first (fresh) submit keeps it queued: the row may merely be transitioning.
  expect((await queue.submit(fresh('end-1'), 'en', true, async () => row, deliver)).delivery).toBe('queued')
  // A background pass that finds the session ended blocks it, with its own sentence.
  const second = await queue.submit(fresh('end-1'), 'en', true, async () => row, deliver)
  expect(second.delivery).toBe('blocked'); expect(second.failure).toBe('ended')
  expect(queue.queued()).toEqual([]) // no longer in the drain's work list
  row = { ready: true, ended: false }
  expect((await queue.submit(fresh('end-1'), 'en', true, async () => row, deliver)).delivery).toBe('blocked')
  expect(writes).toBe(0)
  // Only an explicit gesture authorises another attempt.
  expect((await queue.submit({ ...fresh('end-1'), retryDelivery: true }, 'en', true, async () => row, deliver)).delivery).toBe('confirmed')
  expect(writes).toBe(1)
})

test('a row nobody has seen for a day stops being retried', async () => {
  const root = setup()
  const queue = createPromptOutbox(root)
  await queue.submit(fresh('ghost-1'), 'en', true, async () => false, ack)
  age(root, 'ghost-1', QUEUE_TTL_MS + 1000)
  expect((await queue.submit(fresh('ghost-1'), 'en', true, async () => false, ack)).delivery).toBe('blocked')
})
