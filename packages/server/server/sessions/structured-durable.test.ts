/**
 * structured-durable.test.ts — F2.0b: a structured session SURVIVES the server, through REAL processes.
 *
 * Each test runs the real relay (`structured-relay.ts`, detached, via `bun run`) holding a fake protocol
 * peer (`fixtures/fake-structured-agent.ts`), and a deterministic fake DRIVER that speaks to it only
 * through `StructuredSpawn.transport`. "The server restarts" is: composite A drops its relay connection
 * without touching the child (exactly what a dying process does), and composite B — a fresh process's
 * worth of state over the same directory — re-attaches. Relays are stopped by their saved PID only.
 */
import { survivingFixtures } from './fixtures/fixture-guard'
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type {
  EngineChatTurn, HarnessChatDelta, HarnessId, StructuredAttention, StructuredDeclaration, StructuredDriver, StructuredExit,
  StructuredSession, StructuredSpawn,
} from '@agentistics/engine-api'
import { structuredRegistry } from '@agentistics/engine-api'
import { withStructured, type StructuredProvider } from './structured-backend'
import { createNap, driverEnvOf, durableStore, type DurableStore, type DurableTransport } from './structured-durable'
import { callByKey, callsAt, isReplayCall, parseJsonl, isOutRecord, writeCheck } from './structured-replay'
import { structuredIntentOf } from './structured-route'
import type { BackendSpawn, SessionBackend } from './types'
import { resumeAccountEnvironment } from './account-plan'

const AGENT = path.join(import.meta.dir, 'fixtures', 'fake-structured-agent.ts')
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
async function until(cond: () => boolean, ms = 5000, what = 'condition'): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(20) }
}

const DECL: StructuredDeclaration = {
  assignId: { absent: 'fake' }, resume: { via: 'fake' }, model: { absent: 'fake' }, effort: { absent: 'fake' },
  mcp: { absent: 'fake' }, instructions: { channel: 'first-message', reason: 'fake' }, live: { via: 'chunks' },
  permissions: { via: 'fake permission request' }, questions: { via: 'fake question request' }, cancel: { absent: 'fake' },
}

/** A deterministic driver over `req.transport`: ids in order, no timers, turns stamped by the pipe's clock. */
function fakeDriver(log: string, started: StructuredSpawn[], harness: HarnessId): StructuredDriver {
  return {
    id: 'acp', status: 'ready', harnesses: [harness], note: 'fake', declares: () => DECL,
    async start(req) {
      started.push(req)
      const pipe = req.transport!.launch('bun', ['run', AGENT], req.cwd, { AGENT_LOG: log })
      const now = () => pipe.now?.() ?? Date.now()
      let nextId = 1
      const pending = new Map<number, (r: unknown) => void>()
      const turns: EngineChatTurn[] = []
      let draft = ''
      let state: ReturnType<StructuredSession['activity']> = 'starting'
      let sid: string | null = null
      let disposed = false
      let open: StructuredAttention | null = null
      const subs = new Set<(d: HarnessChatDelta) => void>()
      const exits = new Set<(e: StructuredExit) => void>()
      const emit = (d: HarnessChatDelta) => { for (const f of subs) f(d) }
      const request = (method: string, extra: Record<string, unknown> = {}) => new Promise<unknown>(res => {
        const id = nextId++
        pending.set(id, res)
        pipe.write(`${JSON.stringify({ id, method, ...extra })}\n`)
      })
      void (async () => {
        let buf = ''
        for await (const c of pipe.source) {
          buf += c
          let nl: number
          while ((nl = buf.indexOf('\n')) !== -1) {
            const m = JSON.parse(buf.slice(0, nl)) as { id?: number; result?: unknown; chunk?: string }
            buf = buf.slice(nl + 1)
            if (typeof m.chunk === 'string') { draft += m.chunk; emit({ kind: 'live', text: draft }) }
            else if (typeof m.id === 'number') {
              const result = m.result as { attention?: StructuredAttention } | string | undefined
              if (result && typeof result === 'object' && result.attention) {
                open = result.attention; state = 'waiting-approval'
              } else if (open && result === 'answered') {
                open = null; state = 'waiting'
                const a: EngineChatTurn = { role: 'assistant', text: draft, at: new Date(now()).toISOString() }
                turns.push(a); emit({ kind: 'append', turns: [a] }); draft = ''
              }
              pending.get(m.id)?.(m.result); pending.delete(m.id)
            }
          }
        }
        state = 'exited'
        for (const cb of exits) cb(disposed ? { kind: 'disposed' } : { kind: 'failed', reason: 'the agent exited' })
      })()
      const queue: string[] = []
      let running = false
      const drain = async () => {
        if (running) return
        running = true
        while (queue.length > 0) {
          const text = queue.shift()!
          state = 'working'
          const u: EngineChatTurn = { role: 'user', text, at: new Date(now()).toISOString() }
          turns.push(u); emit({ kind: 'append', turns: [u] })
          draft = ''
          await request('prompt', { text })
          if (open) { running = false; return }
          const a: EngineChatTurn = { role: 'assistant', text: draft, at: new Date(now()).toISOString() }
          turns.push(a); emit({ kind: 'append', turns: [a] })
          draft = ''
          state = 'waiting'
        }
        running = false
      }
      const init = await request('init') as { sid: string }
      sid = init.sid
      state = 'waiting'
      if (req.initialPrompt) { queue.push(req.initialPrompt); void drain() }
      const session: StructuredSession = {
        id: req.id, driver: 'acp', harness: req.harness,
        conversationId: () => sid,
        activity: () => state,
        attention: () => open,
        screen: n => turns.map(t => `${t.role}: ${t.text}`).slice(-n),
        lastActivityMs: () => now(),
        prompt(t) { if (state === 'exited') return false; queue.push(t); void drain(); return true },
        answer(a) {
          if (!open || a.requestId !== open.requestId || a.choice !== 1) return false
          state = 'working'; void request('answer', { ...a }).catch(() => {}); return true
        },
        cancel() {},
        follow(max, on) {
          on({ kind: 'window', turns: turns.slice(-max), older: turns.length > max })
          on({ kind: 'state', working: state === 'working' })
          subs.add(on)
          return () => { subs.delete(on) }
        },
        onExit(cb) { exits.add(cb); return () => { exits.delete(cb) } },
        dispose() { disposed = true; pipe.kill() },
      }
      return { ok: true, session }
    },
  }
}

function fakeBase(): SessionBackend & { spawned: BackendSpawn[] } {
  const spawned: BackendSpawn[] = []
  return {
    spawned, id: 'tmux',
    unavailable: async () => undefined,
    spawn: async (r: BackendSpawn) => { spawned.push(r); return {} },
    list: async () => spawned.map(r => ({ id: r.id, createdMs: 1, attached: false, alive: true })),
    capture: async () => [], captureTerminal: async () => null,
    sendText: async () => true, sendTextRaw: async () => true, sendKey: async () => true, sendPaste: async () => true,
    kill: async () => true, attachCommand: (id: string) => ['tmux', 'attach', '-t', id], detachHint: async () => 'C-b d',
  } as unknown as SessionBackend & { spawned: BackendSpawn[] }
}

interface Rig {
  root: string
  log: string
  store: DurableStore
  started: StructuredSpawn[]
  server(o?: { flagOn?: boolean; harness?: HarnessId }): { b: ReturnType<typeof withStructured>; base: ReturnType<typeof fakeBase> }
}

const rigs: Rig[] = []
function rig(): Rig {
  const root = mkdtempSync(path.join(tmpdir(), 'f2b-'))
  const log = path.join(root, 'agent.log')
  writeFileSync(log, '')
  const store = durableStore(path.join(root, 'structured'))
  const started: StructuredSpawn[] = []
  const r: Rig = {
    root, log, store, started,
    server(o = {}) {
      const base = fakeBase()
      const reg = structuredRegistry([fakeDriver(log, started, o.harness ?? 'gemini')])
      const provider: StructuredProvider = {
        structured: async () => reg, acp: async () => null, allowed: async () => [],
        flagOn: () => o.flagOn ?? true,
        durable: store,
        conversationOf: async () => 'conv-fake-1',
        async resumeSpawn(req, conv) { return { id: req.id, cwd: req.cwd, argv: ['gemini', '--resume', conv], ...resumeAccountEnvironment({}, req, 'gemini') } },
      }
      return { b: withStructured(base, provider), base }
    },
  }
  rigs.push(r)
  return r
}

afterEach(async () => {
  for (const r of rigs.splice(0)) {
    // Ended ON PURPOSE first: a rig's server is still attached, and a child that merely dies reads to
    // it as a crash — it resumes the conversation STRUCTURED, i.e. a fresh relay after this teardown
    // (a relay + child + worker leaked by every test here until 31/10). Then end what is running.
    for (const id of [...r.store.alive(), ...r.store.dead()]) {
      r.store.markEnding(id, 'test teardown')
      await r.store.terminate(id, 4000)
    }
    // GUARD: nothing a test started may outlive its teardown.
    const left = await survivingFixtures(r.root)
    rmSync(r.root, { recursive: true, force: true })
    if (left.length) throw new Error(`fixture(s) outlived the test: ${left.map(p => `${p.pid} ${p.cmd}`).join('; ')}`)
  }
  // One test spins a rig per structured harness; tearing each down may take up to 4 s.
}, 30_000)

const webSpawn = (cwd: string, prompt?: string, harness: HarnessId = 'gemini'): BackendSpawn => ({
  id: 'm-1', cwd, argv: ['/usr/bin/gemini'],
  structured: structuredIntentOf({ harness, origin: 'web', ...(prompt ? { prompt } : {}) }, { conversationId: 'offered' }),
})

/** Follow the session's chat; collect every delta. */
function follow(b: ReturnType<typeof withStructured>, id = 'm-1') {
  const got: HarnessChatDelta[] = []
  const ch = b.chatOf!(id)!
  const off = ch.chat.follow({ harness: 'gemini', conversationId: ch.conversationId, sourceRef: 'x' }, 50, d => got.push(d))
  const appended = () => got.flatMap(d => (d.kind === 'append' ? d.turns : []))
  const window = () => (got[0]?.kind === 'window' ? got[0].turns : [])
  return { got, off, appended, window }
}

const prompts = (r: Rig) => readFileSync(r.log, 'utf8').split('\n').filter(Boolean)

describe('structured-replay (pure)', () => {
  test('writeCheck: recorded bytes are replayed, more are live, different is a divergence', () => {
    const c = writeCheck([{ t: 1, w: 'a\n' }, { t: 2, w: 'b\n' }])
    expect(c.take('a\n')).toBe('replayed')
    expect(c.complete()).toBe(false)
    expect(c.take('b\n')).toBe('replayed')
    expect(c.complete()).toBe(true)
    expect(c.take('c\n')).toBe('live')
    const d = writeCheck([{ t: 1, w: 'a\n' }])
    expect(d.take('x\n')).toBe('diverged')
    expect(d.take('a\n')).toBe('diverged')
  })
  test('callsAt keeps the order the calls were made in; parseJsonl drops a torn line', () => {
    const calls = [{ at: 2, t: 1, op: 'prompt' as const, text: 'a' }, { at: 3, t: 2, op: 'cancel' as const }, { at: 2, t: 3, op: 'prompt' as const, text: 'b' }]
    expect(callsAt(calls, 2).map(c => (c.op === 'prompt' ? c.text : c.op))).toEqual(['a', 'b'])
    expect(parseJsonl('{"t":1,"l":"x"}\n{"t":2,"l"', isOutRecord)).toEqual([{ t: 1, l: 'x' }])
  })
})

describe('calls.jsonl carries the caller\'s idempotency key (ADAPTER.LIMITES A3)', () => {
  const rec = (o: object) => JSON.stringify({ at: 1, t: 1, ...o })
  test('a call with a valid key parses and keeps it; one without parses as before; a malformed key is dropped like a torn line', () => {
    const text = [
      rec({ op: 'answer', choice: 1, key: 'call1:t2:1' }), rec({ op: 'prompt', text: 'old' }),
      rec({ op: 'setMode', id: 'plan', key: 'has space' }), rec({ op: 'setModel', id: 'm', key: 7 }), rec({ op: 'cancel', key: 'c.1' }),
    ].join('\n')
    const calls = parseJsonl(text, isReplayCall)
    expect(calls.map(c => c.key)).toEqual(['call1:t2:1', undefined, 'c.1'])
    expect(calls.map(c => c.op)).toEqual(['answer', 'prompt', 'cancel'])
  })
  test('callByKey finds the FIRST call under a key, and nothing for an unknown key', () => {
    const calls = parseJsonl([rec({ op: 'cancel', key: 'k' }), rec({ op: 'setMode', id: 'x', key: 'k' }), rec({ op: 'prompt', text: 'p' })].join('\n'), isReplayCall)
    expect(callByKey(calls, 'k')?.op).toBe('cancel')
    expect(callByKey(calls, 'nope')).toBeUndefined()
  })
  test('DurableStore.callByKey reads the session\'s record: found, absent key, absent session', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'dur-key-'))
    try {
      const store = durableStore(root)
      expect(store.callByKey('s1', 'k')).toBeNull()
      mkdirSync(store.dirOf('s1'), { recursive: true })
      writeFileSync(path.join(store.dirOf('s1'), 'calls.jsonl'), `${rec({ op: 'answer', choice: 2, key: 'k1' })}\n${rec({ op: 'prompt', text: 'p' })}\n{"torn`)
      expect(store.callByKey('s1', 'k1')).toMatchObject({ op: 'answer', choice: 2, key: 'k1' })
      expect(store.callByKey('s1', 'k2')).toBeNull()
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})

describe('a structured session survives a server restart', () => {
  for (const harness of ['claude', 'codex'] as const) {
    test(`${harness}: a CLI-born busy relay created AFTER boot can be adopted and prompted once`, async () => {
      const r = rig()
      const server = r.server({ harness })
      await server.b.reattach() // boot completes BEFORE the CLI creates its relay
      const cli = r.server({ harness })
      await cli.b.spawn(webSpawn(r.root, 'slow-cli-turn', harness))
      await until(() => cli.b.activityOf!('m-1') === 'working')
      ;(r.started[0]!.transport as DurableTransport).detach() // the one-shot CLI exits

      expect((await server.b.list()).some(s => s.id === 'm-1' && s.alive)).toBe(true)
      expect(server.b.isStructured!('m-1')).toBe(true)
      expect(server.b.chatOf!('m-1')).toBeUndefined() // H2, before the send recovers it
      await Promise.all([server.b.reattach(), server.b.reattach()])
      expect(r.started).toHaveLength(2) // one driver at spawn, one recovery, no duplicate recovery
      expect(server.b.chatOf!('m-1')).toBeDefined()
      expect(await server.b.sendText('m-1', 'follow-up')).toBe(true)
      await until(() => prompts(r).includes('follow-up'))
      expect(prompts(r)).toEqual(['slow-cli-turn', 'follow-up'])
      expect(server.base.spawned).toHaveLength(0)
    })

    test(`${harness}: the server ADOPTS a CLI-born relay on its poll, without waiting for a prompt`, async () => {
      const r = rig()
      const server = r.server({ harness })
      await server.b.reattach() // boot
      const cli = r.server({ harness })
      await cli.b.spawn(webSpawn(r.root, 'slow-cli-turn', harness))
      await until(() => cli.b.activityOf!('m-1') === 'working')
      ;(r.started[0]!.transport as DurableTransport).detach() // the one-shot CLI exits

      // Only the fleet poll — no prompt: the row must gain its driver (mode, models, chat, state) by itself.
      await server.b.list()
      await until(() => server.b.chatOf!('m-1') !== undefined, 5000, 'adopted on the poll')
      expect(r.started).toHaveLength(2)
      expect(server.base.spawned).toHaveLength(0)
    })

    test(`${harness}: the server never adopts a relay it is STILL STARTING itself (a fork / reopen in flight)`, async () => {
      const r = rig()
      const server = r.server({ harness })
      await server.b.reattach() // boot: the server adopts from now on
      let done = false
      const spawning = server.b.spawn(webSpawn(r.root, 'slow-cli-turn', harness)).finally(() => { done = true })
      while (!done) { await server.b.list(); await sleep(5) }
      await spawning
      await server.b.list()
      await sleep(200)
      expect(r.started).toHaveLength(1) // one driver: its own start, no adoption from under it
    })

    test(`${harness}: a relay whose driver is another LIVE process is left to it, and a CLI never adopts`, async () => {
      const r = rig()
      const cli = r.server({ harness })
      await cli.b.spawn(webSpawn(r.root, 'slow-cli-turn', harness))
      await until(() => cli.b.activityOf!('m-1') === 'working')
      ;(r.started[0]!.transport as DurableTransport).detach()
      // A process that never called reattach() (a CLI) lists the relay but does not take it.
      const other = r.server({ harness })
      await other.b.list()
      await sleep(200)
      expect(other.b.chatOf!('m-1')).toBeUndefined()
      // The relay names a LIVE driver that is not this process: the server leaves it alone.
      const saved = path.join(r.store.dirOf('m-1'), 'spawn.json')
      writeFileSync(saved, JSON.stringify({ ...JSON.parse(readFileSync(saved, 'utf8')), driverPid: process.ppid }))
      const server = r.server({ harness })
      await server.b.reattach()
      await server.b.list()
      await sleep(200)
      expect(server.b.chatOf!('m-1')).toBeUndefined()
      expect(r.started).toHaveLength(1)
    })

    test(`${harness}: input recorded after the replay snapshot is never delivered twice`, async () => {
      const r = rig()
      const cli = r.server({ harness })
      await cli.b.spawn(webSpawn(r.root, 'slow-cli-turn', harness))
      await until(() => prompts(r).length === 1)
      ;(r.started[0]!.transport as DurableTransport).detach()

      // Force the observed race without a scheduling lottery: replay sees only init, but by
      // the time its fresh driver writes the initial prompt the relay has recorded it too.
      const input = path.join(r.store.dirOf('m-1'), 'in.jsonl')
      const recorded = readFileSync(input, 'utf8')
      expect(recorded.trim().split('\n')).toHaveLength(2)
      const replay = r.store.replay.bind(r.store)
      r.store.replay = id => {
        writeFileSync(input, `${recorded.split('\n')[0]}\n`)
        try { return replay(id) } finally { writeFileSync(input, recorded) }
      }
      const server = r.server({ harness })
      await server.b.reattach()
      expect(r.started).toHaveLength(2)
      expect(server.base.spawned).toHaveLength(0)
      expect(await server.b.sendText('m-1', 'follow-up')).toBe(true)
      await until(() => prompts(r).includes('follow-up'))
      expect(prompts(r)).toEqual(['slow-cli-turn', 'follow-up'])
    })
  }

  // INCIDENTE.SERVER 06/12 — an abandoned re-attach leaves the child running. A start that finishes LATE launches
  // through the detached transport, and the driver's dispose() then kills: that must never reach the live relay.
  test('a late start after an abandoned re-attach cannot kill or relaunch the live child', async () => {
    const r = rig()
    const cli = r.server({ harness: 'gemini' })
    await cli.b.spawn(webSpawn(r.root, 'slow-cli-turn', 'gemini'))
    await until(() => prompts(r).length === 1)
    ;(r.started[0]!.transport as DurableTransport).detach()
    const rt = r.store.replay('m-1')!
    const dir = r.store.dirOf('m-1')
    // Generation 0 lives in the session dir itself, later ones in `g<k>`.
    const launches = () => ['', ...readdirSync(dir).filter(n => /^g\d+$/.test(n))].filter(n => existsSync(path.join(dir, n, 'launch.json')))
    const gens = launches()
    const spec = JSON.parse(readFileSync(path.join(dir, 'launch.json'), 'utf8')) as { bin: string; args: string[]; cwd: string; env?: Record<string, string> }
    rt.detach() // the abandonment
    const pipe = rt.launch(spec.bin, spec.args, spec.cwd, spec.env)
    pipe.write('late write\n')
    pipe.kill() // what the late driver's dispose() does
    await sleep(150)
    expect(existsSync(path.join(dir, 'killed'))).toBe(false)
    expect(r.store.isAlive('m-1')).toBe(true)
    // …and nothing more was launched beside it.
    expect(launches()).toEqual(gens)
    expect(prompts(r)).toEqual(['slow-cli-turn'])
  })

  // INCIDENTE.SERVER 06/12 (r3, P1) — ABANDONING a replay settles everything the transport waits on, locally. The driver
  // stopped consuming a line, so the replay sits in its "wait for the driver to read it" loop; before, that loop spun on
  // setImmediate forever and `done`/`exited` never settled. Nothing may reach the child while it is settled.
  async function stuckReplay(r: Rig) {
    const cli = r.server({ harness: 'gemini' })
    await cli.b.spawn(webSpawn(r.root, 'slow-cli-turn', 'gemini'))
    await until(() => prompts(r).length === 1)
    ;(r.started[0]!.transport as DurableTransport).detach()
    const rt = r.store.replay('m-1')!
    const dir = r.store.dirOf('m-1')
    const spec = JSON.parse(readFileSync(path.join(dir, 'launch.json'), 'utf8')) as { bin: string; args: string[]; cwd: string; env?: Record<string, string> }
    return { rt, dir, spec }
  }
  const settled = async <T>(p: Promise<T>, ms = 1000): Promise<T | 'pending'> => Promise.race([p, sleep(ms).then(() => 'pending' as const)])

  test('an abandoned replay whose driver stopped consuming ends its loop, settles done/exited/source, and leaves no immediate running', async () => {
    const r = rig()
    const { rt, dir, spec } = await stuckReplay(r)
    const pipe = rt.launch(spec.bin, spec.args, spec.cwd, spec.env)
    rt.bind({ prompt: () => true, answer: () => true, cancel() {}, dispose() {} } as unknown as StructuredSession)
    const it = pipe.source[Symbol.asyncIterator]()
    await it.next() // the driver reads ONE line, then never asks for another
    await sleep(100)
    expect(await settled(rt.done, 100)).toBe('pending') // the replay is stuck waiting for the driver

    const realImmediate = globalThis.setImmediate
    let spins = 0
    globalThis.setImmediate = ((...a: Parameters<typeof setImmediate>) => { spins++; return realImmediate(...a) }) as typeof setImmediate
    try {
      rt.detach() // the abandonment
      expect(await settled(rt.done)).toEqual({ ok: false, why: expect.stringContaining('abandoned') })
      expect(await settled(pipe.exited)).toBeNull()
      // The reader is released too: whatever was already buffered drains, then the source ends.
      const drained = await settled((async () => { for (;;) { const n = await it.next(); if (n.done) return true } })())
      expect(drained).toBe(true)
      await sleep(50)
      const after = spins
      await sleep(200)
      expect(spins - after).toBe(0) // no immediate()/timer-driven loop is still scheduling
    } finally { globalThis.setImmediate = realImmediate }
    // And the child heard nothing.
    expect(existsSync(path.join(dir, 'killed'))).toBe(false)
    expect(r.store.isAlive('m-1')).toBe(true)
    expect(prompts(r)).toEqual(['slow-cli-turn'])
  })

  // OPENCODE.READOCAO-TRAVA — the other way into the same settlement: the replay FAILS by itself (here a write the original did
  // not make, on a generation already connected to the live relay). No `detach()`: `fail()` alone must settle the driver's side.
  test('a divergence on a connected replay settles exited and source, and no later write or kill reaches the child', async () => {
    const r = rig()
    const { rt, dir, spec } = await stuckReplay(r)
    const pipe = rt.launch(spec.bin, spec.args, spec.cwd, spec.env)
    rt.bind({ prompt: () => true, answer: () => true, cancel() {}, dispose() {} } as unknown as StructuredSession)
    const it = pipe.source[Symbol.asyncIterator]()
    await it.next()
    await sleep(100) // the relay connection is up
    const prompt = (text: string) => `${JSON.stringify({ id: 99, method: 'prompt', text })}\n`
    pipe.write(prompt('diverged'))
    expect(await settled(rt.done)).toEqual({ ok: false, why: expect.stringContaining('wrote something the original did not') })
    expect(await settled(pipe.exited)).toBeNull()
    const drained = await settled((async () => { for (;;) { const n = await it.next(); if (n.done) return true } })())
    expect(drained).toBe(true)
    pipe.write(prompt('after-divergence'))
    pipe.kill() // what the refused driver's dispose() does
    await sleep(200)
    expect(existsSync(path.join(dir, 'killed'))).toBe(false)
    expect(r.store.isAlive('m-1')).toBe(true)
    expect(prompts(r)).toEqual(['slow-cli-turn'])
  })

  test('an abandoned replay still waiting for its driver session settles at once (no 5 s nap left behind)', async () => {
    const r = rig()
    const { rt } = await stuckReplay(r)
    // No `bind`: the replay waits for the session that will never come.
    rt.detach()
    const t0 = Date.now()
    expect((await settled(rt.done, 1500))).toMatchObject({ ok: false })
    expect(Date.now() - t0).toBeLessThan(1000)
  })

  // A pipe obtained BEFORE the detach and killed AFTER it (the driver's own dispose() of a late start) never reaches the child.
  test('kill on a pipe obtained before detach, called after, does not reach the child (create and replay transports)', async () => {
    const r = rig()
    const cli = r.server({ harness: 'gemini' })
    await cli.b.spawn(webSpawn(r.root, 'slow-cli-turn', 'gemini'))
    await until(() => prompts(r).length === 1)
    const dir = r.store.dirOf('m-1')
    const created = r.started[0]!.transport as DurableTransport
    created.detach()
    // The create-side pipe's kill, after the server "went away".
    const spec = JSON.parse(readFileSync(path.join(dir, 'launch.json'), 'utf8')) as { bin: string; args: string[]; cwd: string; env?: Record<string, string> }
    const rt = r.store.replay('m-1')!
    const pipe = rt.launch(spec.bin, spec.args, spec.cwd, spec.env)
    rt.detach()
    pipe.kill()
    await sleep(150)
    expect(existsSync(path.join(dir, 'killed'))).toBe(false)
    expect(r.store.isAlive('m-1')).toBe(true)

    // A fresh store transport (a new session in its own directory): detach, then kill the pipe taken before it.
    const other = r.store.create('m-2', { v: 1, harness: 'gemini', spawn: r.started[0]! as never, backend: { id: 'm-2', cwd: r.root } })
    const p2 = other.launch('bun', ['run', AGENT], r.root, { AGENT_LOG: r.log })
    await until(() => existsSync(path.join(r.store.dirOf('m-2'), 'relay.pid')), 5000, 'second relay')
    other.detach()
    p2.kill()
    await sleep(150)
    expect(existsSync(path.join(r.store.dirOf('m-2'), 'killed'))).toBe(false)
    expect(r.store.running!('m-2')).toBe(true)
  })

  // A start that only resolves AFTER the abandonment launches through the abandoned transport and dispose()s: nothing reaches the relay.
  test('a driver start that resolves only after the backend abandoned the re-attach cannot kill or write to the live child', async () => {
    const r = rig()
    const cli = r.server({ harness: 'gemini' })
    await cli.b.spawn(webSpawn(r.root, 'slow-cli-turn', 'gemini'))
    await until(() => prompts(r).length === 1)
    ;(r.started[0]!.transport as DurableTransport).detach()
    const dir = r.store.dirOf('m-1')
    let release!: () => void
    const gate = new Promise<void>(res => { release = res })
    let disposed = 0
    const late: StructuredDriver = {
      id: 'acp', status: 'ready', harnesses: ['gemini'], note: 'late', declares: () => DECL,
      async start(req) {
        await gate
        const pipe = req.transport!.launch('bun', ['run', AGENT], req.cwd, { AGENT_LOG: r.log })
        pipe.write('late write\n')
        return { ok: true, session: { dispose() { disposed++; pipe.kill() }, onExit: () => () => {} } as unknown as StructuredSession }
      },
    }
    const outcomes: Array<{ ok: boolean }> = []
    const server = withStructured(fakeBase(), {
      structured: async () => structuredRegistry([late]), acp: async () => null, allowed: async () => [], flagOn: () => true, durable: r.store,
      conversationOf: async () => 'conv-fake-1', reattachDeadlineMs: 100, reattachListWaitMs: 20, onReattach: (_id, o) => outcomes.push(o),
    })
    await server.reattach!() // abandoned at the deadline, the start still gated
    expect(outcomes).toEqual([expect.objectContaining({ ok: false, resumed: false })])
    release()
    await until(() => disposed === 1, 3000, 'the late session to be disposed')
    await sleep(200)
    expect(existsSync(path.join(dir, 'killed'))).toBe(false)
    expect(r.store.isAlive('m-1')).toBe(true)
    expect(prompts(r)).toEqual(['slow-cli-turn'])
  })

  test('pending permission cards survive restart and remain answerable for every structured harness', async () => {
    for (const harness of ['claude', 'codex', 'gemini', 'kimi'] as HarnessId[]) {
      const r = rig()
      const A = r.server({ harness })
      await A.b.spawn(webSpawn(r.root, undefined, harness))
      expect(await A.b.sendText('m-1', 'approval')).toBe(true)
      await until(() => A.b.activityOf!('m-1') === 'waiting-approval', 5000, `${harness} approval`)
      expect(A.b.attentionOf!('m-1')).toMatchObject({ kind: 'permission', requestId: 'request-1' })

      ;(r.started[0]!.transport as DurableTransport).detach()
      await sleep(100)
      const B = r.server({ harness })
      await B.b.reattach()
      await until(() => B.b.activityOf!('m-1') === 'waiting-approval', 5000, `${harness} replayed approval`)
      expect(B.b.attentionOf!('m-1')).toMatchObject({ kind: 'permission', requestId: 'request-1' })
      expect(await B.b.answer!('m-1', { requestId: 'request-1', choice: 1 })).toBe(true)
      const b = follow(B.b)
      await until(() => b.appended().some(t => t.text === 'approved'), 5000, `${harness} answer`)
      expect(prompts(r)).toEqual(['approval'])
    }
  }, 60000)

  test('restart while IDLE: the row stays live, the chat continues, nothing is lost or repeated', async () => {
    const r = rig()
    const A = r.server()
    await A.b.spawn(webSpawn(r.root, 'one'))
    expect(A.base.spawned).toHaveLength(0) // structured, not tmux
    expect(r.store.isAlive('m-1')).toBe(true)
    const a = follow(A.b)
    const seen = () => [...a.window(), ...a.appended()]
    await until(() => seen().length >= 2, 5000, 'first turn')
    expect(seen().map(t => t.text)).toEqual(['one', 'echo:one'])

    // The server goes away: its connection drops, the child keeps running under the relay.
    ;(r.started[0]!.transport as DurableTransport).detach()
    await sleep(100)

    const B = r.server()
    // Before the re-attach, any process lists the row as running (never `lost`).
    expect((await B.b.list()).find(s => s.id === 'm-1')?.alive).toBe(true)
    await B.b.reattach()
    expect(B.base.spawned).toHaveLength(0) // no fallback
    expect(B.b.structuredSessions().map(s => s.id)).toEqual(['m-1'])
    const b = follow(B.b)
    expect(b.window().map(t => t.text)).toEqual(['one', 'echo:one'])
    // The rebuilt turns keep their ORIGINAL timestamps (the pipe's clock), not the re-attach's.
    // (within the relay's own stamping of the line — milliseconds — never the 100+ ms later re-attach).
    const ms = (t: EngineChatTurn) => Date.parse(t.at ?? '')
    b.window().forEach((t, i) => expect(Math.abs(ms(t) - ms(seen()[i]!))).toBeLessThan(50))
    expect(await B.b.sendText('m-1', 'two')).toBe(true)
    await until(() => b.appended().length >= 2, 5000, 'second turn')
    expect(b.appended().map(t => t.text)).toEqual(['two', 'echo:two'])
    expect(prompts(r)).toEqual(['one', 'two']) // each prompt reached the agent exactly once
  }, 20000)

  test('restart MID-TURN: the reply streamed while the server was down arrives once, whole', async () => {
    const r = rig()
    const A = r.server()
    await A.b.spawn(webSpawn(r.root))
    const a = follow(A.b)
    expect(await A.b.sendText('m-1', 'slow-1')).toBe(true)
    await until(() => a.got.some(d => d.kind === 'live'), 5000, 'first chunk')
    ;(r.started[0]!.transport as DurableTransport).detach()
    await sleep(1100) // the agent finishes its turn while nobody is listening

    const B = r.server()
    await B.b.reattach()
    const b = follow(B.b)
    expect(b.window().map(t => t.text)).toEqual(['slow-1', 'c0 c1 c2 c3 c4 c5 c6 c7 c8 c9 '])
    expect(B.b.activityOf!('m-1')).toBe('waiting')
    expect(await B.b.sendText('m-1', 'after')).toBe(true)
    await until(() => b.appended().length >= 2, 5000, 'next turn')
    expect(b.appended().map(t => t.text)).toEqual(['after', 'echo:after'])
    expect(prompts(r)).toEqual(['slow-1', 'after'])
  }, 20000)

  test('re-attach WHILE the turn is still streaming: the rest arrives live, the turn is appended once', async () => {
    const r = rig()
    const A = r.server()
    await A.b.spawn(webSpawn(r.root))
    const a = follow(A.b)
    A.b.sendText('m-1', 'slow-2')
    await until(() => a.got.some(d => d.kind === 'live'), 5000, 'first chunk')
    ;(r.started[0]!.transport as DurableTransport).detach()

    const B = r.server()
    await B.b.reattach()
    const b = follow(B.b)
    expect(b.window().map(t => t.text)).toEqual(['slow-2']) // the turn is in flight
    expect(B.b.activityOf!('m-1')).toBe('working')
    await until(() => b.appended().length >= 1, 5000, 'the turn to end')
    expect(b.appended().map(t => t.text)).toEqual(['c0 c1 c2 c3 c4 c5 c6 c7 c8 c9 '])
    await sleep(200)
    expect(b.appended()).toHaveLength(1)
    expect(prompts(r)).toEqual(['slow-2'])
  }, 20000)

  test('the relay OUTLIVES the process that started it (SIGKILL, no cleanup), and is taken back', async () => {
    const r = rig()
    const creator = path.join(import.meta.dir, 'fixtures', 'structured-creator.ts')
    const p = Bun.spawn([process.execPath, 'run', creator, r.store.root, AGENT, r.log, r.root], { stdout: 'ignore', stderr: 'ignore' })
    const code = await p.exited
    expect(p.signalCode).toBe('SIGKILL')
    expect(code).not.toBe(0)
    expect(r.store.isAlive('m-1')).toBe(true)
    const B = r.server()
    await B.b.reattach()
    expect(B.b.structuredSessions().map(s => s.id)).toEqual(['m-1'])
    // The re-created driver's first write (init) goes past the empty record: it is live, and answered.
    await until(() => B.b.activityOf!('m-1') === 'waiting', 5000, 'the session to open')
    expect(await B.b.sendText('m-1', 'hello')).toBe(true)
    const b = follow(B.b)
    await until(() => [...b.window(), ...b.appended()].length >= 2, 5000, 'the turn')
    expect(prompts(r)).toEqual(['hello'])
  }, 20000)

  test('two restarts in a row: the record accumulates and still replays exactly', async () => {
    const r = rig()
    const A = r.server()
    await A.b.spawn(webSpawn(r.root, 'one'))
    await until(() => prompts(r).length === 1)
    await sleep(200)
    ;(r.started[0]!.transport as DurableTransport).detach()
    const B = r.server()
    await B.b.reattach()
    expect(await B.b.sendText('m-1', 'two')).toBe(true)
    await until(() => prompts(r).length === 2)
    await sleep(200)
    ;(r.started[1]!.transport as DurableTransport).detach()
    const C = r.server()
    await C.b.reattach()
    expect(C.base.spawned).toHaveLength(0)
    expect(follow(C.b).window().map(t => t.text)).toEqual(['one', 'echo:one', 'two', 'echo:two'])
    expect(prompts(r)).toEqual(['one', 'two'])
  }, 20000)

  test('a replay that does not reproduce the original comes back STRUCTURED by the conversation-id resume (FALLBACK.STRUCTURED)', async () => {
    const r = rig()
    const A = r.server()
    await A.b.spawn(webSpawn(r.root, 'one'))
    await until(() => prompts(r).length === 1)
    await sleep(200)
    ;(r.started[0]!.transport as DurableTransport).detach()
    // Tamper with what the relay says it delivered.
    const inPath = path.join(r.store.dirOf('m-1'), 'in.jsonl')
    writeFileSync(inPath, readFileSync(inPath, 'utf8').replace('"one', '"ONE'))
    const B = r.server()
    await B.b.reattach()
    // the old child was ended, and the same conversation is driven again — structured, under the same id
    expect(B.base.spawned).toHaveLength(0)
    expect(B.b.structuredSessions().map(s => s.id)).toEqual(['m-1'])
    expect(r.started.at(-1)).toMatchObject({ id: 'm-1', resumeId: 'conv-fake-1' })
    expect(r.started.at(-1)!.initialPrompt).toBeUndefined()
  }, 20000)
})

describe('open in terminal, kill, and the flag', () => {
  for (const inherited of [false, true]) test(`a ${inherited ? 'previously local' : 'public'} session retains its terminal restriction through durable recovery`, async () => {
    const r = rig()
    const A = r.server()
    await A.b.spawn({ ...webSpawn(r.root, 'one'), localShell: inherited ? undefined : false })
    await until(() => prompts(r).length === 1)
    const B = r.server({ flagOn: false })
    if (inherited) expect(B.b.requireStructured!('m-1')).toBe(true)
    expect(r.store.saved('m-1')?.backend.localShell).toBe(false)
    expect(await B.b.toTerminal('m-1')).toMatchObject({ ok: false })
    expect(B.base.spawned).toHaveLength(0)
    await sleep(200)
    ;(r.started[0]!.transport as DurableTransport).detach()
    const inPath = path.join(r.store.dirOf('m-1'), 'in.jsonl')
    writeFileSync(inPath, readFileSync(inPath, 'utf8').replace('"one', '"ONE'))
    await B.b.reattach()
    expect(B.b.structuredSessions()).toHaveLength(0)
    expect(B.base.spawned).toHaveLength(0)
  }, 20_000)

  // N1 (QA r5): `requireStructured` must refuse a record another server root owns, and must not rewrite it.
  // Without the `foreign(id)` guard a public server could stamp (and re-write) a record it does not own.
  test('requireStructured refuses a record owned by ANOTHER root and leaves its bytes alone', async () => {
    const r = rig()
    const A = r.server()
    await A.b.spawn({ ...webSpawn(r.root, 'one'), localShell: undefined })
    await until(() => prompts(r).length === 1)
    const savedPath = path.join(r.store.dirOf('m-1'), 'spawn.json')
    const before = readFileSync(savedPath, 'utf8')
    expect(r.store.saved('m-1')?.backend.localShell).toBeUndefined()
    writeFileSync(path.join(r.store.dirOf('m-1'), 'owner.json'), JSON.stringify({ root: path.join(r.root, 'another-server-root'), born: 1 }))
    expect(r.store.requireStructured!('m-1')).toBe(false)
    expect(readFileSync(savedPath, 'utf8')).toBe(before)
    expect(r.store.saved('m-1')?.backend.localShell).toBeUndefined()
    // The same record, when the stamp is ours again, is stamped and the answer is true (the guard is the ONLY difference).
    writeFileSync(path.join(r.store.dirOf('m-1'), 'owner.json'), JSON.stringify({ root: realpathSync(r.store.root), born: 1 }))
    expect(r.store.requireStructured!('m-1')).toBe(true)
    expect(r.store.saved('m-1')?.backend.localShell).toBe(false)
  }, 20_000)

  for (const extra of [false, true]) test(`another process opens in TUI with ${extra ? 'extra' : 'default'} account isolation`, async () => {
    const r = rig()
    const owner = r.server()
    const isolation = extra ? { env: { GEMINI_CLI_HOME: '/accounts/extra' } } : { unsetEnv: ['GEMINI_CLI_HOME'] }
    await owner.b.spawn({ ...webSpawn(r.root, 'one'), ...isolation })
    await until(() => prompts(r).length === 1)
    const cli = r.server()
    expect(await cli.b.toTerminal('m-1')).toEqual({ ok: true })
    expect(cli.base.spawned).toEqual([{ id: 'm-1', cwd: r.root, argv: ['gemini', '--resume', 'conv-fake-1'], ...isolation }])
  }, 20000)

  test('toTerminal ends the child, then resumes the SAME conversation as a TUI under the same id', async () => {
    const r = rig()
    const A = r.server()
    await A.b.spawn(webSpawn(r.root, 'one'))
    await until(() => prompts(r).length === 1)
    expect(await A.b.toTerminal('m-1')).toEqual({ ok: true })
    expect(r.store.isAlive('m-1')).toBe(false)
    expect(A.base.spawned).toEqual([{ id: 'm-1', cwd: r.root, argv: ['gemini', '--resume', 'conv-fake-1'] }])
    expect(A.b.structuredSessions()).toHaveLength(0)
    expect(A.b.attachCommand('m-1')).toEqual(['tmux', 'attach', '-t', 'm-1'])
    await sleep(200)
    expect(A.base.spawned).toHaveLength(1) // the ended child caused no fallback of its own
    expect(await A.b.toTerminal('m-1')).toEqual({ ok: false, why: 'not-structured' })
  }, 20000)

  test('isStructured is true while the child runs — here or in another process — and false after the switch', async () => {
    const r = rig()
    const owner = r.server()
    await owner.b.spawn(webSpawn(r.root, 'one'))
    await until(() => prompts(r).length === 1)
    expect(owner.b.isStructured!('m-1')).toBe(true)
    expect(r.server().b.isStructured!('m-1')).toBe(true) // a process that does not drive it still sees it run
    expect(owner.b.isStructured!('nobody')).toBe(false)
    expect(await owner.b.toTerminal('m-1')).toEqual({ ok: true })
    expect(owner.b.isStructured!('m-1')).toBe(false) // a TUI now
  }, 20000)

  test('toTerminal from ANOTHER process (one that does not drive the session) — the owner does not fall back', async () => {
    const r = rig()
    const owner = r.server()
    await owner.b.spawn(webSpawn(r.root, 'one'))
    await until(() => prompts(r).length === 1)
    const cli = r.server() // a one-shot `agentop session attach`
    expect(await cli.b.toTerminal('m-1')).toEqual({ ok: true })
    expect(cli.base.spawned.map(s => s.argv)).toEqual([['gemini', '--resume', 'conv-fake-1']])
    await sleep(300)
    expect(owner.base.spawned).toHaveLength(0)
    expect(owner.b.structuredSessions()).toHaveLength(0)
  }, 20000)

  test('kill ends the relay and its child and leaves nothing on disk — no fallback', async () => {
    const r = rig()
    const A = r.server()
    await A.b.spawn(webSpawn(r.root, 'one'))
    await until(() => prompts(r).length === 1)
    expect(await A.b.kill('m-1')).toBe(true)
    expect(r.store.isAlive('m-1')).toBe(false)
    expect(existsSync(r.store.dirOf('m-1'))).toBe(false)
    await sleep(200)
    expect(A.base.spawned).toHaveLength(0)
  }, 20000)

  test('flag OFF: the web spawn is tmux, byte for byte, and no relay is started', async () => {
    const r = rig()
    const A = r.server({ flagOn: false })
    const req = webSpawn(r.root, 'one')
    await A.b.spawn(req)
    expect(A.base.spawned).toEqual([req])
    expect(r.started).toHaveLength(0)
    expect(r.store.alive()).toEqual([])
    await A.b.reattach() // nothing to take back
    expect(A.b.structuredSessions()).toHaveLength(0)
  }, 20000)
})

// INCIDENTE.P4 — the replay's abandonable sleep. Timers are observed through a spy on setTimeout/clearTimeout, so a
// sleep that merely RESOLVES but leaves its timer ticking is caught too.
describe('createNap — the abandonable sleep', () => {
  // The test's own timers must not pass through the spy.
  const realSetTimeout = globalThis.setTimeout
  const later = (ms: number) => new Promise<void>(r => { realSetTimeout(r, ms) })
  function spyTimers() {
    const realSet = globalThis.setTimeout
    const realClear = globalThis.clearTimeout
    const live = new Set<unknown>()
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...a: unknown[]) => { const t = realSet(() => { live.delete(t); fn() }, ms, ...a); live.add(t); return t }) as unknown as typeof setTimeout
    globalThis.clearTimeout = ((t: unknown) => { live.delete(t); realClear(t as ReturnType<typeof setTimeout>) }) as typeof clearTimeout
    return { live, restore: () => { globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear } }
  }

  test('a sleep in flight when the abandonment comes ends at once and its timer is cleared (every pending one, from ONE flush)', async () => {
    const spy = spyTimers()
    try {
      const n = createNap()
      const woke: number[] = []
      const sleeps = [60_000, 60_000, 5].map((ms, i) => n.nap(ms).then(() => { woke.push(i) }))
      expect(spy.live.size).toBe(3)
      n.abandon()
      await Promise.race([Promise.all(sleeps), later(500)])
      expect(woke.sort()).toEqual([0, 1, 2])
      expect(spy.live.size).toBe(0) // no 60 s timer left ticking behind the abandonment
    } finally { spy.restore() }
  })

  test('a sleep asked for AFTER the abandonment resolves at once and never starts a timer', async () => {
    const spy = spyTimers()
    try {
      const n = createNap()
      n.abandon()
      const t0 = Date.now()
      const done = await Promise.race([n.nap(60_000).then(() => 'woke' as const), later(300).then(() => 'stuck' as const)])
      expect(done).toBe('woke')
      expect(Date.now() - t0).toBeLessThan(250)
      expect([...spy.live].length).toBeLessThanOrEqual(0)
    } finally { spy.restore() }
  })

  test('without an abandonment it sleeps its time and then settles, leaving nothing behind', async () => {
    const spy = spyTimers()
    try {
      const n = createNap()
      await n.nap(15)
      expect(spy.live.size).toBe(0)
    } finally { spy.restore() }
  })
})

// OPENCODE.READOCAO-TRAVA (06/12) — the recorded launch of an OpenCode/Hermes child carries the provider config the HOST merged into
// `OPENCODE_CONFIG_CONTENT`; the launch a re-created driver asks for does not. Only that key is left out of the comparison.
describe('driverEnvOf — the env the driver asked for, without the key the host merges', () => {
  const env = { AGENTOP_MANAGED_ID: 'm-1', OPENCODE_CONFIG_CONTENT: '{"provider":{}}', OTHER: 'x' }
  test('opencode and hermes: the host-merged key is left out, every other variable stays', () => {
    for (const h of ['opencode', 'hermes']) expect(driverEnvOf(env, h)).toEqual({ AGENTOP_MANAGED_ID: 'm-1', OTHER: 'x' })
  })
  test('a harness with no provider env keeps its whole env, and an absent env is empty', () => {
    expect(driverEnvOf(env, 'claude')).toEqual(env)
    expect(driverEnvOf(undefined, 'opencode')).toEqual({})
  })
  test('a different session id still differs', () => {
    expect(JSON.stringify(driverEnvOf({ ...env, AGENTOP_MANAGED_ID: 'm-2' }, 'opencode'))).not.toBe(JSON.stringify(driverEnvOf(env, 'opencode')))
  })
})
