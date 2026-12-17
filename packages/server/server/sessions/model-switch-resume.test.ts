/**
 * A model switched live must survive the session being brought back: Reopen, the relaunch after the
 * driver dies, the terminal fallback and "open in terminal" all ask for the model the session ACCEPTED,
 * not the one it was created with. A refused switch records nothing. Real host verb, real registry,
 * real structured composite; only the harness driver and tmux are fakes.
 */
import { afterAll, beforeAll, expect, test, setDefaultTimeout } from 'bun:test'

// Real board stores, file locks and fsync: each test is tens-to-hundreds of ms alone and several times that on a loaded machine. A bound well above the quiet cost keeps the 5 s default from judging the machine instead of the code; a real hang still fails.
setDefaultTimeout(30_000)
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { HarnessId, StructuredDeclaration, StructuredExit, StructuredSession, StructuredSpawn } from '@agentistics/engine-api'
import { structuredRegistry } from '@agentistics/engine-api'
import { createControlHost } from '../cli-start'
import { __setSessionBackendForTest } from './index'
import { addSession, readRegistry, removeSession } from './registry'
import { __setHarnessAgentsReaderForTest } from './harness-agents-io'
import { __setSpawnBudgetForTest } from './memory-probe'
import { resetHarnessAvailability } from './harness-available'
import { withStructured, type StructuredProvider } from './structured-backend'
import { structuredIntentOf } from './structured-route'
import { recordedModelOf } from './model-record'
import type { BackendSpawn, ManagedSession, SessionBackend } from './types'

const DECL: StructuredDeclaration = {
  assignId: { via: 'x' }, resume: { via: 'x' }, model: { via: 'x' }, effort: { via: 'x' }, mcp: { via: 'x' },
  instructions: { channel: 'protocol', via: 'x' }, live: { via: 'x' }, permissions: { via: 'x' },
  questions: { via: 'x' }, cancel: { via: 'x' },
}
const HARNESSES = ['codex', 'claude'] as const
const terminal = { async suspend<T>(_fn: () => Promise<T>): Promise<T> { throw new Error('no terminal') } }
const owned = new Set<string>()
let dir: string
let pathBefore: string | undefined

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'model-resume-'))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  for (const h of HARNESSES) {
    writeFileSync(join(bin, h), '#!/bin/sh\nexit 0\n')
    chmodSync(join(bin, h), 0o755)
  }
  pathBefore = process.env.PATH
  process.env.PATH = `${bin}:${pathBefore ?? ''}`
  resetHarnessAvailability()
  __setHarnessAgentsReaderForTest(async () => [])
  __setSpawnBudgetForTest({ value: null })
})
afterAll(async () => {
  for (const id of owned) await removeSession(id)
  if (pathBefore === undefined) delete process.env.PATH
  else process.env.PATH = pathBefore
  resetHarnessAvailability()
  __setSessionBackendForTest(null)
  __setHarnessAgentsReaderForTest(null)
  __setSpawnBudgetForTest(null)
  rmSync(dir, { recursive: true, force: true })
})

/** A live structured session of `harness` created on `old`, in the real composite, filed in the registry. */
async function running(harness: (typeof HARNESSES)[number], o: { refuseSwitch?: boolean; refuseRelaunch?: boolean } = {}) {
  const started: StructuredSpawn[] = []
  const exits: Array<(reason: string) => void> = []
  const resumed: BackendSpawn[] = []
  const spawned: BackendSpawn[] = []
  const driver = (id: 'codex-app-server' | 'claude-stream-json', h: HarnessId) => ({
    id, status: 'ready' as const, harnesses: [h], note: 'fake', declares: () => DECL,
    async start(req: StructuredSpawn) {
      started.push(req)
      if (o.refuseRelaunch && started.length > 1) return { ok: false as const, reason: 'refused' }
      let model = req.model ?? null
      let dead = false
      const subs = new Set<(e: StructuredExit) => void>()
      exits.push(reason => { dead = true; for (const cb of subs) cb({ kind: 'failed', reason }) })
      const session = {
        id: req.id, driver: id, harness: h,
        conversationId: () => req.resumeId ?? req.conversationId ?? null,
        activity: () => (dead ? 'exited' : 'waiting'), attention: () => null, screen: () => [], lastActivityMs: () => 1,
        prompt: () => true, answer: () => false, cancel: () => {},
        models: () => [{ id: 'old', label: 'Old' }, { id: 'new', label: 'New' }],
        model: () => model,
        async setModel(next: string) {
          if (o.refuseSwitch) return { ok: false as const, reason: 'the harness says no' }
          model = next
          return { ok: true as const }
        },
        follow: () => () => {},
        onExit(cb: (e: StructuredExit) => void) { subs.add(cb); return () => { subs.delete(cb) } },
        dispose: () => { dead = true },
      }
      return { ok: true as const, session: session as unknown as StructuredSession }
    },
  })
  const reg = structuredRegistry([driver('codex-app-server', 'codex'), driver('claude-stream-json', 'claude')])
  const alive = new Set<string>()
  const base = {
    id: 'tmux', unavailable: async () => undefined,
    spawn: async (r: BackendSpawn) => { alive.add(r.id) },
    list: async () => [...alive].map(id => ({ id, alive: true, attached: false, createdMs: 1, lastActivityMs: 1 })),
    capture: async () => [], kill: async (id: string) => alive.delete(id),
    sendText: async () => true, attachCommand: () => [], detachHint: async () => 'test',
  } as unknown as SessionBackend
  const provider: StructuredProvider = {
    structured: async () => reg, acp: async () => null, allowed: async () => [], flagOn: () => true,
    modelOf: recordedModelOf,
    resumeSpawn: async req => { resumed.push(req); return { id: req.id, cwd: req.cwd, argv: [req.structured!.harness] } },
  }
  const composite = withStructured(base, provider)
  __setSessionBackendForTest({ ...composite, spawn: async r => { spawned.push(r); return composite.spawn(r) } })

  const conversationId = randomUUID()
  const row: ManagedSession = { id: randomUUID().slice(0, 10), harness, cwd: dir, createdAt: new Date().toISOString(), conversationId, model: 'old' }
  owned.add(row.id)
  await addSession(row)
  await composite.spawn({
    id: row.id, cwd: dir, argv: [harness],
    structured: structuredIntentOf({ harness, origin: 'web' }, { model: 'old', conversationId }),
  })
  const crash = async () => { exits.at(-1)!('exited (code 137)'); await Bun.sleep(100) }
  const stored = async () => (await readRegistry()).find(r => r.id === row.id)!.model
  return { host: createControlHost('en', terminal), composite, row, conversationId, started, resumed, spawned, crash, stored }
}

for (const harness of HARNESSES) {
  test(`${harness}: an accepted switch is recorded and the relaunch after a crash asks for it`, async () => {
    const s = await running(harness)
    expect((await s.host.setSessionModel!(s.row.id, 'new')).ok).toBe(true)
    expect(await s.stored()).toBe('new')
    await s.crash()
    expect(s.started.length).toBe(2)
    expect(s.started[1]!.model).toBe('new')
  })

  test(`${harness}: a refused switch records nothing and the relaunch asks for the old model`, async () => {
    const s = await running(harness, { refuseSwitch: true })
    expect((await s.host.setSessionModel!(s.row.id, 'new')).ok).toBe(false)
    expect(await s.stored()).toBe('old')
    await s.crash()
    expect(s.started[1]!.model).toBe('old')
  })

  for (const accepted of [true, false]) {
    test(`${harness}: reopen after ${accepted ? 'an accepted' : 'a refused'} switch asks for the ${accepted ? 'new' : 'old'} model`, async () => {
      const s = await running(harness, { refuseSwitch: !accepted })
      await s.host.setSessionModel!(s.row.id, 'new')
      await s.composite.kill(s.row.id)
      const out = await s.host.resumeSession!({ sessionId: s.conversationId, harness, cwd: dir, label: 'w', attach: false, replaces: s.row.id })
      expect(out.ok).toBe(true)
      owned.add(out.id!)
      const want = accepted ? 'new' : 'old'
      expect(s.spawned.at(-1)!.structured!.model).toBe(want)
      expect((await readRegistry()).find(r => r.id === out.id)!.model).toBe(want)
    }, 15_000)
  }

  test(`${harness}: the terminal fallback after a refused relaunch resumes on the switched model`, async () => {
    const s = await running(harness, { refuseRelaunch: true })
    await s.host.setSessionModel!(s.row.id, 'new')
    await s.crash()
    expect(s.resumed.at(-1)!.structured!.model).toBe('new')
  })

  test(`${harness}: "open in terminal" resumes on the switched model`, async () => {
    const s = await running(harness)
    await s.host.setSessionModel!(s.row.id, 'new')
    expect((await s.composite.toTerminal(s.row.id)).ok).toBe(true)
    expect(s.resumed.at(-1)!.structured!.model).toBe('new')
  })
}
