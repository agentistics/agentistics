import { readFileSync } from 'node:fs'
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { planBudget, planPace, type PlanLimits } from '@agentistics/core'
import {
  checkinAccountLimits, checkinActivity, checkinLimitInputs, checkinDefaultFollowers, inheritsDefaults, defaultConfig, anyDue, due, fireDue, mergeConfig, nextRun, promptFor, PLAIN_REPORT_AUTONOMOUS, deliveredOpenLine, fechamentoLines, putState, recordReport, reportFromIdentity, setCheckinDeps, stateFor,
  runNow, checkinTick, resetCheckinSweep, type CheckinAction, type FechamentoItem, type CheckinDeps, type CheckinNeed, validateCheckinRound,
} from './checkin'
import { custodyCheckinLine } from './delivery/custody'

let preferences: Record<string, unknown> = {}
let fleetReads = 0
let rows: any[] = []
let roles: Record<string, string> = {}
let prompts: any[] = []
let activity: any[] = []
let frames: string[] = []
let limits: unknown = null
let release: unknown = null
let mcp: unknown = null
let mcpCwds: string[] = []
let delivery: 'ok' | 'false' | 'throw' = 'ok'


const fakeSseClients = new Set<{ enqueue(data: Uint8Array): void }>()
const testDeps: Partial<CheckinDeps> = {
  readPreferences: (async () => preferences) as CheckinDeps['readPreferences'],
  updatePreferences: (async (mutate: (p: any) => any) => { const patch = mutate(preferences); if (patch) preferences = { ...preferences, ...patch }; return preferences }) as CheckinDeps['updatePreferences'],
  readRegistry: (async () => rows) as CheckinDeps['readRegistry'],
  readRolesDoc: (async () => ({ roles })) as unknown as CheckinDeps['readRolesDoc'],
  roleOfRow: ((r: Record<string, string>, row: { id: string; conversationId?: string }) => r[row.conversationId ?? row.id] ?? r[row.id]) as CheckinDeps['roleOfRow'],
  readFleet: (async () => { fleetReads++; return { rows } }) as unknown as CheckinDeps['readFleet'],
  runFleetAction: (async (_lang: string, request: unknown) => { prompts.push(request); if (delivery === 'throw') throw new Error('delivery failed'); return { ok: delivery === 'ok', message: 'sent' } }) as CheckinDeps['runFleetAction'],
  loadTaskWorld: (async () => ({ store: { logEvents: async (events: unknown[]) => { activity.push(...events) } } })) as CheckinDeps['loadTaskWorld'],
  readCheckinActivity: async (_since, id) => checkinActivity(activity, id),
  readCheckinLimits: async () => limits,
  readCheckinRelease: async () => release,
  readCheckinMcpConfigs: async cwd => { mcpCwds.push(cwd); return mcp },
  readCustody: async () => '',
  newEventId: (() => 'event-1') as CheckinDeps['newEventId'],
  dataDir: '/tmp/checkin-test',
  sseClients: fakeSseClients as CheckinDeps['sseClients'],
}
setCheckinDeps(testDeps)

afterAll(() => setCheckinDeps())

const leader = { id: 'managed-leader', conversationId: 'conversation-leader', label: 'Leader', cwd: '/test/project', state: 'idle', taskId: 'task-1' }
const worker = { id: 'managed-worker', conversationId: 'conversation-worker', label: 'Worker', cwd: '/test/project', state: 'idle' }

function reset() {
  setCheckinDeps(testDeps)
  limits = null; release = null; mcp = null; mcpCwds = []; delivery = 'ok'
  preferences = {}
  rows = []
  roles = {}
  prompts = []
  activity = []
  frames = []
  fakeSseClients.clear()
  fakeSseClients.add({ enqueue: (data: Uint8Array) => frames.push(new TextDecoder().decode(data)) })
}

describe('check-in agenda', () => {
  test('the leader prompt starts with the system event header and keeps the checklist', () => {
    const prompt = promptFor(defaultConfig())
    expect(prompt.startsWith('[from agentistics · check-in]\nFaça o check-in da liderança agora.\n')).toBe(true)
    expect(prompt).toContain('\n- ')
    expect(prompt).toEndWith('Quando terminar, chame agentistics_checkin_report.')
    expect(prompt).toContain('linguagem simples')
  })

  test('manual check-in uses the same system event header', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    expect(await runNow(leader.conversationId, 1_000)).toBe(true)
    expect(prompts[0].text).toBe(promptFor(defaultConfig()))
  })

  test('rejects malformed entries in every structured report array', () => {
    for (const key of ['delivered', 'inProgress', 'next', 'health', 'actions', 'needs']) {
      for (const value of [null, {}, 'text', [null], [[]], ['text'], [{}]]) {
        expect(validateCheckinRound({ [key]: value })).toBe(false)
      }
      expect(validateCheckinRound({ [key]: [] })).toBe(true)
    }
    for (const round of [
      { delivered: [{ text: 42 }] }, { delivered: [{ text: 'done', ref: 42 }] },
      { inProgress: [{ item: 'QA', stage: 42 }] }, { inProgress: [{ item: 'QA', stage: 'review', release: false }] },
      { inProgress: [{ item: 'QA', stage: 'review', session: 42 }] },
      { next: [{ text: 'deploy', when: 42 }] },
      { health: [{ label: 42, value: 'online', state: 'ok' }] },
      { health: [{ label: 'MCP', value: 42, state: 'ok' }] },
      { health: [{ label: 'MCP', value: 'online', state: 'unknown' }] },
      { actions: [{ text: 'open', link: null }] },
      { actions: [{ text: 'open', link: { kind: 'unknown', id: '1' } }] },
      { actions: [{ text: 'open', link: { kind: 'task', id: 42 } }] },
      { needs: [{ subject: 'Review', text: 'review', critical: 'yes' }] },
      { needs: [{ subject: 'Review', text: 'review', link: { kind: 'subtask', id: '1', taskId: 42 } }] },
    ]) expect(validateCheckinRound(round)).toBe(false)
    expect(validateCheckinRound({
      delivered: [{ text: 'done', ref: 'abc' }], inProgress: [{ item: 'QA', stage: 'review', release: 'soon', session: '1' }],
      next: [{ text: 'deploy', when: 'tomorrow' }],
      health: ['ok', 'warn', 'bad'].map(state => ({ label: 'MCP', value: 'online', state })),
      actions: [{ text: 'open', link: { kind: 'session', id: '1' } }],
      needs: [{ subject: 'Review', text: 'review', critical: true, link: { kind: 'subtask', id: '1', taskId: '2' } }],
    })).toBe(true)
    expect(validateCheckinRound({})).toBe(true)
  })
  test('the report route rejects invalid structured entries with HTTP 400 before reporting', () => {
    // index.ts starts the server on import; pin its boundary wiring without starting a host.
    const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
    const route = source.slice(source.indexOf("if (url.pathname === '/api/checkin/report'"), source.indexOf('const reported = await reportCheckin'))
    expect(route).toMatch(/if \(!validateCheckinRound\(body\)\) return json\(\{ error: 'invalid_report',[^\n]+, 400\)/)
  })

  test('defaults are complete and scheduled', async () => {
    reset()
    const state = await stateFor('conversation-leader', 1_000)
    expect(state).toEqual({ ...defaultConfig(), session: 'conversation-leader', lastRunAt: null, nextRunAt: 1_801_000, last: null })
  })

  test('new leader inherits global interval and checklist, including after a handoff', async () => {
    reset()
    preferences.checkinDefaults = { ...defaultConfig(), intervalMin: 60, checklist: [{ id: 'fleet', enabled: false }] }
    const state = await stateFor('new-leader', 1_000)
    expect(state.intervalMin).toBe(60)
    expect(state.nextRunAt).toBe(3_601_000)
    expect(state.checklist).toHaveLength(6)
    expect(state.checklist.find(x => x.id === 'fleet')?.enabled).toBe(false)
    expect(state.checklist.find(x => x.id === 'limits')?.enabled).toBe(true)
    expect((await stateFor('handoff-leader', 2_000)).intervalMin).toBe(60)
  })

  test('disabled global default pauses both new and inherited existing agendas', async () => {
    reset()
    await stateFor('existing-leader', 1_000)
    preferences.checkinDefaults = { ...defaultConfig(), paused: { until: null } }
    const state = await stateFor('new-leader', 2_000)
    expect(state.paused).toEqual({ until: null })
    expect(state.nextRunAt).toBeNull()
    expect(due(state, 9_000_000)).toBe(false)
    expect((await stateFor('existing-leader', 3_000)).paused).toEqual({ until: null })
  })

  test('per-session override wins over later global edits', async () => {
    reset()
    preferences.checkinDefaults = { ...defaultConfig(), intervalMin: 60, paused: { until: null } }
    const state = await putState('custom-leader', { intervalMin: 15, paused: null }, 1_000)
    expect(state.intervalMin).toBe(15)
    expect(state.nextRunAt).toBe(901_000)
    preferences.checkinDefaults = { ...defaultConfig(), intervalMin: 120 }
    expect((await stateFor('custom-leader', 2_000)).intervalMin).toBe(15)
    expect((await stateFor('new-leader', 2_000)).intervalMin).toBe(120)
  })

  test('existing untouched leaders follow interval and checklist edits live', async () => {
    reset()
    await stateFor('inherited', 1_000)
    preferences.checkinDefaults = { ...defaultConfig(), intervalMin: 120, checklist: [{ id: 'fleet', enabled: false }] }
    const updated = await stateFor('inherited', 2_000)
    expect(updated.intervalMin).toBe(120)
    expect(updated.nextRunAt).toBe(7_202_000)
    expect(updated.checklist.find(x => x.id === 'fleet')?.enabled).toBe(false)
    expect((preferences.checkin as any).inherited.inherits).toBe(true)
    expect(updated).not.toHaveProperty('inherits')
    expect((await stateFor('inherited', 3_000)).nextRunAt).toBe(updated.nextRunAt)
  })
  test('even an explicit choice equal to defaults remains an override after reports', async () => {
    reset()
    await putState('custom', { intervalMin: 30 }, 1_000)
    await recordReport('custom', { state: 'ok', summary: 'Done' }, 2_000)
    preferences.checkinDefaults = { ...defaultConfig(), intervalMin: 120 }
    expect((await stateFor('custom', 3_000)).intervalMin).toBe(30)
    expect((preferences.checkin as any).custom.inherits).toBe(false)
  })
  test('inherited pause and resume follow defaults but a checklist override preserves the whole agenda', async () => {
    reset()
    await stateFor('follows', 1_000)
    await putState('custom', { checklist: [{ id: 'fleet', enabled: false }] }, 1_000)
    preferences.checkinDefaults = { ...defaultConfig(), intervalMin: 120, paused: { until: null } }
    expect((await stateFor('follows', 2_000)).nextRunAt).toBeNull()
    expect((await stateFor('custom', 2_000)).intervalMin).toBe(30)
    expect((await stateFor('custom', 2_000)).paused).toBeNull()
    preferences.checkinDefaults = { ...defaultConfig(), intervalMin: 120 }
    expect((await stateFor('follows', 3_000)).nextRunAt).toBe(7_203_000)
    expect((await stateFor('custom', 3_000)).checklist.find(x => x.id === 'fleet')?.enabled).toBe(false)
  })
  test('legacy built-in agendas follow, distinguishable legacy custom choices remain adjusted', () => {
    expect(inheritsDefaults(defaultConfig())).toBe(true)
    expect(inheritsDefaults({ ...defaultConfig(), intervalMin: 60 })).toBe(false)
    expect(inheritsDefaults({ ...defaultConfig(), inherits: false })).toBe(false)
    expect(inheritsDefaults({ ...defaultConfig(), intervalMin: 60, inherits: true })).toBe(true)
  })
  test('counts active leaders only, including leaders without an agenda yet', async () => {
    reset()
    rows = [leader, worker, { ...leader, id: 'new', conversationId: 'new-conv' }, { ...leader, id: 'closed', conversationId: 'closed-conv', state: 'closed' }]
    roles = { [leader.conversationId]: 'leader', [worker.conversationId]: 'worker', 'new-conv': 'leader', 'closed-conv': 'leader' }
    await putState(leader.conversationId, { intervalMin: 60 }, 1_000)
    expect(await checkinDefaultFollowers()).toEqual({ following: 1, adjusted: 1 })
  })
  test('rapid default changes update schedules without sending configuration prompts', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    await stateFor(leader.conversationId, 1_000)
    for (const intervalMin of [120, 15, 60, 120]) {
      preferences.checkinDefaults = { ...defaultConfig(), intervalMin }
      await fireDue(2_000)
    }
    expect(prompts).toEqual([])
    expect((await stateFor(leader.conversationId, 3_000)).intervalMin).toBe(120)
    expect((await stateFor(leader.conversationId, 3_000)).nextRunAt).toBe(7_202_000)
  })

  test('a concurrent session override wins over first-read global seeding', async () => {
    reset()
    preferences.checkinDefaults = { ...defaultConfig(), intervalMin: 120 }
    setCheckinDeps({ ...testDeps, updatePreferences: (async (mutate: (p: any) => any) => {
      preferences.checkin = { 'new-leader': { ...defaultConfig(), intervalMin: 15,
        session: 'new-leader', lastRunAt: null, nextRunAt: 901_000, last: null } }
      const patch = mutate(preferences)
      preferences = { ...preferences, ...patch }
      return preferences
    }) as CheckinDeps['updatePreferences'] })
    const state = await stateFor('new-leader', 1_000)
    expect(state.intervalMin).toBe(15)
    expect(state.nextRunAt).toBe(901_000)
  })

  test('first PUT and first report also inherit defaults before their own changes', async () => {
    reset()
    preferences.checkinDefaults = { ...defaultConfig(), intervalMin: 120, checklist: [{ id: 'fleet', enabled: false }] }
    const put = await putState('put-leader', { paused: { until: null } }, 1_000)
    expect(put.intervalMin).toBe(120)
    expect(put.checklist.find(x => x.id === 'fleet')?.enabled).toBe(false)
    const report = await recordReport('report-leader', { state: 'ok', summary: 'Done' }, 2_000)
    expect(report.intervalMin).toBe(120)
    expect(report.nextRunAt).toBe(7_202_000)
    expect(report.checklist.find(x => x.id === 'fleet')?.enabled).toBe(false)
  })

  test('malformed global defaults fall back to the built-in agenda', async () => {
    reset()
    for (const value of [null, 'invalid', { intervalMin: 1, checklist: [null, { id: 'fleet', enabled: 'no' }], paused: { until: 1 } }]) {
      preferences.checkinDefaults = value
      const state = await stateFor(String(value), 1_000)
      expect(state.intervalMin).toBe(30)
      expect(state.paused).toBeNull()
      expect(state.checklist).toEqual(defaultConfig().checklist)
    }
  })

  test('PUT merges partial config without resetting unrelated fields', async () => {
    reset()
    await putState('conversation-leader', { intervalMin: 60, checklist: [{ id: 'fleet', enabled: false }] }, 1_000)
    const state = await putState('conversation-leader', { paused: { until: null } }, 2_000)
    expect(state.intervalMin).toBe(60)
    expect(state.checklist.find(x => x.id === 'fleet')?.enabled).toBe(false)
    expect(state.checklist.find(x => x.id === 'limits')?.enabled).toBe(true)
    expect(state.paused).toEqual({ until: null })
    expect(state.nextRunAt).toBeNull()
    expect(mergeConfig(defaultConfig(), { intervalMin: 120 }).intervalMin).toBe(120)
  })

  test('pauses until a deadline, resumes after it, and supports indefinite pause', async () => {
    reset()
    const paused = await putState('conversation-leader', { paused: { until: 10_000 } }, 1_000)
    expect(paused.nextRunAt).toBeNull()
    expect(due(paused, 9_999)).toBe(false)
    const resumed = await stateFor('conversation-leader', 10_001)
    expect(resumed.paused).toBeNull()
    // The held round is due at the deadline itself, not one interval after somebody looked.
    expect(resumed.nextRunAt).toBe(10_000)
    expect(due(resumed, 10_001)).toBe(true)
    const forever = await putState('conversation-leader', { paused: { until: null } }, 20_000)
    expect(nextRun(20_000, forever)).toBeNull()
  })

  test('fires only leaders and only when due', async () => {
    reset(); rows = [leader, worker]; roles = { [leader.conversationId]: 'leader', [worker.conversationId]: 'worker' }
    await putState(leader.conversationId, { intervalMin: 15 }, 1_000)
    await putState(worker.conversationId, { intervalMin: 15 }, 1_000)
    expect(await fireDue(1_000 + 15 * 60_000)).toEqual([leader.id])
    expect(prompts).toHaveLength(1)
    expect(prompts[0].id).toBe(leader.id)
  })

  test('a timed pause that ran out fires the held round on the next tick', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    await putState(leader.conversationId, { paused: { until: 5_000 } }, 1_000)
    expect(await fireDue(4_000)).toEqual([])
    expect(await fireDue(6_000)).toEqual([leader.id])
    expect(prompts).toHaveLength(1)
  })

  test('does not stack while a prompt is pending', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    await putState(leader.conversationId, { intervalMin: 15 }, 1_000)
    const now = 1_000 + 15 * 60_000
    await fireDue(now)
    await fireDue(now)
    expect(prompts).toHaveLength(1)
  })

  test('an unanswered pending round becomes needs_you and remains visible', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    await putState(leader.conversationId, { intervalMin: 15 }, 1_000)
    const first = 1_000 + 15 * 60_000
    await fireDue(first)
    await fireDue(first + 15 * 60_000)
    expect((await stateFor(leader.conversationId, first + 15 * 60_000)).last).toEqual({ state: 'needs_you', summary: 'check-in sem resposta' })
  })

  test('leader report resolves managed identity, stores needs/actions, and emits SSE', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    const needs: CheckinNeed[] = [{ subject: 'disk', text: 'Disk is nearly full', critical: true, link: { kind: 'session', id: 's1' } }]
    const actions: CheckinAction[] = [{ text: 'Paused worker', link: { kind: 'subtask', id: 'sub1', taskId: 'task1' } }]
    const reported = await reportFromIdentity(leader.id, { state: 'resolved', summary: 'Handled', needs, actions })
    const state = reported && 'session' in reported ? reported : null
    expect(state?.session).toBe(leader.conversationId)
    expect(state?.last).toEqual({ state: 'resolved', summary: 'Handled', needs, actions })
    expect(JSON.parse(frames.at(-1)!.split('data: ')[1]!.trim()).last.needs).toEqual(needs)
    expect(activity.at(-1).detail).toContain('"needs"')
  })

  test('SESSÕES.FECHAR: delivered-but-open workers are listed in the leader prompt', async () => {
    expect(deliveredOpenLine([])).toBe('')
    const line = deliveredOpenLine([{ sessionId: 'wk-1', handbackAt: 'x' }, { sessionId: 'wk-2', handbackAt: 'y', lastRun: { status: 'refused', reason: 'working tree is dirty' } }])
    expect(line).toContain('wk-1; wk-2 (working tree is dirty)')
    expect(line).toContain('fechar-entregue')
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    setCheckinDeps({ ...testDeps, readDeliveredOpen: async () => [{ sessionId: 'wk-1', handbackAt: 'x' }] })
    expect(await runNow(leader.conversationId, 1_000)).toBe(true)
    expect(prompts[0].text).toBe(promptFor(defaultConfig()) + deliveredOpenLine([{ sessionId: 'wk-1', handbackAt: 'x' }]))
  })

  test('ENTREGA.GARANTIDA S7b: the leader prompt carries ITS custody line; another leader\'s round does not; a new custody is not idle-skipped', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    const asked: string[] = []
    const line = custodyCheckinLine({ held: [{ key: 's-orph', taskId: 't-x', phase: 'revisao_lider', project: 'acme/app', since: 'x' }], queue: [] })
    expect(line).toContain('s-orph')
    setCheckinDeps({ ...testDeps, readCustody: async id => { asked.push(id); return id === leader.id ? line : '' } })
    expect(await runNow(leader.conversationId, 1_000)).toBe(true)
    expect(asked).toContain(leader.id)
    expect(prompts[0].text).toBe(promptFor(defaultConfig()) + line)
    // control: with nothing in custody the prompt is exactly what it always was
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    expect(await runNow(leader.conversationId, 1_000)).toBe(true)
    expect(prompts[0].text).toBe(promptFor(defaultConfig()))
    expect(custodyCheckinLine({ held: [], queue: [] })).toBe('')
  })

  test('F5.b: the three groups — not saved (with the reason), still open, ready to clean — each only when it has someone', () => {
    expect(fechamentoLines({ abertos: [], prontosParaLimpar: [], naoSalvos: [] })).toBe('')
    const only = (k: 'abertos' | 'prontosParaLimpar' | 'naoSalvos', items: FechamentoItem[]) => fechamentoLines({ abertos: [], prontosParaLimpar: [], naoSalvos: [], [k]: items })
    const open = only('abertos', [{ sessionId: 'wk-1', handbackAt: 'x' }, { sessionId: 'wk-2', handbackAt: 'y', reason: 'session is not confirmed stopped' }])
    expect(open).toContain('Entregaram e seguem abertos: wk-1; wk-2 (session is not confirmed stopped)')
    expect(open).not.toContain('Prontos para limpar'); expect(open).not.toContain('NÃO salvo')
    const ready = only('prontosParaLimpar', [{ sessionId: 'wk-3', handbackAt: 'z' }])
    expect(ready).toContain('Prontos para limpar (já fechados, a pasta de trabalho ainda existe): wk-3')
    expect(ready).toContain('limpeza-real'); expect(ready).not.toContain('seguem abertos')
    const unsaved = only('naoSalvos', [{ sessionId: 'wk-4', handbackAt: 'w', reason: 'working tree is dirty', missing: ['b.txt'] }, { sessionId: 'wk-5', handbackAt: 'v' }])
    expect(unsaved).toContain('Trabalho NÃO salvo')
    expect(unsaved).toContain('wk-4 — working tree is dirty (falta: b.txt)')
    expect(unsaved).toContain('wk-5 — motivo não registrado')
    const all = fechamentoLines({ abertos: [{ sessionId: 'a', handbackAt: '1' }], prontosParaLimpar: [{ sessionId: 'b', handbackAt: '2' }], naoSalvos: [{ sessionId: 'c', handbackAt: '3', reason: 'r' }] })
    expect(all.indexOf('NÃO salvo')).toBeLessThan(all.indexOf('seguem abertos'))
    expect(all.indexOf('seguem abertos')).toBeLessThan(all.indexOf('Prontos para limpar'))
  })

  test('F5.b: the leader prompt carries the groups when the engine has them, else falls back to the old line', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    const groups = { abertos: [], prontosParaLimpar: [], naoSalvos: [{ sessionId: 'wk-9', handbackAt: 'x', reason: 'working tree is dirty' }] }
    setCheckinDeps({ ...testDeps, readFechamento: async () => groups, readDeliveredOpen: async () => [{ sessionId: 'old', handbackAt: 'x' }] })
    expect(await runNow(leader.conversationId, 1_000)).toBe(true)
    expect(prompts[0].text).toBe(promptFor(defaultConfig()) + fechamentoLines(groups))
    expect(prompts[0].text).not.toContain('old')
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    setCheckinDeps({ ...testDeps, readFechamento: async () => null, readDeliveredOpen: async () => [{ sessionId: 'old', handbackAt: 'x' }] })
    expect(await runNow(leader.conversationId, 1_000)).toBe(true)
    expect(prompts[0].text).toContain('old')
  })

  test('autonomous mode adds a no-owner line to the leader prompt', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    preferences = { away: { on: true, until: null, authorised: [], maxWorkers: 6, topCaps: {} } }
    await putState(leader.conversationId, { intervalMin: 15 }, 1_000)
    await fireDue(1_000 + 15 * 60_000)
    expect(prompts[0].text.startsWith('[from agentistics · check-in]\n')).toBe(true)
    expect(prompts[0].text).toContain('decide within the authorisations, record the decision, and never ask the owner')
    expect(promptFor(defaultConfig())).not.toContain('AUTONOMOUS MODE')
  })

  test('autonomous mode refuses non-empty needs, but allows a needs-free report', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    preferences = { away: { on: true, until: null, authorised: [], maxWorkers: 6, topCaps: {} } }
    const needs: CheckinNeed[] = [{ subject: 'disk', text: 'Disk is nearly full' }]
    const refused = await reportFromIdentity(leader.id, { state: 'needs_you', summary: 'Blocked', needs })
    expect(refused).toEqual({ error: 'Autonomous mode is on: decide within the authorisations, record the decision, and use an away notice for anything urgent instead of asking the owner.' })
    expect(preferences.checkin).toBeUndefined()
    const accepted = await reportFromIdentity(leader.id, { state: 'resolved', summary: 'Handled' })
    expect(accepted && 'last' in accepted ? accepted.last?.summary : '').toBe('Handled')
  })

  test('autonomous mode refuses the bare needs_you state too (no needs list)', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    preferences = { away: { on: true, until: null, authorised: [], maxWorkers: 6, topCaps: {} } }
    const refused = await reportFromIdentity(leader.id, { state: 'needs_you', summary: 'Waiting for the owner' })
    expect(refused && 'error' in refused).toBe(true)
    expect(preferences.checkin).toBeUndefined()
  })

  test('a session in its OWN autonomous mode (global switch off) is refused too', async () => {
    reset(); roles = { [leader.conversationId]: 'leader' }
    rows = [{ ...leader, away: true }]
    preferences = { away: { on: false, until: null, authorised: [], maxWorkers: 6, topCaps: {} } }
    const refused = await reportFromIdentity(leader.id, { state: 'needs_you', summary: 'Blocked', needs: [{ subject: 'disk', text: 'full' }] })
    expect(refused && 'error' in refused).toBe(true)
    // The same report from a session that is not away at all goes through.
    rows = [leader]
    const accepted = await reportFromIdentity(leader.id, { state: 'needs_you', summary: 'Blocked' })
    expect(accepted && 'last' in accepted ? accepted.last?.state : '').toBe('needs_you')
  })

  test('an unanswered round is written as needs_you only while autonomous mode is off', async () => {
    for (const on of [true, false]) {
      reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
      preferences = { away: { on, until: null, authorised: [], maxWorkers: 6, topCaps: {} } }
      await putState(leader.conversationId, { intervalMin: 15 }, 1_000)
      expect(await runNow(leader.conversationId, 1_000)).toBe(true) // leaves the round pending
      await fireDue(1_000 + 16 * 60_000)
      const last = (await stateFor(leader.conversationId, 1_000 + 16 * 60_000)).last
      expect(last?.summary).toBe('check-in sem resposta')
      expect(last?.state).toBe(on ? 'ok' : 'needs_you')
      if (on) expect(last?.health?.[0]?.state).toBe('warn')
    }
  })

  test('while autonomous mode is on, the report instruction and the cleanup line are not addressed to the owner', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    preferences = { away: { on: true, until: null, authorised: [], maxWorkers: 6, topCaps: {} } }
    setCheckinDeps({ ...testDeps, readFechamento: async () => ({ abertos: [], naoSalvos: [], prontosParaLimpar: [{ sessionId: 'old', handbackAt: 'x' }] }) })
    expect(await runNow(leader.conversationId, 1_000)).toBe(true)
    const text = prompts[0].text as string
    expect(text).toContain(PLAIN_REPORT_AUTONOMOUS)
    expect(text).not.toContain('o que precisa dele')
    expect(text).not.toContain('se o dono liberou')
    expect(text).toContain('dentro das autorizações')
    // Off: the original owner-facing wording is untouched.
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    setCheckinDeps({ ...testDeps, readFechamento: async () => ({ abertos: [], naoSalvos: [], prontosParaLimpar: [{ sessionId: 'old', handbackAt: 'x' }] }) })
    expect(await runNow(leader.conversationId, 1_000)).toBe(true)
    expect(prompts[0].text).toContain('o que precisa dele')
    expect(prompts[0].text).toContain('se o dono liberou a limpeza')
  })

  test('autonomous mode off keeps needs allowed', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    preferences = { away: { on: false, until: null, authorised: [], maxWorkers: 6, topCaps: {} } }
    const needs: CheckinNeed[] = [{ subject: 'disk', text: 'Disk is nearly full' }]
    const accepted = await reportFromIdentity(leader.id, { state: 'needs_you', summary: 'Needs attention', needs })
    expect(accepted && 'last' in accepted ? accepted.last?.needs : undefined).toEqual(needs)
  })

  test('report is refused without verified identity and for workers', async () => {
    reset(); rows = [worker]; roles = { [worker.conversationId]: 'worker' }
    expect(await reportFromIdentity(null, { state: 'ok', summary: 'nope' })).toBeNull()
    expect(await reportFromIdentity(worker.id, { state: 'ok', summary: 'nope' })).toBeNull()
    expect(preferences.checkin).toBeUndefined()
  })

  test('recording a report clears pending so a later round is not falsely missed', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    await putState(leader.conversationId, { intervalMin: 15 }, 1_000)
    const first = 1_000 + 15 * 60_000
    await fireDue(first)
    await reportFromIdentity(leader.id, { state: 'ok', summary: 'All good' })
    await fireDue(first + 15 * 60_000)
    expect((await stateFor(leader.conversationId, first + 15 * 60_000)).last?.summary).toBe('All good')
  })

  test('recordReport keeps the activity report fields', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    await recordReport(leader.conversationId, { state: 'ok', summary: 'Done', actions: [{ text: 'Closed it' }] }, 42)
    expect(JSON.parse(activity[0].detail).actions).toEqual([{ text: 'Closed it' }])
  })

  test('recordReport persists structured round fields in state and activity', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    const round = {
      state: 'ok' as const, summary: 'fallback', headline: 'Shipped the check-in view',
      delivered: [{ text: 'Structured reports', ref: 'abc' }],
      inProgress: [{ item: 'QA', stage: 'review', release: 'today', session: 'sess-1' }],
      next: [{ text: 'Run mobile QA', when: 'tomorrow' }],
      health: [{ label: 'MCP', value: 'connected', state: 'ok' as const }],
    }
    const state = await recordReport(leader.conversationId, round, 42)
    expect(state.last).toMatchObject(round)
    expect(JSON.parse(activity[0].detail)).toMatchObject(round)
  })
})

const MINUTE = 60_000
const first = 15 * MINUTE
const stored = () => (preferences.checkin as Record<string, any>)[leader.conversationId]!
async function begin(withWorker = false) {
  reset(); rows = withWorker ? [leader, worker] : [leader]
  roles = { [leader.conversationId]: 'leader', [worker.conversationId]: 'worker' }
  await putState(leader.conversationId, { intervalMin: 15 }, 0)
  await fireDue(first)
  await recordReport(leader.conversationId, { state: 'ok', summary: 'Done' }, first)
}

describe('timer precheck', () => {
  test('anyDue is false with nothing stored; fireDue still seeds leaders', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    expect(await anyDue(0)).toBe(false)
    await fireDue(0)
    expect(stored()).toBeDefined()
  })
  test('empty storage + no leader: fleet scanned once, then not until the sweep deadline', async () => {
    reset(); rows = []; roles = {}
    resetCheckinSweep()
    fleetReads = 0
    await checkinTick(1_000_000); await checkinTick(1_015_000); await checkinTick(1_030_000)
    expect(fleetReads).toBe(1)
    await checkinTick(1_000_000 + 5 * MINUTE)
    expect(fleetReads).toBe(2)
  })
  test('a changed global default fires on the new interval', async () => {
    reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
    await fireDue(0)
    const t0 = stored().nextRunAt
    preferences = { ...preferences, checkinDefaults: { ...defaultConfig(), intervalMin: 15 } }
    // Ticks before the new deadline must persist the change, not keep pushing it forward.
    await anyDue(MINUTE); await anyDue(2 * MINUTE)
    expect(stored().intervalMin).toBe(15)
    expect(stored().nextRunAt).toBe(MINUTE + 15 * MINUTE)
    expect(t0).not.toBe(stored().nextRunAt)
    expect(await anyDue(16 * MINUTE)).toBe(true)
  })
  test('anyDue is true once a stored round is due', async () => {
    reset(); preferences = { checkin: { 'conversation-leader': { ...defaultConfig(), session: 'conversation-leader', lastRunAt: null, nextRunAt: 1000, last: null, inherits: false } } }
    expect(await anyDue(999)).toBe(false)
    expect(await anyDue(1000)).toBe(true)
  })
})

describe('idle check-ins', () => {
  test('unchanged idle inputs skip and emit a public skip count', async () => {
    await begin()
    expect(await fireDue(first + 15 * MINUTE)).toEqual([])
    expect(prompts).toHaveLength(1)
    expect(stored().skipped).toEqual({ count: 1, lastAt: first + 15 * MINUTE })
    const emitted = JSON.parse(frames.at(-1)!.split('data: ')[1]!.trim())
    expect(emitted.fingerprint).toBeUndefined()
    expect(emitted.lastFiredAt).toBeUndefined()
  })
  for (const kind of ['status', 'assign', 'block', 'claim', 'release', 'session', 'move']) {
    test(`board ${kind} event triggers one round without live workers`, async () => {
      await begin()
      activity.push({ id: 'board-event', taskId: 'task-1', kind, actor: 'owner',
        at: new Date(first + MINUTE).toISOString(), from: 'in_progress', to: 'blocked', detail: 'waiting' })
      expect(await fireDue(first + 15 * MINUTE)).toEqual([leader.id])
      await recordReport(leader.conversationId, { state: 'ok', summary: 'Read' }, first + 15 * MINUTE)
      expect(await fireDue(first + 30 * MINUTE)).toEqual([])
    })
  }
  test('20% to 21% in the same decision bands skips; crossing hold fires', async () => {
    await begin()
    const records: PlanLimits[] = [{ harness: 'codex', account: 'default', source: 'codex-rollout',
      updatedAt: first, windows: [{ kind: '5h', usedPct: 20, resetsAt: first + 300 * MINUTE }] }]
    setCheckinDeps({ ...testDeps, readCheckinLimits: async now => checkinLimitInputs(records, now) })
    await runNow(leader.conversationId, first)
    await recordReport(leader.conversationId, { state: 'ok', summary: 'Read' }, first)
    records[0]!.windows[0]!.usedPct = 21
    expect(await fireDue(first + 15 * MINUTE)).toEqual([])
    records[0]!.windows[0]!.usedPct = 85
    expect(await fireDue(first + 30 * MINUTE)).toEqual([leader.id])
  })
  test('default limits reader retains time-driven pace bands from payload budgets', async () => {
    await begin()
    const records: PlanLimits[] = [{ harness: 'codex', account: 'default', source: 'codex-rollout',
      updatedAt: first, windows: [{ kind: 'week', usedPct: 20, resetsAt: first + 120 * MINUTE }] }]
    const history: PlanLimits[] = [{ ...records[0]!, updatedAt: first - 24 * MINUTE,
      windows: [{ ...records[0]!.windows[0]!, usedPct: 0 }] }]
    const module = await import('./plan-limits')
    const seen: number[] = []
    const reader = spyOn(module, 'planLimitsPayload').mockImplementation(async (_billing, now = Date.now()) => {
      seen.push(now)
      return { harnesses: {}, limits: records, registered: [], budgets: records.map(l => ({ ...planBudget(l, now), ...planPace(l, now, history), spawnable: true as const, account: l.account, accountLabel: 'Codex CLI #1', unassignedLive: 0 })),
        hiddenFromAgents: [], freeSlots: 0, freeSlotsMeasured: true, freeSlotsByHarness: {}, freeSlotsByAccount: {}, unassignedLive: {}, liveSessions: [], readings: [], now }
    })
    const { readCheckinLimits: _reader, ...otherDeps } = testDeps
    setCheckinDeps(otherDeps)
    try {
      expect(planPace(records[0]!, first, history).paceStatus).toBe('over')
      expect(planPace(records[0]!, first + 30 * MINUTE, history).paceStatus).toBe('on')
      await runNow(leader.conversationId, first)
      await recordReport(leader.conversationId, { state: 'ok', summary: 'Read' }, first)
      expect(await fireDue(first + 15 * MINUTE)).toEqual([leader.id]) // over -> on
      await recordReport(leader.conversationId, { state: 'ok', summary: 'Read' }, first + 15 * MINUTE)
      expect(await fireDue(first + 30 * MINUTE)).toEqual([])
      expect(seen).toEqual([first, first + 15 * MINUTE, first + 30 * MINUTE])
    } finally { reader.mockRestore(); setCheckinDeps(testDeps) }
  })
  test('check-in limits: one line per visible account, labelled, hidden accounts omitted', () => {
    const rec = (account: string): PlanLimits => ({ harness: 'claude', account, source: 'claude-stream', updatedAt: first, windows: [{ kind: 'week', usedPct: 20, resetsAt: first + 72 * 60 * MINUTE }] })
    const [a, b] = [rec('acc_visible'), rec('acc_off')]
    const budgets = [{ ...planBudget(a, first), ...planPace(a, first), account: 'acc_visible', accountLabel: 'Claude Code #1' }]
    const out = checkinAccountLimits([a, b], budgets, first) as { account: string; accountLabel?: string }[]
    expect(out.map(x => [x.account, x.accountLabel])).toEqual([['acc_visible', 'Claude Code #1']])
    expect(JSON.stringify(out)).not.toContain('acc_off')
  })
  for (const manualFirst of [false, true]) {
    test(`${manualFirst ? 'manual' : 'scheduled'} round guards concurrent manual/scheduled readers`, async () => {
      await begin(); limits = { changed: true }
      let entered!: () => void
      let releaseReader!: () => void
      const reading = new Promise<void>(resolve => { entered = resolve })
      const blocked = new Promise<void>(resolve => { releaseReader = resolve })
      let reads = 0
      setCheckinDeps({ ...testDeps, readCheckinLimits: async () => {
        if (++reads === 1) { entered(); await blocked }
        return limits
      } })
      const firstRound = manualFirst ? runNow(leader.conversationId, first + 15 * MINUTE) : fireDue(first + 15 * MINUTE)
      await reading
      const secondRound = manualFirst ? fireDue(first + 15 * MINUTE) : runNow(leader.conversationId, first + 15 * MINUTE)
      try {
        if (manualFirst) expect(await secondRound).toEqual([])
        // Flush the second caller's fleet/roles awaits, without releasing the reader.
        for (let i = 0; i < 10; i++) await Promise.resolve()
        expect(reads).toBe(1)
        expect(prompts).toHaveLength(1)
      } finally { releaseReader(); await firstRound; await secondRound }
      expect(prompts).toHaveLength(manualFirst ? 2 : 3)
      expect(stored().lastFiredAt).toBe(first + 15 * MINUTE)
      await recordReport(leader.conversationId, { state: 'ok', summary: 'Read' }, first + 15 * MINUTE)
      expect(await fireDue(first + 30 * MINUTE)).toEqual([])
    })
  }
  for (const usedPct of [0, 85]) {
    test(`stored ${usedPct}% usage triggers one delivery when its window renews`, async () => {
      await begin()
      const records = [{ harness: 'codex' as const, account: 'default', source: 'codex-rollout' as const,
        updatedAt: first, windows: [{ kind: '5h' as const, usedPct, resetsAt: first + 30 * MINUTE }] }]
      setCheckinDeps({ ...testDeps, readCheckinLimits: async now => ({ registered: {}, limits: checkinLimitInputs(records, now) }) })
      expect(await fireDue(first + 15 * MINUTE)).toEqual([leader.id])
      await recordReport(leader.conversationId, { state: 'ok', summary: 'Read' }, first + 15 * MINUTE)
      const baseline = stored().fingerprint
      expect(await fireDue(first + 30 * MINUTE)).toEqual([leader.id])
      expect(stored().fingerprint).not.toBe(baseline)
      await recordReport(leader.conversationId, { state: 'ok', summary: 'Renewed' }, first + 30 * MINUTE)
      expect(await fireDue(first + 45 * MINUTE)).toEqual([])
      expect(records[0]!.windows[0]!.usedPct).toBe(usedPct)
    })
  }
  test('overlapping due rounds share a guard while fingerprint readers are pending', async () => {
    await begin(); limits = { changed: true }
    let entered!: () => void
    let releaseReader!: () => void
    const reading = new Promise<void>(resolve => { entered = resolve })
    const blocked = new Promise<void>(resolve => { releaseReader = resolve })
    let reads = 0
    setCheckinDeps({ ...testDeps, readCheckinLimits: async () => {
      if (++reads === 1) { entered(); await blocked }
      return limits
    } })
    const round = fireDue(first + 15 * MINUTE)
    await reading
    try {
      expect(await fireDue(first + 15 * MINUTE)).toEqual([])
      expect(reads).toBe(1)
    } finally {
      releaseReader()
      await round
    }
    expect(prompts).toHaveLength(2)
  })
  test('a fingerprint reader error releases the firing guard for retry', async () => {
    await begin(); limits = { changed: true }
    setCheckinDeps({ ...testDeps, readCheckinLimits: async () => { throw new Error('reader failed') } })
    await expect(fireDue(first + 15 * MINUTE)).rejects.toThrow('reader failed')
    setCheckinDeps(testDeps)
    expect(await fireDue(first + 15 * MINUTE)).toEqual([leader.id])
  })
  test('manual fingerprint errors prevent delivery and preserve delivery history', async () => {
    await begin()
    const baseline = { fingerprint: stored().fingerprint, lastFiredAt: stored().lastFiredAt, nextRunAt: stored().nextRunAt }
    setCheckinDeps({ ...testDeps, readCheckinLimits: async () => { throw new Error('reader failed') } })
    await expect(runNow(leader.conversationId, first + MINUTE)).rejects.toThrow('reader failed')
    expect(prompts).toHaveLength(1)
    expect(stored()).toMatchObject(baseline)
    expect(stored().pending).toBeUndefined()
    setCheckinDeps(testDeps)
    expect(await runNow(leader.conversationId, first + MINUTE)).toBe(true)
    expect(stored()).toMatchObject({ lastFiredAt: first + MINUTE, pending: true })
  })
  test('manual delivery uses the fingerprint captured before sending', async () => {
    await begin()
    const baseline = stored().fingerprint
    setCheckinDeps({ ...testDeps, runFleetAction: (async (_lang, request) => {
      prompts.push(request); limits = { arrivedDuringDelivery: true }
      return { ok: true, message: 'sent' }
    }) as CheckinDeps['runFleetAction'] })
    expect(await runNow(leader.conversationId, first + MINUTE)).toBe(true)
    expect(stored().fingerprint).toBe(baseline)
    setCheckinDeps(testDeps)
    await recordReport(leader.conversationId, { state: 'ok', summary: 'Read' }, first + MINUTE)
    expect(await fireDue(first + 16 * MINUTE)).toEqual([leader.id])
  })
  test('heartbeat fires at two hours and late reports cannot delay it', async () => {
    await begin(true)
    await putState(leader.conversationId, { intervalMin: 120 }, first)
    await recordReport(leader.conversationId, { state: 'ok', summary: 'Late' }, first + 119 * MINUTE)
    expect(stored().nextRunAt).toBe(first + 120 * MINUTE)
    expect(await fireDue(first + 120 * MINUTE - 1)).toEqual([])
    expect(await fireDue(first + 120 * MINUTE)).toEqual([leader.id])
  })
  test('skips are also bounded by the heartbeat deadline', async () => {
    await begin(true)
    await fireDue(first + 119 * MINUTE)
    expect(stored().nextRunAt).toBe(first + 120 * MINUTE)
    expect(await fireDue(first + 120 * MINUTE)).toEqual([leader.id])
  })
  for (const failure of ['false', 'throw'] as const) {
    test(`${failure} delivery preserves the baseline and retries changed inputs`, async () => {
      await begin(); limits = { windows: [{ usedPct: 90, resetsAt: 123 }] }
      const baseline = { fingerprint: stored().fingerprint, lastFiredAt: stored().lastFiredAt }
      delivery = failure
      expect(await fireDue(first + 15 * MINUTE)).toEqual([])
      expect(stored()).toMatchObject(baseline)
      expect(stored().pending).toBeUndefined()
      delivery = 'ok'
      expect(await fireDue(first + 30 * MINUTE)).toEqual([leader.id])
    })
    test(`${failure} first delivery does not establish an idle baseline`, async () => {
      reset(); rows = [leader]; roles = { [leader.conversationId]: 'leader' }
      await putState(leader.conversationId, { intervalMin: 15 }, 0)
      delivery = failure; await fireDue(first)
      expect(stored().fingerprint).toBeUndefined(); expect(stored().lastFiredAt).toBeUndefined()
      delivery = 'ok'; expect(await fireDue(first + 15 * MINUTE)).toEqual([leader.id])
    })
  }
  for (const kind of ['handback', 'block', 'question']) {
    test(`real comment event for ${kind} matches only the exact recipient`, async () => {
      await begin()
      activity.push({ id: 'foreign', taskId: 'task-1', kind: 'comment', at: new Date(first + 1).toISOString(), actor: leader.id,
        detail: JSON.stringify({ message: { from: worker.id, to: leader.id + '-other', kind } }) })
      expect(await fireDue(first + 15 * MINUTE)).toEqual([])
      activity.push({ id: 'mine', taskId: 'task-1', kind: 'comment', at: new Date(first + 2).toISOString(), actor: 'session:managed-',
        detail: JSON.stringify({ message: { from: worker.id, to: leader.id, kind } }) })
      expect(await fireDue(first + 30 * MINUTE)).toEqual([leader.id])
      await recordReport(leader.conversationId, { state: 'ok', summary: 'Read' }, first + 31 * MINUTE)
      expect(await fireDue(first + 46 * MINUTE)).toEqual([])
    })
  }
  test('plain and malformed comment events are ignored', () => {
    expect(checkinActivity([{ kind: 'comment', detail: 'on task' }, { kind: 'comment', detail: '{' },
      { kind: 'checkin', detail: JSON.stringify({ message: { to: leader.id, kind: 'question' } }) }] as any, leader.id)).toEqual([])
  })
  test('a notice to the leader is never counted as delivered work', () => {
    expect(checkinActivity([{ kind: 'comment', detail: JSON.stringify({ message: { to: leader.id, kind: 'notice' } }) }] as any, leader.id)).toEqual([])
  })
  for (const state of ['lost', 'closed', 'exited']) {
    test(`${state} workers cannot keep heartbeats alive`, async () => {
      await begin(); rows.push({ ...worker, state })
      expect(await fireDue(first + 120 * MINUTE)).toEqual([])
    })
  }
  test('unassigned and historical-id sessions are not live workers', async () => {
    await begin(); rows.push({ ...worker, id: 'unassigned', conversationId: 'unassigned' }, { ...worker, id: 'closed:worker' })
    await fireDue(first + 15 * MINUTE) // the newly added fleet rows are a real change
    await recordReport(leader.conversationId, { state: 'ok', summary: 'Read' }, first + 15 * MINUTE)
    expect(await fireDue(first + 135 * MINUTE)).toEqual([])
  })
  test('a failed heartbeat stays due for retry without advancing delivery history', async () => {
    await begin(true); delivery = 'false'
    expect(await fireDue(first + 120 * MINUTE)).toEqual([])
    expect(stored().lastFiredAt).toBe(first)
    expect(stored().nextRunAt).toBe(first + 120 * MINUTE)
    delivery = 'ok'
    expect(await fireDue(first + 120 * MINUTE + 1)).toEqual([leader.id])
  })
  test('manual runs preserve internal state and only commit successful delivery', async () => {
    await begin(); const baseline = stored().fingerprint
    stored().skipped = { count: 2, lastAt: first }
    limits = { changed: true }; delivery = 'false'
    expect(await runNow(leader.conversationId, first + MINUTE)).toBe(false)
    expect(stored().fingerprint).toBe(baseline)
    delivery = 'ok'
    expect(await runNow(leader.conversationId, first + MINUTE)).toBe(true)
    expect(stored().lastFiredAt).toBe(first + MINUTE)
    expect(stored().skipped.count).toBe(2)
  })
  test('restart uses persisted idle and heartbeat history', async () => {
    await begin(true)
    preferences = JSON.parse(JSON.stringify(preferences)); setCheckinDeps(testDeps)
    expect(await fireDue(first + 15 * MINUTE)).toEqual([])
    expect(await fireDue(first + 120 * MINUTE)).toEqual([leader.id])
  })
  test('config updates and pause expiry preserve private state; checklist changes invalidate inputs', async () => {
    await begin(true)
    const baseline = { fingerprint: stored().fingerprint, lastFiredAt: stored().lastFiredAt }
    stored().pending = true
    const updated = await putState(leader.conversationId, { intervalMin: 120 }, first + MINUTE)
    expect(stored()).toMatchObject({ ...baseline, pending: true })
    expect(updated).not.toHaveProperty('pending')
    expect(updated.nextRunAt).toBe(first + 120 * MINUTE)
    await putState(leader.conversationId, { paused: { until: first + 2 * MINUTE } }, first + MINUTE)
    await stateFor(leader.conversationId, first + 2 * MINUTE)
    expect(stored()).toMatchObject({ ...baseline, pending: true })
    await recordReport(leader.conversationId, { state: 'ok', summary: 'Read' }, first + 2 * MINUTE)
    await putState(leader.conversationId, { intervalMin: 15, checklist: [{ id: 'limits', enabled: false }] }, first + 2 * MINUTE)
    expect(stored().fingerprint).toBeUndefined()
    expect(stored().lastFiredAt).toBe(baseline.lastFiredAt)
    expect(await fireDue(first + 17 * MINUTE)).toEqual([leader.id])
  })
  test('limit/reset, release and project MCP changes trigger delivery', async () => {
    await begin()
    for (const [i, change] of [() => { limits = { windows: [{ usedPct: 85, resetsAt: 100 }] } },
      () => { limits = { windows: [{ usedPct: 85, resetsAt: 200 }] } },
      () => { release = { current: '1', latest: '2' } }, () => { mcp = { project: 'changed' } }].entries()) {
      change(); const now = first + (i + 1) * 15 * MINUTE
      expect(await fireDue(now)).toEqual([leader.id])
      await recordReport(leader.conversationId, { state: 'ok', summary: 'Read' }, now)
    }
    expect(mcpCwds.every(cwd => cwd === leader.cwd)).toBe(true)
  })
})
