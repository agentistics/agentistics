/**
 * no-terminal-backend.test.ts — E-PUB-2: the edge runtime starts no tmux, ever.
 *
 * `Bun.spawn` / `Bun.spawnSync` are spied for the whole file: every test asserts that the spy never
 * saw `tmux` (or any other terminal multiplexer), whichever verb the structured composite or the
 * hub called. The `full` profile is proven unchanged by resolving the same backends with
 * `terminals: true`.
 */
import { afterAll, beforeAll, describe, expect, test as bunTest } from 'bun:test'
import { AsyncLocalStorage } from 'node:async_hooks'
import type {
  EngineStructured, HarnessChatDelta, StructuredSession, StructuredSpawn, StructuredExit,
} from '@agentistics/engine-api'
import { structuredRegistry } from '@agentistics/engine-api'
import { noTerminalBackend } from './no-terminal-backend'
import { baseBackendFor, __setSessionBackendForTest, resolveBackend } from './index'
import { withStructured, type StructuredProvider } from './structured-backend'
import { structuredIntentOf } from './structured-route'
import { createSessionsPoller } from './sessions-host'
import type { BackendSpawn, ManagedSession, SessionBackend } from './types'
import { shellTmux } from './shell-tmux'
import { execCommand, streamViaClaude } from '../chat-tty'
import { resizeFleetPane } from './fleet-resize'
import { runClaudeInLoginContext, tmux as loginTmux } from '../account-login'
import { RUNTIME, servicesFor } from '../runtime-profile'

/*
 * The suite runs every file in ONE process, so a timer or promise another file left behind can reach
 * the global spy mid-test (it did, in CI). A spawn counts only when it comes from the async context
 * of a test in THIS file — which follows every await, timer and callback the code under test starts.
 * A foreign one is still blocked, and named on stderr so its owner can be found.
 */
const ownTest = new AsyncLocalStorage<true>()
const test = (name: string, fn: () => void | Promise<void>): void => {
  bunTest(name, () => ownTest.run(true, fn))
}

const spawned: string[][] = []
const realSpawn = Bun.spawn
const realSpawnSync = Bun.spawnSync

beforeAll(() => {
  const spy = (cmd: unknown) => {
    const argv = Array.isArray(cmd) ? (cmd as string[]) : ((cmd as { cmd: string[] }).cmd ?? [])
    if (ownTest.getStore()) spawned.push(argv.map(String))
    else console.warn(`no-terminal-backend.test: foreign spawn blocked: ${argv.join(' ')}\n${new Error().stack}`)
    throw new Error(`Bun.spawn blocked by the test: ${argv.join(' ')}`)
  }
  ;(Bun as unknown as { spawn: unknown }).spawn = spy
  ;(Bun as unknown as { spawnSync: unknown }).spawnSync = spy
})
afterAll(() => {
  ;(Bun as unknown as { spawn: unknown }).spawn = realSpawn
  ;(Bun as unknown as { spawnSync: unknown }).spawnSync = realSpawnSync
  __setSessionBackendForTest(null)
})

const sawTmux = (): boolean => spawned.some(a => /(^|\/)tmux$/.test(a[0] ?? ''))

function fakeSession(req: StructuredSpawn) {
  let state: ReturnType<StructuredSession['activity']> = 'waiting'
  const exits = new Set<(e: StructuredExit) => void>()
  const s = {
    id: req.id, driver: 'acp' as const, harness: req.harness,
    conversationId: () => req.resumeId ?? 'conv-edge',
    activity: () => state,
    attention: () => null,
    screen: (n: number) => ['hermes: hello'].slice(-n),
    lastActivityMs: () => 7,
    prompt: () => true,
    answer: () => false,
    cancel() {},
    follow(_max: number, on: (d: HarnessChatDelta) => void) { on({ kind: 'state', working: false }); return () => {} },
    onExit(cb: (e: StructuredExit) => void) { exits.add(cb); return () => { exits.delete(cb) } },
    dispose() { state = 'exited' },
    fail(reason: string) { state = 'exited'; for (const cb of exits) cb({ kind: 'failed', reason }) },
  }
  return s
}

const started: Array<ReturnType<typeof fakeSession>> = []

function hermesEngine(): EngineStructured {
  return structuredRegistry([{
    id: 'acp', status: 'ready', harnesses: ['hermes'], note: 'fake',
    declares: () => ({
      assignId: { absent: 'n/a' }, resume: { via: 'session/load' }, model: { absent: 'n/a' },
      effort: { absent: 'n/a' }, mcp: { via: 'mcpServers' },
      instructions: { channel: 'protocol', via: 'x' }, live: { via: 'chunk' },
      permissions: { via: 'request_permission' }, questions: { via: 'q' }, cancel: { via: 'cancel' },
    }),
    async start(req) {
      const s = fakeSession(req)
      started.push(s)
      return { ok: true, session: s as unknown as StructuredSession }
    },
  }])
}

const provider = (o: Partial<StructuredProvider> = {}): StructuredProvider => ({
  structured: async () => hermesEngine(), acp: async () => null, allowed: async () => [], flagOn: () => true, ...o,
})

const hermesSpawn = (extra: Partial<BackendSpawn> = {}): BackendSpawn => ({
  id: 'm-edge', cwd: '/w', argv: ['/usr/bin/hermes'],
  structured: structuredIntentOf({ harness: 'hermes', origin: 'web', prompt: 'hi' }, {
    model: 'm', ctx: { text: 'CTX', block: '<ctx>CTX</ctx>' }, conversationId: 'offered', mcp: { command: 'agentop', args: ['mcp'] },
  }),
  ...extra,
})

describe('noTerminalBackend', () => {
  test('is available (the structured path must still run) and lists nothing', async () => {
    spawned.length = 0
    expect(await noTerminalBackend.unavailable()).toBeUndefined()
    expect(await noTerminalBackend.list()).toEqual([])
    expect(await noTerminalBackend.capture('x', 10)).toEqual([])
    expect(await noTerminalBackend.captureTerminal('x', 10)).toBeNull()
    expect(await noTerminalBackend.sendText('x', 'hi')).toBe(false)
    expect(await noTerminalBackend.sendTextRaw('x', 'hi')).toBe(false)
    expect(await noTerminalBackend.sendKey('x', 'Enter')).toBe(false)
    expect(await noTerminalBackend.sendPaste('x', 'hi')).toBe(false)
    expect(await noTerminalBackend.kill('x')).toBe(false)
    expect(sawTmux()).toBe(false)
    expect(spawned).toEqual([])
  })

  test('has no optional terminal capability that could reach tmux', () => {
    for (const k of ['captureMany', 'sendTextReliable', 'sendChoiceText', 'sendMoveChoice', 'rewindTo',
      'sendQueuedNow', 'listPanePids', 'activityOf', 'dialogOf', 'attentionOf'] as const) {
      expect(noTerminalBackend[k]).toBeUndefined()
    }
  })

  test('a TUI spawn throws a sentence naming the edge runtime, without spawning', async () => {
    spawned.length = 0
    await expect(noTerminalBackend.spawn({ id: 'm-1', cwd: '/w', argv: ['claude'] })).rejects.toThrow(/terminal/i)
    expect(spawned).toEqual([])
  })
})

describe('the structured composite over noTerminalBackend', () => {
  test('list(), the hub, and a structured hermes session never call tmux', async () => {
    spawned.length = 0
    const backend = withStructured(noTerminalBackend, provider())
    await backend.spawn(hermesSpawn())
    const rows = await backend.list()
    expect(rows.map(r => r.id)).toEqual(['m-edge'])

    const registry: ManagedSession[] = [{ id: 'm-edge', harness: 'hermes', cwd: '/w', createdAt: '2026-12-04T10:00:00.000Z' }]
    const poller = createSessionsPoller({
      backend, readRegistry: async () => registry,
      scanProcesses: async () => ({ procs: [] }), now: () => Date.now(),
    })
    const snap = await poller.poll()
    expect(snap.sessions.some(s => s.id === 'm-edge')).toBe(true)
    expect(sawTmux()).toBe(false)
  })

  test('a claude (TUI) spawn is refused and spawns nothing', async () => {
    spawned.length = 0
    const backend = withStructured(noTerminalBackend, provider({ structured: async () => null }))
    await expect(backend.spawn({ id: 'm-2', cwd: '/w', argv: ['/usr/bin/claude'] })).rejects.toThrow()
    expect(sawTmux()).toBe(false)
  })

  test('re-attach with nothing durable, and a reopen that would resume in a TUI, never call tmux', async () => {
    spawned.length = 0
    const backend = withStructured(noTerminalBackend, provider({
      resumeSpawn: async req => ({ id: req.id, cwd: req.cwd, argv: ['claude', '--resume', 'c'] }),
    }))
    await backend.reattach?.()
    expect(await backend.kill('absent')).toBe(false)
    expect(sawTmux()).toBe(false)
  })

  test('a structured session whose driver fails is resumed structured, never in a TUI', async () => {
    spawned.length = 0
    started.length = 0
    const fellBack: string[] = []
    const backend = withStructured(noTerminalBackend, provider({
      resumeSpawn: async req => ({ id: req.id, cwd: req.cwd, argv: ['hermes', '--resume', 'c'] }),
      onFallback: (_id, o) => { fellBack.push(o.structured ? 'structured' : 'terminal') },
    }))
    await backend.spawn(hermesSpawn({ id: 'm-fail' }))
    started[0]!.fail('driver died')
    await new Promise(r => setTimeout(r, 20))
    expect(fellBack).toEqual(['structured'])
    expect(sawTmux()).toBe(false)
    expect(spawned).toEqual([])
  })

  test('a reopen asking for a terminal is refused in words', async () => {
    const backend = withStructured(noTerminalBackend, provider({ structured: async () => null }))
    await expect(backend.spawn({ id: 'm-3', cwd: '/w', argv: ['/usr/bin/codex', 'resume', 'c'] })).rejects.toThrow(/edge runtime/)
  })
})

describe('baseBackendFor / resolveBackend', () => {
  test('edge → noTerminalBackend; full → the tmux backend, untouched', async () => {
    const { tmuxBackend } = await import('./backend-tmux')
    expect(baseBackendFor(servicesFor('edge'))).toBe(noTerminalBackend)
    expect(baseBackendFor(servicesFor('full'))).toBe(tmuxBackend)
    expect(RUNTIME).toBe('full') // the test process itself is the full profile
  })

  test('resolveBackend on the full profile keeps its tmux id and optional capabilities', async () => {
    __setSessionBackendForTest(null)
    const b: SessionBackend = await resolveBackend()
    expect(b.id).toBe('tmux')
    expect(typeof b.captureMany).toBe('function')
    __setSessionBackendForTest(null)
  })
})

describe('the other tmux and host-shell doors', () => {
  test('shellTmux on edge answers 127 without resolving or spawning tmux', async () => {
    spawned.length = 0
    const r = await shellTmux(['list-sessions'], servicesFor('edge'))
    expect(r.code).toBe(127)
    expect(r.err).toMatch(/edge|terminal/i)
    expect(spawned).toEqual([])
  })

  test('shellTmux on full still tries to run tmux (profile unchanged)', async () => {
    spawned.length = 0
    await shellTmux(['list-sessions'], servicesFor('full'))
    // Either tmux is absent (nothing spawned) or it was attempted through the spy; never silently skipped
    // by the policy: the edge message is the only thing that differs.
    const r = await shellTmux(['list-sessions'], servicesFor('full'))
    expect(r.err).not.toMatch(/edge runtime/i)
  })

  test('streamViaClaude and execCommand on edge report an error and spawn nothing', async () => {
    spawned.length = 0
    const errors: string[] = []
    await streamViaClaude('hi', [], 'm', () => {}, () => {}, () => {}, e => errors.push(e), undefined, null,
      { terminals: false })
    const execErrors: string[] = []
    await execCommand('echo hi', () => {}, () => {}, e => execErrors.push(e), { terminals: false })
    expect(errors).toHaveLength(1)
    expect(execErrors).toHaveLength(1)
    expect(errors[0]).toMatch(/edge|terminal/i)
    expect(spawned).toEqual([])
  })

  test('execCommand on full still attempts the process (profile unchanged)', async () => {
    spawned.length = 0
    const errors: string[] = []
    await execCommand('echo hi', () => {}, () => {}, e => errors.push(e), { terminals: true })
    expect(spawned.some(a => a[0] === 'bash')).toBe(true)
  })
})

describe('r2 — the remaining direct tmux callers', () => {
  test('resizeFleetPane on edge refuses in words and never spawns tmux', async () => {
    spawned.length = 0
    const r = await resizeFleetPane('m-1', { cols: 120, rows: 40 }, servicesFor('edge'))
    expect(r).toEqual({ ok: false, reason: 'no-terminal' })
    expect(spawned).toEqual([])
  })

  test('resizeFleetPane on full still goes to tmux (profile unchanged)', async () => {
    spawned.length = 0
    const r = await resizeFleetPane('m-1', { cols: 120, rows: 40 }, servicesFor('full'))
    expect(spawned.some(a => a[0] === 'tmux')).toBe(true)
    expect(r.ok).toBe(false)
    expect((r as { reason: string }).reason).not.toBe('no-terminal')
  })

  test('runClaudeInLoginContext on edge refuses (127) with no tmux and no claude process', async () => {
    spawned.length = 0
    const r = await runClaudeInLoginContext(null, ['sh', '-c', 'true'], servicesFor('edge'))
    expect(r).toEqual({ stdout: '', code: 127 })
    expect(spawned).toEqual([])
  })

  test('the login tmux runner itself refuses on edge', async () => {
    spawned.length = 0
    await expect(loginTmux(['new-session'], undefined, false, servicesFor('edge'))).rejects.toThrow()
    expect(spawned).toEqual([])
  })
})
