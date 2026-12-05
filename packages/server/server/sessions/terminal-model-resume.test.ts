/**
 * A TERMINAL session switched with `/model` must come back on that model (prova 2.252.0, item c), and
 * the chat header must name it (item b). Real host verbs and registry; only tmux is a fake.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createControlHost } from '../cli-start'
import { CLAUDE_DIR } from '../config'
import { finishChatRead, readSessionChatAll } from './chat-web'
import { lastAssistantModel, modelCommandOf, pickModel } from './effective-model'
import { __setHarnessAgentsReaderForTest } from './harness-agents-io'
import { resetHarnessAvailability } from './harness-available'
import { __setSessionBackendForTest } from './index'
import { __setSpawnBudgetForTest } from './memory-probe'
import { addSession, readRegistry, removeSession } from './registry'
import type { BackendSpawn, ManagedSession, SessionBackend } from './types'

const OPUS = 'claude-opus-5-5'
const HAIKU = 'claude-haiku-5-5'
const SONNET = 'claude-sonnet-5-5'
const terminal = { async suspend<T>(_fn: () => Promise<T>): Promise<T> { throw new Error('no terminal') } }
const owned = new Set<string>()
const projects: string[] = []
let dir: string
let pathBefore: string | undefined

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'term-model-'))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexit 0\n')
  chmodSync(join(bin, 'claude'), 0o755)
  pathBefore = process.env.PATH
  process.env.PATH = `${bin}:${pathBefore ?? ''}`
  resetHarnessAvailability()
  __setHarnessAgentsReaderForTest(async () => [])
  __setSpawnBudgetForTest({ value: null })
})
afterAll(async () => {
  for (const id of owned) await removeSession(id)
  for (const p of projects) rmSync(p, { recursive: true, force: true })
  if (pathBefore === undefined) delete process.env.PATH
  else process.env.PATH = pathBefore
  resetHarnessAvailability()
  __setSessionBackendForTest(null)
  __setHarnessAgentsReaderForTest(null)
  __setSpawnBudgetForTest(null)
  rmSync(dir, { recursive: true, force: true })
})

const line = (model: string, atMs: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'assistant', timestamp: new Date(atMs).toISOString(), message: { role: 'assistant', model, content: [{ type: 'text', text: 'ok' }] }, ...extra })

async function running(lines: string[] = []) {
  const alive = new Set<string>()
  const spawned: BackendSpawn[] = []
  const sent: string[] = []
  __setSessionBackendForTest({
    id: 'tmux', unavailable: async () => undefined,
    spawn: async (r: BackendSpawn) => { spawned.push(r); alive.add(r.id) },
    list: async () => [...alive].map(id => ({ id, alive: true, attached: false, createdMs: 1, lastActivityMs: 1 })),
    capture: async () => [], kill: async (id: string) => alive.delete(id),
    sendText: async (_id: string, text: string) => { sent.push(text); return true },
    attachCommand: () => [], detachHint: async () => 'test',
  } as unknown as SessionBackend)
  const conversationId = randomUUID()
  const cwd = join(dir, `w-${conversationId.slice(0, 8)}`)
  mkdirSync(cwd)
  const project = join(CLAUDE_DIR, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(project, { recursive: true })
  projects.push(project)
  if (lines.length) writeFileSync(join(project, `${conversationId}.jsonl`), lines.join('\n') + '\n')
  const row: ManagedSession = { id: randomUUID().slice(0, 10), harness: 'claude', cwd, createdAt: new Date(Date.now() - 3_600_000).toISOString(), conversationId, model: OPUS }
  owned.add(row.id)
  await addSession(row)
  alive.add(row.id)
  const host = createControlHost('en', terminal)
  const stored = async () => (await readRegistry()).find(r => r.id === row.id)!
  const reopen = async () => {
    alive.delete(row.id)
    const out = await host.resumeSession!({ sessionId: conversationId, harness: 'claude', cwd, label: 'w', attach: false, replaces: row.id })
    expect(out.ok).toBe(true)
    owned.add(out.id!)
    const argv = spawned.at(-1)!.argv
    return { argvModel: argv[argv.indexOf('--model') + 1], row: (await readRegistry()).find(r => r.id === out.id)! }
  }
  return { host, row, conversationId, sent, stored, reopen }
}

test('/model through the prompt route records the model on a terminal session', async () => {
  const s = await running()
  expect((await s.host.promptSession!(s.row.id, `/model ${HAIKU}`)).ok).toBe(true)
  expect(s.sent).toEqual([`/model ${HAIKU}`])
  expect((await s.stored()).model).toBe(HAIKU)
}, 20_000)

test('an ordinary prompt records no model', async () => {
  const s = await running()
  await s.host.promptSession!(s.row.id, `please explain /model ${HAIKU}`)
  expect((await s.stored()).model).toBe(OPUS)
}, 20_000)

test('reopen asks for the model switched with /model, before any turn answered on it', async () => {
  const s = await running([line(OPUS, Date.now() - 600_000)])
  await s.host.promptSession!(s.row.id, `/model ${HAIKU}`)
  const r = await s.reopen()
  expect(r.argvModel).toBe(HAIKU)
  expect(r.row.model).toBe(HAIKU)
}, 20_000)

test('reopen takes the transcript model over a stale record (switched inside the terminal)', async () => {
  const s = await running([line(OPUS, Date.now() - 600_000), line(SONNET, Date.now() - 60_000)])
  const r = await s.reopen()
  expect(r.argvModel).toBe(SONNET)
  expect(r.row.model).toBe(SONNET)
}, 20_000)

test('the chat payload names the effective model', async () => {
  const s = await running([line(OPUS, Date.now() - 600_000), line(SONNET, Date.now() - 60_000)])
  const payload = await finishChatRead(s.row.id, s.conversationId, { turns: [] }, true, 'en')
  expect(payload.model).toBe(SONNET)
  await s.host.promptSession!(s.row.id, `/model ${HAIKU}`)
  expect((await finishChatRead(s.row.id, s.conversationId, { turns: [] }, true, 'en')).model).toBe(HAIKU)
}, 20_000)

test('the web header reads the payload model before the record\'s first one', async () => {
  const web = join(import.meta.dir, '../../../web/src/components/sessions/SessionChat.tsx')
  const src = await Bun.file(web).text()
  expect(src).toContain('payload?.model ?? metrics?.stats?.model')
  expect(src).toContain('effectiveModel: payload.model')
})

test('a missing or unreadable transcript still carries the recorded model', async () => {
  const id = `no-transcript-${randomUUID()}`
  const row = { id, harness: 'claude', cwd: join(tmpdir(), id), createdAt: '2026-01-01T00:00:00Z', conversationId: randomUUID(), model: HAIKU } as const
  await addSession(row)
  try {
    const hostIn = (state: string) => ({ sessions: async () => ({ sessions: [{ ...row, state }] }) }) as any
    const missing = (() => ({ resolve: async () => null })) as any
    const unreadable = (() => ({ resolve: async () => join(row.cwd, 'gone.jsonl'), read: async () => { throw new Error('unreadable') } })) as any
    for (const state of ['idle', 'exited']) {
      expect((await readSessionChatAll(hostIn(state), 'en', id, missing)).model).toBe(HAIKU)
    }
    expect((await readSessionChatAll(hostIn('idle'), 'en', id, unreadable)).model).toBe(HAIKU)
  } finally { await removeSession(id) }
})

test('the phone\'s context card is handed the chat\'s current model', async () => {
  const web = join(import.meta.dir, '../../../web/src')
  const page = await Bun.file(join(web, 'pages/SessionsPage.tsx')).text()
  const start = page.indexOf('<SessionStatsMenu', page.indexOf("'context', pt ? 'Contexto e custo'"))
  expect(page.slice(start, page.indexOf('/>,', start))).toContain('effectiveModel={chatModel?.id === selected.id ? chatModel.model : undefined}')
  expect(page).toContain('onModel={onModel}')
  const panel = await Bun.file(join(web, 'components/sessions/SessionPanel.tsx')).text()
  expect(panel.match(/\{\.\.\.\(onModel \? \{ onModel \} : \{\}\)\}/g)).toHaveLength(2)
  expect(await Bun.file(join(web, 'components/sessions/SessionChat.tsx')).text()).toContain('onModel?.(session.id, payload?.model)')
})

test('pure rules', () => {
  expect(modelCommandOf('claude', ' /model opus[1m] ')).toBe('opus[1m]')
  for (const no of ['/model', '/model banana', '/model default', 'x /model opus']) expect(modelCommandOf('claude', no)).toBeNull()
  expect(modelCommandOf('codex', '/model claude-haiku-5-5')).toBeNull()

  // A subagent's model and a synthetic error line are not the session's model.
  expect(lastAssistantModel([line(OPUS, 1000), line(HAIKU, 2000, { isSidechain: true }), line(SONNET, 3000, { isApiErrorMessage: true }), line('<synthetic>', 4000)]))
    .toEqual({ model: OPUS, atMs: 1000 })

  const at = new Date(5000).toISOString()
  const seen = (model: string, atMs: number) => ({ model, atMs })
  expect(pickModel({ model: HAIKU, createdAt: at }, seen(OPUS, 4000))).toBe(HAIKU)
  expect(pickModel({ model: HAIKU, createdAt: new Date(0).toISOString(), modelAt: at }, seen(OPUS, 4000))).toBe(HAIKU)
  expect(pickModel({ model: HAIKU, createdAt: at }, seen(OPUS, 6000))).toBe(OPUS)
  expect(pickModel({ createdAt: at }, seen(OPUS, 1))).toBe(OPUS)
  expect(pickModel({ model: HAIKU, createdAt: at }, null)).toBe(HAIKU)
  // The transcript drops the window suffix and spells an alias out: same model, keep what was asked.
  expect(pickModel({ model: `${OPUS}[1m]`, createdAt: at }, seen(OPUS, 6000))).toBe(`${OPUS}[1m]`)
  expect(pickModel({ model: 'opus', createdAt: at }, seen(OPUS, 6000))).toBe('opus')
  expect(pickModel({ model: 'opus', createdAt: at }, seen(SONNET, 6000))).toBe(SONNET)
})
