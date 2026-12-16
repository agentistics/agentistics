import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reopenRowRequest, spawnManaged } from '../cli-start'
import { cliStrings } from '../cli-i18n'
import { __setSessionBackendForTest } from './index'
import { __setHarnessAgentsReaderForTest } from './harness-agents-io'
import { addSession, readRegistry } from './registry'
import { fakeClis } from './fake-clis.testing'
import { isolateAgentEnv } from './agent-env.testing'
import { inheritedIdentity } from './reopen-inherit'
import type { ManagedSession, SessionBackend } from './types'

// CHAT.PASSAGEM r2 (A2): a reopen mints a NEW managed id for the same conversation; the first prompt is still
// the parent's, so `promptOrigin` must ride `inheritedIdentity` into the new row. And M7: an unproven `parent`
// (the owner filing a worker under a leader from the UI) must never mark the owner's own text as a brief.
isolateAgentEnv()

const alive = new Set<string>()
const backend = {
  id: 'tmux', unavailable: async () => undefined,
  spawn: async (req: { id: string }) => { alive.add(req.id) },
  list: async () => [...alive].map(id => ({ id, alive: true })),
  capture: async () => ['ready'], kill: async () => true,
} as unknown as SessionBackend

let dir = ''
let restoreClis = () => {}
beforeAll(() => {
  restoreClis = fakeClis('claude')
  dir = mkdtempSync(join(tmpdir(), 'po-reopen-'))
  __setSessionBackendForTest(backend)
  __setHarnessAgentsReaderForTest(async () => [])
})
afterAll(() => {
  restoreClis()
  __setSessionBackendForTest(null)
  __setHarnessAgentsReaderForTest(null)
  rmSync(dir, { recursive: true, force: true })
})

const origin = { from: 'lead-1', kind: 'handoff' as const, prefix: 'Take over the engine task and read the handoff first' }
const old = (extra: Partial<ManagedSession> = {}): ManagedSession =>
  ({ id: 'old-row', harness: 'claude', cwd: dir, createdAt: new Date().toISOString(), conversationId: 'conv-po-1', promptOrigin: origin, ...extra }) as ManagedSession
const s = cliStrings('en')

describe('A2 — a reopen keeps the first prompt\'s origin', () => {
  test('inheritedIdentity copies it (and a row without one gains none)', () => {
    expect(inheritedIdentity(old()).promptOrigin).toEqual(origin)
    expect('promptOrigin' in inheritedIdentity(old({ promptOrigin: undefined }))).toBe(false)
  })

  test('the replacement row of a reopen (after a crash / "reopen what fell") carries the origin', async () => {
    const m = old()
    const r = await spawnManaged(reopenRowRequest(m, { resumeId: 'conv-po-1', label: 'L' }), s, 'en')
    expect(r.ok).toBe(true)
    const fresh = (await readRegistry()).find(x => x.id === r.id)
    expect(fresh?.id).not.toBe(m.id)
    expect(fresh?.promptOrigin).toEqual(origin)
  }, 60_000)

  test('a reopen on another account (the account-switch spawn: resume + inherit) carries it too', async () => {
    const m = old({ id: 'old-row-2', conversationId: 'conv-po-2' })
    await addSession(m)
    const r = await spawnManaged({ ...reopenRowRequest(m, { resumeId: 'conv-po-2', label: 'L' }), switchFrom: m.id }, s, 'en')
    expect(r.ok).toBe(true)
    expect((await readRegistry()).find(x => x.id === r.id)?.promptOrigin).toEqual(origin)
  }, 60_000)

  test('taking over a stopped session on write (recorded row passed as inherit) carries it', async () => {
    const m = old({ id: 'old-row-3', conversationId: 'conv-po-3' })
    await addSession(m)
    const r = await spawnManaged({ ...reopenRowRequest(m, { resumeId: 'conv-po-3', label: 'L' }), inherit: m }, s, 'en')
    expect(r.ok).toBe(true)
    expect((await readRegistry()).find(x => x.id === r.id)?.promptOrigin).toEqual(origin)
  }, 60_000)

  test('a reopen that is itself handed a verified parent and a prompt does not re-mark or erase', async () => {
    const m = old({ id: 'old-row-4', conversationId: 'conv-po-4' })
    const r = await spawnManaged({ ...reopenRowRequest(m, { resumeId: 'conv-po-4', label: 'L' }), prompt: 'a later owner nudge', parentSessionId: 'other', parentVerified: true }, s, 'en')
    expect(r.ok).toBe(true)
    expect((await readRegistry()).find(x => x.id === r.id)?.promptOrigin).toEqual(origin)
  }, 60_000)
})

describe('M7 — an UNPROVEN parent never marks the owner\'s text (/api/fleet/new filing a worker under a leader)', () => {
  test('parent without proof: no promptOrigin', async () => {
    const r = await spawnManaged({ harness: 'claude', cwd: dir, attach: false, skipAdmission: true, prompt: 'M7 owner words for the worker', parentSessionId: 'lead-1' }, s, 'en')
    expect(r.ok).toBe(true)
    const row = (await readRegistry()).find(x => x.id === r.id)
    expect(row).toBeDefined()
    expect(row?.parentSessionId).toBe('lead-1')
    expect(row?.promptOrigin).toBeUndefined()
  }, 60_000)

  test('the same request with a PROVEN parent is marked (the guard, not the plumbing, decides)', async () => {
    const r = await spawnManaged({ harness: 'claude', cwd: dir, attach: false, skipAdmission: true, prompt: 'M7 proven brief words here', parentSessionId: 'lead-1', parentVerified: true }, s, 'en')
    expect(r.ok).toBe(true)
    expect((await readRegistry()).find(x => x.id === r.id)?.promptOrigin).toEqual({ from: 'lead-1', kind: 'brief', prefix: 'M7 proven brief words here' })
  }, 60_000)
})

