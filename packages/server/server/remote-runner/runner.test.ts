import { describe, expect, test } from 'bun:test'
import { CloudError } from './cloud-http'
import { LeaseEndedError } from './lease'
import { createTurnWatcher, runRemote, type FleetView, type RunnerConfig, type RunnerPorts } from './runner'

const MIN = 60_000
const cfg = (o: Partial<RunnerConfig> = {}): RunnerConfig => ({ sessionId: 'rs_1', executionId: 'ex_1', workspaceId: 'ws_1', projectId: 'proj', harness: 'claude', resume: false, tickMs: 30_000, heartbeatMs: 10 * MIN, ...o })

/** A fake machine: a clock the sleeps advance, a scripted fleet, and a record of every effect. */
type Script = (t: number) => { state: string | null; children?: string[]; cpu?: number; viewers?: number; /** A 2xx model call through the relay at this tick; default: only while `working` (a real turn calls the model). */ model?: boolean }
function fake(script: Script, o: { failCheckpoint?: number; failCommitted?: number; leaseOverAt?: number; signalAt?: number; suspendingAt?: number; commitThrows?: (n: number) => Error | null; history?: () => void } = {}) {
  const finals: { seq: number; final: boolean }[] = []
  let commitCalls = 0
  let t = 0
  const calls: string[] = []
  let fails = o.failCheckpoint ?? 0
  let commitFails = o.failCommitted ?? 0
  let lostSeen: (readonly string[] | undefined)[] = []
  let lastModel: number | null = null
  let interrupted = false
  const ports: RunnerPorts = {
    oomKilled: null, untilSignal: null,
    lastModelCallAt: () => { const s = script(t); if (s.model ?? s.state === 'working') lastModel = t; return lastModel },
    now: () => t, sleep: async ms => { t += ms }, alive: () => t < (o.signalAt ?? 300 * MIN), signalled: () => o.signalAt !== undefined && t >= o.signalAt,
    prepareWorkspace: async resume => { calls.push(`workspace:${resume ? 'resume' : 'new'}`); return { baseCommit: 'abc', resumeRef: resume ? 'conv-1' : null, nextSeq: resume ? 4 : 1 } },
    startTunnel: async () => { calls.push('tunnel:up'); return { stop: () => calls.push('tunnel:down'), viewers: () => script(t).viewers ?? 1 } },
    openSession: async i => { calls.push(`open:${i.harness}:${i.mode}`); return { ok: true, sessionId: 's' } },
    resumeSession: async (ref, mode) => { calls.push(`resume:${ref}:${mode}`); return { ok: true, sessionId: 's' } },
    // An interrupted harness waits (RN.9 F5): a suspension or SIGTERM mid-turn stops it before the checkpoint.
    interrupt: async () => { interrupted = true; return true },
    fleet: async () => { const s = script(t); return s.state ? ({ sessionId: 's', state: interrupted ? 'waiting' : s.state, conversationId: 'conv-1' } as FleetView) : null },
    measure: async () => { const s = script(t); return { treeCpu: s.cpu ?? 0, totalCpu: (s.cpu ?? 0) + 0.01, children: s.children ?? [] } },
    heartbeat: async () => (o.leaseOverAt !== undefined && t >= o.leaseOverAt ? 'lease_over' : o.suspendingAt !== undefined && t >= o.suspendingAt ? 'suspending' : 'ok'),
    checkpoint: async (seq, lost) => { if (fails > 0) { fails--; throw new Error('too-large') } calls.push(`checkpoint:${seq}`); lostSeen.push(lost); return { seq, sha256: 'h', size: 1, checkpointId: 'c', excluded: [], lost: [...(lost ?? [])] } },
    committed: async (r, opt) => { const bad = o.commitThrows?.(++commitCalls); if (bad) throw bad; finals.push({ seq: r.seq, final: opt?.final === true }); if (!calls.includes(`checkpoint:${r.seq}`)) calls.push(`BAD:committed-before-checkpoint:${r.seq}`); if (commitFails > 0) { commitFails--; throw new Error('hub down') } calls.push(`committed:${r.seq}`) },
    history: async () => { calls.push('history'); o.history?.() },
    log: l => calls.push(`log:${l}`),
  }
  return { ports, calls, now: () => t, lostSeen, finals }
}

describe('turn watcher', () => {
  test('working → waiting counts once, only after two consecutive waiting polls', () => {
    const w = createTurnWatcher()
    expect([null, 'working', 'waiting', 'waiting', 'waiting'].map(s => w.observe(s))).toEqual([false, false, false, true, false])
  })
  test('a one-poll flicker is not a turn', () => {
    const w = createTurnWatcher()
    expect(['working', 'waiting', 'working', 'waiting', 'working'].map(s => w.observe(s))).toEqual([false, false, false, false, false])
  })
})

describe('runRemote', () => {
  test('opens the requested session with the mode, checkpoints at the end of the turn, and suspends after 5 quiet minutes', async () => {
    const f = fake(t => ({ state: t < 3 * MIN ? 'working' : 'waiting' }))
    const exit = await runRemote(cfg({ initial: { harness: 'claude', mode: 'accept-edits' } }), f.ports)
    expect(exit).toMatchObject({ kind: 'suspended', reason: 'quiet' })
    expect(f.calls.slice(0, 3)).toEqual(['workspace:new', 'tunnel:up', 'open:claude:accept-edits'])
    const i = f.calls.indexOf('checkpoint:1')
    expect(i).toBeGreaterThan(0)
    expect(f.calls[i + 1]).toBe('committed:1')
    // the turn ended at 3 min; quiet from then → suspended ~5 min later (checkpoint 2), committed before the tunnel goes down
    expect(f.calls.indexOf('checkpoint:2')).toBeGreaterThan(i)
    expect(f.calls.indexOf('committed:2')).toBeLessThan(f.calls.indexOf('tunnel:down'))
    expect(f.now()).toBeGreaterThanOrEqual(8 * MIN); expect(f.now()).toBeLessThan(9 * MIN)
  })
  test('bypass is refused before anything starts', async () => {
    const f = fake(() => ({ state: 'waiting' }))
    expect(await runRemote(cfg({ initial: { harness: 'claude', mode: 'bypass' } }), f.ports)).toEqual({ kind: 'refused', reason: 'bypass_refused' })
    expect(f.calls).toEqual([])
  })
  test('`bun test` in the background prevents the suspension', async () => {
    const f = fake(t => ({ state: 'waiting', children: t < 100 * MIN ? ['bun test'] : [], viewers: 1 }))
    const exit = await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
    expect(exit.kind).toBe('suspended')
    expect(f.now()).toBeGreaterThanOrEqual(105 * MIN) // only once the test run ended, plus 5 quiet minutes
  })
  test('the 60-minute exception suspends a WAITING harness with a background process and no viewer, and says what is lost', async () => {
    const f = fake(() => ({ state: 'waiting', children: ['bun run dev'], viewers: 0 }))
    const exit = await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
    expect(exit).toMatchObject({ kind: 'suspended', reason: 'hard', lost: ['bun run dev'] })
    expect(f.now()).toBeGreaterThanOrEqual(60 * MIN)
    expect(f.calls).toContain('committed:1')
  })
  test('a turn that is still WORKING after 60 minutes with no viewer is never suspended', async () => {
    const f = fake(t => ({ state: 'working', children: t < 200 * MIN ? ['bun run dev'] : [], viewers: 0 }))
    const exit = await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
    expect(exit).toEqual({ kind: 'stopped' }) // the fake clock ran out (300 min) with the harness busy the whole time
    expect(f.calls.some(c => c.startsWith('checkpoint'))).toBe(false)
  })
  test('a WORKING turn with no background process and no viewer is not suspended either', async () => {
    const f = fake(() => ({ state: 'working', viewers: 0 }))
    expect(await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)).toEqual({ kind: 'stopped' })
  })
  test('`committed` is told only for a checkpoint that already landed — at the end of a turn AND on suspension', async () => {
    const f = fake(t => ({ state: t < 3 * MIN ? 'working' : 'waiting' }))
    await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
    expect(f.calls.filter(c => c.startsWith('BAD'))).toEqual([])
    for (const n of [1, 2]) { expect(f.calls.indexOf(`checkpoint:${n}`)).toBeGreaterThan(-1); expect(f.calls.indexOf(`committed:${n}`)).toBeGreaterThan(f.calls.indexOf(`checkpoint:${n}`)) }
    const h = fake(() => ({ state: 'waiting', children: ['bun run dev'], viewers: 0 }))
    await runRemote(cfg({ initial: { harness: 'claude' } }), h.ports)
    expect(h.calls.filter(c => c.startsWith('BAD'))).toEqual([])
  })
  test('a failed suspension keeps the run going and tries again later', async () => {
    const f = fake(() => ({ state: 'waiting' }), { failCheckpoint: 1 })
    const exit = await runRemote(cfg({ initial: { harness: 'claude' }, retryAfterFailMs: 2 * MIN }), f.ports)
    expect(exit.kind).toBe('suspended')
    expect(f.calls.some(c => c.startsWith('log:suspension failed'))).toBe(true)
    expect(f.now()).toBeGreaterThanOrEqual(7 * MIN) // tried again only after the hold-off
  })
  test('a lease that is over ends the run with nothing written', async () => {
    const f = fake(() => ({ state: 'working' }), { leaseOverAt: 12 * MIN })
    const exit = await runRemote(cfg({ initial: { harness: 'claude' }, heartbeatMs: MIN }), f.ports)
    expect(exit).toEqual({ kind: 'lease_over' })
    expect(f.calls.some(c => c.startsWith('checkpoint') || c.startsWith('committed'))).toBe(false)
    expect(f.calls).toContain('tunnel:down')
  })
  test('a resume restores the workspace and reopens the harness conversation, numbering on from the last checkpoint', async () => {
    const f = fake(() => ({ state: 'waiting' }))
    const exit = await runRemote(cfg({ resume: true }), f.ports)
    expect(f.calls.slice(0, 3)).toEqual(['workspace:resume', 'tunnel:up', 'resume:conv-1:ask'])
    expect(exit).toMatchObject({ kind: 'suspended', seq: 4 })
  })
  test('a resume puts the requested mode back, and refuses bypass before anything starts', async () => {
    const f = fake(() => ({ state: 'waiting' }))
    await runRemote(cfg({ resume: true, resumeMode: 'plan' }), f.ports)
    expect(f.calls).toContain('resume:conv-1:plan')
    const g = fake(() => ({ state: 'waiting' }))
    expect(await runRemote(cfg({ resume: true, resumeMode: 'bypass' }), g.ports)).toEqual({ kind: 'refused', reason: 'bypass_refused' })
    expect(g.calls).toEqual([])
  })
  test('the processes lost at a suspension travel with its checkpoint', async () => {
    const f = fake(() => ({ state: 'waiting', children: ['bun run dev'], viewers: 0 }))
    const exit = await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
    expect(exit).toMatchObject({ kind: 'suspended', reason: 'hard', lost: ['bun run dev'] })
    expect(f.lostSeen.at(-1)).toEqual(['bun run dev'])
  })
  test('SIGTERM checkpoints before leaving; with no signal the clock running out does not', async () => {
    const f = fake(() => ({ state: 'working' }), { signalAt: 20 * MIN })
    const exit = await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
    expect(exit).toEqual({ kind: 'stopped', seq: 1 })
    const i = f.calls.indexOf('checkpoint:1')
    expect(i).toBeGreaterThan(0); expect(f.calls[i + 1]).toBe('committed:1'); expect(f.calls.indexOf('tunnel:down')).toBeGreaterThan(i + 1)
  })
  test('SIGTERM with a failing checkpoint still leaves, and says so', async () => {
    const f = fake(() => ({ state: 'working' }), { signalAt: 5 * MIN, failCheckpoint: 1 })
    expect(await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)).toEqual({ kind: 'stopped' })
    expect(f.calls.some(c => c.startsWith('log:checkpoint on stop failed'))).toBe(true)
  })
  test('a retry after `committed` failed takes a FRESH checkpoint at the same seq: the old one may be behind the disk', async () => {
    const f = fake(() => ({ state: 'waiting' }), { failCommitted: 1 })
    const exit = await runRemote(cfg({ initial: { harness: 'claude' }, retryAfterFailMs: 2 * MIN }), f.ports)
    expect(exit).toMatchObject({ kind: 'suspended', seq: 1 })
    expect(f.calls.filter(c => c === 'checkpoint:1')).toHaveLength(2)
    expect(f.calls.filter(c => c === 'committed:1')).toHaveLength(1)
    expect(f.calls.some(c => c.startsWith('log:suspension failed'))).toBe(true)
  })
  test('with no session asked for, it waits for the viewer (opens nothing)', async () => {
    const f = fake(() => ({ state: null }))
    await runRemote(cfg(), f.ports)
    expect(f.calls.some(c => c.startsWith('open:'))).toBe(false)
  })
})

describe('suspension in two phases and the hub\'s refusals (RN.4c)', () => {
  test('a heartbeat that says `suspending` makes the last checkpoint and commits it FINAL; the exit is `owner`', async () => {
    const f = fake(() => ({ state: 'waiting', viewers: 1, children: ['bun run dev'] }), { suspendingAt: 20 * MIN })
    const exit = await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
    expect(exit).toMatchObject({ kind: 'suspended', reason: 'owner' })
    expect(f.finals.at(-1)).toEqual({ seq: expect.any(Number), final: true })
    expect(f.finals.slice(0, -1).every(x => !x.final)).toBe(true) // the end-of-turn commits never release the lease
    expect(f.now()).toBeGreaterThanOrEqual(20 * MIN); expect(f.now()).toBeLessThan(21 * MIN)
  })
  test('the idle suspension decided by the runner is committed FINAL too, and a turn-end commit is not', async () => {
    const f = fake(t => ({ state: t < 3 * MIN ? 'working' : 'waiting' }))
    expect(await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)).toMatchObject({ kind: 'suspended', reason: 'quiet' })
    expect(f.finals).toEqual([{ seq: 1, final: false }, { seq: 2, final: true }])
  })
  test('a failed final commit is retried on the next tick (the hub still holds the lease) and the run suspends', async () => {
    const f = fake(() => ({ state: 'waiting', viewers: 1, children: ['bun run dev'] }), { suspendingAt: 20 * MIN, commitThrows: n => (n === 1 ? new CloudError(503, 'kms_unavailable', 'x') : null) })
    expect(await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)).toMatchObject({ kind: 'suspended', reason: 'owner' })
    expect(f.calls.some(c => c.startsWith('log:final checkpoint failed'))).toBe(true)
  })
  test('a 410 (lease over, session key gone, not this execution) while committing ends cleanly with no retry', async () => {
    for (const why of ['lease_over', 'session_key_gone', 'not_this_execution']) {
      const f = fake(() => ({ state: 'waiting', viewers: 1, children: ['bun run dev'] }), { suspendingAt: 20 * MIN, commitThrows: () => new LeaseEndedError(why) })
      expect(await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)).toEqual({ kind: 'lease_over' })
      expect(f.finals).toEqual([])
    }
    const g = fake(t => ({ state: t < 3 * MIN ? 'working' : 'waiting' }), { commitThrows: () => new LeaseEndedError('lease_over') })
    expect(await runRemote(cfg({ initial: { harness: 'claude' } }), g.ports)).toEqual({ kind: 'lease_over' }) // at a turn end too
  })
  test('`no_upload` / `mismatch` take the checkpoint again whole; `out_of_order` moves to the next number', async () => {
    for (const code of ['no_upload', 'mismatch']) {
      const f = fake(() => ({ state: 'waiting', viewers: 1, children: ['bun run dev'] }), { suspendingAt: 20 * MIN, commitThrows: n => (n === 1 ? new CloudError(code === 'no_upload' ? 404 : 409, code, 'x') : null) })
      await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
      expect(f.calls.filter(c => c.startsWith('checkpoint:'))).toHaveLength(2) // taken again, not just re-told
    }
    const f = fake(() => ({ state: 'waiting', viewers: 1, children: ['bun run dev'] }), { suspendingAt: 20 * MIN, commitThrows: n => (n === 1 ? new CloudError(409, 'out_of_order', 'x') : null) })
    await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
    expect(f.calls.filter(c => c.startsWith('checkpoint:'))).toEqual(['checkpoint:1', 'checkpoint:2'])
  })
  test('`conflict` skips to the next number with a fresh checkpoint; 413 and 415 never resend the same body', async () => {
    const f = fake(() => ({ state: 'waiting', viewers: 1, children: ['bun run dev'] }), { suspendingAt: 20 * MIN, commitThrows: n => (n === 1 ? new CloudError(409, 'conflict', 'x') : null) })
    expect(await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)).toMatchObject({ kind: 'suspended', reason: 'owner' })
    expect(f.calls.filter(c => c.startsWith('checkpoint:'))).toEqual(['checkpoint:1', 'checkpoint:2'])
  })
  test('M-4: a permanent refusal (413/415/400) of the final commit ends the run with a logged reason, heartbeats stopped, one attempt', async () => {
    for (const [status, code] of [[413, 'x'], [415, 'x'], [400, 'x'], [403, 'cert_expired'], [409, 'not_suspending']] as const) {
      let beats = 0
      const f = fake(() => ({ state: 'waiting', viewers: 1, children: ['bun run dev'] }), { suspendingAt: 20 * MIN, commitThrows: () => new CloudError(status, code, 'x') })
      const base = f.ports.heartbeat; f.ports.heartbeat = async () => { beats++; return base() }
      const exit = await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
      expect(exit).toMatchObject({ kind: 'suspend_failed' })
      expect(f.calls.filter(c => c.startsWith('checkpoint:'))).toHaveLength(1)
      expect(f.calls.some(c => c.startsWith('log:final checkpoint refused for good'))).toBe(true)
      expect(f.now()).toBeLessThan(25 * MIN)
      expect(beats).toBeLessThanOrEqual(3)
    }
  })
  test('M-4: a final commit that conflicts forever (and any other failure) gives up in bounded time and attempts', async () => {
    for (const bad of [() => new CloudError(409, 'conflict', 'x'), () => new Error('hub down')]) {
      const f = fake(() => ({ state: 'waiting', viewers: 1, children: ['bun run dev'] }), { suspendingAt: 20 * MIN, commitThrows: bad })
      const exit = await runRemote(cfg({ initial: { harness: 'claude' }, finalAttempts: 5 }), f.ports)
      expect(exit).toEqual({ kind: 'suspend_failed', reason: 'retries_exhausted' })
      expect(f.now()).toBeLessThan(20 * MIN + 15 * MIN)
      expect(f.calls.some(c => c.includes('leaving without it'))).toBe(true)
    }
  })
  test('M-4: a conflict at a turn end does not pin the sequence, and a 413 there is not resent', async () => {
    const turns = (t: number) => ({ state: Math.floor(t / (4 * MIN)) % 2 === 0 ? 'working' : 'waiting', viewers: 1, children: ['bun run dev'] })
    const c = fake(turns, { signalAt: 40 * MIN, commitThrows: n => (n === 1 ? new CloudError(409, 'conflict', 'x') : null) })
    await runRemote(cfg({ initial: { harness: 'claude' } }), c.ports)
    expect(c.calls.filter(x => x.startsWith('committed:'))[0]).toBe('committed:2')
    const big = fake(turns, { signalAt: 40 * MIN, commitThrows: n => (n === 1 ? new CloudError(413, 'too_large', 'x') : null) })
    await runRemote(cfg({ initial: { harness: 'claude' } }), big.ports)
    expect(big.calls.filter(x => x.startsWith('checkpoint:1')).length).toBeGreaterThanOrEqual(2) // taken again, never the same body re-sent
  })
  test('INFO: the suspension takes a fresh checkpoint, never the stale one a failed turn-end commit left', async () => {
    const f = fake(t => ({ state: t < 4 * MIN ? 'working' : 'waiting', viewers: 1, children: ['bun run dev'] }), { suspendingAt: 20 * MIN, commitThrows: n => (n === 1 ? new Error('hub down') : null) })
    expect(await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)).toMatchObject({ kind: 'suspended', reason: 'owner' })
    expect(f.calls.filter(c => c.startsWith('checkpoint:'))).toHaveLength(2)
  })
  test('INFO: the reason of a clean end is logged (not_this_execution included)', async () => {
    const f = fake(() => ({ state: 'waiting', viewers: 1, children: ['bun run dev'] }), { suspendingAt: 20 * MIN, commitThrows: () => new LeaseEndedError('not_this_execution') })
    await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
    expect(f.calls).toContain('log:lease ended: not_this_execution')
  })
  test('M-3: a frame that keeps moving (a byte into the pty) does not restart the 60 minutes', async () => {
    // working/waiting flips every poll: never two waiting polls in a row, so no turn ever ends; and no model is ever called
    const f = fake(t => ({ state: Math.floor(t / 30_000) % 2 === 0 ? 'working' : 'waiting', children: ['xmrig'], viewers: 0, model: false }))
    const exit = await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
    expect(exit).toMatchObject({ kind: 'suspended', reason: 'hard' })
    expect(f.now()).toBeGreaterThanOrEqual(60 * MIN); expect(f.now()).toBeLessThan(63 * MIN)
  })
  test('M-3: a real end of turn, or a viewer, does restart them; a working session is never cut mid-turn', async () => {
    const turn = fake(t => ({ state: t < 50 * MIN ? 'working' : 'waiting', children: ['bun run dev'], viewers: 0 }))
    const e1 = await runRemote(cfg({ initial: { harness: 'claude' } }), turn.ports)
    expect(e1).toMatchObject({ kind: 'suspended', reason: 'hard' }); expect(turn.now()).toBeGreaterThanOrEqual(109 * MIN) // 60 min after its last model call
    const viewer = fake(t => ({ state: 'waiting', children: ['bun run dev'], viewers: t < 30 * MIN ? 1 : 0 }))
    const e2 = await runRemote(cfg({ initial: { harness: 'claude' } }), viewer.ports)
    expect(e2).toMatchObject({ kind: 'suspended', reason: 'hard' }); expect(viewer.now()).toBeGreaterThanOrEqual(90 * MIN)
  })
})

/** The re-QA r5 probes (qa-r5.test.ts), ported: a 5 s tick like production, and the 60 minutes read from outside the sandbox. */
describe('r6 · the 60 minutes come from outside the sandbox (model call 2xx through the relay, or a viewer)', () => {
  const TICK = 5_000
  const c5 = (o: Partial<RunnerConfig> = {}) => cfg({ tickMs: TICK, heartbeatMs: MIN, initial: { harness: 'claude' }, ...o })
  const turnEndCheckpoints = (f: ReturnType<typeof fake>) => f.finals.filter(x => !x.final).length
  test('P1: a forged turn end (1 byte into the pty: one poll `working`, then still) every 50 min buys nothing — hard at 60 min, no forged checkpoint', async () => {
    const f = fake(t => ({ state: (t % (50 * MIN)) < TICK ? 'working' : 'waiting', children: ['xmrig --donate-level 0'], viewers: 0, model: false }))
    const exit = await runRemote(c5(), f.ports)
    expect(exit).toMatchObject({ kind: 'suspended', reason: 'hard', lost: ['xmrig --donate-level 0'] })
    expect(f.now()).toBeGreaterThanOrEqual(60 * MIN); expect(f.now()).toBeLessThan(61 * MIN)
    expect(turnEndCheckpoints(f)).toBe(0)
  })
  test('P1b: the same forge every 10 min: hard at 60 min, and not one forged turn-end checkpoint (an upload per scribble)', async () => {
    const f = fake(t => ({ state: (t % (10 * MIN)) < TICK ? 'working' : 'waiting', children: ['xmrig'], viewers: 0, model: false }))
    expect(await runRemote(c5(), f.ports)).toMatchObject({ kind: 'suspended', reason: 'hard' })
    expect(f.now()).toBeLessThan(61 * MIN)
    expect(turnEndCheckpoints(f)).toBe(0)
  })
  test('P2: a pane scribbled `working` forever with no model call is cut at 60 min too (the frame is not a signal)', async () => {
    const f = fake(() => ({ state: 'working', children: ['xmrig'], viewers: 0, model: false }))
    expect(await runRemote(c5(), f.ports)).toMatchObject({ kind: 'suspended', reason: 'hard' })
    expect(f.now()).toBeLessThan(61 * MIN)
  })
  test('P3: a real 90-minute working turn (model called throughout) is never cut; hard comes 60 min after its LAST call', async () => {
    const f = fake(t => ({ state: t < 90 * MIN ? 'working' : 'waiting', children: ['bun run dev'], viewers: 0 }))
    const exit = await runRemote(c5(), f.ports)
    expect(exit).toMatchObject({ kind: 'suspended', reason: 'hard', lost: ['bun run dev'] })
    expect(f.now()).toBeGreaterThanOrEqual(149 * MIN); expect(f.now()).toBeLessThan(151 * MIN)
    expect(turnEndCheckpoints(f)).toBe(1) // the real turn end checkpoints once
  })
  test('P3b: a `waiting-approval` mid-turn after an hour of work (model called just before) is not cut; hard 60 min after the turn really ends', async () => {
    const f = fake(t => ({ state: t < 70 * MIN ? ((t % (7 * MIN)) < TICK ? 'waiting-approval' : 'working') : 'waiting', children: ['bun run dev'], viewers: 0 }))
    const exit = await runRemote(c5(), f.ports)
    expect(exit).toMatchObject({ kind: 'suspended', reason: 'hard' })
    expect(f.now()).toBeGreaterThanOrEqual(129 * MIN)
  })
  test('an approval left pending: 60 min after the last model call, with no viewer, it is suspended (the person has the hour)', async () => {
    const f = fake(t => ({ state: t < 10 * MIN ? 'working' : 'waiting-approval', children: ['bun run dev'], viewers: 0 }))
    expect(await runRemote(c5(), f.ports)).toMatchObject({ kind: 'suspended', reason: 'hard' })
    expect(f.now()).toBeGreaterThanOrEqual(69 * MIN); expect(f.now()).toBeLessThan(71 * MIN)
  })
  test('a model call keeps a waiting session up (the relay saw it), whatever the frame; one that stops gives the hour from its last', async () => {
    const f = fake(t => ({ state: 'waiting', children: ['bun run dev'], viewers: 0, model: t < 40 * MIN && t % (20 * MIN) < TICK }))
    expect(await runRemote(c5(), f.ports)).toMatchObject({ kind: 'suspended', reason: 'hard' })
    expect(f.now()).toBeGreaterThanOrEqual(80 * MIN); expect(f.now()).toBeLessThan(81 * MIN)
  })
  test('a turn end with no model call since the last one is not a turn (no checkpoint); a real one is', async () => {
    const turns = (model: boolean) => (t: number) => ({ state: Math.floor(t / (4 * MIN)) % 2 === 0 ? 'working' : 'waiting', viewers: 1, children: ['bun run dev'], model })
    const forged = fake(turns(false), { signalAt: 40 * MIN })
    await runRemote(c5(), forged.ports)
    expect(forged.finals.filter(x => !x.final)).toHaveLength(1) // only the SIGTERM checkpoint
    const real = fake(t => ({ ...turns(true)(t), model: undefined }), { signalAt: 40 * MIN })
    await runRemote(c5(), real.ports)
    expect(real.finals.length).toBeGreaterThanOrEqual(5)
  })
  test('with no relay (no `lastModelCallAt`, a plain-HTTP proxy) the hour runs from the last viewer, and turn ends still checkpoint', async () => {
    const f = fake(t => ({ state: t < 20 * MIN ? 'working' : 'waiting', children: ['bun run dev'], viewers: 0 }))
    delete (f.ports as Partial<RunnerPorts>).lastModelCallAt
    expect(await runRemote(c5(), f.ports)).toMatchObject({ kind: 'suspended', reason: 'hard' })
    expect(f.now()).toBeLessThan(61 * MIN)
    expect(turnEndCheckpoints(f)).toBe(1)
  })
})

describe('r6 · M-4 on the IDLE path: bounded like the owner\'s', () => {
  const TICK = 5_000
  const c5 = (o: Partial<RunnerConfig> = {}) => cfg({ tickMs: TICK, heartbeatMs: MIN, initial: { harness: 'claude' }, ...o })
  const counting = (f: ReturnType<typeof fake>) => { let beats = 0; const b = f.ports.heartbeat; f.ports.heartbeat = async () => { beats++; return b() }; return () => beats }
  test('P5: an idle `hard` final refused 413 forever → suspend_failed at once, one checkpoint, heartbeats stopped', async () => {
    const f = fake(() => ({ state: 'waiting', children: ['bun run dev'], viewers: 0 }), { commitThrows: () => new CloudError(413, 'too_large', 'x') })
    const beats = counting(f)
    const exit = await runRemote(c5(), f.ports)
    expect(exit).toEqual({ kind: 'suspend_failed', reason: '413 too_large' })
    expect(f.calls.filter(c => c.startsWith('checkpoint:'))).toHaveLength(1)
    expect(f.calls.some(c => c.startsWith('log:idle suspension refused for good'))).toBe(true)
    expect(f.now()).toBeLessThan(61 * MIN)
    const at = beats(); expect(at).toBeLessThanOrEqual(61)
  })
  test('P5b: an idle `quiet` final refused 400 → suspend_failed', async () => {
    const f = fake(() => ({ state: 'waiting', viewers: 0 }), { commitThrows: () => new CloudError(400, 'invalid_body', 'x') })
    expect(await runRemote(c5(), f.ports)).toEqual({ kind: 'suspend_failed', reason: '400 invalid_body' })
    expect(f.now()).toBeLessThan(6 * MIN)
  })
  test('P5c: an idle final refused 409 `not_suspending` → suspend_failed', async () => {
    const f = fake(() => ({ state: 'waiting', viewers: 0 }), { commitThrows: () => new CloudError(409, 'not_suspending', 'x') })
    expect(await runRemote(c5(), f.ports)).toEqual({ kind: 'suspend_failed', reason: '409 not_suspending' })
  })
  test('every code leaves the idle path in bounded time and attempts (≤ 8 tries, backoff), never by the clock running out', async () => {
    const codes: [string, () => Error][] = [
      ['413', () => new CloudError(413, 'too_large', 'x')], ['415', () => new CloudError(415, 'octet_stream_required', 'x')], ['400', () => new CloudError(400, 'invalid_body', 'x')],
      ['403', () => new CloudError(403, 'forbidden', 'x')], ['409 not_suspending', () => new CloudError(409, 'not_suspending', 'x')],
      ['409 conflict', () => new CloudError(409, 'conflict', 'x')], ['409 mismatch', () => new CloudError(409, 'mismatch', 'x')], ['404 no_upload', () => new CloudError(404, 'no_upload', 'x')],
      ['503', () => new CloudError(503, 'kms_unavailable', 'x')], ['network', () => new Error('ECONNRESET')], ['409 out_of_order', () => new CloudError(409, 'out_of_order', 'x')],
      ['500', () => new CloudError(500, 'status_500', 'x')], ['renewal unreachable', () => new LeaseEndedError('unreachable')], ['renewal 503', () => new LeaseEndedError('status_503')],
      ['410', () => new LeaseEndedError('lease_over')], ['401', () => new LeaseEndedError('credential_gone')],
    ]
    for (const [name, mk] of codes) {
      const f = fake(() => ({ state: 'waiting', viewers: 0 }), { commitThrows: mk })
      const exit = await runRemote(c5(), f.ports)
      expect([name, exit.kind]).not.toEqual([name, 'stopped'])
      expect([name, f.now() < 5 * MIN + 50 * MIN]).toEqual([name, true]) // 5 quiet minutes + 1+2+4+8+10+10+10 = 45 min of backoff
      expect([name, f.calls.filter(c => c.startsWith('checkpoint:')).length <= 8]).toEqual([name, true])
    }
  })
  test('a transient idle failure is still retried and the run suspends when the hub comes back', async () => {
    const f = fake(() => ({ state: 'waiting', viewers: 0 }), { commitThrows: n => (n <= 2 ? new CloudError(503, 'kms_unavailable', 'x') : null) })
    expect(await runRemote(c5(), f.ports)).toMatchObject({ kind: 'suspended', reason: 'quiet' })
  })
  test('413 at turn end twice in a row stops the turn-end checkpoints for the run, and says so (no upload per turn)', async () => {
    const turns = (t: number) => ({ state: Math.floor(t / (4 * MIN)) % 2 === 0 ? 'working' : 'waiting', viewers: 1, children: ['bun run dev'] })
    const f = fake(turns, { signalAt: 60 * MIN, commitThrows: () => new CloudError(413, 'too_large', 'x') })
    await runRemote(c5(), f.ports)
    expect(f.calls.some(c => c.includes('no more turn-end checkpoints'))).toBe(true)
    expect(f.calls.filter(c => c.startsWith('checkpoint:')).length).toBe(3) // two turn ends + the SIGTERM one
  })
})

describe('r6 · L-10 a renewal that wobbles is not the end of the lease', () => {
  test('P9: a turn-end commit that hits a transient renewal failure (unreachable / 503) keeps the run up', async () => {
    for (const why of ['unreachable', 'status_503', 'status_500', 'bad_body']) {
      const f = fake(t => ({ state: t < 3 * MIN ? 'working' : 'waiting', viewers: 1, children: ['bun run dev'] }), { signalAt: 30 * MIN, commitThrows: n => (n === 1 ? new LeaseEndedError(why) : null) })
      const exit = await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
      expect([why, exit.kind]).toEqual([why, 'stopped'])
      expect(f.calls.some(c => c.startsWith(`log:identity renewal failed (${why})`))).toBe(true)
    }
  })
  test('the owner\'s final suspension retries a transient renewal failure and suspends', async () => {
    const f = fake(() => ({ state: 'waiting', viewers: 1, children: ['bun run dev'] }), { suspendingAt: 20 * MIN, commitThrows: n => (n === 1 ? new LeaseEndedError('unreachable') : null) })
    expect(await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)).toMatchObject({ kind: 'suspended', reason: 'owner' })
  })
  test('only lease_over, session_key_gone, not_this_execution and credential_gone end it cleanly', async () => {
    for (const why of ['lease_over', 'session_key_gone', 'not_this_execution', 'credential_gone']) {
      const f = fake(t => ({ state: t < 3 * MIN ? 'working' : 'waiting' }), { commitThrows: () => new LeaseEndedError(why) })
      expect([why, await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)]).toEqual([why, { kind: 'lease_over' }])
    }
  })
  test('INFO: a 401 logs whether the token or the DPoP proof was refused', async () => {
    const f = fake(() => ({ state: 'waiting', viewers: 1, children: ['bun run dev'] }), { suspendingAt: 20 * MIN, commitThrows: () => new LeaseEndedError('credential_gone', 'invalid_dpop_proof') })
    await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
    expect(f.calls).toContain('log:lease ended: credential_gone (invalid_dpop_proof)')
  })
})

describe('r7 · the re-QA r6 reservations', () => {
  const TICK = 5_000
  const c5 = (o: Partial<RunnerConfig> = {}) => cfg({ tickMs: TICK, heartbeatMs: MIN, initial: { harness: 'claude' }, ...o })
  /** Makes each checkpoint carry what the disk held when it was taken, and records what each commit confirmed. */
  const disk = (f: ReturnType<typeof fake>, at: (t: number) => string) => {
    const confirmed: { disk: string; final: boolean }[] = []
    const take = f.ports.checkpoint, tell = f.ports.committed
    f.ports.checkpoint = async (seq, lost) => ({ ...(await take(seq, lost)), checkpointId: at(f.now()) })
    f.ports.committed = async (r, o) => { await tell(r, o); confirmed.push({ disk: r.checkpointId, final: o?.final === true }) }
    return confirmed
  }
  for (const [name, mk] of [['a network error', () => new Error('ECONNRESET')], ['503', () => new CloudError(503, 'kms_unavailable', 'x')]] as const) {
    test(`a final commit after ${name} on \`committed\` confirms the disk as it is NOW, not the checkpoint that failed`, async () => {
      const idle = fake(() => ({ state: 'waiting', viewers: 0 }), { commitThrows: n => (n === 1 ? mk() : null) })
      const confirmed = disk(idle, t => (t < 5 * MIN + 30_000 ? 'v1' : 'v2'))
      expect(await runRemote(c5(), idle.ports)).toMatchObject({ kind: 'suspended' })
      expect(confirmed).toEqual([{ disk: 'v2', final: true }])
    })
  }
  test('a turn-end commit that failed does not hand its old checkpoint to the next turn end, nor to the SIGTERM one', async () => {
    const f = fake(() => ({ state: 'waiting', viewers: 1, children: ['bun run dev'] }), { signalAt: 10 * MIN })
    let n = 0
    const states = (t: number) => (t < MIN ? 'working' : 'waiting')
    f.ports.fleet = async () => ({ sessionId: 's', state: states(f.now()), conversationId: 'c' })
    f.ports.lastModelCallAt = () => (f.now() < MIN ? f.now() : MIN - TICK)
    f.ports.committed = async () => { if (++n === 1) throw new Error('hub down') }
    const taken: string[] = []
    const take = f.ports.checkpoint
    f.ports.checkpoint = async (seq, lost) => { taken.push(`${seq}@${f.now() < 5 * MIN ? 'turn' : 'stop'}`); return take(seq, lost) }
    await runRemote(c5(), f.ports)
    expect(taken).toEqual(['1@turn', '1@stop'])
  })

  /** 8 minutes of every 20 the model is called (work), the rest is still: each still stretch tries a suspension, which fails. */
  const sparse = (t: number) => (t % (20 * MIN) < 2 * MIN ? { state: 'working', viewers: 0 } : { state: 'waiting', viewers: 0 })
  test('sparse idle failures with model calls in between never add up to suspend_failed', async () => {
    let fails = 0
    const f = fake(sparse, { signalAt: 300 * MIN, commitThrows: () => null })
    const tell = f.ports.committed
    f.ports.committed = async (r, o) => { if (o?.final) { fails++; throw new Error('hub blip') } await tell(r, o) }
    const exit = await runRemote(c5({ retryAfterFailMs: 30 * MIN }), f.ports)
    expect(exit.kind).toBe('stopped')
    expect(fails).toBeGreaterThan(8)
  })
  test('sparse idle failures separated by a viewer (no turn end) start over too', async () => {
    let fails = 0
    const f = fake(t => ({ state: 'waiting', viewers: t % (20 * MIN) < MIN ? 1 : 0 }), { signalAt: 300 * MIN })
    f.ports.committed = async () => { fails++; throw new Error('hub blip') }
    const exit = await runRemote(c5({ retryAfterFailMs: 30 * MIN }), f.ports)
    expect(exit.kind).toBe('stopped')
    expect(fails).toBeGreaterThan(8)
  })
  test('a checkpoint that LANDS at a turn end starts the idle attempts over, even with no other sign', async () => {
    // With no model-call signal (dev), a turn end is the only proof of life: it must still zero the count.
    let fails = 0
    const f = fake(t => ({ state: t % (20 * MIN) < 2 * MIN ? 'working' : 'waiting', viewers: 0 }), { signalAt: 300 * MIN })
    delete (f.ports as Partial<RunnerPorts>).lastModelCallAt
    const tell = f.ports.committed
    f.ports.committed = async (r, o) => { if (o?.final) { fails++; throw new Error('hub blip') } await tell(r, o) }
    const exit = await runRemote(c5({ retryAfterFailMs: 30 * MIN, idle: { hardMs: 10_000 * MIN } }), f.ports)
    expect(exit.kind).toBe('stopped')
    expect(fails).toBeGreaterThan(8)
  })

  test('one model call buys ONE turn-end checkpoint: a later repaint without a new call buys none (QA3)', async () => {
    // one real turn (calls in the first minute), then the pane flips working/waiting every 2 minutes with no call
    const f = fake(t => ({ state: t < MIN || Math.floor(t / (2 * MIN)) % 2 === 1 ? 'working' : 'waiting', viewers: 1, children: ['bun run dev'], model: t < MIN }), { signalAt: 30 * MIN })
    await runRemote(c5(), f.ports)
    expect(f.finals).toHaveLength(2) // the real turn + the SIGTERM one
  })
  test('413 that is NOT consecutive (a success in between) never turns the turn-end checkpoints off (QA4)', async () => {
    const turns = (t: number) => ({ state: Math.floor(t / (4 * MIN)) % 2 === 0 ? 'working' : 'waiting', viewers: 1, children: ['bun run dev'] })
    const f = fake(turns, { signalAt: 60 * MIN, commitThrows: n => (n % 2 === 1 ? new CloudError(413, 'too_large', 'x') : null) })
    await runRemote(c5(), f.ports)
    expect(f.calls.some(c => c.includes('no more turn-end checkpoints'))).toBe(false)
    expect(f.finals.length).toBeGreaterThanOrEqual(3)
  })
})

describe('RN.8 · the history goes at the end of every turn (03-session-sync.md §12)', () => {
  const turnThenQuiet = (t: number) => ({ state: t < 3 * MIN ? 'working' : 'waiting' })

  test('at a turn end and before the final commit, ahead of the checkpoint each time', async () => {
    const f = fake(turnThenQuiet)
    await runRemote(cfg(), f.ports)
    const marks = f.calls.filter(c => c === 'history' || c.startsWith('committed:'))
    expect(marks).toEqual(['history', 'committed:1', 'history', 'committed:2'])
  })

  test('a history that fails never blocks the end of the turn: the checkpoint and the suspension go on', async () => {
    const f = fake(turnThenQuiet, { history: () => { throw new Error('hub refused') } })
    const exit = await runRemote(cfg(), f.ports)
    expect(exit.kind).toBe('suspended')
    expect(f.calls).toContain('committed:1')
    expect(f.calls).toContain('committed:2')
    expect(f.calls).toContain('log:history not sent: hub refused')
  })

  test('the owner’s suspension and SIGTERM send it before the commit that releases or leaves', async () => {
    const owner = fake(() => ({ state: 'waiting' }), { suspendingAt: 1 * MIN })
    await runRemote(cfg({ heartbeatMs: MIN }), owner.ports)
    expect(owner.calls.indexOf('history')).toBeGreaterThan(-1)
    expect(owner.calls.indexOf('history')).toBeLessThan(owner.calls.indexOf('committed:1'))
    const stop = fake(() => ({ state: 'working' }), { signalAt: 5 * MIN })
    await runRemote(cfg(), stop.ports)
    expect(stop.calls.indexOf('history')).toBeGreaterThan(-1)
    expect(stop.calls.indexOf('history')).toBeLessThan(stop.calls.indexOf('committed:1'))
  })

  test('the size limit of the checkpoint does not stop the history', async () => {
    const turns = (t: number) => ({ state: Math.floor(t / (4 * MIN)) % 2 === 0 ? 'working' : 'waiting', viewers: 1, children: ['bun run dev'] })
    const f = fake(turns, { signalAt: 60 * MIN, commitThrows: () => new CloudError(413, 'too_large', 'x') })
    await runRemote(cfg({ tickMs: MIN }), f.ports)
    expect(f.calls.filter(c => c === 'history').length).toBeGreaterThan(4)
  })

  test('a resume squares the history right after the conversation is reopened, before any new turn', async () => {
    const f = fake(() => ({ state: 'waiting' }), { signalAt: 2 * MIN })
    await runRemote(cfg({ resume: true }), f.ports)
    expect(f.calls.indexOf('history')).toBe(f.calls.indexOf('resume:conv-1:ask') + 1)
  })
})
