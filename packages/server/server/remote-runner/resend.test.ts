/**
 * RN.9-REENVIO — the lost request is used up only when the hub is told it was TYPED (`open-turn`, or `resent` on a commit), and
 * nothing is committed between the read and the typing. Plus the stop-path cases around it. Fake clock.
 */
import { describe, expect, test } from 'bun:test'
import { CloudError, cloudHistory, cloudTransport, RESENT_500_WAITS_MS } from './cloud-http'
import type { OpenTurnPut } from './cloud-http'
import { LeaseEndedError } from './lease'
import { runRemote, type RunnerConfig, type RunnerPorts } from './runner'

const S = 1000
const cfg: RunnerConfig = { sessionId: 'r', executionId: 'e', workspaceId: 'w', projectId: 'p', harness: 'claude', resume: true, tickMs: 5 * S, heartbeatMs: 60 * S }

interface Opts {
  state?: (t: number) => string
  stopAt?: number
  suspendingAt?: number
  /** Thrown by the n-th `open-turn` PUT. */
  putFails?: (n: number) => Error | null
  /** Thrown by the n-th commit. */
  commitFails?: (n: number) => Error | null
  redo?: boolean
  prompt?: (t: number) => { id: string; prompt: string } | null
  viewers?: number
}

/** A hub and a harness on a fake clock. */
function fake(o: Opts = {}) {
  let t = 0, puts = 0, commits = 0
  const ev: string[] = []
  const bodies: OpenTurnPut[] = []
  const stopAt = o.stopAt ?? 40 * S
  const state = o.state ?? (() => 'waiting')
  const p: RunnerPorts = {
    oomKilled: null, untilSignal: null, history: async () => {}, now: () => t, sleep: async ms => { t += ms }, alive: () => t < stopAt, signalled: () => t >= stopAt,
    prepareWorkspace: async () => ({ baseCommit: 'a', resumeRef: 'c', nextSeq: 3 }),
    startTunnel: async () => ({ stop() {}, viewers: () => o.viewers ?? 1 }), openSession: async () => ({ ok: true, sessionId: 's' }), resumeSession: async () => ({ ok: true, sessionId: 's' }),
    fleet: async () => ({ sessionId: 's', state: state(t), conversationId: 'c', polledAtMs: t }),
    measure: async () => ({ treeCpu: 0, totalCpu: 0, children: [] }),
    heartbeat: async () => (o.suspendingAt !== undefined && t >= o.suspendingAt ? 'suspending' : 'ok'),
    openTurn: {
      get: async () => (o.redo === false ? null : { afterSeq: 2, at: '', redo: true, prompt: 'lost' }),
      put: async b => { ev.push(`put@${t}`); bodies.push(b); const e = o.putFails?.(++puts); if (e) throw e },
    },
    sendPrompt: async () => { ev.push(`send@${t}`); return true },
    turnPrompt: async () => o.prompt?.(t) ?? null,
    checkpoint: async seq => { ev.push(`ckpt:${seq}@${t}`); return { seq, sha256: '', size: 1, checkpointId: 'c', excluded: [], lost: [] } },
    committed: async (_r, x) => { const e = o.commitFails?.(++commits); ev.push(`commit${x?.final ? ':final' : ''}${x?.resent ? ':resent' : ''}${e ? ':failed' : ''}`); if (e) throw e },
    log: () => {},
  }
  return { p, ev, bodies, t: () => t }
}
const only = (ev: string[], re: RegExp) => ev.filter(e => re.test(e))
const down = () => new CloudError(503, 'unavailable', 'open-turn')
/** A turn that ends at the second `waiting` after `until`. */
const turn = (from: number, until: number) => (t: number) => (t >= from && t < until ? 'working' : 'waiting')

describe('rule 1: the hub is told right after the typing', () => {
  test('in the same tick, with the afterSeq of the read, and with no model call at all', async () => {
    const f = fake()
    f.p.lastModelCallAt = () => null
    await runRemote(cfg, f.p)
    expect(only(f.ev, /^(send|put)/)).toEqual(['send@5000', 'put@5000'])
    expect(f.bodies[0]).toMatchObject({ afterSeq: 2, prompt: 'lost', mode: 'ask' })
  })
  test('the typed request showing up in the transcript is not told again; the next one is, with no prompt to redo', async () => {
    const f = fake({ state: t => (t < 10 * S ? 'waiting' : 'working'), prompt: t => (t < 10 * S ? null : t < 25 * S ? { id: 'typed', prompt: 'lost' } : { id: 'next', prompt: 'and this' }) })
    await runRemote(cfg, f.p)
    expect(f.bodies.map(b => b.prompt)).toEqual(['lost', null])
  })
  test('a commit that came before the transcript was looked at adopts the typed request too', async () => {
    // The turn ends with no look at the transcript while working; the next request is a new one and is told whole.
    let reads = 0
    const f = fake({ stopAt: 60 * S, state: t => (t === 10 * S || t >= 30 * S ? 'working' : 'waiting'), prompt: t => (t < 10 * S ? null : t < 30 * S ? { id: 'typed', prompt: 'lost' } : { id: 'next', prompt: 'and this' }) })
    f.p.lastModelCallAt = () => (f.t() < 15 * S ? (reads++, null) : f.t())
    await runRemote(cfg, f.p)
    expect(only(f.ev, /^commit/).length).toBeGreaterThan(0)
    expect(f.bodies.map(b => b.prompt)).toEqual(['lost', 'and this'])
  })
})

describe('rule 2: until that PUT passes, every commit says `resent`', () => {
  test('a PUT that passed: no commit says it', async () => {
    const f = fake({ state: turn(10 * S, 20 * S) })
    await runRemote(cfg, f.p)
    expect(only(f.ev, /^commit/)).toEqual(['commit', 'commit'])
  })
  test('a passing failure: sent again on each tick, and no `resent` once it went through', async () => {
    const f = fake({ state: turn(15 * S, 25 * S), putFails: n => (n < 3 ? down() : null) })
    await runRemote(cfg, f.p)
    expect(only(f.ev, /^put/)).toEqual(['put@5000', 'put@10000', 'put@15000'])
    expect(only(f.ev, /^commit/)[0]).toBe('commit')
  })
  test('a hub that stays down: the turn end says `resent`, and after that commit nothing is left to confirm', async () => {
    const f = fake({ state: turn(10 * S, 20 * S), putFails: () => down() })
    await runRemote(cfg, f.p)
    expect(only(f.ev, /^commit/)).toEqual(['commit:resent', 'commit'])
    const after = f.ev.slice(f.ev.indexOf('commit:resent'))
    expect(only(after, /^put/)).toEqual([])
  })
  test('a commit that failed keeps saying it', async () => {
    const f = fake({ suspendingAt: 30 * S, putFails: () => down(), commitFails: n => (n === 1 ? new Error('net') : null) })
    f.p.heartbeat = async () => (f.t() >= 10 * S ? 'suspending' : 'ok')
    await runRemote({ ...cfg, heartbeatMs: 5 * S }, f.p)
    expect(only(f.ev, /^commit/)).toEqual(['commit:final:resent:failed', 'commit:final:resent'])
  })
  test('a stop: the last commit says it', async () => {
    const f = fake({ stopAt: 12 * S, putFails: () => down() })
    await runRemote(cfg, f.p)
    expect(only(f.ev, /^commit/)).toEqual(['commit:resent'])
  })
  test('a PUT refused for good is not sent again, and the commits carry the confirmation', async () => {
    const f = fake({ stopAt: 30 * S, putFails: () => new CloudError(409, 'out_of_order', 'open-turn') })
    await runRemote(cfg, f.p)
    expect(only(f.ev, /^put/)).toEqual(['put@5000'])
    expect(only(f.ev, /^commit/)).toEqual(['commit:resent'])
  })
})

describe('rule 2 on the wire', () => {
  const session = { signedHeaders: async () => ({}), issuedAt: () => 0 }
  const take = { seq: 4, sha256: 'a'.repeat(64), size: 1, checkpointId: 'c', excluded: [], lost: [] }
  const hub = (answers: number[]) => {
    const sent: Record<string, unknown>[] = []
    const waits: number[] = []
    const t = cloudTransport({
      hubUrl: 'https://h', workspaceId: 'w', executionId: 'e', session: session as never, sleep: async ms => { waits.push(ms) },
      fetch: (async (_u: string, i: RequestInit) => { sent.push(JSON.parse(String(i.body))); return Response.json({ error: 'x' }, { status: answers[sent.length - 1] ?? 200 }) }) as never,
    })
    return { t, sent, waits }
  }
  test('`resent: true` is in the body only when asked', async () => {
    const h = hub([])
    await h.t.committed(take, { resent: true })
    await h.t.committed(take, {})
    expect(h.sent.map(b => b.resent)).toEqual([true, undefined])
  })
  test('an old hub answers 400 to the field: sent again without it', async () => {
    const h = hub([400])
    await h.t.committed(take, { final: true, resent: true })
    expect(h.sent.map(b => [b.resent, b.final])).toEqual([[true, true], [undefined, true]])
  })
  test('a 500 is retried with the field, after a wait', async () => {
    const h = hub([500, 500])
    await h.t.committed(take, { resent: true })
    expect(h.sent.map(b => b.resent)).toEqual([true, true, true])
    expect(h.waits).toEqual([...RESENT_500_WAITS_MS])
  })
  test('a 500 that stays fails the commit', async () => {
    const h = hub([500, 500, 500])
    await expect(h.t.committed(take, { resent: true })).rejects.toThrow()
    expect(h.sent).toHaveLength(3)
  })
  test('without `resent`, neither answer is sent again here', async () => {
    for (const status of [400, 500]) {
      const h = hub([status])
      await expect(h.t.committed(take, {})).rejects.toThrow()
      expect(h.sent).toHaveLength(1)
    }
  })
})

describe('rule 3: a request not typed stays with the hub, so leaving commits as always', () => {
  const notReady = (t: number) => (t < 12 * S ? 'working' : 'waiting')
  test('SIGTERM with the request read and not typed: a checkpoint, nothing typed, nothing said about it', async () => {
    const f = fake({ state: notReady, stopAt: 12 * S })
    expect(await runRemote(cfg, f.p)).toEqual({ kind: 'stopped', seq: 3 })
    expect(only(f.ev, /^(send|put|commit)/)).toEqual(['commit'])
  })
  test('the owner suspends with the request read and not typed: the final commit goes, and nothing is typed', async () => {
    let first = true
    const f = fake({ state: () => 'waiting', commitFails: () => { const e = first ? new Error('net') : null; first = false; return e } })
    f.p.heartbeat = async () => 'suspending'
    expect(await runRemote(cfg, f.p)).toMatchObject({ kind: 'suspended', reason: 'owner' })
    expect(only(f.ev, /^(send|put|commit)/)).toEqual(['commit:final:failed', 'commit:final'])
  })
})

describe('rule 4: nothing is committed between the read and the typing', () => {
  test('no other request is told meanwhile: the hub would read it as the lost one typed', async () => {
    // Someone's turn at the viewer's terminal before the resend could be typed.
    const f = fake({ stopAt: 40 * S, state: t => (t < 25 * S ? 'working' : 'waiting'), prompt: t => (t < 5 * S ? null : { id: 'theirs', prompt: 'theirs' }) })
    await runRemote(cfg, f.p)
    expect(only(f.ev, /^(send|put)/)).toEqual(['send@25000', 'put@25000'])
    expect(f.bodies[0]!.prompt).toBe('lost')
  })
  test('an idle suspension waits for the resend to be typed or given up', async () => {
    const f = fake({ stopAt: 90 * S, viewers: 0, state: () => 'waiting-approval' })
    const out = await runRemote({ ...cfg, idle: { idleMs: 10 * S } }, f.p)
    expect(out).toMatchObject({ kind: 'suspended', reason: 'quiet' })
    expect(f.t()).toBeGreaterThanOrEqual(60 * S)
    expect(only(f.ev, /^send/)).toEqual([])
  })
})

describe('P3: the stop path around a history that takes long', () => {
  test('a turn that starts during the history of a suspension is not committed over', async () => {
    let until = -1
    const f = fake({ redo: false, stopAt: 200 * S, suspendingAt: 0 })
    f.p.fleet = async () => ({ sessionId: 's', state: f.t() < until ? 'working' : 'waiting', conversationId: 'c', polledAtMs: f.t() })
    let n = 0
    f.p.history = async h => { if (h?.withinMs !== undefined && ++n === 1) { until = f.t() + 8 * S; f.ev.push(`turn@${f.t()}`) } }
    expect(await runRemote(cfg, f.p)).toMatchObject({ kind: 'suspended' })
    const commitAt = Number(only(f.ev, /^ckpt/)[0]!.split('@')[1])
    expect(commitAt).toBeGreaterThanOrEqual(until)
  })
  test('the same on SIGTERM: the turn is stopped again, or no checkpoint', async () => {
    let started = false
    const f = fake({ redo: false, stopAt: 12 * S })
    f.p.fleet = async () => ({ sessionId: 's', state: started ? 'working' : 'waiting', conversationId: 'c', polledAtMs: f.t() })
    f.p.history = async h => { if (h?.withinMs !== undefined) started = true }
    expect(await runRemote(cfg, f.p)).toEqual({ kind: 'stopped' })
    expect(only(f.ev, /^ckpt/)).toEqual([])
  })
  test('a signal just before the end-of-turn history: only the stop\'s own history, inside its deadline, and one checkpoint', async () => {
    let dead = false, waiting = 0
    const asked: (number | undefined)[] = []
    const f = fake({ redo: false })
    f.p.alive = () => !dead; f.p.signalled = () => dead
    f.p.fleet = async () => {
      const state = f.t() < 10 * S ? 'working' : 'waiting'
      // The second `waiting` is the turn's end.
      if (state === 'waiting' && ++waiting === 2) dead = true
      return { sessionId: 's', state, conversationId: 'c', polledAtMs: f.t() }
    }
    f.p.history = async h => { if (dead) asked.push(h?.withinMs) }
    await runRemote(cfg, f.p)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toBeGreaterThan(0)
    expect(only(f.ev, /^ckpt/)).toHaveLength(1)
  })
})

describe('a request to the hub can be dropped', () => {
  const session = { signedHeaders: async () => ({}), issuedAt: () => 0 }
  const seen: (AbortSignal | undefined)[] = []
  const base = { hubUrl: 'https://h', workspaceId: 'w', executionId: 'e', session: session as never, fetch: (async (_u: string, i: RequestInit) => { seen.push(i.signal ?? undefined); return Response.json({}, { status: 404 }) }) as never }
  test('the caller\'s signal goes with it', async () => {
    const c = new AbortController()
    await cloudHistory(base)({}, c.signal)
    expect(seen.at(-1)).toBe(c.signal)
  })
  test('a call with its own time limit carries one', async () => {
    await cloudTransport(base).getOpenTurn()
    expect(seen.at(-1)).toBeInstanceOf(AbortSignal)
  })
})

/** The hub's rules for the open turn and the commit (RN.9, Cloud `9f13726`), reduced to what these cases read. */
function hub() {
  type Rec = { afterSeq: number; sealed: string | null; confirmed: boolean; writer: string; redoneBy: string | null; claimSeq: number | null }
  const h = { seq: 2, rec: { afterSeq: 2, sealed: 'lost', confirmed: false, writer: 'e0', redoneBy: null, claimSeq: null } as Rec | null, audit: [] as string[] }
  /** Puts the execution `e` on the hub, in front of the fake runner. */
  const serve = (f: ReturnType<typeof fake>, e: string) => {
    f.p.prepareWorkspace = async () => ({ baseCommit: 'a', resumeRef: 'c', nextSeq: h.seq + 1 })
    f.p.openTurn = {
      get: async () => {
        const t = h.rec
        if (!t) return null
        const toRedo = t.sealed !== null && !t.confirmed && t.writer !== e
        if (t.afterSeq !== h.seq && !(toRedo && t.afterSeq < h.seq)) return null
        if (toRedo && t.redoneBy !== e) { t.redoneBy = e; t.claimSeq = h.seq }
        const redo = toRedo && t.redoneBy === e
        return { afterSeq: h.seq, at: '', redo, ...(redo ? { prompt: t.sealed! } : {}) }
      },
      put: async b => {
        f.ev.push(`put:${b.prompt}:${b.afterSeq}`)
        const had = h.rec
        const resent = !!had && had.redoneBy === e && had.claimSeq === b.afterSeq
        const same = resent || had?.afterSeq === b.afterSeq
        if (resent && !had.confirmed) h.audit.push(`turn_redone ${e}`)
        h.rec = { afterSeq: b.afterSeq, sealed: b.prompt, writer: e, redoneBy: same ? had!.redoneBy : null, confirmed: resent || (same && had!.confirmed), claimSeq: same ? had!.claimSeq : null }
      },
    }
    const committed = f.p.committed
    f.p.committed = async (r, x) => {
      await committed(r, x)
      const t = h.rec
      if (x?.resent && t?.redoneBy === e && !t.confirmed) { t.confirmed = true; h.audit.push(`turn_redone ${e}`) }
      h.seq = r.seq
      if (h.rec && h.rec.afterSeq < r.seq && (h.rec.sealed === null || h.rec.confirmed || h.rec.writer === e)) h.rec = null
    }
    return f
  }
  return { h, serve }
}
const acts = (ev: string[]) => only(ev, /^(send|put|commit)/).map(e => e.replace(/@\d+/, ''))

describe('giving up on the typing: the next request is not the lost one typed', () => {
  test('never ready for 60 s: committed at the first prompt, then the new request is told over the new seq and can be redone', async () => {
    const { h, serve } = hub()
    const f = serve(fake({ stopAt: 100 * S, state: t => (t < 70 * S ? 'waiting-approval' : t >= 80 * S ? 'working' : 'waiting'), prompt: t => (t < 80 * S ? null : { id: 'n', prompt: 'new' }) }), 'e1')
    f.p.signalled = () => false
    await runRemote(cfg, f.p)
    expect(acts(f.ev)).toEqual(['commit', 'put:new:3'])
    expect(h.audit).toEqual([])
    expect(h.rec).toMatchObject({ sealed: 'new', confirmed: false, writer: 'e1', afterSeq: 3 })
  })
  test('the new request starts before any prompt was seen: it is not told, and the turn end moves the seq', async () => {
    const { h, serve } = hub()
    const f = serve(fake({ stopAt: 110 * S, state: t => (t < 70 * S ? 'waiting-approval' : t < 90 * S ? 'working' : 'waiting'), prompt: t => (t < 70 * S ? null : { id: 'n', prompt: 'new' }) }), 'e1')
    await runRemote(cfg, f.p)
    expect(only(f.ev, /^(send|put)/)).toEqual([])
    expect(h.audit).toEqual([])
    expect(h.rec).toMatchObject({ sealed: 'lost', confirmed: false })
  })
  test('the typing failed: committed at once without `resent` and without a PUT', async () => {
    const { h, serve } = hub()
    const f = serve(fake({ stopAt: 40 * S, state: t => (t < 20 * S ? 'waiting' : 'working'), prompt: t => (t < 20 * S ? null : { id: 'n', prompt: 'new' }) }), 'e1')
    f.p.sendPrompt = async () => { f.ev.push('send'); return false }
    f.p.signalled = () => false
    await runRemote(cfg, f.p)
    expect(acts(f.ev)).toEqual(['send', 'commit', 'put:new:3'])
    expect(h.audit).toEqual([])
    expect(h.rec).toMatchObject({ sealed: 'new', confirmed: false })
  })
  test('the read whose answer never arrived claimed it too: the same commit comes before any PUT', async () => {
    const { h, serve } = hub()
    const f = serve(fake({ stopAt: 40 * S, state: t => (t < 20 * S ? 'waiting' : 'working'), prompt: t => (t < 20 * S ? null : { id: 'n', prompt: 'new' }) }), 'e1')
    const get = f.p.openTurn!.get
    f.p.openTurn!.get = async () => { await get(); throw down() }
    f.p.signalled = () => false
    await runRemote(cfg, f.p)
    expect(acts(f.ev)).toEqual(['commit', 'put:new:3'])
    expect(h.audit).toEqual([])
  })
  test('that commit failing: tried three times, and nothing is told over the old seq', async () => {
    const { h, serve } = hub()
    const f = serve(fake({ stopAt: 60 * S, commitFails: () => new Error('net'), state: t => (t < 30 * S ? 'waiting' : 'working'), prompt: t => (t < 30 * S ? null : { id: 'n', prompt: 'new' }) }), 'e1')
    f.p.sendPrompt = async () => false
    f.p.signalled = () => false
    await runRemote(cfg, f.p)
    expect(acts(f.ev)).toEqual(['commit:failed', 'commit:failed', 'commit:failed'])
    expect(h.audit).toEqual([])
  })
  test('a turn that starts during its history is not committed over', async () => {
    const { serve } = hub()
    let from = Infinity
    const f = serve(fake({ stopAt: 20 * S, state: t => (t >= from ? 'working' : 'waiting') }), 'e1')
    f.p.sendPrompt = async () => false
    let n = 0
    // The first history is the resume's own.
    f.p.history = async () => { if (++n === 2) from = f.t() }
    f.p.signalled = () => false
    await runRemote(cfg, f.p)
    expect(only(f.ev, /^ckpt/)).toEqual([])
  })
  test('not typed, then suspended and stopped: a later execution gets it over the new seq, once', async () => {
    const { h, serve } = hub()
    const a = serve(fake({ suspendingAt: 10 * S, state: t => (t < 12 * S ? 'working' : 'waiting') }), 'e1')
    a.p.heartbeat = async () => (a.t() >= 10 * S ? 'suspending' : 'ok')
    expect(await runRemote({ ...cfg, heartbeatMs: 5 * S }, a.p)).toMatchObject({ kind: 'suspended' })
    expect(h.rec).toMatchObject({ sealed: 'lost', confirmed: false, afterSeq: 2 })
    const b = serve(fake({ stopAt: 12 * S, state: t => (t < 12 * S ? 'working' : 'waiting') }), 'e2')
    expect(await runRemote(cfg, b.p)).toMatchObject({ kind: 'stopped', seq: 4 })
    const c = serve(fake({ stopAt: 40 * S }), 'e3')
    await runRemote(cfg, c.p)
    expect(acts(c.ev).slice(0, 2)).toEqual(['send', 'put:lost:4'])
    expect(h.audit).toEqual(['turn_redone e3'])
  })
})

describe('the commit after giving up', () => {
  /** A typing that fails at once, so the give-up commit comes at the first prompt. */
  const failing = (o: Opts) => { const f = fake(o); f.p.sendPrompt = async () => false; f.p.signalled = () => false; return f }

  test('a request read with no way to type it is committed at the first prompt too, with no `resent` and no PUT', async () => {
    const { h, serve } = hub()
    const f = serve(fake({ stopAt: 40 * S, state: t => (t < 20 * S ? 'waiting' : 'working'), prompt: t => (t < 20 * S ? null : { id: 'n', prompt: 'new' }) }), 'e1')
    f.p.sendPrompt = undefined
    f.p.signalled = () => false
    await runRemote(cfg, f.p)
    expect(acts(f.ev)).toEqual(['commit', 'put:new:3'])
    expect(h.audit).toEqual([])
  })
  test('a stop signal during its history: only the stop takes a checkpoint', async () => {
    let dead = false, n = 0
    const f = failing({ stopAt: 400 * S })
    f.p.alive = () => !dead; f.p.signalled = () => dead
    // The first history is the resume's own.
    f.p.history = async () => { if (++n === 2) dead = true }
    expect(await runRemote(cfg, f.p)).toMatchObject({ kind: 'stopped' })
    expect(only(f.ev, /^commit/)).toEqual(['commit'])
  })
  test('the next checkpoint takes the number after it', async () => {
    // A turn after the give-up commit: its end takes the next checkpoint.
    const f = failing({ stopAt: 60 * S, state: turn(20 * S, 30 * S) })
    await runRemote(cfg, f.p)
    expect(only(f.ev, /^ckpt/).map(e => e.split('@')[0])).toEqual(['ckpt:3', 'ckpt:4'])
  })
  test('the lease ending during it ends the run', async () => {
    const f = failing({ stopAt: 400 * S, commitFails: () => new LeaseEndedError('lease_over') })
    expect(await runRemote(cfg, f.p)).toEqual({ kind: 'lease_over' })
    expect(only(f.ev, /^commit/)).toEqual(['commit:failed'])
  })
})

describe('P3: the idle suspension around its history', () => {
  const idle: RunnerConfig = { ...cfg, idle: { idleMs: 60 * S } }
  test('a turn that starts during it is not committed over, and the run goes on', async () => {
    let from = Infinity, until = Infinity
    const f = fake({ redo: false, viewers: 0, stopAt: 400 * S, state: t => (t >= from && t < until ? 'working' : 'waiting') })
    f.p.history = async () => { if (f.t() > 30 * S && from === Infinity) { from = f.t(); until = from + 20 * S; f.ev.push('turn') } }
    expect(await runRemote(idle, f.p)).toMatchObject({ kind: 'suspended' })
    expect(f.ev).toContain('turn')
    expect(Number(only(f.ev, /^ckpt/)[0]!.split('@')[1])).toBeGreaterThanOrEqual(until)
  })
  test('a stop signal during it: no final commit, the stop takes its own checkpoint', async () => {
    let dead = false
    const f = fake({ redo: false, viewers: 0, stopAt: 400 * S })
    f.p.alive = () => !dead; f.p.signalled = () => dead
    f.p.history = async () => { if (f.t() > 30 * S) dead = true }
    expect(await runRemote(idle, f.p)).toMatchObject({ kind: 'stopped' })
    expect(only(f.ev, /^commit/)).toEqual(['commit'])
  })
})
