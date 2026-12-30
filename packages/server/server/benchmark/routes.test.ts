import { describe, expect, test } from 'bun:test'
import type { MetricFilters, MetricItem, TimeBucket } from '@agentistics/core'
import { calcCost } from '@agentistics/core'
import { buildObserved, type Observed, type ObservedSession } from '@agentistics/core/benchmark'
import { archivedConversations, isLeaderLabel, buildObservedFromSources, handleBenchmarkRequest, type BenchmarkSources } from './routes'

describe('benchmark HTTP read routes', () => {
  const observed = { label: 'observed-biased' as const, deliveries: 1 } as never
  const deps = { observed: async () => observed, experiments: () => [] as [] }

  test('returns the observed contract without inventing experiments', async () => {
    const out = await handleBenchmarkRequest(new Request('http://localhost/api/benchmark/observed'), new URL('http://localhost/api/benchmark/observed'), deps)
    expect(out.status).toBe(200)
    expect(await out.json()).toEqual(observed)
  })

  test('returns an empty experiment list', async () => {
    const out = await handleBenchmarkRequest(new Request('http://localhost/api/benchmark/experiments'), new URL('http://localhost/api/benchmark/experiments'), deps)
    expect(out.status).toBe(200)
    expect(await out.json()).toEqual([])
  })

  test('with the default dependencies the experiment list is empty — nothing is invented', async () => {
    const url = new URL('http://localhost/api/benchmark/experiments')
    const out = await handleBenchmarkRequest(new Request(url), url)
    expect(await out.json()).toEqual([])
  })

  test('does not accept writes in the read-only slice', async () => {
    const out = await handleBenchmarkRequest(new Request('http://localhost/api/benchmark/observed', { method: 'POST' }), new URL('http://localhost/api/benchmark/observed'), deps)
    expect(out.status).toBe(405)
  })
})

// ------------------------------------------------------------------------------- the live read model, over a synthetic store

const H = 3600_000
const T0 = Date.parse('2026-11-01T00:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()
const usage = { input_tokens: 1_000_000, output_tokens: 100_000, cache_read_input_tokens: 2_000_000, cache_creation_input_tokens: 500_000 }
const sonnetCost = calcCost({ inputTokens: 1_000_000, outputTokens: 100_000, cacheReadInputTokens: 2_000_000, cacheCreationInputTokens: 500_000, webSearchRequests: 0, costUSD: 0 }, 'claude-sonnet-5')
const meta = (session_id: string, o: Record<string, unknown> = {}) => ({ session_id, harness: 'claude', model: 'claude-sonnet-5', ...usage, ...o })
const row = (id: string, subtaskId: string | undefined, o: Record<string, unknown> = {}) => ({
  id, harness: 'claude', cwd: '/x', createdAt: iso(T0), ...(subtaskId ? { subtaskId, taskId: 'T1' } : {}), ...o,
})
const sub = (id: string, status: string, o: Record<string, unknown> = {}) => ({ id, taskId: 'T1', title: id, status, createdAt: iso(T0), ...o })
const mv = (from: string, to: string, atMs: number) => ({ from, to, at: iso(atMs), actor: 'x', detail: '', revision: 1 })

function sources(): BenchmarkSources {
  return {
    nowMs: T0 + 30 * 24 * H,
    book: {
      tasks: [{ id: 'T1', title: 'Task one' }],
      subtasks: [
        sub('A', 'done', { deliveredAt: iso(T0 + 10 * H) }),        // delivery record + priced claude session + a leader
        sub('B', 'done', { deliveredAt: iso(T0 + 20 * H) }),        // board only (no phase history); codex session, model has no price
        sub('C', 'abandoned'),                                       // abandoned: its session is wasted cost
        sub('D', 'todo'),                                            // never started: not a delivery
        sub('E', 'ideias_adiado'),                                   // deferred idea: not a delivery
        sub('F', 'done', { deliveredAt: iso(T0 + 30 * H) }),        // board only; session whose tokens are all zero
      ],
      historicalSessions: [{ conversationId: 'c-hist', harness: 'claude', subtaskId: 'A', linkedAt: iso(T0 + H) }],
    },
    registry: [
      row('m-lead', 'A', { conversationId: 'c-lead', leader: true }),
      row('m-work', 'A', { conversationId: 'c-work', model: 'claude-sonnet-5' }),
      row('m-codex', 'B', { harness: 'codex', conversationId: 'c-codex' }),
      row('m-aband', 'C', { conversationId: 'c-aband' }),
      row('m-zero', 'F', { conversationId: 'c-zero' }),
      row('m-nolink', 'F'),                                          // no conversation id: nothing to read tokens from
      row('m-nosub', undefined, { conversationId: 'c-nosub' }),      // filed under no subtask: ignored
    ] as never,
    metas: new Map([
      ['c-lead', meta('c-lead')],                                    // model only on the meta (fallback)
      ['c-work', meta('c-work')],
      ['c-hist', meta('c-hist')],
      ['c-codex', meta('c-codex', { harness: 'codex', model: 'no-such-model-xyz' })],
      ['c-aband', meta('c-aband')],
      ['c-zero', meta('c-zero', { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })],
      ['c-nosub', meta('c-nosub')],
      // a meta keyed by a MANAGED id must never be joined to that row
      ['m-lead', meta('m-lead', { input_tokens: 9, output_tokens: 9, cache_read_input_tokens: 9, cache_creation_input_tokens: 9 })],
    ]) as never,
    deliveries: {
      A: { subtaskId: 'A', taskId: 'T1', phase: 'publicado', revision: 3, createdAt: iso(T0),
        leaderSessionId: 'm-lead', authorSessionId: 'm-work',
        history: [mv('fila', 'executando', T0 + 1 * H), mv('executando', 'ci', T0 + 7 * H), mv('ci', 'publicado', T0 + 10 * H)] },
    } as never,
  }
}

describe('live read model over a synthetic store', () => {
  const o = buildObservedFromSources(sources())
  const byHarness = (h: string) => o.coverage[h]!

  test('F1: sessions join the token store by CONVERSATION id (a managed-id meta is never used), model falls back to the meta', () => {
    // A holds c-lead (meta model fallback), c-work and the historical c-hist: three priced sessions
    expect(byHarness('claude')).toMatchObject({ withCost: 4, withTokens: 4 })
    expect(o.metrics.costPerDelivery.value).toBeCloseTo(3 * sonnetCost, 6)
  })

  test('cost per delivery is the mean over deliveries whose every session is priced', () => {
    const c = o.metrics.costPerDelivery
    expect(c.n).toBe(1)                // only A is fully priced
    expect(c.total).toBe(3)            // A, B, F are the deliveries in scope
    expect(c.gaps).toContainEqual({ code: 'no_price', count: 1 })    // B: codex model has no price row
    expect(c.gaps).toContainEqual({ code: 'no_tokens', count: 1 })   // F: all-zero tokens + a session with no conversation link
  })

  test('a harness whose model has no price is NOT MEASURED, never 0 and never estimated', () => {
    expect(byHarness('codex')).toMatchObject({ sessions: 1, withCost: 0, status: 'not measured' })
    expect(byHarness('codex').reason).toContain('0 of 1')
  })

  test('all-zero tokens are not a usage record', () => {
    expect(byHarness('claude').sessions).toBe(6)        // c-lead, c-work, c-hist, c-aband, c-zero, m-nolink
    expect(byHarness('claude').withTokens).toBe(4)
  })

  test('sessions with no subtask are not in the numbers', () => {
    expect(JSON.stringify(o)).not.toContain('c-nosub')
    expect(byHarness('claude').sessions).toBe(6)
  })

  test('F12: roles come from the delivery record; the rest is "unknown" and said so', () => {
    expect(o.roleUnknownSessions).toBeGreaterThan(0)
    const r = o.coordinationShareRange
    expect(r.lo).toBeCloseTo(sonnetCost / (4 * sonnetCost), 6)       // 1 leader of 4 priced (A:3 + aband:1)
    expect(r.hi!).toBeGreaterThan(r.lo!)
  })

  test('scope: only real deliveries; abandoned work feeds wasted cost only', () => {
    expect(o.deliveries).toBe(3)
    expect(o.scope).toMatchObject({ published: 3, open: 0, withPhaseHistory: 1, abandonedWithSessions: 1 })
    expect(o.metrics.wastedCostShare.value).toBeCloseTo(sonnetCost / (4 * sonnetCost), 6)
  })

  test('F2: active time is read from the delivery record history, never 0 for the rest', () => {
    const a = o.metrics.activeMedian
    expect(a.value).toBe(9 * H)                                       // executando 6h + ci 3h
    expect(a.n).toBe(1)
    expect(a.gaps).toContainEqual({ code: 'no_phase_history', count: 2 })
  })

  test('F2: QA is not measured when the history never shows a QA stage', () => {
    const q = o.metrics.qaFirstRoundRejection
    expect(q.value).toBeNull()
    expect(q.gaps).toContainEqual({ code: 'no_qa_stage', count: 1 })
    expect(q.gaps).toContainEqual({ code: 'no_phase_history', count: 2 })
  })

  test('lead time uses the record start for A and the subtask creation for board-only deliveries', () => {
    expect(o.metrics.wallMedian.value).toBe(20 * H)                   // 10h, 20h, 30h
    expect(o.metrics.wallMedian.n).toBe(3)
  })

  test('a QA round recorded in the history is read (qa → ajuste is a rejection)', () => {
    const s = sources()
    ;(s.deliveries as Record<string, unknown>).A = { ...(s.deliveries as never as Record<string, Record<string, unknown>>).A!,
      history: [mv('fila', 'executando', T0 + H), mv('executando', 'qa', T0 + 3 * H), mv('qa', 'ajuste', T0 + 4 * H), mv('ajuste', 'qa', T0 + 5 * H), mv('qa', 'ci', T0 + 6 * H), mv('ci', 'publicado', T0 + 10 * H)] }
    const q = buildObservedFromSources(s).metrics
    expect(q.qaFirstRoundRejection.value).toBe(1)
    expect(q.qaFirstRoundRejection.n).toBe(1)
    expect(q.qaRoundsMedian.value).toBe(2)
  })

  test('the period filter reaches the read model', () => {
    const f = buildObservedFromSources(sources(), { fromMs: T0 + 15 * H })
    expect(f.deliveries).toBe(2)
  })

  test('r4 F19: the answer states the period it was asked for, over the route too', async () => {
    const fromMs = T0 + 15 * H, toMs = T0 + 40 * H
    const url = new URL(`http://localhost/api/benchmark/observed?from=${fromMs}&to=${toMs}`)
    const res = await handleBenchmarkRequest(new Request(url), url, { observed: async f => buildObservedFromSources(sources(), f), experiments: () => [] })
    const body = await res.json() as Observed
    expect(body.period).toEqual({ from: iso(fromMs), to: iso(toMs) })
    const open = new URL('http://localhost/api/benchmark/observed')
    const all = await (await handleBenchmarkRequest(new Request(open), open, { observed: async f => buildObservedFromSources(sources(), f), experiments: () => [] })).json() as Observed
    expect(all.period).toEqual({ from: null, to: null })
  })

  test('r4 F21: the answer says since when the history goes', () => {
    const o = buildObservedFromSources(sources())
    expect(o.scope.sinceMs).toBeGreaterThan(0)
  })

  test('over HTTP the same figures are served', async () => {
    const url = new URL('http://localhost/api/benchmark/observed')
    const res = await handleBenchmarkRequest(new Request(url), url, { observed: async f => buildObservedFromSources(sources(), f), experiments: () => [] })
    const body = await res.json() as Observed
    expect(body.metrics.activeMedian.value).toBe(9 * H)
    expect(body.coverage.codex!.status).toBe('not measured')
  })
})

// ------------------------------------------------------------------------------- the figures are recomputable from records

const DAY = 24 * 3600 * 1000
const stage = (running: number): Record<TimeBucket, number> => ({ queue: 0, running, qa: 0, adjust: 0, leader: 0, merge: 0, ci: 0, blocked: 0 })
const item = (id: string, publishedAtMs: number, leadMs: number, qaResult: MetricItem['qaResult'], qaRejections: number): MetricItem => ({
  subtaskId: id, taskId: 'task-fixture', taskTitle: 'Fixture task', title: id, priority: null, version: null, stage: 'published', harness: 'claude', authorModel: null,
  startMs: 0, startBasis: 'queue', publishedAtMs, refMs: publishedAtMs, leadMs, stageMs: stage(leadMs), qaResult, qaRejections, adjustRounds: 0, blocks: [], costUSD: null, tokens: null, eta: null, hasEta: false, queueMs: 0,
})
const fixtureItems = [item('d1', 10 * DAY, 10, 'first_pass', 0), item('d2', 20 * DAY, 20, 'rejected_once', 1)]
const priced = (costUSD: number) => ({ costUSD, basis: 'table×tokens' as const, priceTable: 'fixture' })
const fixtureSessions: ObservedSession[] = [
  { id: 's1', subtaskId: 'd1', harness: 'claude', role: 'leader', cost: priced(1) },
  { id: 's2', subtaskId: 'd1', harness: 'claude', role: 'worker', cost: priced(3) },
  { id: 's3', subtaskId: 'd2', harness: 'claude', role: 'leader', cost: priced(2) },
  { id: 's4', subtaskId: 'd2', harness: 'claude', role: 'worker', cost: priced(4), wasted: true },
]
const fixtureObserved = (filters: MetricFilters = { fromMs: DAY, toMs: 30 * DAY }) => buildObserved({
  items: fixtureItems, sessions: fixtureSessions, historyKnown: new Set(['d1', 'd2']), abandoned: new Set(), filters, escaped: new Set(['d2']),
})
async function fixtureRoute(): Promise<Observed> {
  const url = new URL('http://localhost/api/benchmark/observed?from=86400000&to=2592000000')
  const response = await handleBenchmarkRequest(new Request(url), url, { observed: async filters => fixtureObserved(filters), experiments: () => [] })
  return await response.json() as Observed
}

describe('benchmark HTTP figures are recomputable from fixture records', () => {
  test('cost per delivery recomputes Σ session cost / deliveries', async () => {
    const o = await fixtureRoute(); expect(o.metrics.costPerDelivery.value).toBe((4 + 6) / 2); expect(o.metrics.costPerDelivery.origin.formula).toContain('Σ session cost')
  })
  test('wall median recomputes median lead time', async () => {
    const o = await fixtureRoute(); expect(o.metrics.wallMedian.value).toBe(15); expect(o.metrics.wallMedian.origin.n).toBe(2)
  })
  test('active median recomputes median active stage time', async () => {
    const o = await fixtureRoute(); expect(o.metrics.activeMedian.value).toBe(15); expect(o.metrics.activeMedian.origin.coverage).toContain('2 of 2')
  })
  test('coordination figure remains a range when role records are known', async () => {
    const o = await fixtureRoute(); expect(o.coordinationShareRange).toEqual({ lo: 3 / 10, hi: 3 / 10 }); expect(o.metrics.coordinationShare.value).toBeNull()
  })
  test('QA rejection rate recomputes rejected deliveries / decided deliveries', async () => {
    const o = await fixtureRoute(); expect(o.metrics.qaFirstRoundRejection.value).toBe(0.5)
  })
  test('QA rounds recompute median rejections plus one', async () => {
    const o = await fixtureRoute(); expect(o.metrics.qaRoundsMedian.value).toBe(1.5)
  })
  test('escaped defect rate recomputes linked escaped deliveries / published deliveries', async () => {
    const o = await fixtureRoute(); expect(o.metrics.escapedDefectRate.value).toBe(0.5)
  })
  test('wasted cost share recomputes wasted session cost / total session cost', async () => {
    const o = await fixtureRoute(); expect(o.metrics.wastedCostShare.value).toBe(4 / 10)
  })
  test('throughput recomputes published deliveries / filtered weeks', async () => {
    const o = await fixtureRoute(); expect(o.metrics.throughputPerWeek.value).toBeCloseTo(2 / (29 / 7), 10)
  })
})

// ------------------------------------------------------------------------------- r3: the QA r2 blockers

/** A one-subtask store: a delivery record `rec` and the registry rows given. */
function mini(subs: Record<string, unknown>[], deliveries: Record<string, unknown>, registry: unknown[] = [], metas: [string, unknown][] = []): BenchmarkSources {
  return {
    nowMs: T0 + 30 * 24 * H,
    book: { tasks: [{ id: 'T1', title: 'Task one' }], subtasks: subs as never, historicalSessions: [] },
    registry: registry as never,
    metas: new Map(metas) as never,
    deliveries: deliveries as never,
  }
}
const ADOPTED = 'adotada: a subtarefa já estava em executando no quadro quando o fluxo a recebeu'
const rec = (subtaskId: string, createdAt: number, history: ReturnType<typeof mv>[], detail0 = '') => ({
  subtaskId, taskId: 'T1', phase: 'publicado', revision: 1, createdAt: iso(createdAt),
  history: history.map((m, k) => (k === 0 && detail0 ? { ...m, detail: detail0 } : m)),
})

describe('B4: the cache-write TTL split reaches the price', () => {
  test('a session with 1 h cache writes costs what calcCost says with the split', () => {
    const u = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 1_000_000, cacheCreation1hInputTokens: 1_000_000, cacheCreation5mInputTokens: 0, webSearchRequests: 0, costUSD: 0 }
    const withSplit = calcCost(u, 'claude-sonnet-5')
    const flat = calcCost({ ...u, cacheCreation1hInputTokens: undefined, cacheCreation5mInputTokens: undefined }, 'claude-sonnet-5')
    expect(withSplit).toBeGreaterThan(flat)
    const s = mini([sub('A', 'done', { deliveredAt: iso(T0 + H) })], { A: rec('A', T0, [mv('fila', 'executando', T0), mv('executando', 'publicado', T0 + H)]) },
      [row('m1', 'A', { conversationId: 'c1' })],
      [['c1', meta('c1', { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 1_000_000, cache_creation_1h_input_tokens: 1_000_000, cache_creation_5m_input_tokens: 0 })]])
    expect(buildObservedFromSources(s).metrics.costPerDelivery.value).toBeCloseTo(withSplit, 8)
  })
})

describe('B2: time to publish starts at the request for an adopted record', () => {
  const s = mini(
    [sub('G', 'done', { deliveredAt: iso(T0 + 60 * H) }), sub('N', 'done', { createdAt: iso(T0), deliveredAt: iso(T0 + 15 * H) })],
    {
      G: rec('G', T0 + 50 * H, [mv('executando', 'ci', T0 + 55 * H), mv('ci', 'publicado', T0 + 60 * H)], ADOPTED),
      N: rec('N', T0 + 5 * H, [mv('fila', 'executando', T0 + 5 * H), mv('executando', 'ci', T0 + 12 * H), mv('ci', 'publicado', T0 + 15 * H)], 'sessão x aberta pelo pré-dispatch'),
    },
  )
  const o = buildObservedFromSources(s)
  test('adopted: from the subtask creation (60 h), born in the flow: from the record (10 h)', () => {
    // sorted lead times: 10 h (N) and 60 h (G) -> median 35 h
    expect(o.metrics.wallMedian.n).toBe(2)
    expect(o.metrics.wallMedian.value).toBe(35 * H)
  })
  test('the formula text states which start is used', () => {
    expect(o.metrics.wallMedian.formula).toMatch(/adopted/i)
    expect(o.metrics.wallMedian.formula).toMatch(/subtask creation|request/i)
  })
  test('how many records used the request start is reported', () => {
    expect(o.metrics.wallMedian.gaps).toEqual([])
    expect(o.metrics.wallMedian.origin.coverage).toContain('1 adopted')
  })
})

describe('B3: active time counts only complete histories', () => {
  const s = mini(
    [sub('G', 'done', { deliveredAt: iso(T0 + 60 * H) }), sub('N', 'done', { deliveredAt: iso(T0 + 15 * H) })],
    {
      G: rec('G', T0 + 50 * H, [mv('executando', 'ci', T0 + 55 * H), mv('ci', 'publicado', T0 + 60 * H)], ADOPTED),
      N: rec('N', T0 + 5 * H, [mv('fila', 'executando', T0 + 5 * H), mv('executando', 'ci', T0 + 12 * H), mv('ci', 'publicado', T0 + 15 * H)], 'sessão x aberta pelo pré-dispatch'),
    },
  )
  const a = buildObservedFromSources(s).metrics.activeMedian
  test('the adopted record is a NAMED gap, never a truncated number', () => {
    expect(a.n).toBe(1)
    expect(a.value).toBe(10 * H)                    // N alone: executando 7 h + ci 3 h
    expect(a.gaps).toContainEqual({ code: 'incomplete_history', count: 1 })
  })
  test('with only adopted records the figure is not measured', () => {
    const only = buildObservedFromSources(mini([sub('G', 'done', { deliveredAt: iso(T0 + 60 * H) })],
      { G: rec('G', T0 + 50 * H, [mv('executando', 'ci', T0 + 55 * H), mv('ci', 'publicado', T0 + 60 * H)], ADOPTED) })).metrics.activeMedian
    expect(only.value).toBeNull()
    expect(only.n).toBe(0)
    expect(only.gaps).toContainEqual({ code: 'incomplete_history', count: 1 })
  })
})

describe('F16: a conversation belongs to the subtask of its NEWEST filing statement', () => {
  const subs = [sub('A', 'done', { deliveredAt: iso(T0 + H) }), sub('B', 'done', { deliveredAt: iso(T0 + H) })]
  const recs = { A: rec('A', T0, [mv('fila', 'executando', T0), mv('executando', 'publicado', T0 + H)]), B: rec('B', T0, [mv('fila', 'executando', T0), mv('executando', 'publicado', T0 + H)]) }
  const metas: [string, unknown][] = [['c1', meta('c1')]]
  const filedOn = (o: ReturnType<typeof buildObservedFromSources>) => o.metrics.costPerDelivery

  test('filed twice: the newest wins, whatever the order of the rows', () => {
    const older = row('m-old', 'A', { conversationId: 'c1', createdAt: iso(T0) })
    const newer = row('m-new', 'B', { conversationId: 'c1', createdAt: iso(T0 + 2 * H) })
    for (const registry of [[older, newer], [newer, older]]) {
      const c = filedOn(buildObservedFromSources(mini(subs, recs, registry, metas)))
      expect(c.n).toBe(1)
      expect(c.missing).toEqual([])
      expect(c.gaps).toContainEqual({ code: 'no_sessions', count: 1 })
      expect(c.value).toBeCloseTo(sonnetCost, 8)
      // and it is B, not A, that holds the session
      const onlyB = buildObservedFromSources(mini([subs[1]!], { B: recs.B }, registry, metas))
      expect(onlyB.metrics.costPerDelivery.n).toBe(1)
      const onlyA = buildObservedFromSources(mini([subs[0]!], { A: recs.A }, registry, metas))
      expect(onlyA.metrics.costPerDelivery.n).toBe(0)
    }
  })

  test('an explicit un-file (taskId "") later than the filing leaves the conversation in no delivery', () => {
    const filed = row('m-1', 'A', { conversationId: 'c1', createdAt: iso(T0) })
    const unfiled = { id: 'm-2', harness: 'claude', cwd: '/x', createdAt: iso(T0 + 2 * H), conversationId: 'c1', taskId: '' }
    for (const registry of [[filed, unfiled], [unfiled, filed]]) {
      const o = buildObservedFromSources(mini(subs, recs, registry, metas))
      expect(o.metrics.costPerDelivery.n).toBe(0)
      expect(o.metrics.costPerDelivery.gaps).toContainEqual({ code: 'no_sessions', count: 2 })
      expect(Object.keys(o.coverage)).toEqual([])
    }
  })

  test('an un-file OLDER than the filing does not undo it', () => {
    const unfiled = { id: 'm-2', harness: 'claude', cwd: '/x', createdAt: iso(T0), conversationId: 'c1', taskId: '' }
    const filed = row('m-1', 'A', { conversationId: 'c1', createdAt: iso(T0 + 2 * H) })
    const o = buildObservedFromSources(mini(subs, recs, [unfiled, filed], metas))
    expect(o.metrics.costPerDelivery.n).toBe(1)
  })
})

describe('BENCHMARK.LACUNAS: archived sessions, model, handback time, review rounds', () => {
  const full = (o: Partial<BenchmarkSources> & { comments?: unknown[]; registry?: unknown[] }): BenchmarkSources => {
    const base = mini(
      [sub('P', 'in_review'), sub('Q', 'done', { deliveredAt: iso(T0 + 9 * H) })],
      {
        P: rec('P', T0, [mv('fila', 'executando', T0), mv('executando', 'revisao_lider', T0 + 5 * H), mv('revisao_lider', 'ajuste', T0 + 6 * H), mv('ajuste', 'revisao_lider', T0 + 7 * H)]),
        Q: { ...rec('Q', T0, [mv('fila', 'executando', T0), mv('executando', 'publicado', T0 + 9 * H)]), authorSessionId: 'w-q', authorModel: 'claude-opus-5-5' },
      },
      [row('m-live', 'Q', { conversationId: 'c-q', model: 'claude-opus-5' })],
      [['c-p', meta('c-p')], ['c-q', meta('c-q', { model: 'claude-opus-5' })]],
    )
    return { ...base, ...o, book: { ...base.book, comments: o.comments as never } } as BenchmarkSources
  }
  const archived = full({
    comments: [{ sessionId: 'w-p', subtaskId: 'P', kind: 'handback', createdAt: iso(T0 + 5 * H) }],
    conversations: new Map([['w-p', { conversationId: 'c-p', harness: 'claude' }]]),
  })

  test('the piece keeps its session after the worker left the registry (filed by its own comments)', () => {
    const h = buildObservedFromSources(archived).history!
    const p = h.tasks[0]!.subtasks.find(x => x.id === 'P')!
    expect(p.sessions).toBe(1)
    expect(p.costUSD).toBeCloseTo(sonnetCost, 6)
  })
  test('a registry row labelled "[ LÍDER ]" or "[ LEADER ]" (no flag) is never filed on a piece; a plain label is', () => {
    const piece = (label: string) => buildObservedFromSources(full({
      comments: archived.book.comments as never, conversations: archived.conversations,
      registry: [row('m-live', 'Q', { conversationId: 'c-q', model: 'claude-opus-5' }), row('w-p', undefined, { label })],
    })).history!.tasks.flatMap(t => t.subtasks).some(x => x.id === 'P')
    expect(piece('[ LÍDER ] Motor')).toBe(false)
    expect(piece('[ LEADER ] Engine')).toBe(false)
    expect(piece('worker spawn')).toBe(true)
  })
  test('a leader whose row left the registry is still no author: the event inbox label holds it (handback on the piece + mirror on the task)', () => {
    const comments = [
      { sessionId: 'w-p', subtaskId: 'P', kind: 'handback', createdAt: iso(T0 + 5 * H) },
      { sessionId: 'w-p', kind: 'handback', createdAt: iso(T0 + 5 * H + 20_000) },
    ] as never
    const piece = (eventLeaderIds?: ReadonlySet<string>) => buildObservedFromSources(full({
      comments, conversations: archived.conversations, eventLeaderIds,
      registry: [row('m-live', 'Q', { conversationId: 'c-q', model: 'claude-opus-5' })],
    })).history!.tasks.flatMap(t => t.subtasks).some(x => x.id === 'P')
    expect(piece(new Set(['w-p']))).toBe(false)
    expect(piece()).toBe(true)
  })
  test('the event inbox: a "[ LÍDER ]" label makes its id a leader; a worker that merely mentions the leader stays a worker', async () => {
    const ev = [
      { id: 'e-lead', conversationId: 'c1', harness: 'claude', label: '[ LÍDER ] - Motor' },
      { id: 'e-lead2', conversationId: 'c2', harness: 'claude', label: '[ leader ] Engine' },
      { id: 'e-qa', conversationId: 'c3', harness: 'claude', label: 'QA do líder' },
      { id: 'e-w', conversationId: 'c4', harness: 'claude', label: 'Sem líder r2' },
      { id: 'e-none', conversationId: 'c5', harness: 'claude' },
    ]
    const r = await archivedConversations([], async () => ev)
    expect([...r.eventLeaderIds].sort()).toEqual(['e-lead', 'e-lead2'])
    expect(r.conversations.size).toBe(5)
  })
  test('the leader label counts only at the START of the title, in both readers', async () => {
    const cases: [string, boolean][] = [
      ['[ LÍDER ] - Motor', true], ['[ LEADER ] Engine', true], ['  [ LÍDER ] - y', true],
      ['QA do líder', false], ['Sem líder r2', false], ['LEADER.SWITCH estudo', false],
      ['[ LEADERBOARD ] teste', false], ['Liderança técnica', false],
      ['Revisar [ LÍDER ] antigo', false], ['QA do [ LEADER ] x', false],
    ]
    for (const [label, leader] of cases) {
      expect(isLeaderLabel(label)).toBe(leader)
      const r = await archivedConversations([], async () => [{ id: 'p', conversationId: 'pc', label }])
      expect(r.eventLeaderIds.has('p')).toBe(leader)
    }
  })
  test('a registry session labelled leader (no flag) filed on the piece is no author and its cost is not the piece\'s', () => {
    const piece = (label?: string, eventLeaderIds?: ReadonlySet<string>) => buildObservedFromSources(full({
      comments: archived.book.comments as never, conversations: archived.conversations, eventLeaderIds,
      registry: [row('m-live', 'Q', { conversationId: 'c-q', model: 'claude-opus-5' }), row('m-lead', 'P', { conversationId: 'c-l', model: 'claude-opus-5', ...(label ? { label } : {}) })],
      metas: new Map([['c-p', meta('c-p')], ['c-q', meta('c-q', { model: 'claude-opus-5' })], ['c-l', meta('c-l', { model: 'claude-opus-5' })]]) as never,
    })).history!.tasks.flatMap(t => t.subtasks).find(x => x.id === 'P')!
    const worker = piece()
    expect(worker.sessions).toBe(2)
    for (const p of [piece('[ LÍDER ] - Recuperação'), piece(undefined, new Set(['m-lead']))]) {
      expect(p.sessions).toBe(1)
      expect(p.model).toBe('sonnet')
      expect(p.costUSD).toBeCloseTo(sonnetCost, 6)
    }
    // the registry reader obeys the same anchor: a title that merely mentions the label is a worker and keeps its session
    for (const [label, leader] of [['[ LÍDER ] - X', true], ['[ LEADER ] Engine', true], ['  [ LÍDER ] - y', true], ['Revisar [ LÍDER ] antigo', false], ['QA do [ LEADER ] x', false]] as const) {
      expect(piece(label).sessions).toBe(leader ? 1 : 2)
    }
  })
  test('without the comment the piece has no session and is not a piece of the history: nothing is invented', () => {
    const h = buildObservedFromSources(full({ conversations: archived.conversations })).history!
    expect(h.tasks.flatMap(t => t.subtasks).some(x => x.id === 'P')).toBe(false)
  })
  test('a conversation the live registry already files elsewhere is not taken over', () => {
    const s = full({
      comments: [{ sessionId: 'w-q2', subtaskId: 'P', kind: 'handback', createdAt: iso(T0 + 5 * H) }],
      conversations: new Map([['w-q2', { conversationId: 'c-q', harness: 'claude' }]]),
    })
    const h = buildObservedFromSources(s).history!
    expect(h.tasks.flatMap(t => t.subtasks).some(x => x.id === 'P')).toBe(false)
  })
  test('the piece model comes from the session usage (Sonnet for the archived one, Opus for the live one)', () => {
    const subs = buildObservedFromSources(archived).history!.tasks[0]!.subtasks
    expect(subs.find(x => x.id === 'P')!.model).toBe('sonnet')
    expect(subs.find(x => x.id === 'Q')!.model).toBe('opus')
  })
  test('a piece in review ends at its handback (first move into review): it has a real duration', () => {
    const p = buildObservedFromSources(archived).history!.tasks[0]!.subtasks.find(x => x.id === 'P')!
    expect(p.wallMs).toBe(5 * H)
  })
  test('QA rounds fall back to the delivery history: two entries into review = 2 rounds, and Aceita follows done', () => {
    const subs = buildObservedFromSources(archived).history!.tasks[0]!.subtasks
    const p = subs.find(x => x.id === 'P')!
    expect([p.qaRounds, p.reworked, p.accepted]).toEqual([2, true, null])
    expect(subs.find(x => x.id === 'Q')!.accepted).toBe(true)
  })
})

describe('BENCH.FIX C6: a session\'s role comes from session-roles.json, then the title label, before "unknown"', () => {
  /** Two sessions on one published piece with equal cost: the TARGET (under test) and a CONTROL that says nothing. */
  const pair = (target: Record<string, unknown>, extra: Partial<BenchmarkSources> = {}) => buildObservedFromSources({
    ...mini(
      [sub('P', 'done', { deliveredAt: iso(T0 + 9 * H) })],
      { P: rec('P', T0, [mv('fila', 'executando', T0), mv('executando', 'publicado', T0 + 9 * H)]) },
      [row('m-t', 'P', { conversationId: 'c-t', ...target }), row('m-c', 'P', { conversationId: 'c-c' })],
      [['c-t', meta('c-t')], ['c-c', meta('c-c')]],
    ),
    ...extra,
  })
  const withRole = (o: ReturnType<typeof pair>) => o.coverage.claude!.withRole
  const lo = (o: ReturnType<typeof pair>) => o.coordinationShareRange.lo

  test('nothing states a role: both unknown, the coordination share has no value', () => {
    const o = pair({})
    expect(withRole(o)).toBe(0)
    expect(o.roleUnknownSessions).toBe(2)
    expect(o.metrics.coordinationShare.interval).toBeNull()
  })
  test('a role stored under the MANAGED id', () => {
    const o = pair({}, { roles: { 'm-t': 'worker' } })
    expect([withRole(o), o.roleUnknownSessions]).toEqual([1, 1])
  })
  test('a role stored under the CONVERSATION id', () => {
    const o = pair({}, { roles: { 'c-t': 'leader' } })
    expect([withRole(o), o.roleUnknownSessions]).toEqual([1, 1])
    expect(lo(o)).toBeCloseTo(0.5, 6)
  })
  test('the title label, Portuguese and English, when no role is stored', () => {
    for (const label of ['QA r2', 'RE-QA', 'PROVA 2.241', 'QA do líder', 're-QA final']) {
      const o = pair({ label })
      expect([label, withRole(o), lo(o)]).toEqual([label, 1, 0])
    }
    // a plain worker title says nothing
    expect(withRole(pair({ label: 'implement the thing' }))).toBe(0)
  })
  test('the event inbox label of a session that left the registry', () => {
    const o = pair({}, { eventQaIds: new Set(['m-t']) })
    expect(withRole(o)).toBe(1)
  })
  test('a QA label beats a stored "worker" (the reviewer is no author), a stored "leader" beats the label', () => {
    expect(withRole(pair({ label: 'QA r1' }, { roles: { 'c-t': 'worker' } }))).toBe(1)
    expect(lo(pair({ label: 'QA r1' }, { roles: { 'c-t': 'worker' } }))).toBe(0)
    expect(lo(pair({ label: 'QA r1' }, { roles: { 'c-t': 'leader' } }))).toBeCloseTo(0.5, 6)
  })
  test('the delivery record still decides first', () => {
    const o = pair({}, { roles: { 'm-t': 'leader' }, deliveries: { P: { ...rec('P', T0, [mv('fila', 'executando', T0), mv('executando', 'publicado', T0 + 9 * H)]), authorSessionId: 'm-t' } } as never })
    expect(lo(o)).toBe(0)
  })
  test('coordinationShare has a value once the roles are known', () => {
    const o = pair({}, { roles: { 'c-t': 'leader', 'c-c': 'worker' } })
    expect(o.roleUnknownSessions).toBe(0)
    expect(o.metrics.coordinationShare.interval).not.toBeNull()
    expect(o.coordinationShareRange.lo).toBeCloseTo(0.5, 6)
  })
  test('isQaLabel: QA / RE-QA / PROVA at the start, never a word that merely contains them', async () => {
    const { isQaLabel } = await import('./routes')
    expect(['QA', 'RE-QA r2', 'PROVA x', 'prova 2.1', 'worker re-QA'].map(isQaLabel)).toEqual([true, true, true, true, true])
    expect(['QAnything', 'Aprovação', 'implement', undefined].map(isQaLabel)).toEqual([false, false, false, false])
  })
})

describe('BENCH.FIX C7: a board-sync move is not an event of the work', () => {
  const piece = (detail: string) => buildObservedFromSources(mini(
    [sub('H', 'in_review')],
    { H: rec('H', T0, [mv('fila', 'executando', T0), { ...mv('executando', 'revisao_lider', T0 + 5 * H), detail }]) },
    [row('m1', 'H', { conversationId: 'c1' })],
    [['c1', meta('c1')]],
  )).history!.tasks[0]!.subtasks.find(x => x.id === 'H')!

  test('its time is not the handback and it counts no round', () => {
    const synced = piece('reconciliação com o quadro: adoção — o quadro já está em in_review')
    const real = piece('handback')
    expect(real.wallMs).toBe(5 * H)
    expect(synced.wallMs).not.toBe(5 * H)
    expect(synced.qaRounds).not.toBe(real.qaRounds)
  })
})
