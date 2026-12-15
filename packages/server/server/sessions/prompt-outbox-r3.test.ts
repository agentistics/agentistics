import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { STALE_PENDING_MS, createPromptOutbox, storeFullSentence } from './prompt-outbox'

const roots: string[] = []
function setup() { const root = mkdtempSync(join(tmpdir(), 'prompt-outbox-r3-')); roots.push(root); return root }
afterEach(() => { for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }) })
const ack = async () => ({ ok: true, message: 'ACK' })
const yes = async () => true
const fresh = (messageId: string, extra: object = {}) => ({ id: 'session-1', action: 'prompt' as const, text: `words ${messageId}`, messageId, ...extra })
function seed(root: string, id: string, state: string, at: number) {
  writeFileSync(join(root, `${id}.json`), JSON.stringify({ version: 1, messageId: id, digest: 'x', state,
    request: { id: 'session-1', action: 'prompt', text: 'old', messageId: id }, lang: 'en', localShell: true, at, order: at }))
}

test('the cap sentence offers what a person can do and never an action that does not exist', () => {
  for (const lang of ['pt', 'en'] as const) expect(storeFullSentence(lang)).not.toMatch(/descart|discard/i)
  expect(storeFullSentence('en')).toContain('clear themselves')
  expect(storeFullSentence('pt')).toContain('se limpam sozinhas')
})

test('refused/unconfirmed records older than 7 days are pruned; newer and queued ones never are', async () => {
  const root = setup()
  const now = Date.now()
  seed(root, 'old-blocked', 'blocked', now - STALE_PENDING_MS - 1000)
  seed(root, 'old-unsure', 'unconfirmed', now - STALE_PENDING_MS - 1000)
  seed(root, 'new-blocked', 'blocked', now - STALE_PENDING_MS + 60_000)
  seed(root, 'new-unsure', 'unconfirmed', now - 1000)
  seed(root, 'ancient-queued', 'queued', 1)
  await createPromptOutbox(root).submit(fresh('trigger'), 'en', true, async () => false, ack)
  const files = readdirSync(root)
  expect(files).not.toContain('old-blocked.json'); expect(files).not.toContain('old-unsure.json')
  expect(files).toContain('new-blocked.json'); expect(files).toContain('new-unsure.json')
  expect(files).toContain('ancient-queued.json')
})

test('a message the browser replaced is dropped; a pending one it did not name never is', async () => {
  const root = setup()
  const now = Date.now()
  seed(root, 'replaced', 'blocked', now); seed(root, 'unrelated', 'blocked', now); seed(root, 'waiting', 'queued', now)
  seed(root, 'confirmed-one', 'confirmed', now)
  const queue = createPromptOutbox(root)
  await queue.submit(fresh('next', { supersedes: 'replaced' }), 'en', true, yes, ack)
  const files = readdirSync(root)
  expect(files).not.toContain('replaced.json')
  for (const f of ['unrelated.json', 'waiting.json', 'confirmed-one.json', 'next.json']) expect(files).toContain(f)
  // Naming a queued or confirmed message supersedes nothing: only refused/unconfirmed ones are replaceable.
  await queue.submit(fresh('next-2', { supersedes: 'waiting' }), 'en', true, async () => false, ack)
  await queue.submit(fresh('next-3', { supersedes: 'confirmed-one' }), 'en', true, async () => false, ack)
  expect(readdirSync(root)).toContain('waiting.json'); expect(readdirSync(root)).toContain('confirmed-one.json')
  expect(JSON.parse(readFileSync(join(root, 'next.json'), 'utf8')).state).toBe('confirmed')
})
