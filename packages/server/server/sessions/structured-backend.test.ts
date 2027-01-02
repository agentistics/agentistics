/**
 * structured-backend.test.ts — F2.0's composite: the driver CONTRACT against a fake driver, routing
 * with the flag ON/OFF and by origin, the fallback at both ends (a refused start; a driver that fails
 * mid-life is resumed in tmux by conversation id), answering through the driver (no keystroke), and the
 * session's own chat channel. A5.4's ACP scenarios stay in `acp-backend.test.ts`, run through this module.
 */
import { describe, expect, setSystemTime, test } from 'bun:test'
import { join } from 'node:path'
import { featureOn } from '@agentistics/core'
import { controlStrings } from '@agentistics/tui/control/i18n'
import type { ControlSession } from '@agentistics/tui/control'
import { fleetRow } from './fleet-row'
import type {
  EngineAcp, EngineStructured, HarnessChatDelta, HarnessId, StructuredAnswer, StructuredAttention,
  StructuredDeclaration, StructuredExit, StructuredSession, StructuredSpawn,
} from '@agentistics/engine-api'
import { answerFits, structuredRegistry, stubDriver } from '@agentistics/engine-api'
import { acpAsStructured, recordingSession, structuredSpawnOf, withStructured, type StructuredProvider } from './structured-backend'
import { SessionNotice, sessionActionError } from './action-error'
import { withProvisionTrace } from './provision-trace'
import { waitFor } from './wait-for.testing'
import { __setProviderEnvSource } from './harness-provider-env'
import { isReplayCall } from './structured-replay'
import { HERMES_STRUCTURED_ONLY_NOTICE, STRUCTURED_ROUTE_OFF, answerStructured, ownerStructuredIntent, reopenOrigin, routableDriver, routeSpawn, spawnOriginOf, structuredIntentOf } from './structured-route'
import type { BackendSpawn, SessionBackend } from './types'

function fakeBase(): SessionBackend & { calls: Array<[string, unknown?]> } {
  const calls: Array<[string, unknown?]> = []
  const rec = <T>(name: string, v: T) => async (...a: unknown[]) => { calls.push([name, a[0]]); return v }
  return {
    calls, id: 'tmux',
    unavailable: rec('unavailable', undefined),
    spawn: rec('spawn', undefined),
    list: async () => [{ id: 't-1', createdMs: 1, attached: false, alive: true, lastActivityMs: 1 }],
    capture: rec('capture', ['tmux frame']),
    captureTerminal: rec('captureTerminal', null),
    sendText: rec('sendText', true), sendTextRaw: rec('sendTextRaw', true), sendKey: rec('sendKey', true), sendPaste: rec('sendPaste', true),
    sendChoiceText: rec('sendChoiceText', 'sent'),
    sendTextReliable: rec('sendTextReliable', false),
    kill: rec('kill', true), attachCommand: () => ['tmux', 'attach'], detachHint: rec('detachHint', 'C-b d'),
  } as unknown as SessionBackend & { calls: Array<[string, unknown?]> }
}

const DECL: StructuredDeclaration = {
  assignId: { via: '--session-id' }, resume: { via: 'session/load' }, model: { via: 'session/set_model' },
  effort: { absent: 'no effort in this protocol' }, mcp: { via: 'mcpServers' },
  instructions: { channel: 'protocol', via: 'developerInstructions' },
  live: { via: 'agent_message_chunk' }, permissions: { via: 'request_permission' },
  questions: { via: 'question request' }, cancel: { via: 'session/cancel' },
}

/** A fake session that follows the contract: state, attention, answers, deltas, exit. */
function fakeSession(req: StructuredSpawn) {
  let state: ReturnType<StructuredSession['activity']> = 'waiting'
  let open: StructuredAttention | null = null
  const subs = new Set<(d: HarnessChatDelta) => void>()
  const exits = new Set<(e: StructuredExit) => void>()
  const s = {
    prompts: [] as string[], answers: [] as StructuredAnswer[], cancelled: 0, disposed: false,
    id: req.id, driver: 'acp' as const, harness: req.harness,
    conversationId: () => req.resumeId ?? req.conversationId ?? 'conv-from-protocol',
    activity: () => state,
    attention: () => open,
    screen: (n: number) => ['> hi', 'agent: hello'].slice(-n),
    lastActivityMs: () => 7,
    prompt(t: string) { if (state === 'exited') return false; s.prompts.push(t); state = 'working'; for (const f of subs) f({ kind: 'live', text: 'thin' }); return true },
    answer(a: StructuredAnswer) { const fit = answerFits(open, a); if (!fit.ok) return false; s.answers.push(a); open = null; state = 'working'; return true },
    cancel() { s.cancelled++; open = null; state = 'waiting' },
    modeNow: 'default',
    modes: () => [{ id: 'default', label: 'Default' }, { id: 'plan', label: 'Plan' }],
    mode() { return s.modes().find(m => m.id === s.modeNow) ?? null },
    setMode(id: string) { if (!s.modes().some(m => m.id === id)) return false; s.modeNow = id; return true },
    follow(_max: number, on: (d: HarnessChatDelta) => void) {
      on({ kind: 'window', turns: [{ role: 'user', text: req.initialPrompt ?? '' }], older: false })
      on({ kind: 'state', working: state === 'working' })
      subs.add(on)
      return () => { subs.delete(on) }
    },
    onExit(cb: (e: StructuredExit) => void) { exits.add(cb); return () => { exits.delete(cb) } },
    dispose() { s.disposed = true; state = 'exited'; for (const cb of exits) cb({ kind: 'disposed' }) },
    // test controls
    ask(a: StructuredAttention) { open = a; state = 'waiting-approval' },
    fail(reason: string) { state = 'exited'; for (const cb of exits) cb({ kind: 'failed', reason }) },
    end() { state = 'exited'; for (const cb of exits) cb({ kind: 'ended' }) },
  }
  return s
}
type FakeSession = ReturnType<typeof fakeSession>

function fakeEngine(o: { harnesses?: HarnessId[]; fork?: boolean; refuse?: string; refuseAfter?: number; blocked?: { kind: 'harness-version'; need: string; found?: string } } = {}) {
  const started: StructuredSpawn[] = []
  const sessions: FakeSession[] = []
  const reg = structuredRegistry([
    {
      id: 'acp', status: 'ready', harnesses: o.harnesses ?? ['gemini', 'kimi', 'copilot'], note: 'fake', declares: () => (o.fork ? { ...DECL, fork: { via: 'session/fork' } } : DECL),
      async start(req) {
        started.push(req)
        if (o.refuse || (o.refuseAfter !== undefined && started.length > o.refuseAfter)) return { ok: false, reason: o.refuse ?? 'refused', ...(o.blocked ? { blocked: o.blocked } : {}) }
        const s = fakeSession(req)
        sessions.push(s)
        return { ok: true, session: s as unknown as StructuredSession }
      },
    },
    stubDriver('claude-stream-json', ['claude'], 'F3.3', () => DECL),
    stubDriver('codex-app-server', ['codex'], 'F3.1', () => DECL),
    stubDriver('agy-stream-json', ['antigravity'], 'F3.2', () => DECL),
  ])
  return { reg, started, sessions }
}

function provider(eng: EngineStructured | null, o: Partial<StructuredProvider> = {}): StructuredProvider {
  return { structured: async () => eng, acp: async () => null, allowed: async () => [], flagOn: () => true, ...o }
}

const web = (harness: HarnessId, extra: Partial<BackendSpawn> = {}): BackendSpawn => ({
  id: 'm-1', cwd: '/w', argv: [`/usr/bin/${harness}`],
  structured: structuredIntentOf({ harness, origin: 'web', prompt: 'hi' }, {
    model: 'm', ctx: { text: 'CTX', block: '<ctx>CTX</ctx>' }, conversationId: 'offered', mcp: { command: 'agentop', args: ['mcp'] },
  }),
  ...extra,
})

/** The same spawn born with nobody watching (a leader's worker, `--bg`): a refused start may still fall back to tmux. */
const bg = (harness: HarnessId, extra: Partial<BackendSpawn> = {}): BackendSpawn => {
  const r = web(harness, extra)
  return { ...r, structured: { ...r.structured!, origin: 'background' } }
}

describe('provisioning fallback matrix', () => {
  // These routes do not call the driver at all, so the first/second driver attempt columns are N/A.
  for (const reason of ['flag-off', 'engine-absent', 'no-driver', 'route-off', 'mode'] as const) {
    for (const terminalFails of [false, true]) test(`${reason}: terminal ${terminalFails ? 'fails' : 'opens'}, without a driver attempt`, async () => {
      const base = fakeBase()
      const eng = fakeEngine({ harnesses: ['opencode'] })
      const originalSpawn = base.spawn
      if (terminalFails) base.spawn = async () => { throw new Error('tmux failure') }
      const req = web('opencode')
      if (reason === 'mode') req.structured!.mode = 'plan'
      const switchMap = STRUCTURED_ROUTE_OFF as Partial<Record<HarnessId, string>>
      if (reason === 'route-off') switchMap.opencode = 'fixture'
      const trace: string[] = []
      const b = withStructured(base, provider(reason === 'engine-absent' || reason === 'no-driver' ? null : eng.reg, {
        ...(reason === 'no-driver' ? { structured: async () => fakeEngine({ harnesses: ['gemini'] }).reg } : {}),
        flagOn: () => reason !== 'flag-off', engineAbsent: async () => 'community-build',
      }))
      try {
        const error = await withProvisionTrace({ origin: 'web' }, () => b.spawn(req), () => true, line => trace.push(line)).then(() => null, e => e as Error)
        expect(eng.started).toHaveLength(0)
        expect(trace[0]).toContain(`"fallbackReason":"${reason}`)
        if (terminalFails) expect(error?.message).toContain('tmux failure')
        else { expect(error).toBeNull(); expect(base.calls.filter(([n]) => n === 'spawn')).toHaveLength(1) }
      } finally { delete switchMap.opencode; base.spawn = originalSpawn }
    })
  }

  test('first structured attempt succeeds without retry or terminal', async () => {
    const base = fakeBase()
    const eng = fakeEngine({ harnesses: ['opencode'] })
    await withStructured(base, provider(eng.reg)).spawn(web('opencode'))
    expect(eng.started).toHaveLength(1)
    expect(base.calls.filter(([n]) => n === 'spawn')).toHaveLength(0)
  })

  test('retry trace contains the first refusal even when the second attempt succeeds', async () => {
    const base = fakeBase()
    const eng = fakeEngine({ harnesses: ['opencode'] })
    const start = eng.reg.start.bind(eng.reg)
    let count = 0
    eng.reg.start = async req => ++count === 1 ? { ok: false, reason: 'first refusal fixture' } : start(req)
    const lines: string[] = []
    await withProvisionTrace({ origin: 'web' }, () => withStructured(base, provider(eng.reg)).spawn(web('opencode')), () => true, s => lines.push(s))
    expect(lines[0]).toContain('refused: first refusal fixture')
    expect(lines[0]).toContain('"step":"retry"')
    expect(lines[0]).not.toContain('"fallbackReason"')
  })
})

describe('public transport policy', () => {
  for (const scenario of ['missing driver', 'flag off', 'unroutable mode', 'refused start'] as const) {
    test(`${scenario}: no terminal is spawned without localShell`, async () => {
      const base = fakeBase()
      const eng = fakeEngine({ ...(scenario === 'refused start' ? { refuse: 'fixture refusal' } : {}) })
      const backend = withStructured(base, provider(scenario === 'missing driver' ? null : eng.reg, { flagOn: () => scenario !== 'flag off' }))
      const req = web('gemini', { localShell: false })
      if (scenario === 'unroutable mode') req.structured!.mode = 'plan'
      await expect(backend.spawn(req)).rejects.toThrow('terminal fallback requires localShell')
      expect(base.calls.filter(([name]) => name === 'spawn')).toEqual([])
    })
  }

  for (const inherited of [false, true]) test(`a failed ${inherited ? 'inherited' : 'public'} driver cannot recover into tmux`, async () => {
    const base = fakeBase()
    const eng = fakeEngine({ refuseAfter: 1 })
    const outcomes: unknown[] = []
    const backend = withStructured(base, provider(eng.reg, {
      resumeSpawn: async req => req,
      onFallback: (_id, out) => { outcomes.push(out) },
    }))
    await backend.spawn(web('gemini', { localShell: inherited ? undefined : false }))
    if (inherited) expect(backend.requireStructured!('m-1')).toBe(true)
    eng.sessions[0]!.fail('fixture failure')
    await waitFor(() => outcomes.length > 0, 'failed driver fallback outcome for localShell request', 500, 10)
    expect(outcomes).toContainEqual(expect.objectContaining({ resumed: false, reason: expect.stringContaining('localShell') }))
    expect(base.calls.filter(([name]) => name === 'spawn')).toEqual([])
  })
})

// VM-EDGE 3.2 (r3 finding 3): `BackendSpawn.localShell` is opt-in per request, so a caller that FORGETS it (`undefined`)
// used to be allowed a terminal. The profile (`CAPS.localShell`) is now the floor: no localShell there, no tmux,
// whatever the request says. `provider.localShell` is the injection point; absent it reads the real CAPS (test below).
describe('the exposure profile is the FLOOR of the transport policy', () => {
  const noShell = { localShell: () => false }
  for (const scenario of ['missing driver', 'flag off', 'unroutable mode', 'refused start'] as const) {
    test(`${scenario}: a request that forgot localShell still spawns no terminal when the profile has none`, async () => {
      const base = fakeBase()
      const eng = fakeEngine({ ...(scenario === 'refused start' ? { refuse: 'fixture refusal' } : {}) })
      const backend = withStructured(base, provider(scenario === 'missing driver' ? null : eng.reg, { ...noShell, flagOn: () => scenario !== 'flag off' }))
      const req = web('gemini')
      expect(req.localShell).toBeUndefined()
      if (scenario === 'unroutable mode') req.structured!.mode = 'plan'
      await expect(backend.spawn(req)).rejects.toThrow('terminal fallback requires localShell')
      expect(base.calls.filter(([name]) => name === 'spawn')).toEqual([])
    })
  }

  test('a request that says localShell:true cannot lift the floor', async () => {
    const base = fakeBase()
    const backend = withStructured(base, provider(null, noShell))
    await expect(backend.spawn(web('gemini', { localShell: true }))).rejects.toThrow('terminal fallback requires localShell')
    expect(base.calls.filter(([name]) => name === 'spawn')).toEqual([])
  })

  test('a failed driver cannot recover into tmux when the profile has no localShell, even if the request forgot the flag', async () => {
    const base = fakeBase()
    const eng = fakeEngine({ refuseAfter: 1 })
    const outcomes: unknown[] = []
    const backend = withStructured(base, provider(eng.reg, { ...noShell, resumeSpawn: async req => req, onFallback: (_id, out) => { outcomes.push(out) } }))
    await backend.spawn(web('gemini'))
    eng.sessions[0]!.fail('fixture failure')
    await waitFor(() => outcomes.length > 0, 'failed driver fallback outcome for exposure profile', 500, 10)
    expect(outcomes).toContainEqual(expect.objectContaining({ resumed: false, reason: expect.stringContaining('localShell') }))
    expect(base.calls.filter(([name]) => name === 'spawn')).toEqual([])
  })

  test('toTerminal is refused when the profile has no localShell', async () => {
    const base = fakeBase()
    const eng = fakeEngine()
    const backend = withStructured(base, provider(eng.reg, { ...noShell, resumeSpawn: async req => req }))
    await backend.spawn(web('gemini'))
    expect(await backend.toTerminal!('m-1')).toEqual({ ok: false, why: 'no-resume' })
    expect(base.calls.filter(([name]) => name === 'spawn')).toEqual([])
  })

  test('with the profile\'s localShell on, nothing changes: the forgotten flag still means a terminal may be used', async () => {
    const base = fakeBase()
    const backend = withStructured(base, provider(null, { localShell: () => true }))
    await backend.spawn(web('gemini'))
    expect(base.calls.filter(([name]) => name === 'spawn').length).toBe(1)
  })

  test('with NO injected hook the real exposure profile decides: AGENTISTICS_EXPOSURE=public refuses, local allows', async () => {
    const script = `
      import { withStructured } from ${JSON.stringify(join(import.meta.dir, 'structured-backend'))}
      let spawned = 0
      const base = { id: 'tmux', unavailable: async () => undefined, spawn: async () => { spawned++ }, list: async () => [], kill: async () => true }
      const backend = withStructured(base as never, { structured: async () => null, acp: async () => null, allowed: async () => [], flagOn: () => true })
      let refused = false
      try { await backend.spawn({ id: 'm-1', cwd: '/w', argv: ['/usr/bin/gemini'] } as never) } catch { refused = true }
      console.log(JSON.stringify({ spawned, refused }))
      process.exit(0)
    `
    const run = (exposure: string) => {
      const env: Record<string, string | undefined> = { ...process.env, AGENTISTICS_EXPOSURE: exposure, AGENTISTICS_ALLOW_LOCAL_SHELL: '1' }
      const out = Bun.spawnSync([process.execPath, '-e', script], { env, stdout: 'pipe', stderr: 'pipe' })
      return JSON.parse(new TextDecoder().decode(out.stdout).trim().split('\n').pop()!) as { spawned: number; refused: boolean }
    }
    expect(run('public')).toEqual({ spawned: 0, refused: true })
    expect(run('local')).toEqual({ spawned: 1, refused: false })
  })
})

describe('routeSpawn (pure)', () => {
  const base = { harness: 'gemini' as HarnessId, driver: 'acp' as const, acpDriven: false, acpOptIn: [] as string[] }
  test('structured for a web-born or background spawn, flag ON, with a ready driver', () => {
    expect(routeSpawn({ ...base, flagOn: true, origin: 'web' })).toBe('structured')
    expect(routeSpawn({ ...base, flagOn: true, origin: 'background' })).toBe('structured')
    expect(routeSpawn({ ...base, flagOn: false, origin: 'background' })).toBe('tmux')
    expect(routeSpawn({ ...base, flagOn: true, origin: 'background', driver: null })).toBe('tmux')
    expect(routeSpawn({ ...base, flagOn: false, origin: 'web' })).toBe('tmux')
    expect(routeSpawn({ ...base, flagOn: true, origin: 'terminal' })).toBe('tmux')
    expect(routeSpawn({ ...base, flagOn: true })).toBe('tmux')
    expect(routeSpawn({ ...base, flagOn: true, origin: 'web', driver: null })).toBe('tmux')
    expect(routeSpawn({ ...base, harness: null, flagOn: true, origin: 'web' })).toBe('tmux')
  })
  test('Hermes web and background origins remain structured routes', () => {
    const base = {
      harness: 'hermes' as HarnessId, driver: 'acp' as const, flagOn: true, acpDriven: false, acpOptIn: [] as string[],
    }
    expect(routeSpawn({ ...base, origin: 'web' })).toBe('structured')
    expect(routeSpawn({ ...base, origin: 'background' })).toBe('structured')
  })
  test('a spawn nobody attaches to is background; an attached one stays a TUI (owner 2026-10-23)', () => {
    // `agentop session --bg`, a leader's worker, a hand-off: no terminal anybody sits in.
    expect(spawnOriginOf(undefined, false)).toBe('background')
    expect(spawnOriginOf(undefined, true)).toBeUndefined()
    expect(spawnOriginOf('web', true)).toBe('web')
    expect(spawnOriginOf('terminal', false)).toBe('terminal')
  })
  test('a reopen routes structured unless a person attaches to it in a terminal', () => {
    // Before: only a web reopen of a row that already ran structured — a tmux conversation stayed tmux.
    expect(reopenOrigin('web', false)).toBe('web')
    expect(reopenOrigin('web', true)).toBe('web')
    expect(reopenOrigin(undefined, false)).toBe('background')
    expect(reopenOrigin('terminal', false)).toBe('background')
    expect(reopenOrigin(undefined, true)).toBeUndefined()
    expect(reopenOrigin('terminal', true)).toBeUndefined()
  })
  test('A5.4 opt-in routes as before, flag or no flag', () => {
    expect(routeSpawn({ ...base, flagOn: false, acpDriven: true, acpOptIn: ['gemini'] })).toBe('acp-legacy')
    expect(routeSpawn({ ...base, flagOn: true, origin: 'terminal', acpDriven: true, acpOptIn: ['gemini'] })).toBe('acp-legacy')
    expect(routeSpawn({ ...base, flagOn: false, acpDriven: true, acpOptIn: ['kimi'] })).toBe('tmux')
  })
})

describe('structuredRegistry / stubDriver / answerFits (engine-api, pure)', () => {
  test('a stub keeps the interface and refuses every start in a sentence; driverFor sees only ready drivers', async () => {
    const { reg } = fakeEngine()
    expect(reg.driverFor('gemini')).toBe('acp')
    expect(reg.driverFor('claude')).toBeNull()
    expect(reg.declares('claude')).toEqual(DECL)
    expect(reg.drivers().map(d => [d.id, d.status])).toEqual([['acp', 'ready'], ['claude-stream-json', 'stub'], ['codex-app-server', 'stub'], ['agy-stream-json', 'stub']])
    const r = await reg.start({ id: 'x', harness: 'claude', cwd: '/w' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('claude-stream-json driver is not written yet')
    expect((await reg.start({ id: 'x', harness: 'opencode' as HarnessId, cwd: '/w' })).ok).toBe(false)
  })
  test('two drivers for one harness are a conflict, never resolved by order', () => {
    const r = structuredRegistry([stubDriver('acp', ['gemini'], 'a', () => DECL), stubDriver('agy-stream-json', ['gemini'], 'b', () => DECL)])
    expect(r.conflicts).toEqual(['gemini'])
  })
  test('answerFits: stale id, missing option, text only where accepted', () => {
    const open: StructuredAttention = { requestId: 'r1', kind: 'question', options: [{ id: 'a', label: 'A' }, { id: 't', label: 'Type something', freeText: true }], freeText: true }
    expect(answerFits(null, { choice: 1 })).toEqual({ ok: false, why: 'none-open' })
    expect(answerFits(open, { requestId: 'r0', choice: 1 })).toEqual({ ok: false, why: 'stale' })
    expect(answerFits(open, { choice: 3 })).toEqual({ ok: false, why: 'no-such-option' })
    expect(answerFits(open, { choice: 1, text: 'x' })).toEqual({ ok: false, why: 'text-not-accepted' })
    expect(answerFits(open, { choice: 2, text: 'x' }).ok).toBe(true)
    expect(answerFits(open, { text: 'free' }).ok).toBe(true)
    expect(answerFits({ ...open, freeText: false }, { text: 'free' })).toEqual({ ok: false, why: 'text-not-accepted' })
  })
  test('answerFits (1.13): several choices only on a multiSelect request', () => {
    const multi: StructuredAttention = { requestId: 'm1', kind: 'question', multiSelect: true, freeText: true,
      options: [{ id: '1', label: 'Apple' }, { id: '2', label: 'Banana' }, { id: 'other', label: 'Type something', freeText: true }] }
    expect(answerFits(multi, { choices: [2, 1] })).toEqual({ ok: true, options: [multi.options[0]!, multi.options[1]!] })
    expect(answerFits({ ...multi, multiSelect: undefined }, { choices: [1] })).toEqual({ ok: false, why: 'not-multi' })
    expect(answerFits(multi, { choices: [] })).toEqual({ ok: false, why: 'empty' })
    expect(answerFits(multi, { choices: [1, 1] })).toEqual({ ok: false, why: 'no-such-option' })
    expect(answerFits(multi, { choices: [4] })).toEqual({ ok: false, why: 'no-such-option' })
    expect(answerFits(multi, { choices: [1], text: 'x' })).toEqual({ ok: false, why: 'text-not-accepted' })
    expect(answerFits(multi, { choices: [1, 3] })).toEqual({ ok: false, why: 'empty' })
    expect(answerFits(multi, { choices: [1, 3], text: 'kiwi' }).ok).toBe(true)
    // An older host sends a lone choice: still fits.
    expect(answerFits(multi, { choice: 2 }).ok).toBe(true)
  })
})

describe('withStructured — routing', () => {
  test('attached Hermes spawn refuses with the ACP-only sentence and never builds a tmux plan', async () => {
    const base = fakeBase()
    const b = withStructured(base, provider(fakeEngine({ harnesses: ['hermes'] }).reg))
    const req: BackendSpawn = {
      id: 'hermes-attached', cwd: '/w', argv: ['hermes', 'acp'],
      structured: structuredIntentOf({ harness: 'hermes', prompt: 'hi' }, {}),
    }
    const err = await b.spawn(req).then(() => null, e => e as Error)
    expect(err?.message).toBe(HERMES_STRUCTURED_ONLY_NOTICE)
    expect(base.calls).toEqual([])
    expect(req.argv).toEqual(['hermes', 'acp'])
  })

  test('AGENTISTICS_ADAPTER_CHAT=0 refuses Hermes but leaves Claude on its tmux plan', async () => {
    const env = { AGENTISTICS_ADAPTER_CHAT: '0' }
    const hermesBase = fakeBase()
    const hermes = withStructured(hermesBase, provider(fakeEngine({ harnesses: ['hermes'] }).reg, {
      flagOn: () => featureOn('adapter-chat', env),
    }))
    const hermesReq: BackendSpawn = {
      id: 'hermes-off', cwd: '/w', argv: ['hermes', 'acp'],
      structured: structuredIntentOf({ harness: 'hermes', prompt: 'hi' }, {}),
    }
    await expect(hermes.spawn(hermesReq)).rejects.toThrow(HERMES_STRUCTURED_ONLY_NOTICE)
    expect(hermesBase.calls).toEqual([])
    const claudeBase = fakeBase()
    const claude = withStructured(claudeBase, provider(fakeEngine({ harnesses: ['claude'] }).reg, {
      flagOn: () => featureOn('adapter-chat', env),
    }))
    const claudeReq: BackendSpawn = {
      id: 'claude-off', cwd: '/w', argv: ['claude'],
      structured: structuredIntentOf({ harness: 'claude', prompt: 'hi' }, {}),
    }
    await claude.spawn(claudeReq)
    expect(claudeBase.calls).toEqual([['spawn', claudeReq]])
  })

  test('structured Hermes driver refusal propagates and never falls back to tmux', async () => {
    const base = fakeBase()
    const eng = fakeEngine({ harnesses: ['hermes'], refuse: 'driver refused' })
    const b = withStructured(base, provider(eng.reg))
    const req: BackendSpawn = {
      id: 'hermes-refused', cwd: '/w', argv: ['hermes', 'acp'],
      structured: structuredIntentOf({ harness: 'hermes', origin: 'web', prompt: 'hi' }, {}),
    }
    const err = await b.spawn(req).then(() => null, e => e as Error)
    expect(err?.message).toBe('Hermes could not start: driver refused')
    expect(eng.started).toHaveLength(2)
    expect(base.calls).toEqual([])
  })

  test('attaching a live structured Hermes session refuses with the ACP-only sentence and does not resume in tmux', async () => {
    const base = fakeBase()
    const b = withStructured(base, provider(fakeEngine({ harnesses: ['hermes'] }).reg))
    const req = web('hermes')
    await b.spawn(req)
    await expect(b.toTerminal!('m-1')).resolves.toEqual({ ok: false, why: 'hermes-structured-only' })
    expect(base.calls.filter(([name]) => name === 'spawn')).toEqual([])
    expect(b.attachCommand('m-1').join(' ')).toContain(HERMES_STRUCTURED_ONLY_NOTICE)
  })

  for (const origin of ['background', 'web'] as const) for (const raw of ['0', undefined]) {
    test(`${origin}: AGENTISTICS_ADAPTER_CHAT=${raw ?? 'unset'} uses the shared feature decision`, async () => {
      const base = fakeBase()
      const eng = fakeEngine()
      const env = { AGENTISTICS_ADAPTER_CHAT: raw }
      let asked = 0
      const b = withStructured(base, provider(eng.reg, {
        flagOn: () => featureOn('adapter-chat', env),
        structured: async () => { asked++; return eng.reg },
      }))
      const req = web('gemini')
      req.structured = { ...req.structured!, origin }
      await b.spawn(req)
      if (raw === '0') {
        expect(base.calls).toEqual([['spawn', req]])
        expect(asked).toBe(0)
        expect(eng.started).toEqual([])
      } else {
        expect(base.calls).toEqual([])
        expect(eng.started).toHaveLength(1)
      }
      await b.kill(req.id)
    })
  }

  for (const origin of ['background', 'terminal', 'web'] as const) {
    test(`flag ON + ${origin} origin: ${origin === 'terminal' ? 'tmux' : 'structured driver'}`, async () => {
      const base = fakeBase()
      const eng = fakeEngine()
      let asked = 0
      const b = withStructured(base, provider(eng.reg, {
        structured: async () => { asked++; return eng.reg },
      }))
      const req = web('gemini')
      req.structured = { ...req.structured!, origin }
      await b.spawn(req)
      if (origin === 'terminal') {
        expect(base.calls).toEqual([['spawn', req]])
        expect(asked).toBe(0)
        expect(eng.started).toEqual([])
        expect(b.structuredSessions()).toEqual([])
      } else {
        expect(base.calls.map(c => c[0])).not.toContain('spawn')
        expect(asked).toBe(1)
        expect(eng.started).toHaveLength(1)
        expect(eng.started[0]).toMatchObject({ id: req.id, harness: 'gemini', initialPrompt: 'hi' })
        expect(b.structuredSessions()).toEqual([{ id: req.id, route: 'structured', driver: 'acp' }])
      }
      await b.kill(req.id)
    })
  }

  test('a refused conversation link is reported again on a later list(), then never once it links', async () => {
    const base = fakeBase()
    const eng = fakeEngine()
    const answers: Array<{ retry: true } | undefined> = [{ retry: true }, undefined]
    const conv: string[] = []
    const b = withStructured(base, provider(eng.reg, { onConversation: async (id, c) => { conv.push(`${id}:${c}`); return answers.shift() } }))
    await b.spawn(web('gemini'))
    await new Promise(r => setTimeout(r, 0))
    expect(conv).toEqual(['m-1:offered'])
    await b.list()
    await new Promise(r => setTimeout(r, 0))
    expect(conv).toEqual(['m-1:offered', 'm-1:offered'])
    await b.list()
    await new Promise(r => setTimeout(r, 0))
    expect(conv).toEqual(['m-1:offered', 'm-1:offered'])
  })

  test('a refused link with retryMs waits that long before reporting again', async () => {
    const base = fakeBase()
    const eng = fakeEngine()
    const conv: string[] = []
    const b = withStructured(base, provider(eng.reg, { onConversation: async (id) => { conv.push(id); return { retry: true, retryMs: 60_000 } } }))
    await b.spawn(web('gemini'))
    await new Promise(r => setTimeout(r, 0))
    await b.list()
    await new Promise(r => setTimeout(r, 0))
    expect(conv).toEqual(['m-1'])
  })

  test('flag ON + web-born + ready driver: started over the protocol with everything the intent carries', async () => {
    const base = fakeBase()
    const eng = fakeEngine()
    const conv: Array<[string, string]> = []
    const startedAs: Array<[string, string]> = []
    const b = withStructured(base, provider(eng.reg, { onConversation: (id, c) => { conv.push([id, c]) }, onStarted: (id, d) => startedAs.push([id, d]) }))
    await b.spawn(web('gemini'))
    expect(base.calls.map(c => c[0])).not.toContain('spawn')
    expect(eng.started).toEqual([{
      id: 'm-1', harness: 'gemini', cwd: '/w', model: 'm', conversationId: 'offered', initialPrompt: 'hi',
      instructions: { text: 'CTX', block: '<ctx>CTX</ctx>' },
      mcp: [{ name: 'agentistics', command: 'agentop', args: ['mcp'] }],
      env: { AGENTOP_MANAGED_ID: 'm-1' },
    }])
    expect(conv).toEqual([['m-1', 'offered']])
    expect(startedAs).toEqual([['m-1', 'acp']])
    expect(b.structuredSessions()).toEqual([{ id: 'm-1', route: 'structured', driver: 'acp' }])
    expect((await b.list()).map(s => [s.id, s.alive])).toEqual([['t-1', true], ['m-1', true]])
    expect(b.activityOf!('m-1')).toBe('waiting')
    expect(b.attentionOf!('m-1')).toBeNull()
    expect(b.attentionOf!('t-1')).toBeUndefined()
    expect(await b.sendText('m-1', 'next')).toBe(true)
    expect(eng.sessions[0]!.prompts).toEqual(['next'])
    expect(b.attachCommand('m-1').join(' ')).toContain('no terminal')
  })

  test('flag OFF, terminal-born, or no ready driver: tmux, the SAME request, and nothing asked of the engine', async () => {
    const cases: Array<[boolean, BackendSpawn]> = [
      [false, web('gemini')],
      [true, { ...web('gemini'), structured: { ...web('gemini').structured!, origin: 'terminal' } }],
      [true, { ...web('gemini'), structured: { harness: 'gemini' } }],
      [true, web('claude')], // a stub: no ready driver
    ]
    for (const [flag, req] of cases) {
      const base = fakeBase()
      const eng = fakeEngine()
      let asked = 0
      const b = withStructured(base, provider(eng.reg, { flagOn: () => flag, structured: async () => { asked++; return eng.reg } }))
      await b.spawn(req)
      expect(base.calls).toEqual([['spawn', req]])
      expect(eng.started).toEqual([])
      if (!flag || req.structured?.origin !== 'web') expect(asked).toBe(0)
      expect(b.activityOf?.('m-1')).toBeUndefined()
      expect(b.chatOf?.('m-1')).toBeUndefined()
    }
  })

  test('a 1.9 engine (Engine.acp only) still serves a web-born session structured, context as the first message', async () => {
    const started: unknown[] = []
    const acp: EngineAcp = {
      harnesses: () => ['kimi'],
      start: async req => {
        started.push(req)
        return { ok: true, session: { id: req.id, acpSessionId: 'a', activity: () => 'waiting', dialog: () => null, screen: () => [], lastActivityMs: () => 1, prompt: () => true, answer: () => true, cancel() {}, dispose() {} } }
      },
    }
    const base = fakeBase()
    const b = withStructured(base, provider(null, { acp: async () => acp }))
    await b.spawn(web('kimi'))
    expect(started).toEqual([{ id: 'm-1', harness: 'kimi', cwd: '/w', initialPrompt: '<ctx>CTX</ctx>\n\nhi' }])
    expect(base.calls.map(c => c[0])).not.toContain('spawn')
    expect(acpAsStructured(acp).declares('kimi')!.instructions.channel).toBe('first-message')
    await b.kill('m-1')
  })
})

describe('withStructured — fallback', () => {
  test('a normal end records termination without triggering fallback', async () => {
    const eng = fakeEngine()
    const calls: string[] = []
    const b = withStructured(fakeBase(), provider(eng.reg, {
      onEnded: async id => { calls.push(`ended:${id}`) },
      onFallback: () => { calls.push('fallback') },
    }))
    await b.spawn(web('gemini'))
    eng.sessions[0]!.end()
    await new Promise(r => setTimeout(r, 0))
    expect(calls).toEqual(['ended:m-1'])
    expect((await b.list()).find(s => s.id === 'm-1')?.alive).toBe(false)
  })

  test('a refused structured start of a BACKGROUND spawn goes to tmux with the same request', async () => {
    const base = fakeBase()
    const eng = fakeEngine({ refuse: 'login needed' })
    const b = withStructured(base, provider(eng.reg))
    const req = bg('gemini')
    await b.spawn(req)
    expect(eng.started.length).toBe(1)
    expect(base.calls).toEqual([['spawn', req]])
    expect(b.activityOf?.('m-1')).toBeUndefined()
  })

  test('a start the harness VERSION blocks is told to the person in plain words — never silently run as a TUI that hits the same wall', async () => {
    const base = fakeBase()
    const eng = fakeEngine({ harnesses: ['opencode'], refuse: 'opencode ≥1.18.0 is needed for the live free tier (this is 1.17.9)', blocked: { kind: 'harness-version', need: '1.18.0', found: '1.17.9' } })
    const b = withStructured(base, provider(eng.reg))
    const err = await b.spawn(web('opencode')).then(() => null, e => e as Error)
    expect(err).toBeInstanceOf(SessionNotice)
    expect(base.calls).toEqual([]) // no tmux fallback
    const n = err as SessionNotice
    expect(n.message).toBe('OpenCode needs to be updated to version 1.18.0 or newer before it can start a chat (this computer has 1.17.9). Update OpenCode, then start the session again.')
    expect(n.pt).toBe('O OpenCode precisa ser atualizado para a versão 1.18.0 ou mais nova antes de iniciar uma conversa (este computador tem a 1.17.9). Atualize o OpenCode e inicie a sessão de novo.')
    expect(n.action).toEqual({ kind: 'update-harness', harness: 'opencode', need: '1.18.0' })
    // the surface answers in the person's language and carries the action
    expect(sessionActionError('pt', 'resume', 'm-1', err)).toEqual({ ok: false, message: n.pt!, action: n.action })
    expect(sessionActionError('en', 'resume', 'm-1', err)).toEqual({ ok: false, message: n.message, action: n.action })
    for (const m of [n.message, n.pt!]) expect(m).not.toMatch(/\b(run|npm|bun|curl|terminal|command|comando)\b/i)
  })

  test('a plain refusal (no `blocked`) of a BACKGROUND spawn still falls back to tmux as before', async () => {
    const base = fakeBase()
    const eng = fakeEngine({ harnesses: ['opencode'], refuse: 'login needed' })
    await withStructured(base, provider(eng.reg)).spawn(bg('opencode'))
    expect(eng.started).toHaveLength(1)
    expect(base.calls.map(c => c[0])).toEqual(['spawn'])
  })

  test('a refused web start is retried once then opens terminal with its reason', async () => {
    const base = fakeBase()
    const eng = fakeEngine({ harnesses: ['opencode'], refuse: 'login needed' })
    const warned: string[] = []
    const orig = console.warn
    console.warn = (...a: unknown[]) => { warned.push(a.join(' ')) }
    const fallbacks: unknown[] = []
    try { await withStructured(base, provider(eng.reg, { onProvisionFallback: async (_id, f) => { fallbacks.push(f) } })).spawn(web('opencode')) } finally { console.warn = orig }
    expect(eng.started).toHaveLength(2)
    expect(fallbacks[0]).toMatchObject({ reason: 'refused', firstRefusal: 'login needed', secondRefusal: 'login needed' })
    expect(base.calls.filter(([n]) => n === 'spawn')).toHaveLength(1)
    // and the refusal is always in the log, with its reason
    expect(warned.some(w => w.includes('refused: login needed'))).toBe(true)
  })

  test('a web REOPEN that the driver refuses still continues in tmux (a resume is not a new session)', async () => {
    const base = fakeBase()
    const eng = fakeEngine({ harnesses: ['opencode'], refuse: 'login needed' })
    const req = web('opencode')
    req.structured = { ...req.structured!, resumeId: 'ses_1' }
    await withStructured(base, provider(eng.reg)).spawn(req)
    expect(eng.started).toHaveLength(1)
    expect(base.calls.map(c => c[0])).toEqual(['spawn'])
  })

  test('redacts driver secrets before log, trace and fallback persistence', async () => {
    const secrets = ['sk-proj-abcdefghijklmnopqrstuvwxyz0123456789ABCD', 'token=abcdefghijklmnop12345678', 'Bearer abcdefghijklmnopqrstuvwxyz012345']
    const eng = fakeEngine({ harnesses: ['opencode'], refuse: secrets.join(' ') })
    const lines: string[] = [], records: unknown[] = []
    const original = console.warn
    console.warn = (...args: unknown[]) => { lines.push(args.join(' ')) }
    try {
      await withProvisionTrace({ origin: 'web' }, () => withStructured(fakeBase(), provider(eng.reg, { onProvisionFallback: async (_id, f) => { records.push(f) } })).spawn(web('opencode')), () => true, line => lines.push(line))
    } finally { console.warn = original }
    const fleet = fleetRow({ id: 'm-1', provisionFallback: records[0] } as ControlSession, controlStrings('en'))
    for (const output of [lines.join(' '), JSON.stringify(records), JSON.stringify(fleet)]) {
      for (const secret of secrets) expect(output).not.toContain(secret)
    }
  })

  test('a metadata write failure leaves the terminal alive and logs a redacted error', async () => {
    const base = fakeBase(), lines: string[] = []
    const original = console.warn
    console.warn = (...args: unknown[]) => { lines.push(args.join(' ')) }
    try {
      await withStructured(base, provider(fakeEngine({ harnesses: ['opencode'], refuse: 'login' }).reg, { onProvisionFallback: async () => { throw new Error('token=abcdefghijklmnop12345678') } })).spawn(web('opencode'))
    } finally { console.warn = original }
    expect(base.calls.some(([name]) => name === 'kill')).toBe(false)
    expect(lines.join(' ')).not.toContain('token=abcdefghijklmnop12345678')
    expect(lines.join(' ')).toContain('record')
  })

  test('protocol-only mode preserves refusal', async () => {
    const e = await withStructured(fakeBase(), provider(fakeEngine({ harnesses: ['opencode'], refuse: 'login needed' }).reg)).spawn(web('opencode', { modeNeedsProtocol: 'default' as never })).then(() => null, e => e as Error)
    expect(e?.message).toContain('login needed')
  })

  test('Hermes refusal says the real reason, once, and not "structured chat only"', async () => {
    const e = await withStructured(fakeBase(), provider(fakeEngine({ harnesses: ['hermes'], refuse: 'login needed' }).reg)).spawn(web('hermes')).then(() => null, e => e as Error)
    expect(e?.message).toBe('Hermes could not start: login needed')
    expect((e as SessionNotice).pt).toBe('O Hermes não conseguiu iniciar: login needed')
  })

  test('D1: Hermes with no provider says so (en/pt), offers to connect one, and does not retry', async () => {
    // Hermes 2026.9.24's own refusal, as the engine's ACP driver hands it over.
    const refuse = 'the agent did not open an ACP session (Internal error: Hermes is not connected to any AI provider yet. Run `hermes model` to pick one) — a login may be needed in that harness'
    const base = fakeBase(), eng = fakeEngine({ harnesses: ['hermes'], refuse })
    const e = await withStructured(base, provider(eng.reg)).spawn(web('hermes')).then(() => null, e => e as SessionNotice)
    expect(e?.message).toBe('Hermes is not connected to any AI provider yet. Connect one in Usage → Accounts & assistants, then start the session again.')
    expect(e?.pt).toBe('O Hermes ainda não está conectado a nenhum provedor de IA. Conecte um em Uso → Contas e assistentes e inicie a sessão de novo.')
    expect(e?.action).toEqual({ kind: 'connect-provider', harness: 'hermes' })
    expect(eng.started).toHaveLength(1)
    expect(base.calls).toEqual([])
  })

  test('missing engine is explained for protocol-only and reopened Hermes', async () => {
    for (const req of [web('opencode', { modeNeedsProtocol: 'default' as never }), web('hermes')]) {
      if (req.structured?.harness === 'hermes') req.structured.resumeId = 'old'
      const e = await withStructured(fakeBase(), provider(null, { engineAbsent: async () => 'load-failed' })).spawn(req).then(() => null, e => e as Error)
      expect(e?.message).toContain('engine')
      expect(e?.message).toContain('load-failed')
    }
  })

  test('a failed child redacts secrets before the fallback callback', async () => {
    const eng = fakeEngine()
    const reasons: string[] = []
    const b = withStructured(fakeBase(), provider(eng.reg, { onFallback: (_id, o) => reasons.push(o.reason) }))
    await b.spawn(web('gemini'))
    eng.sessions[0]!.fail('sk-abcdefghijklmnopqrstuvwxyz123456 Bearer abcdefghijklmnopqrstuvwxyz123456')
    await new Promise(r => setTimeout(r, 5))
    expect(reasons).toHaveLength(1)
    expect(reasons[0]).not.toContain('abcdefghijklmnopqrstuvwxyz123456')
    expect(reasons[0]).toContain('[REDACTED]')
  })

  test('a reattach refusal redacts secrets before both recovery callbacks', async () => {
    const reasons: string[] = []
    const secret = 'sk-abcdefghijklmnopqrstuvwxyz123456 Bearer abcdefghijklmnopqrstuvwxyz123456'
    const req = web('gemini')
    const durable = {
      dead: () => [], alive: () => ['m-1'], saved: () => ({ harness: 'gemini', backend: { cwd: '/w', structured: req.structured }, spawn: {} }),
      replay: () => ({}), markEnding: () => {}, terminate: async () => true, remove: () => {},
    } as unknown as NonNullable<StructuredProvider['durable']>
    const eng = fakeEngine()
    eng.reg.start = async () => ({ ok: false, reason: secret })
    const b = withStructured(fakeBase(), provider(eng.reg, {
      durable, onFallback: (_id, o) => reasons.push(o.reason), onReattach: (_id, o) => { if (!o.ok) reasons.push(o.reason) },
    }))
    await b.reattach()
    expect(reasons).toHaveLength(2)
    for (const reason of reasons) { expect(reason).not.toContain('abcdefghijklmnopqrstuvwxyz123456'); expect(reason).toContain('[REDACTED]') }
  })

  // OPENCODE.READOCAO-TRAVA — the driver's start over a failed replay only says its source ended; the replay's own sentence (why it
  // diverged) is the one the fallback and the log must carry.
  test('a refused start over a failed replay carries the replay\'s own reason to both recovery callbacks', async () => {
    const reasons: string[] = []
    const req = web('gemini')
    const why = 'the re-created driver launched a different command'
    const durable = {
      dead: () => [], alive: () => ['m-1'], saved: () => ({ harness: 'gemini', backend: { cwd: '/w', structured: req.structured }, spawn: {} }),
      replay: () => ({ bind: () => {}, detach: () => {}, done: Promise.resolve({ ok: false as const, why }) }), markEnding: () => {}, terminate: async () => true, remove: () => {},
    } as unknown as NonNullable<StructuredProvider['durable']>
    const eng = fakeEngine()
    eng.reg.start = async () => ({ ok: false, reason: 'the agent did not open an ACP session (stdout ended)' })
    const b = withStructured(fakeBase(), provider(eng.reg, {
      durable, onFallback: (_id, o) => reasons.push(o.reason), onReattach: (_id, o) => { if (!o.ok) reasons.push(o.reason) },
    }))
    await b.reattach()
    expect(reasons).toEqual([why, why])
  })

  // INCIDENTE.SERVER 06/12 — a re-attach whose replay never finishes used to hang EVERY fleet poll for the
  // life of the server (`list()` awaited it with no bound), and with it /api/fleet, session messages and
  // `fleet act`. The poll must answer within the list wait, the live child must NOT be ended, and the
  // stuck id is not retried on the very next poll.
  test('a re-attach that never finishes neither hangs list() nor ends the live child', async () => {
    const req = web('gemini')
    const ends: string[] = []
    const detached: string[] = []
    const never = new Promise<{ ok: true }>(() => {})
    const durable = {
      dead: () => [], alive: () => ['m-1'], isAlive: () => true, lastActivityMs: () => 0,
      saved: () => ({ harness: 'gemini', backend: { cwd: '/w', structured: req.structured }, spawn: structuredSpawnOf(req, 'gemini') }),
      replay: () => ({ bind: () => {}, done: never, detach: () => { detached.push('m-1') } }),
      markEnding: (id: string) => { ends.push(`markEnding:${id}`) },
      terminate: async (id: string) => { ends.push(`terminate:${id}`); return true },
      remove: (id: string) => { ends.push(`remove:${id}`) },
    } as unknown as NonNullable<StructuredProvider['durable']>
    const outcomes: Array<{ ok: boolean }> = []
    const b = withStructured(fakeBase(), provider(fakeEngine().reg, {
      durable, reattachDeadlineMs: 60, reattachListWaitMs: 20, onReattach: (_id, o) => outcomes.push(o),
    }))
    const boot = b.reattach!()
    const t0 = Date.now()
    const rows = await b.list()
    expect(Date.now() - t0).toBeLessThan(1000)
    // Not adopted yet, but RUNNING: listed alive, never as lost.
    expect(rows.find(r => r.id === 'm-1')?.alive).toBe(true)
    await boot
    expect(outcomes).toEqual([expect.objectContaining({ ok: false, resumed: false })])
    expect(detached).toEqual(['m-1'])
    expect(ends).toEqual([]) // never terminated, never marked ending, never removed
    // The next poll answers at once and does not start the stuck replay again.
    const t1 = Date.now()
    expect((await b.list()).find(r => r.id === 'm-1')?.alive).toBe(true)
    expect(Date.now() - t1).toBeLessThan(200)
    await new Promise(r => setTimeout(r, 30))
    expect(outcomes).toHaveLength(1)
  })

  // INCIDENTE.SERVER 06/12 (2b) — retry after the abandonment on a FAKE clock, and an act arriving mid-wait.
  test('an abandoned re-attach is retried only after the retry window, and an act during the short list() does not hang', async () => {
    const req = web('gemini')
    const ends: string[] = []
    let replays = 0
    const never = new Promise<{ ok: true }>(() => {})
    const durable = {
      dead: () => [], alive: () => ['m-1'], isAlive: () => true, lastActivityMs: () => 0,
      saved: () => ({ harness: 'gemini', backend: { cwd: '/w', structured: req.structured }, spawn: structuredSpawnOf(req, 'gemini') }),
      replay: () => { replays++; return { bind: () => {}, done: never, detach: () => {} } },
      markEnding: (id: string) => { ends.push(`markEnding:${id}`) },
      terminate: async (id: string) => { ends.push(`terminate:${id}`); return true },
      remove: (id: string) => { ends.push(`remove:${id}`) },
    } as unknown as NonNullable<StructuredProvider['durable']>
    const base = fakeBase()
    const b = withStructured(base, provider(fakeEngine().reg, { durable, reattachDeadlineMs: 40, reattachListWaitMs: 20 }))
    const real = Date.now()
    try {
      const boot = b.reattach!()
      // An act and a poll that arrive while the replay is stuck answer at once.
      const t0 = Date.now()
      const [sent, rows] = await Promise.all([b.sendText('m-1', 'hello'), b.list()])
      expect(Date.now() - t0).toBeLessThan(1000)
      expect(sent).toBe(true)
      expect(rows.find(r => r.id === 'm-1')?.alive).toBe(true)
      await boot
      expect(replays).toBe(1)
      // 59 s later: still waiting its turn. 61 s later: tried again. The clock is faked, never slept.
      setSystemTime(new Date(real + 59_000))
      await b.reattach!()
      expect(replays).toBe(1)
      setSystemTime(new Date(real + 61_000))
      await b.reattach!()
      expect(replays).toBe(2)
      expect(ends).toEqual([]) // a live child is never ended by an abandonment
    } finally { setSystemTime() }
  })

  // INCIDENTE.SERVER 06/12 (r3, P2) — the provider-env preparation (OpenCode/Hermes read state and open secrets) is part
  // of the SAME budget: one that never resolves abandons the re-attach inside the deadline, and `reattaching` settles.
  test('a provider-env preparation that never resolves abandons the re-attach within the deadline, and the retry becomes eligible', async () => {
    const req = web('opencode')
    const ends: string[] = []
    const detached: string[] = []
    let replays = 0
    const durable = {
      dead: () => [], alive: () => ['m-1'], isAlive: () => true, lastActivityMs: () => 0,
      saved: () => ({ harness: 'opencode', backend: { cwd: '/w', structured: req.structured }, spawn: structuredSpawnOf(req, 'opencode') }),
      replay: () => { replays++; return { bind: () => {}, done: new Promise(() => {}), detach: () => { detached.push('m-1') } } },
      markEnding: (id: string) => { ends.push(`markEnding:${id}`) },
      terminate: async (id: string) => { ends.push(`terminate:${id}`); return true },
      remove: (id: string) => { ends.push(`remove:${id}`) },
    } as unknown as NonNullable<StructuredProvider['durable']>
    const eng = fakeEngine({ harnesses: ['opencode'] })
    let started = 0
    const start = eng.reg.start.bind(eng.reg)
    eng.reg.start = async r => { started++; return start(r) }
    const outcomes: Array<{ ok: boolean }> = []
    __setProviderEnvSource(() => new Promise(() => {})) // spawnEnv never answers
    const real = Date.now()
    try {
      const b = withStructured(fakeBase(), provider(eng.reg, { durable, reattachDeadlineMs: 50, reattachListWaitMs: 20, onReattach: (_id, o) => outcomes.push(o) }))
      const t0 = Date.now()
      await b.reattach!() // `reattaching` itself must settle
      expect(Date.now() - t0).toBeLessThan(1500)
      expect(outcomes).toEqual([expect.objectContaining({ ok: false, resumed: false })])
      expect(detached).toEqual(['m-1'])
      expect(started).toBe(0) // the driver was never started behind the stuck preparation
      expect(ends).toEqual([]) // the live child is never ended
      expect((await b.list()).find(r => r.id === 'm-1')?.alive).toBe(true)
      // Fake clock: still waiting its turn at +59 s, eligible again at +61 s.
      setSystemTime(new Date(real + 59_000))
      await b.reattach!()
      expect(replays).toBe(1)
      setSystemTime(new Date(real + 61_000))
      await b.reattach!()
      expect(replays).toBe(2)
    } finally { setSystemTime(); __setProviderEnvSource(undefined) }
  })

  // INCIDENTE.P3 — `reattach()` bounds its own provider calls: a hung `onEnded` / `structured()` must not keep it pending.
  function hangDurable(opts: { dead?: string[]; alive?: string[]; log: string[]; replays?: string[] }) {
    return {
      dead: () => opts.dead ?? [], endedAt: () => '2026-12-06T00:00:00Z', alive: () => opts.alive ?? [], isAlive: () => true, lastActivityMs: () => 0,
      saved: (id: string) => ({ harness: 'gemini', backend: { cwd: '/w' }, spawn: { harness: 'gemini', cwd: '/w' }, id }),
      replay: (id: string) => { opts.replays?.push(id); return { bind: () => {}, done: Promise.resolve({ ok: true }), detach: () => {} } },
      markEnding: (id: string) => { opts.log.push(`markEnding:${id}`) },
      terminate: async (id: string) => { opts.log.push(`terminate:${id}`); return true },
      remove: (id: string) => { opts.log.push(`remove:${id}`) },
    } as unknown as NonNullable<StructuredProvider['durable']>
  }

  test('an onEnded that never resolves does not hold reattach(), the other dead ids, or the live re-attaches', async () => {
    const log: string[] = []
    const replays: string[] = []
    const durable = hangDurable({ dead: ['d-stuck', 'd-ok'], alive: ['m-1'], log, replays })
    const eng = fakeEngine({ harnesses: ['gemini'] })
    const b = withStructured(fakeBase(), provider(eng.reg, {
      durable, reattachDeadlineMs: 50, reattachListWaitMs: 20,
      onEnded: (id: string) => (id === 'd-stuck' ? new Promise(() => {}) : Promise.resolve(true)),
    } as Partial<StructuredProvider>))
    const t0 = Date.now()
    await b.reattach!()
    expect(Date.now() - t0).toBeLessThan(1500)
    expect(log).toContain('remove:d-ok') // independent of the stuck one
    expect(log).not.toContain('remove:d-stuck') // not handed over: kept, tried next window
    expect(replays).toContain('m-1') // the live re-attach still ran
    expect(log.filter(l => l.startsWith('terminate') || l.startsWith('markEnding'))).toEqual([])
  })

  test('a structured() that never resolves ends reattach() on the deadline and touches no child; the next window retries', async () => {
    const log: string[] = []
    const replays: string[] = []
    const durable = hangDurable({ alive: ['m-1', 'm-2'], log, replays })
    const eng = fakeEngine({ harnesses: ['gemini'] })
    let hang = true
    const b = withStructured(fakeBase(), provider(eng.reg, {
      durable, reattachDeadlineMs: 50, reattachListWaitMs: 20,
      structured: () => (hang ? new Promise(() => {}) : Promise.resolve(eng.reg)),
    } as Partial<StructuredProvider>))
    const t0 = Date.now()
    await b.reattach!()
    expect(Date.now() - t0).toBeLessThan(1500)
    expect(replays).toEqual([]) // nobody was re-attached, nobody given up on
    expect(log).toEqual([]) // no kill, no terminate, no remove
    hang = false
    await b.reattach!()
    expect(replays.sort()).toEqual(['m-1', 'm-2'])
  })

  test('an engine that failed to load retries and opens terminal with a record; a community build opens normally', async () => {
    for (const [reason, refused] of [['load-failed', true], ['api-mismatch', true], ['community-build', false], ['disabled', false], [null, false]] as const) {
      const base = fakeBase()
      const fallbacks: unknown[] = []
      const b = withStructured(base, provider(null, { engineAbsent: async () => reason, onProvisionFallback: async (_id, f) => { fallbacks.push(f) } }))
      const err = await b.spawn(web('gemini')).then(() => null, e => e as Error)
      if (refused) {
        expect(err).toBeNull()
        expect(fallbacks[0]).toMatchObject({ reason: 'no-engine', firstRefusal: reason })
        expect(base.calls.filter(([n]) => n === 'spawn')).toHaveLength(1)
      } else {
        expect(err).toBeNull()
        expect(base.calls.map(c => c[0])).toEqual(['spawn'])
      }
    }
  })

  test('second structured attempt can succeed without a terminal or fallback record', async () => {
    const base = fakeBase()
    const eng = fakeEngine({ harnesses: ['opencode'] })
    const start = eng.reg.start.bind(eng.reg)
    let calls = 0
    eng.reg.start = async req => ++calls === 1 ? { ok: false, reason: 'first refusal' } : start(req)
    const records: unknown[] = []
    await withStructured(base, provider(eng.reg, { onProvisionFallback: async (_id, f) => { records.push(f) } })).spawn(web('opencode'))
    expect(calls).toBe(2)
    expect(base.calls.filter(([n]) => n === 'spawn')).toHaveLength(0)
    expect(records).toHaveLength(0)
  })

  test('a failed engine load goes directly to terminal without a futile second lookup', async () => {
    const base = fakeBase()
    const eng = fakeEngine({ harnesses: ['opencode'] })
    let calls = 0
    await withStructured(base, provider(null, { structured: async () => ++calls === 1 ? null : eng.reg, engineAbsent: async () => 'load-failed' })).spawn(web('opencode'))
    expect(calls).toBe(1)
    expect(eng.started).toHaveLength(0)
    expect(base.calls.filter(([n]) => n === 'spawn')).toHaveLength(1)
  })

  test('terminal failure reports both causes in both languages', async () => {
    const base = fakeBase()
    base.spawn = async () => { throw new Error('terminal failed') }
    const eng = fakeEngine({ harnesses: ['opencode'], refuse: 'login needed' })
    const e = await withStructured(base, provider(eng.reg)).spawn(web('opencode')).then(() => null, e => e as SessionNotice)
    expect(e?.message).toContain('login needed')
    expect(e?.message).toContain('terminal failed')
    expect(e?.pt).toContain('login needed')
    expect(e?.pt).toContain('terminal failed')
  })

  test('failed engine load plus terminal failure returns both causes', async () => {
    const base = fakeBase()
    base.spawn = async () => { throw new Error('tmux unavailable') }
    const e = await withStructured(base, provider(null, { engineAbsent: async () => 'load-failed' })).spawn(web('opencode')).then(() => null, e => e as SessionNotice)
    expect(e?.message).toContain('load-failed')
    expect(e?.pt).toContain('tmux unavailable')
  })

  test('forkOf reaches the driver, and a fork carries no opening context (it is a conversation that already has one)', () => {
    const intent = structuredIntentOf({ harness: 'opencode', origin: 'web', prompt: 'hi', forkOf: 'ses_old' }, { ctx: { text: 'CTX', block: '<ctx>CTX</ctx>' } })
    const spawn = structuredSpawnOf({ id: 'm-9', cwd: '/w', argv: ['opencode'], structured: intent }, 'opencode')
    expect(spawn.forkOf).toBe('ses_old')
    expect(spawn.instructions).toBeUndefined()
    expect(structuredSpawnOf({ id: 'm-9', cwd: '/w', argv: ['opencode'], structured: structuredIntentOf({ harness: 'opencode', origin: 'web', prompt: 'hi' }, { ctx: { text: 'CTX', block: '<ctx>CTX</ctx>' } }) }, 'opencode').forkOf).toBeUndefined()
  })

  describe('a fork is never silently a NEW session (QA F1) — one test per road', () => {
    const forkReq = (extra: Partial<BackendSpawn> = {}, origin: 'web' | 'terminal' | 'background' = 'web'): BackendSpawn => ({
      id: 'm-f', cwd: '/w', argv: ['/usr/bin/opencode'],
      structured: structuredIntentOf({ harness: 'opencode', origin, prompt: 'hi', forkOf: 'ses_old' }, {}),
      ...extra,
    })
    const refused = async (b: ReturnType<typeof withStructured>, req: BackendSpawn) => {
      const err = await b.spawn(req).then(() => null, e => e as Error)
      expect(err).toBeInstanceOf(SessionNotice)
      expect((err as SessionNotice).message).toMatch(/cannot be forked here, so nothing was started/)
      expect((err as SessionNotice).pt).toMatch(/não pode ser ramificada aqui/)
      return err as SessionNotice
    }

    test('the driver declares fork: the request reaches it with forkOf, and the session opens', async () => {
      const base = fakeBase()
      const eng = fakeEngine({ harnesses: ['opencode'], fork: true })
      await withStructured(base, provider(eng.reg)).spawn(forkReq())
      expect(eng.started.map(s => s.forkOf)).toEqual(['ses_old'])
      expect(base.calls).toEqual([])
    })
    test('(a) the driver refuses the start (any reason, not only `blocked`): a notice, never the TUI', async () => {
      const base = fakeBase()
      const eng = fakeEngine({ harnesses: ['opencode'], fork: true, refuse: 'the agent did not open an ACP session' })
      await refused(withStructured(base, provider(eng.reg)), forkReq())
      expect(base.calls).toEqual([])
    })
    test('(b) the spawn does not run structured (flag off / terminal / background-less route): a notice, the driver is never asked', async () => {
      for (const [flagOn, origin] of [[false, 'web'], [true, 'terminal']] as const) {
        const base = fakeBase()
        const eng = fakeEngine({ harnesses: ['opencode'], fork: true })
        await refused(withStructured(base, provider(eng.reg, { flagOn: () => flagOn })), forkReq({}, origin))
        expect(base.calls).toEqual([])
        expect(eng.started).toEqual([])
      }
    })
    test('(c) an engine whose driver declares no fork (older than 1.18): a notice, forkOf is never sent', async () => {
      const base = fakeBase()
      const eng = fakeEngine({ harnesses: ['opencode'] }) // DECL has no `fork`
      await refused(withStructured(base, provider(eng.reg)), forkReq())
      expect(eng.started).toEqual([])
      expect(base.calls).toEqual([])
    })
    test('a driver whose fork is declared ABSENT is a notice too', async () => {
      const base = fakeBase()
      const eng = fakeEngine({ harnesses: ['opencode'] })
      const reg = { ...eng.reg, declares: () => ({ ...DECL, fork: { absent: 'no fork in this protocol' } }) } as unknown as EngineStructured
      await refused(withStructured(base, provider(reg)), forkReq())
      expect(base.calls).toEqual([])
    })
    test('a spawn WITHOUT forkOf is untouched: a refusal still falls back to tmux', async () => {
      const base = fakeBase()
      await withStructured(base, provider(fakeEngine({ harnesses: ['opencode'], fork: true, refuse: 'x' }).reg)).spawn(bg('opencode'))
      expect(base.calls.map(c => c[0])).toEqual(['spawn'])
    })
  })

  test('a driver failing mid-life comes back STRUCTURED by its conversation id, same managed id, no first prompt again', async () => {
    const base = fakeBase()
    const eng = fakeEngine()
    const fell: unknown[] = []
    const b = withStructured(base, provider(eng.reg, {
      resumeSpawn: async (req, conv) => ({ id: 'ignored', cwd: req.cwd, argv: ['gemini', '--resume', conv] }),
      onFallback: (id, o) => fell.push([id, o]),
    }))
    await b.spawn(web('gemini'))
    eng.sessions[0]!.fail('claude exited (code 143)')
    await new Promise(r => setTimeout(r, 5))
    expect(base.calls).toEqual([])
    expect(eng.started.length).toBe(2)
    expect(eng.started[1]).toMatchObject({ id: 'm-1', harness: 'gemini', cwd: '/w', resumeId: 'offered' })
    expect(eng.started[1]!.initialPrompt).toBeUndefined()
    expect(eng.started[1]!.instructions).toBeUndefined()
    expect(fell).toEqual([['m-1', { reason: 'claude exited (code 143)', resumed: true, structured: true }]])
    expect(b.structuredSessions().map(s => s.id)).toEqual(['m-1'])
    expect(b.isStructured!('m-1')).toBe(true)
    // the new child is driven like the first: a prompt reaches it, not tmux
    expect(await b.sendText('m-1', 'again')).toBe(true)
    expect(eng.sessions[1]!.prompts).toEqual(['again'])
  })

  test('a CLOSED session whose child dies is never brought back — not structured, not in tmux', async () => {
    // 03/11: the claude of two EXITED leaders was stopped by pid; a fresh relay was up 3 min later.
    const base = fakeBase()
    const eng = fakeEngine()
    const fell: Array<[string, { reason: string; resumed: boolean }]> = []
    let closed = false
    const b = withStructured(base, provider(eng.reg, {
      resumeSpawn: async (req, conv) => ({ id: 'ignored', cwd: req.cwd, argv: ['gemini', '--resume', conv] }),
      onFallback: (id, o) => fell.push([id, o]),
      closed: async () => closed,
    }))
    await b.spawn(web('gemini'))
    closed = true
    eng.sessions[0]!.fail('claude exited (code 137)')
    await new Promise(r => setTimeout(r, 5))
    expect(eng.started.length).toBe(1)
    expect(base.calls).toEqual([])
    expect(fell).toHaveLength(1)
    expect(fell[0]![0]).toBe('m-1')
    expect(fell[0]![1].resumed).toBe(false)
    expect(fell[0]![1].reason).toContain('closed — not relaunched')
    expect(b.structuredSessions()).toEqual([])
  })

  test('the closed check failing reads as NOT closed (the old relaunch still happens)', async () => {
    const base = fakeBase()
    const eng = fakeEngine()
    const b = withStructured(base, provider(eng.reg, { closed: async () => { throw new Error('registry locked') } }))
    await b.spawn(web('gemini'))
    eng.sessions[0]!.fail('x')
    await new Promise(r => setTimeout(r, 5))
    expect(eng.started.length).toBe(2)
  })

  test('a structured relaunch that is refused falls to tmux (resume by id) and the row is tmux\'s', async () => {
    const base = fakeBase()
    const eng = fakeEngine({ refuseAfter: 1 })
    const fell: unknown[] = []
    const b = withStructured(base, provider(eng.reg, {
      resumeSpawn: async (req, conv) => ({ id: 'ignored', cwd: req.cwd, argv: ['gemini', '--resume', conv] }),
      onFallback: (id, o) => fell.push([id, o]),
    }))
    await b.spawn(web('gemini'))
    eng.sessions[0]!.fail('pipe closed')
    await new Promise(r => setTimeout(r, 5))
    expect(base.calls).toEqual([['spawn', { id: 'm-1', cwd: '/w', argv: ['gemini', '--resume', 'offered'] }]])
    expect(fell).toEqual([['m-1', { reason: 'pipe closed', resumed: true }]])
    expect(b.structuredSessions()).toEqual([])
  })

  test('a child that dies at once every time stops being relaunched structured (no loop): tmux', async () => {
    const base = fakeBase()
    const eng = fakeEngine()
    const b = withStructured(base, provider(eng.reg, {
      resumeSpawn: async (req, conv) => ({ id: 'ignored', cwd: req.cwd, argv: ['gemini', '--resume', conv] }),
    }))
    await b.spawn(web('gemini'))
    for (let n = 0; n < 3; n++) { eng.sessions[n]!.fail('boom'); await new Promise(r => setTimeout(r, 5)) }
    expect(eng.started.length).toBe(4) // the first + three relaunches
    eng.sessions[3]!.fail('boom')
    await new Promise(r => setTimeout(r, 5))
    expect(eng.started.length).toBe(4)
    expect(base.calls.map(c => c[0])).toEqual(['spawn'])
  })

  test('with the adapter flag off a failed driver is resumed in tmux (no structured relaunch)', async () => {
    const base = fakeBase()
    const eng = fakeEngine()
    let on = true
    const b = withStructured(base, provider(eng.reg, {
      flagOn: () => on,
      resumeSpawn: async (req, conv) => ({ id: 'ignored', cwd: req.cwd, argv: ['gemini', '--resume', conv] }),
    }))
    await b.spawn(web('gemini'))
    on = false
    eng.sessions[0]!.fail('x')
    await new Promise(r => setTimeout(r, 5))
    expect(eng.started.length).toBe(1)
    expect(base.calls.map(c => c[0])).toEqual(['spawn'])
  })

  test('a driver failing mid-life, structured relaunch unavailable, is resumed in tmux by its conversation id, under the same managed id', async () => {
    const base = fakeBase()
    const eng = fakeEngine({ refuseAfter: 1 })
    const fell: unknown[] = []
    const b = withStructured(base, provider(eng.reg, {
      resumeSpawn: async (req, conv) => ({ id: 'ignored', cwd: req.cwd, argv: ['gemini', '--resume', conv] }),
      onFallback: (id, o) => fell.push([id, o]),
    }))
    await b.spawn(web('gemini'))
    eng.sessions[0]!.fail('pipe closed')
    await new Promise(r => setTimeout(r, 0))
    await new Promise(r => setTimeout(r, 0))
    expect(base.calls).toEqual([['spawn', { id: 'm-1', cwd: '/w', argv: ['gemini', '--resume', 'offered'] }]])
    expect(fell).toEqual([['m-1', { reason: 'pipe closed', resumed: true }]])
    expect(b.structuredSessions()).toEqual([])
    // every verb is tmux's now
    expect(await b.capture('m-1', 5)).toEqual(['tmux frame'])
  })

  test('a kill (disposed) or an ordinary end is not a failure: no tmux resume', async () => {
    const base = fakeBase()
    const eng = fakeEngine()
    const b = withStructured(base, provider(eng.reg, { resumeSpawn: async () => ({ id: 'm-1', cwd: '/w', argv: ['x'] }) }))
    await b.spawn(web('gemini'))
    expect(await b.kill('m-1')).toBe(true)
    expect(eng.sessions[0]!.disposed).toBe(true)
    await new Promise(r => setTimeout(r, 0))
    expect(base.calls.map(c => c[0])).toEqual([])
  })
})

describe('withStructured — answering through the driver', () => {
  const Q: StructuredAttention = {
    requestId: 'q1', kind: 'question', prompt: 'Which?',
    options: [{ id: 'a', label: 'Only my fix' }, { id: 'b', label: 'Promote all' }, { id: 't', label: 'Type something', freeText: true }],
  }
  test('attentionOf + answer: picked by number, free text with its option, stale refused; no keystroke reaches tmux', async () => {
    const base = fakeBase()
    const eng = fakeEngine()
    const b = withStructured(base, provider(eng.reg))
    await b.spawn(web('gemini'))
    const s = eng.sessions[0]!
    s.ask(Q)
    expect(b.activityOf!('m-1')).toBe('waiting-approval')
    expect(b.dialogOf!('m-1')).toEqual(['Only my fix', 'Promote all', 'Type something'])
    expect(b.attentionOf!('m-1')).toEqual(Q)
    expect(await b.answer!('m-1', { requestId: 'stale', choice: 1 })).toBe(false)
    expect(await b.answer!('m-1', { requestId: 'q1', choice: 2 })).toBe(true)
    s.ask(Q)
    expect(await b.sendChoiceText!('m-1', '3', 'jabuticaba', () => true)).toBe('sent')
    s.ask(Q)
    expect(await b.sendKey('m-1', '1')).toBe(true)
    expect(s.answers).toEqual([{ requestId: 'q1', choice: 2 }, { choice: 3, text: 'jabuticaba' }, { choice: 1 }])
    expect(await b.sendKey('m-1', 'Escape')).toBe(true)
    expect(s.cancelled).toBe(1)
    expect(base.calls).toEqual([])
  })

  test('answerStructured (pure): the screen path\'s refusals, kept', () => {
    expect(answerStructured(null, 1, undefined)).toEqual({ ok: false, why: 'not-asking' })
    expect(answerStructured(Q, undefined, undefined)).toEqual({ ok: false, why: 'needs-choice' })
    expect(answerStructured(Q, 9, undefined)).toEqual({ ok: false, why: 'gone' })
    expect(answerStructured(Q, 3, '  ')).toEqual({ ok: false, why: 'needs-text' })
    expect(answerStructured(Q, 3, ' capivara ')).toEqual({ ok: true, answer: { requestId: 'q1', choice: 3, text: ' capivara ' }, said: ' capivara ' })
    expect(answerStructured(Q, 1, 'ignored')).toEqual({ ok: true, answer: { requestId: 'q1', choice: 1 }, said: 'Only my fix' })
    expect(answerStructured({ ...Q, options: [], freeText: true }, undefined, 'free')).toEqual({ ok: true, answer: { requestId: 'q1', text: 'free' }, said: 'free' })
  })

  test('answerStructured (pure): several ticks go as ONE answer, only on a multiSelect request', () => {
    const M = { ...Q, multiSelect: true as const }
    expect(answerStructured(M, undefined, undefined, [2, 1])).toEqual({ ok: true, answer: { requestId: 'q1', choices: [1, 2] }, said: 'Only my fix, ' + Q.options[1]!.label })
    expect(answerStructured(M, undefined, undefined, [])).toEqual({ ok: false, why: 'needs-choice' })
    expect(answerStructured(M, undefined, undefined, [9])).toEqual({ ok: false, why: 'gone' })
    expect(answerStructured(M, undefined, '', [1, 3])).toEqual({ ok: false, why: 'needs-text' })
    expect(answerStructured(M, undefined, 'kiwi', [1, 3])).toEqual({ ok: true, answer: { requestId: 'q1', choices: [1, 3], text: 'kiwi' }, said: 'Only my fix, kiwi' })
    expect(answerStructured(Q, undefined, undefined, [1])).toEqual({ ok: false, why: 'gone' })
  })
})

describe('withStructured — the permission mode (F4.D)', () => {
  test('a structured session states its mode and its choices, and is set directly through the driver', async () => {
    const base = fakeBase()
    const eng = fakeEngine()
    const b = withStructured(base, provider(eng.reg))
    await b.spawn(web('gemini'))
    expect(b.modeOf!('m-1')).toEqual({ id: 'default', label: 'Default' })
    expect(b.modesOf!('m-1')).toEqual([{ id: 'default', label: 'Default' }, { id: 'plan', label: 'Plan' }])
    expect(await b.setMode!('m-1', 'plan')).toBe(true)
    expect(b.modeOf!('m-1')).toEqual({ id: 'plan', label: 'Plan' })
    expect(await b.setMode!('m-1', 'yolo')).toBe(false) // an id the protocol did not list is refused
    expect(b.modeOf!('m-1')).toEqual({ id: 'plan', label: 'Plan' })
    expect(base.calls).toEqual([]) // no keystroke reached tmux
  })
  test('a session that is not structured answers undefined (its mode is read off the footer)', async () => {
    const b = withStructured(fakeBase(), provider(fakeEngine().reg))
    expect(b.modeOf!('t-1')).toBeUndefined()
    expect(b.modesOf!('t-1')).toBeUndefined()
    expect(await b.setMode!('t-1', 'plan')).toBe(false)
  })
})

describe('withStructured — the session is its own chat source', () => {
  test('chatOf follows the protocol: window, state, live', async () => {
    const base = fakeBase()
    const eng = fakeEngine()
    const b = withStructured(base, provider(eng.reg))
    await b.spawn(web('gemini'))
    const own = b.chatOf!('m-1')!
    expect(own.conversationId).toBe('offered')
    expect(own.chat.declares.live).toEqual({ from: 'agent_message_chunk' })
    const src = await own.chat.resolve({ conversationId: own.conversationId })
    expect(src).toEqual({ harness: 'gemini', conversationId: 'offered', sourceRef: 'structured:acp:m-1' })
    const got: HarnessChatDelta[] = []
    const off = own.chat.follow(src!, 50, d => got.push(d))
    await b.sendText('m-1', 'go')
    off()
    await b.sendText('m-1', 'after')
    expect(got).toEqual([
      { kind: 'window', turns: [{ role: 'user', text: 'hi' }], older: false },
      { kind: 'state', working: false },
      { kind: 'live', text: 'thin' },
    ])
  })
})

describe('structuredSpawnOf (pure)', () => {
  test('a resume carries no assigned id and no context; a bare argv-only request keeps its initial prompt', () => {
    const r = structuredSpawnOf({ ...web('kimi'), structured: structuredIntentOf({ harness: 'kimi', origin: 'web', resumeId: 'c9' }, { ctx: { text: 'x', block: 'y' }, conversationId: 'o' }) }, 'kimi')
    expect(r).toEqual({ id: 'm-1', harness: 'kimi', cwd: '/w', resumeId: 'c9', env: { AGENTOP_MANAGED_ID: 'm-1' } })
    expect(structuredSpawnOf({ id: 'a', cwd: '/w', argv: ['kimi'], initialPrompt: { text: 'p' } as never }, 'kimi')).toEqual({ id: 'a', harness: 'kimi', cwd: '/w', initialPrompt: 'p', env: { AGENTOP_MANAGED_ID: 'a' } })
  })

  test('F3.3 — every structured child carries the managed id the tmux pane carries (the MCP proves its session with it)', () => {
    expect(structuredSpawnOf({ id: 'm-9', cwd: '/w', argv: ['claude'], env: { X: '1' } }, 'claude').env).toEqual({ AGENTOP_MANAGED_ID: 'm-9', X: '1' })
  })
})

describe('MODE.EVERYWHERE — a structured start only in a mode its driver declares', () => {
  const agyReg = (started: StructuredSpawn[]) => structuredRegistry([{
    id: 'agy-stream-json', status: 'ready', harnesses: ['antigravity'], note: 'fake',
    declares: () => ({ ...DECL, startModes: ['no-questions'] }),
    async start(req) { started.push(req); return { ok: true, session: fakeSession(req) as unknown as StructuredSession } },
  }])

  test('the route switch is empty: agy is routed by its startModes now, not switched off whole', () => {
    expect(STRUCTURED_ROUTE_OFF.antigravity).toBeUndefined()
    expect(routableDriver('antigravity', 'agy-stream-json')).toBe('agy-stream-json')
  })

  test('agy in an asking mode (or the default) is a TUI + adapter; in "no questions" it runs structured', async () => {
    const started: StructuredSpawn[] = []
    const base = fakeBase()
    const b = withStructured(base, provider(agyReg(started)))
    const asking = web('antigravity')
    await b.spawn(asking)
    expect(base.calls).toEqual([['spawn', asking]])
    expect(started).toEqual([])
    const yes = web('antigravity', { id: 'm-2', structured: { harness: 'antigravity', origin: 'web', mode: 'no-questions' } })
    await b.spawn(yes)
    expect(started.map(s => s.mode)).toEqual(['no-questions'])
    expect(base.calls).toHaveLength(1)
  })

  test('a mode only the protocol can set is REFUSED when the spawn runs as a TUI, never started in another mode', async () => {
    const base = fakeBase()
    const b = withStructured(base, provider(null))
    const req = web('codex', { structured: { harness: 'codex', origin: 'web', mode: 'plan' }, modeNeedsProtocol: 'plan' })
    await expect(b.spawn(req)).rejects.toThrow(/plan/)
    expect(base.calls).toEqual([])
  })

  test('routeSpawn: a mode outside startModes goes to the TUI; no startModes = default only', () => {
    const r = { flagOn: true, origin: 'web' as const, harness: 'gemini' as HarnessId, driver: 'acp' as const, acpDriven: false, acpOptIn: [] }
    expect(routeSpawn({ ...r, mode: 'plan', startModes: ['default', 'plan'] })).toBe('structured')
    expect(routeSpawn({ ...r, mode: 'accept-edits', startModes: ['default', 'plan'] })).toBe('tmux')
    expect(routeSpawn({ ...r })).toBe('structured')
    expect(routeSpawn({ ...r, mode: 'plan' })).toBe('tmux')
  })

  test('the intent carries the mode, never "default" (which means: pass nothing)', () => {
    expect(structuredIntentOf({ harness: 'claude', mode: 'plan' }, {}).mode).toBe('plan')
    expect(structuredIntentOf({ harness: 'claude', mode: 'default' }, {}).mode).toBeUndefined()
    expect(structuredSpawnOf(web('claude', { structured: { harness: 'claude', origin: 'web', mode: 'accept-edits' } }), 'claude').mode).toBe('accept-edits')
  })
})

test('the Codex reliable-send method also routes through the structured driver', async () => {
  const base = fakeBase()
  const eng = fakeEngine()
  const b = withStructured(base, provider(eng.reg))
  await b.spawn(web('gemini'))
  expect(await b.sendTextReliable!('m-1', 'structured prompt', 'codex')).toBe(true)
  expect(eng.sessions[0]!.prompts).toEqual(['structured prompt'])
  expect(base.calls.some(c => c[0] === 'sendTextReliable')).toBe(false)
  expect(await b.sendTextReliable!('t-1', 'terminal prompt', 'codex')).toBe(false)
  expect(base.calls).toContainEqual(['sendTextReliable', 't-1'])
})

test('structured MCP launch carries the host endpoint explicitly (throwaway ports never target production)', () => {
  const intent = structuredIntentOf({ harness: 'codex', origin: 'web' }, { mcp: { command: 'agentop', args: ['mcp'], env: { AGENTISTICS_API: 'http://localhost:49991' } } })
  expect(intent.mcp).toEqual([{ name: 'agentistics', command: 'agentop', args: ['mcp'], env: { AGENTISTICS_API: 'http://localhost:49991' } }])
})

test('structured free text preserves whitespace while refusing an empty answer', () => {
  const open = { requestId: 'q1', kind: 'question' as const, freeText: true, options: [{ id: 'other', label: 'Other', freeText: true }] }
  const text = '  exact\nanswer  '
  expect(answerStructured(open, 1, text)).toEqual({ ok: true, answer: { requestId: 'q1', choice: 1, text }, said: text })
  expect(answerStructured(open, undefined, text)).toEqual({ ok: true, answer: { requestId: 'q1', text }, said: text })
  expect(answerStructured(open, 1, ' \n ')).toEqual({ ok: false, why: 'needs-text' })
})


describe('MODE.EVERYWHERE — the durable relay\'s session forwards the mode and RECORDS a set', () => {
  test('mode/modes/setMode reach the driver; setMode is recorded before it writes, so a re-attach makes it again', async () => {
    const s = fakeSession({ id: 'm', harness: 'gemini', cwd: '/w' }) as unknown as StructuredSession
    const recorded: unknown[] = []
    const r = recordingSession(s, { record: c => { recorded.push(c) } })
    expect(r.modes!().map(m => m.id)).toEqual(['default', 'plan'])
    expect(r.mode!()?.id).toBe('default')
    expect(await r.setMode!('plan')).toBe(true)
    expect(r.mode!()?.id).toBe('plan')
    expect(recorded).toEqual([{ op: 'setMode', id: 'plan' }])
    expect(isReplayCall({ op: 'setMode', id: 'plan', at: 3, t: 1 })).toBe(true)
    expect(isReplayCall({ op: 'setMode', at: 3, t: 1 })).toBe(false)
  })
  test('ADAPTER.LIMITES: an idempotency key given to setMode / answer is recorded with the call and handed to the driver', async () => {
    const base = fakeSession({ id: 'm', harness: 'gemini', cwd: '/w' }) as unknown as Record<string, unknown>
    const seen: unknown[] = []
    const s = {
      ...base,
      setMode: async (id: string, key?: string) => { seen.push(['setMode', id, key]); return true },
      answer: (_a: unknown, key?: string) => { seen.push(['answer', key]); return true },
    } as unknown as StructuredSession
    const recorded: unknown[] = []
    const r = recordingSession(s, { record: c => { recorded.push(c) } })
    await r.setMode!('plan', 'k:1')
    r.answer({ choice: 2 }, 'k:2')
    r.answer({ choice: 1 })
    expect(seen).toEqual([['setMode', 'plan', 'k:1'], ['answer', 'k:2'], ['answer', undefined]])
    expect(recorded).toEqual([{ op: 'setMode', id: 'plan', key: 'k:1' }, { op: 'answer', key: 'k:2', choice: 2 }, { op: 'answer', choice: 1 }])
    expect(isReplayCall({ op: 'answer', choice: 2, key: 'k:2', at: 1, t: 1 })).toBe(true)
  })
  test('a driver with no modes keeps none through the relay (absent stays absent)', () => {
    const s = fakeSession({ id: 'm', harness: 'gemini', cwd: '/w' }) as unknown as Record<string, unknown>
    const bare = { ...s, modes: undefined, mode: undefined, setMode: undefined } as unknown as StructuredSession
    const r = recordingSession(bare, { record: () => {} })
    expect(r.modes).toBeUndefined()
    expect(r.setMode).toBeUndefined()
  })
})

describe('OPENCODE.CORREÇÕES — model switch and a turn that can never finish', () => {
  test('setModel is recorded before it writes (a re-attach makes it again); models/model/stalled forward; absent stays absent', async () => {
    const base = fakeSession({ id: 'm', harness: 'opencode', cwd: '/w' }) as unknown as Record<string, unknown>
    let model = 'ollama/qwen-coder'
    const s = {
      ...base,
      models: () => [{ id: 'ollama/qwen-coder', label: 'Ollama' }, { id: 'mock/m', label: 'Mock' }],
      model: () => model,
      setModel: async (id: string) => { model = id; return { ok: true as const } },
      stalled: () => 'Cannot connect to API',
    } as unknown as StructuredSession
    const recorded: unknown[] = []
    const r = recordingSession(s, { record: c => { recorded.push(c) } })
    expect(r.models!().map(m => m.id)).toEqual(['ollama/qwen-coder', 'mock/m'])
    expect(await r.setModel!('mock/m')).toEqual({ ok: true })
    expect(r.model!()).toBe('mock/m')
    expect(r.stalled!()).toBe('Cannot connect to API')
    expect(recorded).toEqual([{ op: 'setModel', id: 'mock/m' }])
    expect(isReplayCall({ op: 'setModel', id: 'mock/m', at: 3, t: 1 })).toBe(true)
    const bare = recordingSession(base as unknown as StructuredSession, { record: () => {} })
    expect(bare.setModel).toBeUndefined()
    expect(bare.stalled).toBeUndefined()
  })

  test('sweepStalled cancels ONLY a working structured turn whose driver says it cannot finish', async () => {
    const eng = fakeEngine({ harnesses: ['opencode', 'gemini'] })
    const b = withStructured(fakeBase(), provider(eng.reg))
    await b.spawn(web('opencode', { id: 'oc' }))
    await b.spawn(web('gemini', { id: 'ge' }))
    const [oc, ge] = eng.sessions as unknown as Array<FakeSession & { stalled?: () => string | null }>
    let why: string | null = null
    oc!.stalled = () => why
    ge!.stalled = () => 'never asked: not working'
    oc!.prompt('x')
    expect(b.sweepStalled()).toEqual([]) // working, nothing stalled yet
    why = 'Cannot connect to API'
    expect(b.sweepStalled()).toEqual(['oc'])
    expect(oc!.cancelled).toBe(1)
    expect(ge!.cancelled).toBe(0) // waiting, so never swept
    expect(b.sweepStalled()).toEqual([]) // the cancel moved it out of working
  })

  test('setModel and modelsOf go through the backend; a session with no switch says so', async () => {
    const eng = fakeEngine({ harnesses: ['opencode'] })
    const b = withStructured(fakeBase(), provider(eng.reg))
    await b.spawn(web('opencode', { id: 'oc' }))
    expect(b.modelsOf!('oc')).toBeUndefined() // the fake declares no switch
    expect(await b.setModel!('oc', 'x')).toEqual({ ok: false, reason: 'this session has no model switch' })
  })
})

describe('QA F2 — the driver speaks the language of the screen that ASKED', () => {
  test('structuredIntentOf carries the request language and structuredSpawnOf hands it to the driver', () => {
    const i = structuredIntentOf({ harness: 'opencode', origin: 'web', prompt: 'oi' }, { lang: 'pt' })
    expect(i.lang).toBe('pt')
    expect(structuredSpawnOf({ id: 'x', cwd: '/w', argv: [], structured: i }, 'opencode').lang).toBe('pt')
    expect(structuredSpawnOf({ id: 'x', cwd: '/w', argv: [], structured: structuredIntentOf({ harness: 'opencode' }, {}) }, 'opencode').lang).toBeUndefined()
  })
  test('the request language outranks the stored preference', async () => {
    const eng = fakeEngine({ harnesses: ['opencode'] })
    const b = withStructured(fakeBase(), provider(eng.reg, { lang: async () => 'en' }))
    await b.spawn(web('opencode', { id: 'a', structured: { ...web('opencode').structured!, lang: 'pt' } }))
    expect(eng.started[0]!.lang).toBe('pt')
    const c = withStructured(fakeBase(), provider(eng.reg, { lang: async () => 'pt' }))
    await c.spawn(web('opencode', { id: 'b' }))
    expect(eng.started[1]!.lang).toBe('pt') // no request language: the stored preference
  })
})

describe('engine-api 1.31: the structured intent of an owner session', () => {
  const base = structuredIntentOf({ harness: 'claude', origin: 'web' }, {
    model: 'haiku', ctx: { text: 'HOST BRIEFING', block: '<host/>' }, mcp: { command: 'agentistics-mcp', args: ['a'] },
  })
  test('the engine\'s own context and MCP stand in for the host\'s briefing and its agentistics server', () => {
    const v = ownerStructuredIntent(base, { instructions: { text: 'OWN', block: '<owner-context>OWN</owner-context>' }, mcp: [{ name: 'browse', command: 'bun', args: ['tv'] }] })
    expect(v.instructions).toEqual({ text: 'OWN', block: '<owner-context>OWN</owner-context>' })
    expect(v.mcp).toEqual([{ name: 'browse', command: 'bun', args: ['tv'] }])
    expect(v).toMatchObject({ harness: 'claude', origin: 'web', model: 'haiku' })
  })
  test('without MCP of its own the session carries none (never the board\'s tools by default)', () => {
    const v = ownerStructuredIntent(base, { instructions: { text: 'N', block: 'b' } })
    expect(v.mcp).toBeUndefined()
    expect(JSON.stringify(v)).not.toContain('HOST BRIEFING')
  })
})

// INCIDENTE.P4 — the START and the give-up path had awaits with no bound. Each test uses a tiny injected deadline and
// FAILS (hangs) without the fix.
describe('INCIDENTE.P4 — start and give-up deadlines', () => {
  const failingTmux = () => { const b = fakeBase(); b.spawn = async () => { throw new Error('tmux failed') }; return b }
  const refusalOf = (e: unknown) => (e as SessionNotice | null)?.message ?? ''

  test('a driver prepare that never resolves refuses the start with a sentence, and starts nothing', async () => {
    const eng = fakeEngine()
    const b = withStructured(failingTmux(), provider(eng.reg, { prepare: () => new Promise<void>(() => {}), startPrepareMs: 40 }))
    const t0 = Date.now()
    const e = await b.spawn(web('gemini')).then(() => null, e => e as unknown)
    expect(Date.now() - t0).toBeLessThan(1500)
    expect(refusalOf(e)).toContain('did not get ready')
    expect(eng.started).toEqual([])
    expect(b.structuredSessions()).toEqual([])
  })

  test('a provider-env preparation that never resolves refuses the start, and starts nothing', async () => {
    const eng = fakeEngine({ harnesses: ['opencode'] })
    __setProviderEnvSource(() => new Promise(() => {}))
    try {
      const b = withStructured(failingTmux(), provider(eng.reg, { startPrepareMs: 40 }))
      const e = await b.spawn(web('opencode')).then(() => null, e => e as unknown)
      expect(refusalOf(e)).toContain('did not get ready')
      expect(eng.started).toEqual([])
    } finally { __setProviderEnvSource(undefined) }
  })

  function startDurable(log: string[]) {
    return {
      dead: () => [], alive: () => [], isAlive: () => false, lastActivityMs: () => 0, saved: () => undefined,
      create: (id: string) => { log.push(`create:${id}`); return {} },
      markEnding: (id: string) => { log.push(`markEnding:${id}`) },
      terminate: async (id: string) => { log.push(`terminate:${id}`); return true },
      remove: (id: string) => { log.push(`remove:${id}`) },
    } as unknown as NonNullable<StructuredProvider['durable']>
  }

  test('a reg.start that never resolves is refused with a sentence and ends only its own relay; the id is free again', async () => {
    const log: string[] = []
    const eng = fakeEngine()
    const start = eng.reg.start.bind(eng.reg)
    let hang = true
    eng.reg.start = async r => (hang ? new Promise(() => {}) : start(r))
    const b = withStructured(failingTmux(), provider(eng.reg, { durable: startDurable(log), startDeadlineMs: 40 }))
    const t0 = Date.now()
    const e = await b.spawn(web('gemini')).then(() => null, e => e as unknown)
    expect(Date.now() - t0).toBeLessThan(1500)
    expect(refusalOf(e)).toContain('did not answer within')
    // (a refused web start gets one more driver attempt; each is cleaned up on its own, and only for this id)
    expect(log.filter(l => !l.endsWith(':m-1'))).toEqual([])
    expect(log.filter(l => l.startsWith('terminate'))).toHaveLength(2)
    expect(b.structuredSessions()).toEqual([])
    // Not stuck in `starting`: a later start of the same id goes through.
    hang = false
    await b.spawn(web('gemini'))
    expect(b.structuredSessions()).toEqual([{ id: 'm-1', route: 'structured', driver: 'acp' }])
  })

  test('a reg.start that resolves AFTER the deadline is disposed: no orphan session, nothing else is touched', async () => {
    const log: string[] = []
    const eng = fakeEngine()
    const start = eng.reg.start.bind(eng.reg)
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    eng.reg.start = async r => { await gate; return start(r) }
    const b = withStructured(failingTmux(), provider(eng.reg, { durable: startDurable(log), startDeadlineMs: 40 }))
    const e = await b.spawn(web('gemini')).then(() => null, e => e as unknown)
    expect(refusalOf(e)).toContain('did not answer within')
    const afterRefusal = [...log]
    release()
    await new Promise(r => setTimeout(r, 30))
    expect(eng.sessions.length).toBeGreaterThan(0)
    expect(eng.sessions.every(x => x.disposed)).toBe(true) // every late session is ended, never adopted
    expect(b.structuredSessions()).toEqual([])
    expect(log).toEqual(afterRefusal) // no second terminate/remove that could reach another id
  })

  // ---- reattach(): the give-up path ----
  function giveUpDurable(log: string[], over: Record<string, unknown> = {}) {
    const req = web('gemini')
    return {
      dead: () => [], alive: () => ['m-1'], isAlive: () => true, lastActivityMs: () => 0,
      saved: () => ({ harness: 'gemini', backend: { cwd: '/w', structured: req.structured }, spawn: structuredSpawnOf(req, 'gemini') }),
      replay: () => ({ bind: () => {}, done: Promise.resolve({ ok: false, why: 'replay failed' }), detach: () => {} }),
      create: () => ({}),
      markEnding: (id: string) => { log.push(`markEnding:${id}`) },
      terminate: async (id: string) => { log.push(`terminate:${id}`); return true },
      remove: (id: string) => { log.push(`remove:${id}`) },
      ...over,
    } as unknown as NonNullable<StructuredProvider['durable']>
  }

  test('a fall-back that never settles does not keep reattach() pending', async () => {
    const log: string[] = []
    const outcomes: Array<{ ok: boolean; resumed?: boolean }> = []
    const eng = fakeEngine({ harnesses: ['gemini'] })
    const b = withStructured(fakeBase(), provider(eng.reg, {
      durable: giveUpDurable(log), reattachDeadlineMs: 40, reattachListWaitMs: 20,
      closed: () => new Promise<boolean>(() => {}), conversationOf: async () => 'conv',
      onReattach: (_id, o) => outcomes.push(o),
    }))
    const t0 = Date.now()
    await b.reattach!()
    expect(Date.now() - t0).toBeLessThan(1500)
    expect(outcomes).toEqual([expect.objectContaining({ ok: false, resumed: false })])
  })

  test('a conversationOf and a terminate that never settle do not keep reattach() pending either', async () => {
    const log: string[] = []
    const eng = fakeEngine({ harnesses: ['gemini'] })
    const b = withStructured(fakeBase(), provider(eng.reg, {
      durable: giveUpDurable(log, { terminate: () => new Promise(() => {}) }), reattachDeadlineMs: 40, reattachListWaitMs: 20,
      conversationOf: () => new Promise<string | null>(() => {}), closed: async () => true,
    }))
    const t0 = Date.now()
    await b.reattach!()
    expect(Date.now() - t0).toBeLessThan(1500)
  })

  test('a slow fall-back plus a second window relaunch the conversation exactly once', async () => {
    const log: string[] = []
    const eng = fakeEngine({ harnesses: ['gemini'] })
    let release!: (v: boolean) => void
    const gate = new Promise<boolean>(r => { release = r })
    let closedCalls = 0
    const b = withStructured(fakeBase(), provider(eng.reg, {
      durable: giveUpDurable(log), reattachDeadlineMs: 40, reattachListWaitMs: 20,
      closed: () => { closedCalls++; return gate }, conversationOf: async () => 'conv',
    }))
    await b.reattach!() // window 1 gives up waiting on the fall-back, which is still running
    await b.reattach!() // window 2 joins the work in flight instead of opening the conversation again
    expect(closedCalls).toBe(1)
    release(false) // not closed: the ONE fall-back relaunches the conversation, once, whatever the number of windows
    await new Promise(r => setTimeout(r, 30))
    expect(eng.started.filter(s => s.resumeId === 'conv')).toHaveLength(1)
  })
})
