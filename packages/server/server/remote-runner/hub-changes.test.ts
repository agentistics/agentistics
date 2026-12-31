/**
 * The runner against the hub's RN.9 follow-ups: a heartbeat before the restore, a final commit answered only after the stop, the cap
 * on uploads not committed, a 401 just after the identity was issued; and a stop that is read once per snapshot. Fake clock.
 */
import { describe, expect, test } from 'bun:test'
import { TunnelClient, type SocketLike } from '../cloud/tunnel/client'
import { __setFleetHostForTest, readFleet } from '../sessions/fleet-web'
import { cloudTransport, CloudError, FRESH_IDENTITY_MS } from './cloud-http'
import { createCloudSession, generateRunnerKeys, LeaseEndedError, type ExchangeOutcome } from './lease'
import { fleetViewOf, retryUnauthorized } from './main'
import { ACK_AFTER_STOP_MS, runRemote, type RunnerConfig, type RunnerPorts } from './runner'

const S = 1000
const cfg: RunnerConfig = { sessionId: 'r', executionId: 'e', workspaceId: 'w', projectId: 'p', harness: 'claude', resume: true, tickMs: 5 * S, heartbeatMs: 60 * S }

function fake(o: { state?: (t: number) => string; stopAt?: number; stamp?: (t: number) => number; suspendingAt?: number } = {}) {
  let t = 0
  const ev: string[] = []
  const stopAt = o.stopAt ?? 30 * S
  const state = o.state ?? (() => 'waiting')
  const p: RunnerPorts = {
    oomKilled: null, untilSignal: null, history: async () => {}, now: () => t, sleep: async ms => { t += ms }, alive: () => t < stopAt, signalled: () => t >= stopAt,
    prepareWorkspace: async () => { ev.push('restore'); return { baseCommit: 'a', resumeRef: 'c', nextSeq: 3 } },
    startTunnel: async () => ({ stop() {}, viewers: () => 1 }), openSession: async () => ({ ok: true, sessionId: 's' }), resumeSession: async () => ({ ok: true, sessionId: 's' }),
    fleet: async () => ({ sessionId: 's', state: state(t), conversationId: 'c', ...(o.stamp ? { polledAtMs: o.stamp(t) } : {}) }),
    measure: async () => ({ treeCpu: 0, totalCpu: 0, children: [] }),
    heartbeat: async () => { ev.push('beat'); return o.suspendingAt !== undefined && t >= o.suspendingAt ? 'suspending' : 'ok' },
    checkpoint: async seq => { ev.push(`ckpt:${seq}@${t}`); return { seq, sha256: '', size: 1, checkpointId: 'c', excluded: [], lost: [] } },
    committed: async (_r, x) => { ev.push(x?.final ? 'final' : 'committed') },
    log: l => ev.push(`log:${l}`),
  }
  return { p, ev, t: () => t }
}
const only = (ev: string[], re: RegExp) => ev.filter(e => re.test(e))

describe('a heartbeat before the restore', () => {
  test('beats first, and a lease already over restores nothing', async () => {
    const f = fake()
    await runRemote(cfg, f.p)
    expect(f.ev.slice(0, 2)).toEqual(['beat', 'restore'])
    const over = fake()
    over.p.heartbeat = async () => 'lease_over'
    expect(await runRemote(cfg, over.p)).toEqual({ kind: 'lease_over' })
    expect(over.ev).not.toContain('restore')
  })
  test('a long restore keeps beating, and a lease that ends during it ends the run', async () => {
    const f = fake()
    let beats = 0
    f.p.heartbeat = async () => (++beats > 2 ? 'lease_over' : 'ok')
    const restore = f.p.prepareWorkspace
    let during = 0
    f.p.prepareWorkspace = async r => { await new Promise(res => setTimeout(res, 60)); during = beats; return restore(r) }
    expect(await runRemote({ ...cfg, heartbeatMs: 5 }, f.p)).toEqual({ kind: 'lease_over' })
    expect(during).toBeGreaterThan(2)
  })
  test('a `suspending` said before the restore is served by the first tick', async () => {
    const f = fake()
    let n = 0
    f.p.heartbeat = async () => (n++ === 0 ? 'suspending' : 'ok')
    expect(await runRemote(cfg, f.p)).toMatchObject({ kind: 'suspended', reason: 'owner' })
  })
})

describe('the final commit is answered only after the stop', () => {
  const hanging = (signalAfterMs: number) => {
    const f = fake({ suspendingAt: 0 })
    let stop = () => {}
    const signal = new Promise<void>(r => { stop = r })
    f.p.untilSignal = () => signal
    f.p.committed = async () => { setTimeout(stop, signalAfterMs); await new Promise<never>(() => {}) }
    return f
  }
  test('leaves a little after the signal, with the answer still pending', async () => {
    const f = hanging(20)
    const from = Date.now()
    expect(await runRemote(cfg, f.p)).toMatchObject({ kind: 'suspended', reason: 'owner', seq: 3 })
    expect(Date.now() - from).toBeLessThan(ACK_AFTER_STOP_MS + 1_500)
    expect(f.ev.some(e => e.includes('before the final commit was answered'))).toBe(true)
  })
  test('an answer that arrives after the signal is still read: a refusal is not taken for a commit', async () => {
    const f = fake({ suspendingAt: 0 })
    f.p.untilSignal = () => Promise.resolve()
    f.p.committed = async () => { await new Promise(r => setTimeout(r, 10)); throw new CloudError(409, 'not_suspending', 'checkpoint.committed') }
    expect(await runRemote(cfg, f.p)).toMatchObject({ kind: 'suspend_failed' })
  })
})

describe('429 too_many_pending_uploads', () => {
  const full = () => new CloudError(429, 'too_many_pending_uploads', 'checkpoint upload')
  test('waits and sends the same number again', async () => {
    const f = fake({ suspendingAt: 0 })
    let n = 0
    const take = f.p.checkpoint
    f.p.checkpoint = async (seq, lost) => { const r = await take(seq, lost); if (++n < 3) throw full(); return r }
    expect(await runRemote(cfg, f.p)).toMatchObject({ kind: 'suspended', seq: 3 })
    expect(only(f.ev, /^ckpt/)).toEqual(['ckpt:3@10500', 'ckpt:3@12500', 'ckpt:3@16500'])
  })
  test('the stop checkpoint too, and a hub that stays full never gets the next number', async () => {
    const f = fake({ stopAt: 10 * S })
    const take = f.p.checkpoint
    f.p.checkpoint = async (seq, lost) => { await take(seq, lost); throw full() }
    expect(await runRemote(cfg, f.p)).toEqual({ kind: 'stopped' })
    const sent = only(f.ev, /^ckpt/)
    expect(sent).toHaveLength(3)
    expect(sent.every(e => e.startsWith('ckpt:3@'))).toBe(true)
  })
})

describe('a stop is read once per snapshot of the host', () => {
  test('one snapshot read twice is one reading', async () => {
    const f = fake({ state: t => (t < 10 * S ? 'working' : 'waiting'), stopAt: 10 * S, stamp: () => 7 })
    expect(await runRemote(cfg, f.p)).toEqual({ kind: 'stopped' })
    expect(only(f.ev, /^ckpt/)).toEqual([])
  })
  test('two snapshots are two readings, however close', async () => {
    const f = fake({ stopAt: 10 * S, stamp: t => t })
    expect(await runRemote(cfg, f.p)).toMatchObject({ kind: 'stopped', seq: 3 })
    expect(only(f.ev, /^ckpt/)).toEqual(['ckpt:3@10500'])
  })
  test('with no stamp, the two readings are one poll apart', async () => {
    const f = fake({ stopAt: 10 * S })
    await runRemote(cfg, f.p)
    expect(only(f.ev, /^ckpt/)).toEqual(['ckpt:3@15500'])
  })
  test('the stamp travels from the host poll to the runner', async () => {
    __setFleetHostForTest('en', { sessions: async () => ({ sessions: [], attention: 0, rang: [], polledAtMs: 4242 }) } as never)
    try { expect((await readFleet('en')).polledAtMs).toBe(4242) } finally { __setFleetHostForTest('en', null) }
    const body = JSON.stringify({ polledAtMs: 4242, sessions: [{ id: 's', state: 'waiting', harness: 'claude', conversationId: 'c' }] })
    expect(fleetViewOf(body, 'claude')).toEqual({ sessionId: 's', state: 'waiting', conversationId: 'c', polledAtMs: 4242 })
  })
})

describe('a stop signal ends the tick', () => {
  test('a signal during the sleep leaves with ONE checkpoint and no heartbeat of its own', async () => {
    // The turn ends on the very tick the signal lands: without the check, a turn-end checkpoint and then the stop's.
    const f = fake({ state: t => (t < 10 * S ? 'working' : 'waiting'), stopAt: 15 * S, stamp: t => t })
    expect(await runRemote({ ...cfg, heartbeatMs: 15 * S }, f.p)).toMatchObject({ kind: 'stopped' })
    expect(only(f.ev, /^ckpt/)).toHaveLength(1)
    expect(only(f.ev, /^beat/)).toHaveLength(1)
  })
})

describe('401 just after the identity was issued', () => {
  let now = 1_000_000
  async function world(statuses: number[]) {
    let exchanges = 0
    const session = createCloudSession({
      keys: generateRunnerKeys(), hubUrl: 'https://hub.example', now: () => now,
      exchange: async () => { exchanges++; return { ok: true, identity: { machineId: 'm', accessToken: `t${exchanges}`, accessUntil: now + 900_000 } as never } as ExchangeOutcome },
    })
    await session.identity()
    const waits: number[] = []
    const tokens: string[] = []
    const transport = cloudTransport({
      hubUrl: 'https://hub.example', workspaceId: 'w', executionId: 'e', session, now: () => now, sleep: async ms => { waits.push(ms); now += ms },
      fetch: (async (_u: unknown, init: RequestInit) => {
        tokens.push((init.headers as Record<string, string>).authorization!)
        const status = statuses.shift() ?? 401
        return new Response(status === 204 ? null : JSON.stringify({ error: 'invalid_token' }), { status })
      }) as unknown as typeof fetch,
    })
    return { transport, waits, tokens, exchanges: () => exchanges }
  }
  const open = { afterSeq: 0, at: '2026-12-31T00:00:00.000Z', prompt: 'x' }

  test('backs off and sends again with the same token, no renewal', async () => {
    const w = await world([401, 401, 204])
    await w.transport.putOpenTurn(open)
    expect(w.waits).toEqual([1_000, 2_000])
    expect(new Set(w.tokens)).toEqual(new Set(['DPoP t1']))
    expect(w.exchanges()).toBe(1)
  })
  test('one that goes on is an ordinary failure to try again, not the end of the run', async () => {
    const w = await world([])
    const err = await w.transport.putOpenTurn(open).then(() => null, e => e as Error)
    expect(err).toBeInstanceOf(CloudError)
    expect(w.waits).toEqual([1_000, 2_000, 4_000, 8_000, 16_000])
  })
  test('a streamed upload is not sent twice, and is not the end either', async () => {
    const w = await world([])
    const err = await w.transport.put(1, (async function* () { yield new Uint8Array(1) })()).then(() => null, e => e as Error)
    expect(err).toBeInstanceOf(CloudError)
    expect(w.tokens).toHaveLength(1)
  })
  test('an identity that is not fresh any more: the credential is gone', async () => {
    const w = await world([])
    now += FRESH_IDENTITY_MS
    const err = await w.transport.putOpenTurn(open).then(() => null, e => e as Error)
    expect((err as LeaseEndedError).why).toBe('credential_gone')
    expect(w.waits).toEqual([])
  })
  test('the tunnel dials again with its backoff instead of staying blocked', async () => {
    const delays: number[] = []
    const sockets: SocketLike[] = []
    const client = new TunnelClient({
      cloudUrl: 'https://cloud.example', upgradeHeaders: async () => ({}), probe: async () => ({ status: 401, body: {} }), onUnauthorized: retryUnauthorized,
      connect: () => { const s: SocketLike = { send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null }; sockets.push(s); return s },
      backoff: (n: number) => { delays.push(n); return 1 }, setTimer: (f: () => void, ms: number) => setTimeout(f, Math.min(ms, 5)), clearTimer: (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>),
    } as never)
    client.start()
    await new Promise(r => setTimeout(r, 20))
    sockets[0]!.onclose?.(1006, '')
    await new Promise(r => setTimeout(r, 50))
    client.stop()
    expect(sockets.length).toBeGreaterThan(1)
  })
})
