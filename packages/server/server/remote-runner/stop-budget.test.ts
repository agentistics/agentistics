/**
 * The stop path has ONE deadline: the checkpoint starts by 20 s whatever the prompt wait and the history take, so the
 * upload keeps the rest of the hub's 30 s. Fake clock; the history port honours what it is given, as `history.ts` does.
 */
import { describe, expect, test } from 'bun:test'
import { createHistoryReporter, HISTORY_DEADLINE_MS } from './history'
import { runnerHistory } from './main'
import { runRemote, type RunnerConfig, type RunnerPorts } from './runner'

const S = 1000
/** A literal on purpose: the hub's 30 s less the upload's share. */
const BY = 20 * S
const cfg: RunnerConfig = { sessionId: 'r', executionId: 'e', workspaceId: 'w', projectId: 'p', harness: 'claude', resume: false, tickMs: 5 * S, heartbeatMs: 10 * S }

function fake(o: { signalAt?: number; suspendingAt?: number; stopsAt: number; slowMeasure?: number; turnEndsAt?: number }) {
  let t = 0, dead = false
  let tell = () => {}
  const told = new Promise<void>(r => { tell = r })
  const commits: number[] = []
  const histories: { at: number; withinMs: number | undefined; cut: boolean }[] = []
  /** Time passes; the signal is told the moment the clock reaches it. */
  const pass = async (ms: number) => {
    const to = t + ms
    if (o.signalAt !== undefined && !dead && to >= o.signalAt) { t = o.signalAt; dead = true; tell(); await Promise.resolve() }
    t = to
  }
  const p: RunnerPorts = {
    oomKilled: null, untilSignal: () => told, now: () => t, sleep: pass, alive: () => !dead, signalled: () => dead,
    prepareWorkspace: async () => ({ baseCommit: 'a', resumeRef: null, nextSeq: 1 }), startTunnel: async () => ({ stop() {}, viewers: () => 1 }),
    openSession: async () => ({ ok: true, sessionId: 's' }), resumeSession: async () => ({ ok: true, sessionId: 's' }),
    fleet: async () => ({ sessionId: 's', state: t < o.stopsAt ? 'working' : 'waiting', conversationId: 'c', polledAtMs: t }),
    measure: async () => { if (o.slowMeasure && t >= 5 * S && !dead) await pass(o.slowMeasure); return { treeCpu: 0, totalCpu: 0, children: [] } },
    heartbeat: async () => (o.suspendingAt !== undefined && t >= o.suspendingAt ? 'suspending' : 'ok'),
    history: async h => {
      histories.push({ at: t, withinMs: h?.withinMs, cut: !!h?.cut })
      await pass(Math.min(HISTORY_DEADLINE_MS, h?.withinMs ?? HISTORY_DEADLINE_MS))
    },
    checkpoint: async seq => { commits.push(t); return { seq, sha256: '', size: 1, checkpointId: 'c', excluded: [], lost: [] } },
    committed: async () => {}, log: () => {},
  }
  return { p, commits, histories }
}

describe('one deadline for the whole stop', () => {
  test('SIGTERM with a slow prompt and a slow history: the checkpoint starts by the deadline', async () => {
    const f = fake({ signalAt: 10 * S, stopsAt: 19 * S })
    expect(await runRemote(cfg, f.p)).toMatchObject({ kind: 'stopped', seq: 1 })
    expect(f.commits).toHaveLength(1)
    expect(f.commits[0]! - 10 * S).toBeLessThanOrEqual(BY)
    // The history still went, with what the prompt wait left.
    expect(f.histories.at(-1)!.withinMs).toBeGreaterThan(0)
    expect(f.histories.at(-1)!.withinMs).toBeLessThan(HISTORY_DEADLINE_MS)
  })
  test('the deadline runs from the signal, not from where the tick finished', async () => {
    const f = fake({ signalAt: 7 * S, stopsAt: 0, slowMeasure: 14 * S })
    expect(await runRemote(cfg, f.p)).toMatchObject({ kind: 'stopped', seq: 1 })
    expect(f.commits.at(-1)! - 7 * S).toBeLessThanOrEqual(BY)
  })
  test('a suspension asked by the hub: the final commit starts by the deadline', async () => {
    const f = fake({ suspendingAt: 10 * S, stopsAt: 19 * S })
    expect(await runRemote(cfg, f.p)).toMatchObject({ kind: 'suspended', reason: 'owner' })
    expect(f.commits.at(-1)! - 10 * S).toBeLessThanOrEqual(BY)
  })
  test('nothing left (the harness is gone, the tick overran): the history is skipped and the checkpoint goes', async () => {
    const f = fake({ signalAt: 7 * S, stopsAt: 0, slowMeasure: 30 * S })
    const read = f.p.fleet
    let gone = false
    f.p.fleet = async () => (gone ? null : read())
    const measure = f.p.measure
    f.p.measure = async () => { const m = await measure(); if (!f.p.alive()) gone = true; return m }
    expect(await runRemote(cfg, f.p)).toMatchObject({ kind: 'stopped', seq: 1 })
    expect(f.histories.filter(h => h.at > 7 * S)).toEqual([])
  })
})

describe('the wait for the prompt never passes the deadline', () => {
  /** Reads the harness by `state`, and keeps the time of the last read: where the wait gave up. */
  const watched = (f: ReturnType<typeof fake>, state: (n: number) => string, stamp: (t: number) => number = t => t) => {
    const seen = { at: 0 }
    let n = 0
    f.p.fleet = async () => { seen.at = f.p.now(); return { sessionId: 's', state: state(++n), conversationId: 'c', polledAtMs: stamp(f.p.now()) } }
    return seen
  }
  test('with less left than the wait\'s own 10 s, it gives up at the deadline', async () => {
    const f = fake({ signalAt: 7 * S, stopsAt: 0, slowMeasure: 14 * S })
    const seen = watched(f, () => 'working')
    expect(await runRemote(cfg, f.p)).toEqual({ kind: 'stopped' })
    expect(seen.at).toBeLessThanOrEqual(7 * S + BY)
  })
  test('the extension to confirm the prompt stops there too', async () => {
    // One snapshot that never changes: the prompt is seen late and never confirmed.
    const f = fake({ signalAt: 7 * S, stopsAt: 0, slowMeasure: 14 * S })
    let reads = 0
    const seen = watched(f, () => (f.p.alive() || ++reads < 12 ? 'working' : 'waiting'), () => 1)
    expect(await runRemote(cfg, f.p)).toEqual({ kind: 'stopped' })
    expect(seen.at).toBeLessThanOrEqual(7 * S + BY)
  })
  test('the extension is given once: a prompt that comes and goes does not keep it open', async () => {
    const f = fake({ signalAt: 10 * S, stopsAt: 0 })
    const seen = watched(f, n => (n % 2 ? 'working' : 'waiting'))
    expect(await runRemote(cfg, f.p)).toEqual({ kind: 'stopped' })
    expect(seen.at - 10 * S).toBeLessThanOrEqual(10 * S + 500)
  })
})

describe('the history of a resume', () => {
  test('is sent before anything else happens', async () => {
    const f = fake({ signalAt: 1 * S, stopsAt: 0 })
    await runRemote({ ...cfg, resume: true }, { ...f.p, prepareWorkspace: async () => ({ baseCommit: 'a', resumeRef: 'c', nextSeq: 2 }) })
    expect(f.histories[0]).toMatchObject({ at: 0, withinMs: undefined })
  })
})

describe('the history of a normal turn', () => {
  test('keeps its own deadline, and is told what drops it', async () => {
    let t = 0
    const f = fake({ signalAt: 60 * S, stopsAt: 0 })
    let n = 0
    f.p.fleet = async () => ({ sessionId: 's', state: ++n === 1 ? 'working' : 'waiting', conversationId: 'c', polledAtMs: ++t })
    await runRemote(cfg, f.p)
    expect(f.histories[0]).toMatchObject({ withinMs: undefined, cut: true })
  })

  const never = () => new Promise<never>(() => {})
  const reporter = (logs: string[], signals: AbortSignal[]) => createHistoryReporter(
    { harness: 'claude', projectLabel: 'o/r', machineLabel: 'Nuvem' },
    { read: s => { signals.push(s); return never() }, post: never, sleep: async () => {}, now: () => 0, log: l => logs.push(l) },
    { resume: false },
  )
  test('a shorter budget is the deadline', async () => {
    const logs: string[] = [], signals: AbortSignal[] = []
    await reporter(logs, signals).report({ withinMs: 10 })
    expect(logs).toEqual(['history not sent in 10 ms; the next turn tries again'])
    expect(signals[0]!.aborted).toBe(true)
  })
  test('the cut drops what is in flight', async () => {
    const logs: string[] = [], signals: AbortSignal[] = []
    await reporter(logs, signals).report({ cut: new Promise(r => setTimeout(r, 10)) })
    expect(logs).toEqual(['told to stop: the history being sent is dropped'])
    expect(signals[0]!.aborted).toBe(true)
  })

  test('the runner port hands the budget to the reporter', async () => {
    const logs: string[] = []
    const h = runnerHistory({
      facts: { harness: 'claude', projectLabel: 'o/r', machineLabel: 'Nuvem' }, localBase: 'http://127.0.0.1:1', sessionId: () => 's', post: never,
      log: l => logs.push(l), resume: false, fetch: never as unknown as typeof fetch,
    })
    await h.ports.history({ withinMs: 10 })
    expect(logs).toEqual(['history not sent in 10 ms; the next turn tries again'])
  })
})
