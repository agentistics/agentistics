/**
 * fleet-packs-turn.test.ts — J.7 P1 through the REAL prompt path (`runFleetAction` → `promptSession`): the composer's
 * `packs: [ids]` METADATA reaches the engine's turn (`EnginePacks.userTurn`), the engine's one load line is typed in
 * front of the person's words, a suggestion card's click reaches the engine as `pack.accepted|declined`, and the chat
 * read strips the line back off (chips on the bubble, ids only). Runs inside `agentop run --rm` (isolated data dir).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { __setFleetHostForTest, runFleetAction } from './fleet-web'
import { addSession, removeSession } from './registry'
import { waitFor } from './wait-for.testing'
import { annotatePackTurns, packAnswers, packCatalogPayload, packLineLookup, packSessionPayload } from './packs-web'

const CANARY = 'AGX-CANARY-d00d'
const calls: unknown[][] = []
const lineFor = (ids: readonly string[]) => `[agentistics] The user attached the packs ${ids.join(', ')}: call agentistics_x_pack_load {name} with each one before planning.`
const fakePacks = {
  catalog: () => [{ id: 'site-builder', title: 'Sites 3D', oneLiner: 'o', canDo: ['a'], proofs: [], stages: ['A', 'B'], status: 'ready', body: `SKILL TEXT ${CANARY}` }],
  turnLine: (ids: string[]) => lineFor(ids),
  check: () => ({ clean: true, hits: [] }),
  userTurn: (sessionId: string, t: { type: string; packs?: string[]; packId?: string }) => {
    calls.push([sessionId, t])
    if (t.type === 'message') return t.packs?.length ? lineFor(t.packs) : null
    return t.type === 'pack.accepted' ? lineFor([t.packId!]) : null
  },
  activeAll: () => ({}),
  suggestions: (id: string) => [{ packId: 'site-builder', reason: 'fits', at: '2026-11-28T12:00:00.000Z', sid: id }],
}

const filed: string[] = []
let savedUpdateCheck: string | undefined
beforeAll(async () => {
  savedUpdateCheck = process.env.AGENTISTICS_NO_UPDATE_CHECK; process.env.AGENTISTICS_NO_UPDATE_CHECK = '1'
  const load = await import('../engine/load')
  const { makeFakeEngine } = await import('../engine/fixtures/fake-engine')
  load.resetEngineForTests()
  const create = async (h: never) => ({ ...(await makeFakeEngine()(h)), packs: fakePacks })
  await load.loadEngine({ create: create as never, host: () => ({}) as never, env: {}, log: () => {} })
})
afterAll(async () => {
  if (savedUpdateCheck === undefined) delete process.env.AGENTISTICS_NO_UPDATE_CHECK; else process.env.AGENTISTICS_NO_UPDATE_CHECK = savedUpdateCheck
  ;(await import('../engine/load')).resetEngineForTests()
})
afterEach(async () => {
  __setFleetHostForTest('en', null)
  for (const id of filed.splice(0)) await removeSession(id)
  calls.length = 0
})

async function session() {
  const id = `pk-${crypto.randomUUID().slice(0, 8)}`
  filed.push(id)
  await addSession({ id, harness: 'claude', cwd: process.cwd(), createdAt: new Date().toISOString(), label: 'packs' } as never)
  const typed: string[] = []
  __setFleetHostForTest('en', { sessions: async () => ({ sessions: [] }), promptSession: async (_id: string, text: string) => { typed.push(text); return { ok: true } } } as never)
  return { id, typed }
}

describe('J.7 packs metadata on the prompt path', () => {
  test('chips reach the engine turn as ids; the line is typed in front; the person text is unchanged', async () => {
    const s = await session()
    const out = await runFleetAction('en', { action: 'prompt', id: s.id, text: 'make me a site', packs: ['site-builder'] } as never)
    expect(out.ok).toBe(true)
    expect(calls).toEqual([[s.id, { type: 'message', packs: ['site-builder'] }]])
    expect(s.typed).toEqual([`${lineFor(['site-builder'])}\nmake me a site`])
  })

  test('the chat read shows the person text and the chips, never the load line', async () => {
    const s = await session()
    await runFleetAction('en', { action: 'prompt', id: s.id, text: 'hello', packs: ['site-builder'] } as never)
    const load = await import('../engine/load')
    const [turn] = annotatePackTurns([{ role: 'user', text: s.typed[0]! }], packLineLookup(load.engine()!.packs))
    expect(turn).toEqual({ role: 'user', text: 'hello', packs: ['site-builder'] })
  })

  test('the chat PAYLOAD (finishChatRead, the route every reader goes through) carries the chips, not the line', async () => {
    const s = await session()
    await runFleetAction('en', { action: 'prompt', id: s.id, text: 'hello payload', packs: ['site-builder'] } as never)
    const { finishChatRead } = await import('./chat-web')
    const conversation = crypto.randomUUID()
    const out = await finishChatRead(s.id, conversation, { turns: [{ role: 'user', text: s.typed[0]! }, { role: 'assistant', text: 'ok' }] }, true, 'en', s.id, t => t)
    expect(out.turns[0]).toMatchObject({ role: 'user', text: 'hello payload', packs: ['site-builder'] })
    expect(JSON.stringify(out.turns)).not.toContain('agentistics_x_pack_load')
    expect(out.turns[1]).toEqual({ role: 'assistant', text: 'ok' })
  })

  test('after a restart (empty book) the engine itself recognises its line — exactly, never a look-alike', async () => {
    const load = await import('../engine/load')
    const { engineLineLookup } = await import('./packs-web')
    const look = engineLineLookup(load.engine()!.packs)
    expect(look(lineFor(['site-builder']))).toEqual(['site-builder'])
    expect(look(`${lineFor(['site-builder'])} extra`)).toBeNull()
    expect(look('[agentistics] site-builder is great')).toBeNull()
    expect(look('plain text')).toBeNull()
  })

  test('a malformed packs list never reaches the engine', async () => {
    const s = await session()
    await runFleetAction('en', { action: 'prompt', id: s.id, text: 'x', packs: ['Bad Id', 42] } as never)
    expect(calls).toEqual([])
    expect(s.typed).toEqual(['x'])
  })

  test('a suggestion click is a structured turn: accepted loads, declined is recorded and adds no line', async () => {
    const s = await session()
    await runFleetAction('en', { action: 'prompt', id: s.id, text: 'Use it', packAnswer: { packId: 'site-builder', accepted: true } } as never)
    await runFleetAction('en', { action: 'prompt', id: s.id, text: 'Not now', packAnswer: { packId: 'site-builder', accepted: false } } as never)
    expect(calls).toEqual([[s.id, { type: 'pack.accepted', packId: 'site-builder' }], [s.id, { type: 'pack.declined', packId: 'site-builder' }]])
    expect(s.typed).toEqual([`${lineFor(['site-builder'])}\nUse it`, 'Not now'])
    expect(packAnswers().get(`${s.id}\0site-builder`)).toBe('declined')
  })

  test('an EXTERNAL session: the confirm round trip records nothing; the confirmed resume carries the load line', async () => {
    const conversationId = crypto.randomUUID()
    const extId = `external:claude:${conversationId}`
    const resumed: { sessionId: string; prompt?: string }[] = []
    const newId = `pk-${crypto.randomUUID().slice(0, 8)}`
    filed.push(newId)
    __setFleetHostForTest('en', {
      sessions: async () => ({ sessions: [{ id: extId, harness: 'claude', conversationId, cwd: process.cwd(), title: 'ext', pid: 4242, state: 'unknown' }] }),
      promptSession: async () => ({ ok: true }),
      resumeSession: async (o: { sessionId: string; prompt?: string }) => { resumed.push(o); return { ok: true, id: newId } },
    } as never)
    const ask = await runFleetAction('en', { action: 'prompt', id: extId, text: 'make me a site', packs: ['site-builder'] } as never)
    expect(ask).toMatchObject({ ok: false, confirm: true })
    expect(calls).toEqual([])
    expect(resumed).toEqual([])
    const out = await runFleetAction('en', { action: 'prompt', id: extId, text: 'make me a site', confirm: true, packs: ['site-builder'] } as never)
    expect(out.ok).toBe(true)
    expect(calls).toEqual([[conversationId, { type: 'message', packs: ['site-builder'] }]])
    expect(resumed.map(r => [r.sessionId, r.prompt])).toEqual([[conversationId, `${lineFor(['site-builder'])}\nmake me a site`]])
    const load = await import('../engine/load')
    const [turn] = annotatePackTurns([{ role: 'user', text: resumed[0]!.prompt! }], packLineLookup(load.engine()!.packs))
    expect(turn).toEqual({ role: 'user', text: 'make me a site', packs: ['site-builder'] })
  })

  test('rewind of a message sent with chips: the anchor is the load line the harness got, not the person words', async () => {
    const s = await session()
    await runFleetAction('en', { action: 'prompt', id: s.id, text: 'make me a site', packs: ['site-builder'] } as never)
    const rewound: [string, string, number][] = []
    __setFleetHostForTest('en', { sessions: async () => ({ sessions: [] }), rewindSession: async (id: string, p: string, o: number) => { rewound.push([id, p, o]); return { ok: true, message: 'ok' } } } as never)
    await runFleetAction('en', { action: 'rewind', id: s.id, text: 'make me a site', occurrence: 1, packs: ['site-builder'] } as never)
    await runFleetAction('en', { action: 'rewind', id: s.id, text: 'plain words', occurrence: 0 } as never)
    expect(rewound).toEqual([[s.id, s.typed[0]!.split('\n')[0]!, 1], [s.id, 'plain words', 0]])
    expect(rewound[0]![1]).toBe(lineFor(['site-builder']))
  })

  // PACKS.BALAO-PENDENTE: a message the session has NOT read yet is drawn from the server's pending queue, which
  // held only `text` + `at` — so the bubble lost its chips until the harness read it. The queue keeps the ids.
  test('a PENDING message keeps its chips (ids only) through the queue and the chat payload', async () => {
    const s = await session()
    const conversation = crypto.randomUUID()
    const typed: string[] = []
    __setFleetHostForTest('en', {
      sessions: async () => ({ sessions: [{ id: s.id, harness: 'claude', conversationId: conversation, cwd: process.cwd(), state: 'working' }] }),
      promptSession: async (_id: string, text: string) => { typed.push(text); return { ok: true } },
    } as never)
    const out = await runFleetAction('en', { action: 'prompt', id: s.id, text: 'pending with chips', packs: ['site-builder'] } as never)
    expect(out.ok).toBe(true)
    const { pendingFor } = await import('./pending-prompts')
    let held = pendingFor(conversation, [])
    await waitFor(() => { held = pendingFor(conversation, []); return held.length > 0 }, 'pending message with pack chips', 1000, 10)
    expect(held.map(p => ({ text: p.text, packs: p.packs }))).toEqual([{ text: 'pending with chips', packs: ['site-builder'] }])
    const { finishChatRead } = await import('./chat-web')
    const payload = await finishChatRead(s.id, conversation, { turns: [{ role: 'assistant', text: 'busy' }] }, true, 'en', s.id, t => t)
    expect(payload.pending?.map(p => ({ text: p.text, packs: p.packs }))).toEqual([{ text: 'pending with chips', packs: ['site-builder'] }])
    const wire = JSON.stringify(payload)
    expect(wire).not.toContain('agentistics_x_pack_load')
    expect(wire).not.toContain('[agentistics]')
    expect(wire).not.toContain(CANARY)
    // Once the transcript carries it, the pending copy retires — the delivered bubble is the one that draws the chips.
    const after = await finishChatRead(s.id, conversation, { turns: [{ role: 'user', text: typed[0]! }] }, true, 'en', s.id, t => t)
    expect(after.pending ?? []).toEqual([])
    expect(after.turns[0]).toMatchObject({ role: 'user', text: 'pending with chips', packs: ['site-builder'] })
  })

  test('a PENDING message with no chips carries no packs key', async () => {
    const s = await session()
    const conversation = crypto.randomUUID()
    __setFleetHostForTest('en', {
      sessions: async () => ({ sessions: [{ id: s.id, harness: 'claude', conversationId: conversation, cwd: process.cwd(), state: 'working' }] }),
      promptSession: async () => ({ ok: true }),
    } as never)
    await runFleetAction('en', { action: 'prompt', id: s.id, text: 'plain pending' } as never)
    const { pendingFor } = await import('./pending-prompts')
    let held = pendingFor(conversation, [])
    await waitFor(() => { held = pendingFor(conversation, []); return held.length > 0 }, 'pending message without pack chips', 1000, 10)
    expect(held).toHaveLength(1)
    expect('packs' in held[0]!).toBe(false)
  })

  test('an EXTERNAL continue queues the pending message WITH its chips', async () => {
    const conversationId = crypto.randomUUID()
    const extId = `external:claude:${conversationId}`
    const newId = `pk-${crypto.randomUUID().slice(0, 8)}`
    filed.push(newId)
    __setFleetHostForTest('en', {
      sessions: async () => ({ sessions: [{ id: extId, harness: 'claude', conversationId, cwd: process.cwd(), title: 'ext', pid: 4242, state: 'unknown' }] }),
      promptSession: async () => ({ ok: true }),
      resumeSession: async () => ({ ok: true, id: newId }),
    } as never)
    await runFleetAction('en', { action: 'prompt', id: extId, text: 'continue with chips', confirm: true, packs: ['site-builder'] } as never)
    const { pendingFor } = await import('./pending-prompts')
    expect(pendingFor(conversationId, []).map(p => ({ text: p.text, packs: p.packs }))).toEqual([{ text: 'continue with chips', packs: ['site-builder'] }])
  })

  test('the web payloads (catalog, suggestion card) carry no pack text or canary', async () => {
    const load = await import('../engine/load')
    const st = load.engineStatus()
    const catalog = packCatalogPayload({ present: st.present, packs: load.engine()!.packs })
    expect(catalog.state).toBe('ready')
    const sess = packSessionPayload({ packs: load.engine()!.packs, ids: ['m1'], answers: new Map() })
    expect(sess.suggestions[0]!.card!.id).toBe('site-builder')
    for (const wire of [JSON.stringify(catalog), JSON.stringify(sess)]) {
      expect(wire).not.toContain(CANARY)
      expect(wire).not.toContain('SKILL TEXT')
      expect(wire).not.toContain('"sid"')
    }
  })
})
