import { afterAll, expect, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CODEX_SESSIONS_DIR } from '../config'
import { createControlHost } from '../cli-start'
import { writePreferences } from '../preferences'
import { __setSessionBackendForTest } from './index'
import { addSession, readRegistry, removeSession } from './registry'
import { __setFleetHostForTest, runFleetAction } from './fleet-web'
import type { ManagedSession, SessionBackend } from './types'
import { flushAllHandoffRelays } from './handoff-relay-io'
import { createTask } from './task-web'
import { loadTaskWorld } from './task-source'

afterAll(() => { __setSessionBackendForTest(null); __setFleetHostForTest('en', null) })

test('chat off: the owed relay is not delivered, it is copied onto the task, and it is never re-sent', async () => {
  const id = 'relay-comment', next = 'relay-comment-next'
  const conversationId = '55555555-5555-4555-8555-555555555555'
  const at = new Date(Date.now() - 60_000).toISOString()
  const dir = join(CODEX_SESSIONS_DIR, '2026', '12', '03')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, `rollout-2026-12-03T00-00-00-${conversationId}.jsonl`), JSON.stringify({ timestamp: new Date().toISOString(), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'owed owner question' }] } }) + '\n')
  const task = await createTask({ title: 'relay owed comment' })
  const row = { id, harness: 'codex', cwd: '/tmp', conversationId, createdAt: at, handoffTo: next, handoffRelayedAt: at } as ManagedSession
  await addSession(row)
  await addSession({ ...row, id: next, conversationId: undefined, handoffTo: undefined, taskId: task!.id } as ManagedSession)
  await writePreferences({ chatEnabled: false })
  const sent: string[] = []
  __setSessionBackendForTest({ id: 'tmux', unavailable: async () => undefined, list: async () => [{ id: next, alive: true }], isStructured: () => true, chatOf: () => ({}), sendText: async (_id: string, text: string) => { sent.push(text); return true }, kill: async () => true } as unknown as SessionBackend)
  const host = createControlHost('en', { suspend: async fn => fn() })
  try {
    expect((await host.killSession!(id, false, 'final')).ok).toBe(true)
    expect(sent).toEqual([])
    const comments = (await loadTaskWorld()).book.comments.filter(c => c.taskId === task!.id)
    expect(comments.map(c => c.body).join('\n')).toContain('owed owner question')
    // Chat back on: the periodic pass does not send it to the successor later.
    await writePreferences({ chatEnabled: true })
    await flushAllHandoffRelays(async (_to, text) => { sent.push(text); return true })
    expect(sent).toEqual([])
  } finally { await removeSession(id); await removeSession(next); await writePreferences({ chatEnabled: undefined }) }
})

test('fleet kill passes caller access to the host', async () => {
  let access: unknown
  __setFleetHostForTest('en', { sessions: async () => ({ sessions: [{ id: 'access-test', state: 'working', harness: 'codex' }] }), killSession: async (_id: string, _force: boolean, _reason: unknown, value: unknown) => { access = value; return { ok: true, message: 'ended' } } } as never)
  expect((await runFleetAction('en', { id: 'access-test', action: 'kill' }, 'final', { localShell: false })).ok).toBe(true)
  expect(access).toEqual({ localShell: false })
})

for (const mode of ['disabled', 'public', 'enabled'] as const) test(`kill handles pending relay: ${mode}`, async () => {
  const id = `relay-${mode}`, next = `relay-next-${mode}`
  const conversationId = mode === 'disabled' ? '11111111-1111-4111-8111-111111111111' : mode === 'public' ? '22222222-2222-4222-8222-222222222222' : '33333333-3333-4333-8333-333333333333'
  const at = new Date(Date.now() - 60_000).toISOString()
  const later = new Date().toISOString()
  const dir = join(CODEX_SESSIONS_DIR, '2026', '12', '03')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, `rollout-2026-12-03T00-00-00-${conversationId}.jsonl`), JSON.stringify({ timestamp: later, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'pending owner message' }] } }) + '\n')
  const row = { id, harness: 'codex', cwd: '/tmp', conversationId, createdAt: at, handoffTo: next, handoffRelayedAt: at } as ManagedSession
  await addSession(row)
  await addSession({ ...row, id: next, conversationId: undefined, handoffTo: undefined } as ManagedSession)
  await writePreferences({ chatEnabled: mode !== 'disabled' })
  const sent: string[] = [], killed: string[] = []
  __setSessionBackendForTest({ id: 'tmux', unavailable: async () => undefined, list: async () => [{ id: next, alive: true }], isStructured: () => mode !== 'public', chatOf: () => ({}), sendText: async (_id: string, text: string) => { sent.push(text); return true }, kill: async (s: string) => { killed.push(s); return true } } as unknown as SessionBackend)
  const host = createControlHost('en', { suspend: async fn => fn() })
  __setFleetHostForTest('en', { sessions: async () => ({ sessions: [{ id, state: 'working', harness: 'codex' }] }), killSession: host.killSession?.bind(host) } as never)
  try {
    const result = await runFleetAction('en', { id, action: 'kill' }, 'final', { localShell: mode !== 'public' })
    expect(result.ok).toBe(true)
    if (mode !== 'enabled') expect(result.message).toContain('relay')
    expect(killed).toEqual([id])
    expect(sent.length).toBe(mode === 'enabled' ? 1 : 0)
    const saved = (await readRegistry()).find(r => r.id === id)!
    expect(saved.handoffRelayedAt).toBe(mode === 'enabled' ? later : at)
  } finally { await removeSession(id); await removeSession(next); await writePreferences({ chatEnabled: undefined }) }
})
