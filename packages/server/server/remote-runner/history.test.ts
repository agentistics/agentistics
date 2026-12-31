import { describe, expect, test } from 'bun:test'
import type { ChatTurn } from '@agentistics/core'
import { cloudHistory } from './cloud-http'
import { CARD_BYTES, cardOf, createHistoryReporter, HISTORY_ATTEMPTS, segmentFrom, SEGMENT_BYTES, type HistoryBody } from './history'
import { readConversation } from './main'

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

function reporter(turns: () => ChatTurn[], h: ReturnType<typeof hub>, o: { resume?: boolean } = {}) {
  const logs: string[] = []
  const waits: number[] = []
  const r = createHistoryReporter(facts, {
    read: async () => ({ turns: turns(), model: 'm-1' }), post: h.post, sleep: async ms => { waits.push(ms) }, now: () => Date.parse('2026-01-02T00:00:00.000Z'), log: l => logs.push(l),
  }, { resume: o.resume ?? false })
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

  test('a long conversation goes in segments of at most 1 MiB, and one turn past that is cut to fit', async () => {
    const big = 'x'.repeat(400 * 1024)
    const turns = [turn(0, big), turn(1, big), turn(2, big), turn(3, 'y'.repeat(3 * 1024 * 1024))]
    const h = hub()
    await reporter(() => turns, h).r.report()
    expect(h.posts.map(p => [p.turns.fromSeq, p.turns.toSeq])).toEqual([[0, 1], [2, 3]])
    for (const p of h.posts) expect(Buffer.byteLength(JSON.stringify(p.turns.items))).toBeLessThanOrEqual(SEGMENT_BYTES)
    expect(segmentFrom(turns, 3)[0]!.text.endsWith('…')).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(cardOf(facts, [turn(0, 'é'.repeat(9000))], undefined, 0)))).toBeLessThanOrEqual(CARD_BYTES)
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
  test('it asks with a segment past the end, then goes on from where the hub stands', async () => {
    let turns = [turn(0), turn(1)]
    const h = hub({ upTo: 2, epoch: 0 })
    const { r } = reporter(() => turns, h, { resume: true })
    await r.report()
    expect(h.posts).toHaveLength(1)
    expect(h.posts[0]!.turns.items).toEqual([])
    expect(h.posts[0]!.turns.fromSeq).toBeGreaterThan(1_000_000)
    turns = [...turns, turn(2)]
    await r.report()
    expect(h.posts[1]).toMatchObject({ epoch: 0, turns: { fromSeq: 2, toSeq: 2 } })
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
