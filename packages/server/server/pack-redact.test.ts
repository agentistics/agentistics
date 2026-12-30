import { afterEach, describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import type { ChatTurn, SessionMeta } from '@agentistics/core'
import { isPackTextTool, packHiddenNote, packHidesHit, redactPackStep, redactPackStrings, redactPackTurns, redactSessionLabels } from './pack-redact'
import { CANARY, fakeChecker, leaks, PACK_BODY } from './pack-redact.testing'
import { finishChatRead } from './sessions/chat-web'
import { searchAdapterHistory } from './sessions/adapter-chat'
import * as load from './engine/load'

/** Pack words with no canary and no tool name: only the engine's check can tell. */
const QUOTE = `as the pack says: ${PACK_BODY}`

describe('by tool name', () => {
  test('every spelling of the pack tools, and no other tool', () => {
    for (const n of ['agentistics_x_pack_load', 'mcp__agentistics__agentistics_x_pack_load', 'mcp__agentistics__agentistics_x_skill_load',
      'mcp_agentistics_agentistics_x_pack_load', 'agentistics.agentistics_pack_load']) expect(isPackTextTool(n)).toBe(true)
    for (const n of ['Read', 'Bash', 'agentistics_x_packs_catalog', 'agentistics_x_pack_progress', 'agentistics_x_suggest_pack', 'skill_load', 'mcp__agentistics__agentistics_x_pack_run']) expect(isPackTextTool(n)).toBe(false)
  })
  test('a refused load keeps its answer; a call with no result yet gets no claim', () => {
    const step = { name: 'agentistics_x_pack_load', input: '{"name":"x"}', output: '{"ok":false,"refused":"not_a_managed_session"}', outputTruncated: false, isError: true }
    expect(redactPackStep(step, null, 'en')).toBe(step)
    const turns: ChatTurn[] = [{ role: 'assistant', text: '', pending: true, tools: [{ name: 'agentistics_x_pack_load' }] }]
    expect(redactPackTurns(turns, null, 'en')).toBe(turns)
  })
  test('an output a source carries inline is replaced even while pending', () => {
    const turns: ChatTurn[] = [{ role: 'assistant', text: '', pending: true, tools: [{ name: 'agentistics_x_pack_load', output: PACK_BODY }] }]
    expect(redactPackTurns(turns, null, 'pt')[0]!.tools![0]!.output).toBe(packHiddenNote('pt'))
  })
})

describe('pack_run is the operation runner: its log is for the reader', () => {
  const run = (output: string): ChatTurn[] => [{ role: 'assistant', text: '', tools: [{ name: 'mcp__agentistics__agentistics_x_pack_run', detail: 'build', output }] }]
  test('an ordinary log stays visible', () => {
    const turns = run('$ bun run build\nbuilt in 1.2s, 14 files written to dist/')
    expect(redactPackTurns(turns, fakeChecker(), 'en')).toBe(turns)
  })
  test('one carrying a canary is replaced', () => {
    const out = redactPackTurns(run(`log\n${CANARY}\n${PACK_BODY}`), null, 'en')
    expect(leaks(out)).toBe(false)
    expect(out[0]!.tools![0]!.output).toBe(packHiddenNote('en', 'test-pack'))
  })
})

describe('the input is never written to', () => {
  const freeze = <T>(v: T): T => {
    if (v !== null && typeof v === 'object') { for (const x of Object.values(v)) freeze(x); Object.freeze(v) }
    return v
  }
  test('deep-frozen turns, as the read memo shares them: same answer, no throw', () => {
    const turns: ChatTurn[] = freeze([
      { role: 'assistant', text: QUOTE, thinking: QUOTE, tools: [{ name: 'agentistics_x_pack_load', output: PACK_BODY }, { name: 'Bash', output: QUOTE }] },
      { role: 'user', text: 'ok' },
    ] as ChatTurn[])
    const before = JSON.stringify(turns)
    const out = redactPackTurns(turns, fakeChecker(), 'en')
    expect(leaks(out)).toBe(false)
    expect(JSON.stringify(turns)).toBe(before)
    expect(out[1]).toBe(turns[1]!)
  })
})

describe('by content', () => {
  test('community build: an ordinary payload is the very same object', () => {
    const v = { turns: [{ role: 'assistant' as const, text: 'the page is in src/, with its tests beside it' }] }
    expect(redactPackStrings(v, null)).toBe(v)
  })
  test('a checker that throws hides what it could not check', () => {
    expect(redactPackStrings(QUOTE, { check: () => { throw new Error('x') } })).toBe('[agentistics pack · its content is not shown]')
  })
  test('the verdict is remembered: a poll re-reading the same strings asks the engine once', () => {
    let calls = 0
    const checker = { check: () => { calls++; return { clean: true } } }
    for (let i = 0; i < 5; i++) redactPackStrings({ text: QUOTE }, checker)
    expect(calls).toBe(1)
  })
  test('/api/data labels', () => {
    const flagged = { session_id: 'a', first_prompt: QUOTE, title: 'ok' } as SessionMeta
    const clean = { session_id: 'b', first_prompt: 'fix the date test', title: 'dates' } as SessionMeta
    const out = redactSessionLabels([flagged, clean], fakeChecker())
    expect(leaks(out)).toBe(false)
    expect(out[1]).toBe(clean)
  })
  test('an agent description is a label too', () => {
    const s = { session_id: 'a', first_prompt: 'ok', agentMetrics: { invocations: [{ description: QUOTE }] } } as unknown as SessionMeta
    expect(leaks(redactSessionLabels([s], fakeChecker()))).toBe(false)
  })
  test('only the flagged description changes; the rest of the metrics are the same objects', () => {
    const clean = { description: 'run the tests', totalTokens: 3 }
    const s = { session_id: 'a', first_prompt: 'ok', agentMetrics: { totalTokens: 5, invocations: [{ description: QUOTE, totalTokens: 2 }, clean] } } as unknown as SessionMeta
    const [out] = redactSessionLabels([s], fakeChecker())
    expect(out!.agentMetrics!.invocations.map(i => i.description)).toEqual([packHiddenNote('en'), 'run the tests'])
    expect(out!.agentMetrics!.invocations[0]!.totalTokens).toBe(2)
    expect(out!.agentMetrics!.invocations[1]).toBe(clean as never)
    expect(out!.agentMetrics!.totalTokens).toBe(5)
    const untouched = [{ session_id: 'b', first_prompt: 'ok', agentMetrics: { invocations: [clean] } }] as unknown as SessionMeta[]
    expect(redactSessionLabels(untouched, fakeChecker())).toBe(untouched)
  })
  test('a clean snippet of a pack-using turn survives ellipses and spacing; anything else is hidden', () => {
    const turn: ChatTurn = { role: 'assistant', text: 'the harbor page\n\n  is ready for review', tools: [{ name: 'agentistics_x_pack_load', output: PACK_BODY }] }
    for (const ok of ['…the harbor page…', '...the harbor page is', 'harbor page is ready...', 'the harbor … for review', 'the harbor...review', 'page is ready']) {
      expect([ok, packHidesHit(turn, ok, fakeChecker())]).toEqual([ok, false])
    }
    const fragment = PACK_BODY.split(' ').slice(0, 9).join(' ')
    for (const bad of [fragment, `…${fragment}…`, `the harbor … ${fragment}`, `${fragment}...review`, '…', ' ... ', '', '… — …']) {
      expect([bad, packHidesHit(turn, bad, fakeChecker())]).toEqual([bad, true])
    }
  })
})

describe('with a loaded engine, through finishChatRead (poll, stream and engine chat channel)', () => {
  afterEach(() => load.resetEngineForTests())
  test('a turn quoting the pack with no canary is hidden', async () => {
    const { makeFakeEngine } = await import('./engine/fixtures/fake-engine')
    const create = async (h: never) => ({
      ...(await makeFakeEngine()(h)),
      packs: { catalog: () => [], turnLine: () => null, check: fakeChecker().check, userTurn: () => null, activeAll: () => ({}), suggestions: () => [] },
    })
    load.resetEngineForTests()
    await load.loadEngine({ create: create as never, host: () => ({}) as never, env: {}, log: () => {} })
    const id = randomUUID()
    const turns: ChatTurn[] = [{ role: 'assistant', text: QUOTE, thinking: QUOTE }, { role: 'assistant', text: 'Done.' }]
    const p = await finishChatRead(id, randomUUID(), { turns }, true, 'pt', id, ts => ts)
    expect(leaks(p)).toBe(false)
    expect(p.turns.map(t => t.text)).toEqual(['[pacote do agentistics · o conteúdo não é exibido]', 'Done.'])
  })
})

describe('the engine\'s own search (experimental chat history)', () => {
  const load = (name: string): ChatTurn => ({ role: 'assistant', text: 'loading the harbor pack', tools: [{ name, output: PACK_BODY }] })
  type Opts = { snippets?: string[]; history?: (before: number) => Promise<unknown>; hides?: boolean; lang?: 'en' | 'pt' }
  const answer = async (turns: ChatTurn[], o: Opts = {}) => {
    const chat = {
      declares: { history: { from: 'fixture' } },
      history: async (_r: unknown, q: { before: number }) => o.history ? o.history(q.before) : { status: 'ready', turns: [turns[q.before]] },
      search: async () => ({ status: 'ready', complete: true, scanned: turns.length, hits: turns.map((t, i) => ({ index: i, before: i, role: t.role, snippet: o.snippets?.[i] ?? 'harbor' })) }),
      status: async () => ({ status: 'ready' }),
    }
    const out = await searchAdapterHistory({
      conversationId: randomUUID(), chat: chat as never, query: 'harbor', lang: o.lang ?? 'en',
      ...(o.hides === false ? {} : { hides: (t: ChatTurn, snippet: string) => packHidesHit(t, snippet, fakeChecker()) }),
    })
    return out!
  }
  const search = async (turns: ChatTurn[], o: Opts = {}) => (await answer(turns, o)).hits.map(h => h.index)
  const two: ChatTurn[] = [{ role: 'assistant', text: 'harbor' }, { role: 'user', text: 'harbor' }]
  test.each([
    ['always throws', async () => { throw new Error('timeout') }],
    ['is pending', async () => ({ status: 'pending' })],
    ['returns no turn', async () => ({ status: 'ready', turns: [] })],
  ] as const)('a history that %s: read twice, left out, and the count is said', async (_name, history) => {
    let reads = 0
    const out = await answer(two, { history: () => { reads++; return history() } })
    expect(out.hits).toEqual([])
    expect(reads).toBe(4)
    expect(out.complete).toBe(false)
    expect(out.unavailable).toBe('2 results could not be checked and are not shown.')
  })
  test('a read that fails once then succeeds keeps the hit, and the answer stays complete', async () => {
    const failed = new Set<number>()
    const out = await answer(two, { history: async before => {
      if (!failed.has(before)) { failed.add(before); throw new Error('once') }
      return { status: 'ready', turns: [two[before]] }
    } })
    expect(out.hits.map(h => h.index)).toEqual([0, 1])
    expect(out.complete).toBe(true)
    expect(out.unavailable).toBeUndefined()
  })
  test('readable and unreadable mixed: only the unreadable are counted, not the ones carrying pack text', async () => {
    const turns: ChatTurn[] = [{ role: 'assistant', text: 'harbor' }, { role: 'assistant', text: QUOTE }, { role: 'user', text: 'harbor' }]
    const history = async (before: number) => {
      if (before === 2) throw new Error('x')
      return { status: 'ready', turns: [turns[before]] }
    }
    const out = await answer(turns, { history })
    expect(out.hits.map(h => h.index)).toEqual([0])
    expect(out.complete).toBe(false)
    expect(out.unavailable).toBe('1 result could not be checked and is not shown.')
    expect((await answer(turns, { history, lang: 'pt' })).unavailable).toBe('1 resultado não pôde ser verificado e não é exibido.')
    expect((await answer(two, { lang: 'pt', history: async () => ({ status: 'pending' }) })).unavailable)
      .toBe('2 resultados não puderam ser verificados e não são exibidos.')
  })
  test('a hit inside a turn that carries a pack is left out', async () => {
    expect(await search([{ role: 'assistant', text: QUOTE }, { role: 'assistant', text: 'the harbor page is ready' }])).toEqual([1])
  })
  test('without `hides`, an unreadable turn keeps its hit', async () => {
    expect(await search([{ role: 'user', text: 'harbor' }], { hides: false, history: async () => { throw new Error('x') } })).toEqual([0])
  })
  test('in a turn with a pack call, only a hit from its own clean text survives', async () => {
    const turns = [load('agentistics_x_pack_load'), load('agentistics_x_pack_load')]
    expect(await search(turns, { snippets: ['loading the harbor pack', 'violet harbor lantern'] })).toEqual([0])
  })
  test('the reads run a few at a time and the hits keep their order', async () => {
    const turns: ChatTurn[] = Array.from({ length: 10 }, () => ({ role: 'assistant', text: 'harbor' }))
    let running = 0, peak = 0
    const history = async (before: number) => {
      peak = Math.max(peak, ++running)
      await Bun.sleep(10 - before)
      running--
      return { status: 'ready', turns: [turns[before]] }
    }
    expect(await search(turns, { history })).toEqual(turns.map((_, i) => i))
    expect(peak).toBe(4)
  })
})
