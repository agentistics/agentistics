import { describe, expect, test } from 'bun:test'
import type { ChatTurn } from '@agentistics/core'
import { cloudHistory } from './cloud-http'
import { CARD_BYTES, cardOf, createHistoryReporter, HISTORY_ATTEMPTS, segmentFrom, SEGMENT_BYTES, type HistoryBody } from './history'
import { readConversation, runnerHistory } from './main'

const turn = (n: number, text = `t${n}`): ChatTurn => ({ role: n % 2 ? 'assistant' : 'user', text, at: `2026-01-01T00:00:${String(n).padStart(2, '0')}.000Z` })
const facts = { harness: 'claude', projectLabel: 'o/r', machineLabel: 'Nuvem', branch: 'main' }
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

/** The hub of §12, as far as the order of the turns goes: it keeps what it accepts, and counts posts. */
function hub(o: { epoch?: number; upTo?: number; answers?: (Response | Error)[] } = {}) {
  const posts: HistoryBody[] = []
  const state = { epoch: o.epoch ?? 0, upTo: o.upTo ?? 0, stored: [] as string[] }
  const post = async (body: HistoryBody) => {
    posts.push(body)
    const scripted = o.answers?.shift()
    if (scripted instanceof Error) throw scripted
    if (scripted) return scripted
    if (body.epoch < state.epoch) return json(409, { error: 'out_of_order', epoch: state.epoch, upTo: { turns: state.upTo, events: 0 } })
    const base = body.epoch > state.epoch ? 0 : state.upTo
    if (body.turns.fromSeq > base) return json(409, { error: 'out_of_order', epoch: state.epoch, upTo: { turns: base, events: 0 } })
    if (body.epoch > state.epoch) state.stored = []
    state.epoch = body.epoch
    state.upTo = Math.max(base, body.turns.toSeq + 1)
    body.turns.items.forEach((t, i) => { state.stored[body.turns.fromSeq + i] = t.text })
    return json(200, { syncId: 's', generation: posts.length, upTo: { turns: state.upTo, events: 0 }, duplicate: false })
  }
  return { posts, state, post }
}

function reporter(turns: () => ChatTurn[], h: ReturnType<typeof hub>, o: { resume?: boolean; deadlineMs?: number } = {}) {
  const logs: string[] = []
  const waits: number[] = []
  const r = createHistoryReporter(facts, {
    read: async () => ({ turns: turns(), model: 'm-1' }), post: h.post, sleep: async ms => { waits.push(ms) }, now: () => Date.parse('2026-01-02T00:00:00.000Z'), log: l => logs.push(l),
  }, { resume: o.resume ?? false, ...(o.deadlineMs ? { deadlineMs: o.deadlineMs } : {}) })
  return { r, logs, waits }
}

describe('the segment and the card', () => {
  test('the first turn end sends every turn from 0, with the card; the next sends only what is new', async () => {
    let turns = [turn(0, 'fix the bug\nmore'), turn(1)]
    const h = hub()
    const { r } = reporter(() => turns, h)
    await r.report()
    expect(h.posts).toEqual([{
      epoch: 0, turns: { fromSeq: 0, toSeq: 1, items: turns },
      card: { v: 1, title: 'fix the bug', harness: 'claude', projectLabel: 'o/r', machineLabel: 'Nuvem', startedAt: turns[0]!.at!, lastActivityAt: turns[1]!.at!, turns: 2, model: 'm-1', branch: 'main' },
    }])
    turns = [...turns, turn(2), turn(3)]
    await r.report()
    expect(h.posts[1]!.turns).toEqual({ fromSeq: 2, toSeq: 3, items: turns.slice(2) })
    await r.report()
    expect(h.posts).toHaveLength(2) // nothing new, nothing sent
  })

  test('a long conversation goes in segments of at most 1 MiB, and one turn past that is cut with a marker', async () => {
    const big = 'x'.repeat(400 * 1024)
    const turns = [turn(0, big), turn(1, big), turn(2, big), turn(3, 'y'.repeat(3 * 1024 * 1024))]
    const h = hub()
    await reporter(() => turns, h).r.report()
    expect(h.posts.map(p => [p.turns.fromSeq, p.turns.toSeq])).toEqual([[0, 1], [2, 2], [3, 3]])
    for (const p of h.posts) expect(Buffer.byteLength(JSON.stringify(p.turns.items))).toBeLessThanOrEqual(SEGMENT_BYTES)
    expect(Buffer.byteLength(JSON.stringify(cardOf(facts, [turn(0, 'é'.repeat(9000))], undefined, 0)))).toBeLessThanOrEqual(CARD_BYTES)
  })

  test('a turn past 1 MiB says how many bytes are not there, and the next turn goes on normally', async () => {
    const huge = { ...turn(1, 'é😀'.repeat(400_000)), tools: [{ name: 'Bash' }] } as unknown as ChatTurn
    let turns = [turn(0), huge]
    const h = hub()
    const { r } = reporter(() => turns, h)
    await r.report()
    const sent = h.posts.flatMap(p => p.turns.items)[1]!
    const marker = /^([\s\S]*)\n\[turno cortado: (\d+) bytes\]$/.exec(sent.text)!
    expect(marker).not.toBeNull()
    expect(huge.text.startsWith(marker[1]!)).toBe(true)
    expect(marker[1]!.isWellFormed()).toBe(true)
    // What the marker counts is exactly what the item lost; and the cut keeps as much as fits.
    expect(Number(marker[2])).toBe(Buffer.byteLength(JSON.stringify(huge)) - Buffer.byteLength(JSON.stringify({ ...sent, text: marker[1] })))
    expect(Buffer.byteLength(JSON.stringify(sent))).toBeGreaterThan(SEGMENT_BYTES - 64)
    expect(Buffer.byteLength(JSON.stringify(sent))).toBeLessThanOrEqual(SEGMENT_BYTES)
    expect(h.state.upTo).toBe(2)
    turns = [...turns, turn(2)]
    await r.report()
    expect(h.posts.at(-1)).toMatchObject({ epoch: 0, turns: { fromSeq: 2, toSeq: 2, items: [turn(2)] } })
  })

  test('a rewritten conversation opens the next epoch and sends from 0', async () => {
    let turns = [turn(0), turn(1), turn(2)]
    const h = hub()
    const { r } = reporter(() => turns, h)
    await r.report()
    turns = [turn(0), turn(1, 'rewound and said again')]
    await r.report()
    expect(h.posts[1]).toMatchObject({ epoch: 1, turns: { fromSeq: 0, toSeq: 1 } })
    expect(h.state.stored).toEqual(['t0', 'rewound and said again'])
  })
})

describe('retries and refusals: none of them ever throws', () => {
  test('a hub that is down or busy is asked again, and the same bytes land', async () => {
    const h = hub({ answers: [new Error('ECONNRESET'), json(503, { error: 'kms_unavailable' })] })
    const { r, waits } = reporter(() => [turn(0)], h)
    await r.report()
    expect(h.posts).toHaveLength(3)
    expect(h.posts[2]).toEqual(h.posts[0]!)
    expect(waits).toEqual([1000, 2000])
    expect(h.state.upTo).toBe(1)
  })

  test('after the attempts run out it gives up, and the next turn sends from the same place', async () => {
    const h = hub({ answers: Array.from({ length: HISTORY_ATTEMPTS }, () => json(500, {})) })
    let turns = [turn(0)]
    const { r, logs } = reporter(() => turns, h)
    await r.report()
    expect(h.posts).toHaveLength(HISTORY_ATTEMPTS)
    expect(logs.join()).toContain('the next turn tries again')
    turns = [turn(0), turn(1)]
    await r.report()
    expect(h.posts.at(-1)!.turns).toMatchObject({ fromSeq: 0, toSeq: 1 })
  })

  test('a refusal (quota, budget, plan) is logged once, not retried, and nothing is lost for the next turn', async () => {
    for (const [status, error] of [[413, 'quota_exceeded'], [402, 'budget_exceeded'], [400, 'invalid_body'], [410, 'lease_over'], [401, 'invalid_token']] as const) {
      const h = hub({ answers: [json(status, { error })] })
      const { r, logs } = reporter(() => [turn(0)], h)
      await r.report()
      expect(h.posts).toHaveLength(1)
      expect(logs).toEqual([`history refused (${status} ${error})`])
      await r.report()
      expect(h.state.upTo).toBe(1)
    }
  })

  test('a deleted session is not written to again', async () => {
    const h = hub({ answers: [json(410, { error: 'session_deleted' })] })
    let turns = [turn(0)]
    const { r } = reporter(() => turns, h)
    await r.report()
    turns = [turn(0), turn(1)]
    await r.report()
    expect(h.posts).toHaveLength(1)
  })

  test('a port that throws (no session read, a broken reader) is a log line', async () => {
    const logs: string[] = []
    const r = createHistoryReporter(facts, { read: async () => { throw new Error('boom') }, post: async () => json(200, {}), sleep: async () => {}, now: () => 0, log: l => logs.push(l) }, { resume: false })
    await r.report()
    expect(logs).toEqual(['history not sent: boom'])
  })

  test('a 409 that never moves stops after a few tries', async () => {
    const h = hub({ answers: Array.from({ length: 9 }, () => json(409, { error: 'head_moved' })) })
    await reporter(() => [turn(0)], h).r.report()
    expect(h.posts).toHaveLength(HISTORY_ATTEMPTS)
  })
})

describe('a resumed run does not know what the hub holds', () => {
  /** An earlier run: it sends `turns`, and what it kept with its checkpoint is what a resume gets back. */
  async function earlier(h: ReturnType<typeof hub>, turns: ChatTurn[]) {
    const run = reporter(() => turns, h)
    await run.r.report()
    h.posts.length = 0
    return JSON.parse(JSON.stringify(run.r.snapshot())) as unknown
  }

  test('it asks with a segment past the end, then goes on where the hub stands, proven by the checkpoint', async () => {
    const h = hub()
    const kept = await earlier(h, [turn(0), turn(1)])
    let turns = [turn(0), turn(1)]
    const { r } = reporter(() => turns, h, { resume: true })
    r.restore(kept)
    await r.report()
    expect(h.posts).toHaveLength(1)
    expect(h.posts[0]!.turns.items).toEqual([])
    expect(h.posts[0]!.turns.fromSeq).toBeGreaterThan(1_000_000)
    turns = [...turns, turn(2)]
    await r.report()
    expect(h.posts[1]).toMatchObject({ epoch: 0, turns: { fromSeq: 2, toSeq: 2 } })
  })

  test('checkpoint [A,B] against a hub holding [A,C] with the same count: the next epoch, never adopted', async () => {
    const [A, B, C] = [turn(0, 'A'), turn(1, 'B'), turn(1, 'C')]
    for (const kept of [null, 'not a cursor', 'of A alone'] as const) {
      const h = hub()
      const ofA = await earlier(h, [A])
      // The hub went on after that checkpoint.
      await h.post({ epoch: 0, turns: { fromSeq: 1, toSeq: 1, items: [C] }, card: cardOf(facts, [A, C], undefined, 0) })
      h.posts.length = 0
      const { r } = reporter(() => [A, B], h, { resume: true })
      r.restore(kept === 'of A alone' ? ofA : kept)
      await r.report()
      expect(h.posts[1]).toMatchObject({ epoch: 1, turns: { fromSeq: 0, toSeq: 1 } })
      expect(h.state.stored).toEqual(['A', 'B'])
    }
  })

  test('a proof of another epoch, or of another conversation, proves nothing', async () => {
    const h = hub()
    const kept = await earlier(h, [turn(0), turn(1)])
    for (const [epoch, turns, wanted] of [[1, [turn(0), turn(1)], 2], [0, [turn(0), turn(1, 'else')], 1]] as const) {
      const at = hub({ upTo: 2, epoch })
      const { r } = reporter(() => [...turns], at, { resume: true })
      r.restore(kept)
      await r.report()
      expect(at.posts[1]).toMatchObject({ epoch: wanted, turns: { fromSeq: 0 } })
    }
  })

  test('a checkpoint older than the hub’s history rewrites it in the next epoch', async () => {
    const h = hub({ upTo: 5, epoch: 2 })
    await reporter(() => [turn(0), turn(1)], h, { resume: true }).r.report()
    expect(h.posts[1]).toMatchObject({ epoch: 3, turns: { fromSeq: 0, toSeq: 1 } })
    expect(h.state).toMatchObject({ epoch: 3, upTo: 2 })
  })

  test('a fresh session on the hub answers 0 and everything is sent', async () => {
    const h = hub()
    await reporter(() => [turn(0)], h, { resume: true }).r.report()
    expect(h.posts[1]).toMatchObject({ epoch: 0, turns: { fromSeq: 0, toSeq: 0 } })
  })
})

describe('nothing that hangs holds the turn’s end', () => {
  const never = <T,>() => new Promise<T>(() => {})
  const stuck = async (ports: Partial<Parameters<typeof createHistoryReporter>[1]>) => {
    const logs: string[] = []
    const r = createHistoryReporter(facts, { read: async () => ({ turns: [turn(0)] }), post: async () => json(200, {}), sleep: async () => {}, now: () => 0, log: l => logs.push(l), ...ports }, { resume: false, deadlineMs: 20 })
    await r.report()
    return { r, logs }
  }

  test('a local read, a POST, an answer body or a retry wait that never ends is left behind at the deadline, cancelled', async () => {
    const signals: AbortSignal[] = []
    const cases: Partial<Parameters<typeof createHistoryReporter>[1]>[] = [
      { read: s => { signals.push(s); return never() } },
      { post: (_b, s) => { signals.push(s); return never() } },
      { post: async (_b, s) => { signals.push(s); return new Response(new ReadableStream({ pull: () => never() }), { status: 200 }) } },
      { post: async (_b, s) => { signals.push(s); return json(500, {}) }, sleep: () => never() },
    ]
    for (const ports of cases) expect((await stuck(ports)).logs).toEqual(['history not sent in 20 ms; the next turn tries again'])
    expect(signals.map(s => s.aborted)).toEqual([true, true, true, true])
  })

  test('an identity renewal that never answers (before the POST) is bounded too', async () => {
    const session = { signedHeaders: () => never() } as never
    const post = cloudHistory({ hubUrl: 'https://hub.example', workspaceId: 'w', executionId: 'e', session })
    expect((await stuck({ post })).logs).toHaveLength(1)
  })

  test('an answer that arrives after the deadline moves nothing', async () => {
    let answer!: (r: Response) => void
    const { r } = await stuck({ post: () => new Promise<Response>(done => { answer = done }) })
    answer(json(200, {}))
    await new Promise(done => setTimeout(done, 5))
    expect(r.snapshot()).toMatchObject({ epoch: 0, turns: 0 })
  })

  test('a segment that left unconfirmed and was then rewritten opens the next epoch', async () => {
    const h = hub()
    let turns = [turn(0), turn(1)]
    let lose = true
    const r = createHistoryReporter(facts, {
      read: async () => ({ turns }), sleep: async () => {}, now: () => 0, log: () => {},
      // It lands, and the answer is lost.
      post: async body => { const a = await h.post(body); if (lose) throw new Error('reset'); return a },
    }, { resume: false })
    await r.report()
    lose = false
    turns = [turn(0), turn(1, 'said again')]
    await r.report()
    expect(h.posts.at(-1)).toMatchObject({ epoch: 1, turns: { fromSeq: 0, toSeq: 1 } })
    expect(h.state.stored).toEqual(['t0', 'said again'])
  })
})

describe('the runner’s wiring', () => {
  test('the history port reads the host’s conversation and posts it; the cursor goes out and comes back', async () => {
    const posts: HistoryBody[] = []
    const asked: string[] = []
    const f = (async (url: string) => { asked.push(url); return json(200, { turns: [turn(0)] }) }) as unknown as typeof fetch
    const o = { facts, localBase: 'http://x', sessionId: () => 's1', post: async (b: HistoryBody) => { posts.push(b); return json(200, {}) }, log: () => {}, fetch: f }
    const h = runnerHistory({ ...o, resume: false })
    await h.ports.history()
    expect(asked).toEqual(['http://x/api/fleet/chat?id=s1&all=1'])
    expect(posts.map(p => p.turns.items)).toEqual([[turn(0)]])
    expect(h.cursor()).toMatchObject({ epoch: 0, turns: 1 })
    const resumed = runnerHistory({ ...o, resume: true })
    expect(resumed.cursor()).toBeNull()
    resumed.restore(h.cursor())
    expect(resumed.cursor()).toEqual(h.cursor())
  })

  // `runCloudRunner` spawns a server and needs a hub; what it hands to `runRemote` and to the checkpoint is checked in its source.
  test('runCloudRunner hands that wiring to the run and to the checkpoint', async () => {
    const src = await Bun.file(new URL('./main.ts', import.meta.url)).text()
    const ports = src.slice(src.indexOf('const ports: RunnerPorts = {'), src.indexOf('const cfg: RunnerConfig'))
    expect(ports).toContain('...history.ports,')
    // The commit port hands EVERY option on (`mode`, `final`, `resent`), and the transport is told about the stop.
    expect(ports).toContain('transport.committed(r, o),')
    expect(src).toMatch(/cloudTransport\(\{[^}]*\bstop \}\)/)
    expect(src).toMatch(/cloudKms\(\{[^}]*\bstop \}\)/)
    expect(ports).not.toMatch(/\bhistory\s*(:\s*(async\s*)?\(|\()\s*\)/)
    expect(ports).toContain('history.restore(r.history)')
    expect(ports).toContain('history: history.cursor()')
  })
})

describe('the wire and the conversation it reads', () => {
  test('POST …/executions/{id}/history, DPoP of the execution, JSON body', async () => {
    const seen: { url: string; method: string; auth: string | null; body: unknown }[] = []
    const signed: [string, string | undefined][] = []
    const session = { signedHeaders: async (path: string, method?: string) => { signed.push([path, method]); return { authorization: 'DPoP t', dpop: 'p' } } } as never
    const f = (async (url: string, init: RequestInit) => {
      seen.push({ url, method: String(init.method), auth: new Headers(init.headers).get('authorization'), body: JSON.parse(String(init.body)) })
      return json(200, {})
    }) as unknown as typeof fetch
    await cloudHistory({ hubUrl: 'https://hub.example/', workspaceId: 'ws 1', executionId: 'ex_1', session, fetch: f })({ epoch: 0 })
    expect(seen).toEqual([{ url: 'https://hub.example/v1/runner/ws%201/executions/ex_1/history', method: 'POST', auth: 'DPoP t', body: { epoch: 0 } }])
    expect(signed).toEqual([['/v1/runner/ws%201/executions/ex_1/history', 'POST']])
  })

  test('the whole conversation is asked for; a capped, unavailable or missing one sends nothing', async () => {
    const asked: string[] = []
    const answer = (body: unknown, status = 200) => (async (url: string) => { asked.push(url); return json(status, body) }) as unknown as typeof fetch
    expect(await readConversation('http://127.0.0.1:1', 'a b', answer({ turns: [turn(0)], model: 'm' }))).toEqual({ turns: [turn(0)], model: 'm' })
    expect(asked).toEqual(['http://127.0.0.1:1/api/fleet/chat?id=a%20b&all=1'])
    expect(await readConversation('http://x', null, answer({ turns: [] }))).toBeNull()
    for (const body of [{ turns: [], unavailable: 'no' }, { turns: [turn(0)], older: 'window' }, {}]) expect(await readConversation('http://x', 'a', answer(body))).toBeNull()
    expect(await readConversation('http://x', 'a', answer({ turns: [] }, 500))).toBeNull()
  })
})
