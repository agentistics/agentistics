/**
 * RN.9 P1 — mid-turn suspension (F5), the open turn and its one resend (§1.3), the harness OOM exit (§3.4).
 */
import { describe, expect, test } from 'bun:test'
import { CloudError, cloudTransport, type OpenTurnGet, type OpenTurnPut } from './cloud-http'
import { createOomWatch, OOM_EXIT_CODE, readOomKills } from './oom'
import { exitCode, remoteModeOf } from './main'
import { harnessRunning, DEFAULT_ROLES } from './proc-tree'
import { runRemote, type FleetView, type RunnerConfig, type RunnerPorts } from './runner'
import { lastRequest, MAX_PROMPT_BYTES, type TurnPrompt } from './turn-prompt'
import type { RemoteMode } from './mode'

const SEC = 1_000
const MIN = 60 * SEC
const cfg = (o: Partial<RunnerConfig> = {}): RunnerConfig => ({ sessionId: 'rs_1', executionId: 'ex_1', workspaceId: 'ws_1', projectId: 'proj', harness: 'claude', resume: false, tickMs: 5 * SEC, heartbeatMs: 30 * SEC, ...o })

interface Opts {
  state: (t: number, interrupted: boolean) => string | null
  signalAt?: number
  suspendingAt?: number
  /** ms after the interrupt until the harness waits; `null`: it never stops. */
  stopsAfter?: number | null
  turn?: (t: number) => TurnPrompt | null
  open?: OpenTurnGet | null | Error
  putFails?: (n: number) => Error | null
  getOnRetry?: OpenTurnGet | null
  mode?: (t: number) => RemoteMode | undefined
  oomAt?: number
  endAt?: number
}

function fake(o: Opts) {
  let t = 0
  let interruptedAt: number | null = null
  let gets = 0
  let puts = 0
  const calls: string[] = []
  const told: OpenTurnPut[] = []
  const sent: string[] = []
  const commits: { seq: number; final: boolean; mode?: string; state: string | null }[] = []
  const stateNow = () => {
    const done = interruptedAt !== null && o.stopsAfter !== null && t - interruptedAt >= (o.stopsAfter ?? 0)
    return done ? 'waiting' : o.state(t, interruptedAt !== null)
  }
  const ports: RunnerPorts = {
    now: () => t, sleep: async ms => { t += ms }, alive: () => t < (o.signalAt ?? o.endAt ?? 30 * MIN), signalled: () => o.signalAt !== undefined && t >= o.signalAt,
    prepareWorkspace: async resume => ({ baseCommit: 'abc', resumeRef: resume ? 'conv-1' : null, nextSeq: resume ? 4 : 1 }),
    startTunnel: async () => ({ stop: () => {}, viewers: () => 1 }),
    openSession: async i => { calls.push(`open:${i.mode}:${i.prompt ?? ''}`); return { ok: true, sessionId: 's1' } },
    resumeSession: async (_r, m) => { calls.push(`resume:${m}`); return { ok: true, sessionId: 's1' } },
    fleet: async () => { const s = stateNow(); const m = o.mode?.(t); return s ? ({ sessionId: 's1', state: s, conversationId: 'conv-1', ...(m ? { mode: m } : {}) } as FleetView) : null },
    measure: async () => ({ treeCpu: 0, totalCpu: 0, children: [] }),
    heartbeat: async () => (o.suspendingAt !== undefined && t >= o.suspendingAt ? 'suspending' : 'ok'), history: async () => {},
    checkpoint: async seq => { calls.push(`checkpoint:${seq}:${stateNow()}`); return { seq, sha256: 'h', size: 1, checkpointId: 'c', excluded: [], lost: [] } },
    committed: async (r, opt) => { commits.push({ seq: r.seq, final: opt?.final === true, mode: opt?.mode, state: stateNow() }) },
    interrupt: async id => { calls.push(`interrupt:${id}`); interruptedAt ??= t; return true },
    sendPrompt: async (id, text) => { sent.push(`${id}:${text}`); return true },
    openTurn: {
      put: async b => { const bad = o.putFails?.(++puts); told.push(b); if (bad) throw bad },
      get: async () => { if (++gets > 1) return o.getOnRetry ?? null; if (o.open instanceof Error) throw o.open; return o.open ?? null },
    },
    turnPrompt: async () => o.turn?.(t) ?? null,
    oomKilled: () => o.oomAt !== undefined && t >= o.oomAt, untilSignal: null,
    log: l => calls.push(`log:${l}`),
  }
  return { ports, calls, told, sent, commits, now: () => t, gets: () => gets }
}

describe('suspension and SIGTERM mid-turn (F5)', () => {
  const working = () => 'working'
  test('the owner suspends: the harness is interrupted and the checkpoint waits for it', async () => {
    const f = fake({ state: working, suspendingAt: MIN, stopsAfter: 3 * SEC })
    const exit = await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
    expect(exit).toMatchObject({ kind: 'suspended', reason: 'owner' })
    expect(f.calls).toContain('interrupt:s1')
    expect(f.commits).toEqual([{ seq: 1, final: true, mode: 'ask', state: 'waiting' }])
  })
  test('a harness that does not stop in 10 s: no checkpoint, the last committed one stands', async () => {
    const f = fake({ state: working, suspendingAt: MIN, stopsAfter: null })
    const before = MIN
    expect(await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)).toEqual({ kind: 'suspend_failed', reason: 'turn_not_stopped' })
    expect(f.commits).toEqual([])
    expect(f.calls.some(c => c.startsWith('checkpoint'))).toBe(false)
    expect(f.now() - before).toBeGreaterThanOrEqual(10 * SEC)
    expect(f.now() - before).toBeLessThan(20 * SEC)
  })
  test('SIGTERM mid-turn interrupts first', async () => {
    const f = fake({ state: working, signalAt: MIN, stopsAfter: 2 * SEC })
    expect(await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)).toEqual({ kind: 'stopped', seq: 1 })
    expect(f.commits.map(c => c.state)).toEqual(['waiting'])
  })
  test('SIGTERM with a harness that does not stop leaves without a checkpoint', async () => {
    const f = fake({ state: working, signalAt: MIN, stopsAfter: null })
    expect(await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)).toEqual({ kind: 'stopped' })
    expect(f.commits).toEqual([])
  })
  test('an approval pending is mid-turn too; a waiting harness is not interrupted', async () => {
    const a = fake({ state: () => 'waiting-approval', suspendingAt: MIN, stopsAfter: SEC })
    await runRemote(cfg({ initial: { harness: 'claude' } }), a.ports)
    expect(a.calls).toContain('interrupt:s1')
    const b = fake({ state: () => 'waiting', suspendingAt: MIN })
    await runRemote(cfg({ initial: { harness: 'claude' } }), b.ports)
    expect(b.calls.some(c => c.startsWith('interrupt'))).toBe(false)
  })
})

describe('open-turn: the request of the turn in progress', () => {
  const turnFrom = (at: number, later: TurnPrompt) => (t: number) => (t >= at ? later : { id: 'old', prompt: 'the restored one' })
  /** Working between 20 s and 40 s. */
  const oneTurn = (t: number) => (t >= 20 * SEC && t < 40 * SEC ? 'working' : 'waiting')

  test('told once at the start of the turn, against the last committed checkpoint, with the mode in use', async () => {
    const f = fake({ state: oneTurn, turn: turnFrom(15 * SEC, { id: 'u1', prompt: 'do it' }), mode: () => 'accept-edits', endAt: MIN })
    await runRemote(cfg({ resume: true, resumeMode: 'accept-edits' }), f.ports)
    expect(f.told).toEqual([{ afterSeq: 3, at: new Date(20 * SEC).toISOString(), prompt: 'do it', mode: 'accept-edits' }])
    expect(f.commits.every(c => c.mode === 'accept-edits')).toBe(true)
  })
  test('the next turn names the checkpoint just committed', async () => {
    const state = (t: number) => ((t >= 20 * SEC && t < 30 * SEC) || (t >= 60 * SEC && t < 70 * SEC) ? 'working' : 'waiting')
    const f = fake({ state, turn: t => (t >= 55 * SEC ? { id: 'u2', prompt: 'two' } : t >= 15 * SEC ? { id: 'u1', prompt: 'one' } : null), endAt: 90 * SEC })
    await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
    expect(f.told.map(x => [x.afterSeq, x.prompt])).toEqual([[0, 'one'], [1, 'two']])
  })
  test('the mode a viewer switched to is what travels', async () => {
    const f = fake({ state: oneTurn, turn: turnFrom(15 * SEC, { id: 'u1', prompt: 'p' }), mode: t => (t >= 10 * SEC ? 'plan' : undefined), endAt: MIN })
    await runRemote(cfg({ initial: { harness: 'claude', mode: 'accept-edits' } }), f.ports)
    expect(f.told[0]!.mode).toBe('plan')
    expect(f.commits[0]!.mode).toBe('plan')
  })
  test('a transcript with no new request tells nothing', async () => {
    const f = fake({ state: oneTurn, turn: () => ({ id: 'old', prompt: 'the restored one' }), endAt: MIN })
    await runRemote(cfg({ resume: true }), f.ports)
    expect(f.told).toEqual([])
  })
  test('a failing open-turn never ends the run', async () => {
    const f = fake({ state: oneTurn, turn: turnFrom(15 * SEC, { id: 'u1', prompt: 'p' }), putFails: () => new Error('hub down'), endAt: MIN })
    expect(await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)).toEqual({ kind: 'stopped' })
    expect(f.commits).toHaveLength(1)
    expect(f.calls.some(c => c.startsWith('log:open-turn failed'))).toBe(true)
    const g = fake({ state: () => 'waiting', open: new Error('503'), endAt: MIN })
    expect(await runRemote(cfg({ resume: true }), g.ports)).toEqual({ kind: 'stopped' })
    expect(g.calls).toContain('resume:ask')
  })
  test('409 out_of_order: the hub is re-read and asked once more, never in a loop', async () => {
    const conflict = new CloudError(409, 'out_of_order', 'open-turn')
    const f = fake({ state: oneTurn, turn: turnFrom(15 * SEC, { id: 'u1', prompt: 'p' }), putFails: () => conflict, getOnRetry: { afterSeq: 7, at: '', redo: false }, endAt: MIN })
    await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
    expect(f.told.map(x => x.afterSeq)).toEqual([0, 7])
    expect(f.gets()).toBe(2)
    expect(f.commits[0]!.seq).toBe(8)
    const g = fake({ state: oneTurn, turn: turnFrom(15 * SEC, { id: 'u1', prompt: 'p' }), putFails: () => conflict, endAt: MIN })
    await runRemote(cfg({ initial: { harness: 'claude' } }), g.ports)
    expect(g.told.map(x => x.afterSeq)).toEqual([0, 1])
  })
})

describe('the lost turn is redone once', () => {
  const redo: OpenTurnGet = { afterSeq: 3, at: '', redo: true, prompt: 'finish it' }
  const ready = (t: number) => (t >= 2 * SEC ? 'waiting' : null)

  test('a resume sends the request once, when the harness is ready', async () => {
    const f = fake({ state: ready, open: redo, endAt: 5 * MIN })
    await runRemote(cfg({ resume: true }), f.ports)
    expect(f.sent).toEqual(['s1:finish it'])
  })
  test('`redo: false` sends nothing, even with a prompt', async () => {
    const f = fake({ state: ready, open: { ...redo, redo: false }, endAt: 5 * MIN })
    await runRemote(cfg({ resume: true }), f.ports)
    expect(f.sent).toEqual([])
  })
  test('with no checkpoint the session is opened here and the request sent, the launcher prompt not repeated', async () => {
    const f = fake({ state: ready, open: { ...redo, afterSeq: 0 }, endAt: 5 * MIN })
    await runRemote(cfg(), f.ports)
    expect(f.calls).toContain('open:ask:')
    expect(f.sent).toEqual(['s1:finish it'])
    const g = fake({ state: ready, open: { ...redo, afterSeq: 0 }, endAt: 5 * MIN })
    await runRemote(cfg({ initial: { harness: 'claude', mode: 'plan', prompt: 'the launcher one' } }), g.ports)
    expect(g.calls).toContain('open:plan:')
    expect(g.sent).toEqual(['s1:finish it'])
  })
  test('a new session with no open turn keeps its own prompt and sends nothing', async () => {
    const f = fake({ state: ready, endAt: 5 * MIN })
    await runRemote(cfg({ initial: { harness: 'claude', prompt: 'own' } }), f.ports)
    expect(f.calls).toContain('open:ask:own')
    expect(f.sent).toEqual([])
  })
  test('a harness that is never ready costs the redo, not the run', async () => {
    const f = fake({ state: () => 'working', open: redo, endAt: 2 * MIN })
    await runRemote(cfg({ resume: true }), f.ports)
    expect(f.sent).toEqual([])
    expect(f.calls.some(c => c.startsWith('log:the harness was never ready'))).toBe(true)
  })
})

describe('the harness killed for memory', () => {
  test('ends the run with the OOM exit and no checkpoint', async () => {
    const f = fake({ state: () => 'working', oomAt: MIN })
    const exit = await runRemote(cfg({ initial: { harness: 'claude' } }), f.ports)
    expect(exit).toEqual({ kind: 'oom' })
    expect(f.commits).toEqual([])
    expect(exitCode(exit)).toBe(86)
    expect(OOM_EXIT_CODE).toBe(86)
    expect([exitCode({ kind: 'lease_over' }), exitCode({ kind: 'refused', reason: 'x' })]).toEqual([0, 1])
  })
  test('memory.events: only `oom_kill` counts', () => {
    expect(readOomKills(() => 'low 0\nhigh 0\nmax 3\noom 2\noom_kill 1\noom_group_kill 0\n')).toBe(1)
    expect(readOomKills(() => { throw new Error('no file') })).toBeNull()
    expect(readOomKills(() => 'oom 2\n')).toBeNull()
  })
  test('the counter rose AND the harness is gone', () => {
    let kills = 0, alive = true
    const watch = createOomWatch(() => kills, () => alive)
    expect(watch()).toBe(false)
    kills = 1 // a child was killed, the harness lives
    expect(watch()).toBe(false)
    alive = false // it left later with no new kill: not an OOM
    expect(watch()).toBe(false)
    kills = 2
    expect(watch()).toBe(true)
  })
  test('the harness is recognised by what runs, or by the process name', () => {
    const p = (comm: string, cmd: string) => [{ pid: 2, ppid: 1, comm, cmd, ticks: 0 }]
    expect(harnessRunning(p('claude', '/home/runner/.local/share/claude/versions/2.1.0 --resume'), DEFAULT_ROLES)).toBe(true)
    expect(harnessRunning(p('node', 'node /x/@anthropic-ai/claude-code/cli.js'), DEFAULT_ROLES)).toBe(true)
    expect(harnessRunning(p('bun', 'bun test /work/claude'), DEFAULT_ROLES)).toBe(false)
  })
})

describe('the transcript reader', () => {
  const line = (o: Record<string, unknown>) => JSON.stringify({ type: 'user', uuid: 'u', ...o })
  const user = (content: unknown, o: Record<string, unknown> = {}) => line({ message: { role: 'user', content }, ...o })

  test('the newest request, past tool results, harness entries and subagents', () => {
    const jsonl = [
      user('first', { uuid: 'a' }), user([{ type: 'text', text: 'second' }], { uuid: 'b' }),
      user([{ type: 'tool_result', content: 'x' }], { uuid: 'c' }), user('[Request interrupted by user]', { uuid: 'd' }),
      user('meta', { uuid: 'e', isMeta: true }), user('sub', { uuid: 'f', isSidechain: true }), '{not json "user"', '',
    ].join('\n')
    expect(lastRequest(jsonl)).toEqual({ id: 'b', prompt: 'second' })
    expect(lastRequest('')).toBeNull()
  })
  test('what cannot be sent again is told as null', () => {
    expect(lastRequest(user([{ type: 'text', text: 'see' }, { type: 'image', source: {} }]))).toEqual({ id: 'u', prompt: null })
    expect(lastRequest(user('look at /home/runner/.agentistics/attachments/x.png'))).toEqual({ id: 'u', prompt: null })
    expect(lastRequest(user('<command-name>/compact</command-name>'))).toEqual({ id: 'u', prompt: null })
    expect(lastRequest(user('é'.repeat(MAX_PROMPT_BYTES / 2 + 1)))).toEqual({ id: 'u', prompt: null })
    expect(lastRequest(user('é'.repeat(MAX_PROMPT_BYTES / 2)))!.prompt).not.toBeNull()
  })
})

describe('the wire', () => {
  test('mode words, and the open-turn routes and bodies', async () => {
    expect([remoteModeOf(undefined), remoteModeOf({ id: 'plan' }), remoteModeOf({ id: 'accept-edits' }), remoteModeOf({ id: 'manual' }), remoteModeOf({ id: 'bypass' })]).toEqual([undefined, 'plan', 'accept-edits', 'ask', 'ask'])
    const seen: string[] = []
    let reply = () => new Response(null, { status: 204 })
    const t = cloudTransport({ hubUrl: 'https://hub.example', workspaceId: 'ws', executionId: 'ex', session: { signedHeaders: async () => ({}) } as never,
      fetch: (async (u: string, i: RequestInit) => { seen.push(`${i.method} ${u} ${i.body ?? ''}`); return reply() }) as unknown as typeof fetch })
    await t.putOpenTurn({ afterSeq: 2, at: 'now', prompt: null, mode: 'plan' })
    await t.committed({ seq: 3, sha256: 's', size: 1, checkpointId: 'c', excluded: [], lost: [] }, { mode: 'accept-edits' })
    expect(seen[0]).toBe('PUT https://hub.example/v1/runner/ws/executions/ex/open-turn {"afterSeq":2,"at":"now","prompt":null,"mode":"plan"}')
    expect(seen[1]).toContain('"mode":"accept-edits"')
    reply = () => Response.json({ afterSeq: 2, at: 'now', redo: true, prompt: 'go' })
    expect(await t.getOpenTurn()).toEqual({ afterSeq: 2, at: 'now', redo: true, prompt: 'go' })
    reply = () => Response.json({ error: 'no_open_turn' }, { status: 404 })
    expect(await t.getOpenTurn()).toBeNull()
    reply = () => Response.json({ error: 'out_of_order' }, { status: 409 })
    await expect(t.putOpenTurn({ afterSeq: 1, at: 'n', prompt: 'x' })).rejects.toMatchObject({ outOfOrder: true })
  })
})
