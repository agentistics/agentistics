import { expect, test, setDefaultTimeout } from 'bun:test'

// Real board stores, file locks and fsync: each test is tens-to-hundreds of ms alone and several times that on a loaded machine. A bound well above the quiet cost keeps the 5 s default from judging the machine instead of the code; a real hang still fails.
setDefaultTimeout(30_000)
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * B.2 S1 — the criteria DOOR `taskCriteria` (the one function `agentistics_task_criteria`, `POST /api/tasks/<ref>/criteria`
 * and `agentop task criteria` all reach): AC-7 (met needs THIS piece's evidence, records headSha), AC-8 (waiver roles,
 * derived by the server; `system` never through this door), O-5 (`PR-rerun` is met only by the engine op, with a rerunId),
 * the activity events and the §8.2 chips line posted as a comment (D-24).
 */

const SESSIONS_DIR = import.meta.dir

async function run(body: string): Promise<any> {
  const dir = await mkdtemp(join(tmpdir(), 'agentop-criteria-door-'))
  const script = `
    const cfg = await import(${JSON.stringify(join(SESSIONS_DIR, '..', 'config.ts'))})
    const { createTaskStore } = await import(${JSON.stringify(join(SESSIONS_DIR, 'task-store.ts'))})
    const { createSessionRegistry } = await import(${JSON.stringify(join(SESSIONS_DIR, 'registry.ts'))})
    const web = await import(${JSON.stringify(join(SESSIONS_DIR, 'task-web.ts'))})
    const store = createTaskStore(cfg.TASKS_FILE)
    const registry = createSessionRegistry(cfg.MANAGED_SESSIONS_FILE)
    const G = { principal: { kind: 'unattributed' } }
    const OWNER = { principal: { kind: 'owner', via: 'legacy-browser' } }
    const LEADER = { principal: { kind: 'session', id: 'lead', via: 'token' } }
    const WORKER = { principal: { kind: 'session', id: 'work', via: 'token' } }
    const OTHER = { principal: { kind: 'session', id: 'other', via: 'token' } }
    const FLOW = { principal: { kind: 'flow', engine: 'verificacao' } }
    let away = true
    const REPORTS = {
      'ev-rep': '# QA\\n\\nVeredito: APROVADA\\n', 'ev-rep-self': 'Veredito: APROVADA', 'ev-rep-same': 'Veredito: APROVADA',
      'ev-rep-unk': 'Veredito: APROVADA', 'ev-rep-red': '# QA\\n\\nVeredito: REPROVADA (M1)\\n',
    }
    const F = {
      reportText: async (_t, item) => REPORTS[item.id] ?? null,
      roleOfRow: async row => (row.id === 'lead' ? 'leader' : 'worker'),
      ownerAway: async () => away,
      evidenceOf: async piece => piece === 's1'
        ? { headSha: 'h1', items: [
            { id: 'ev-shot', kind: 'screenshot', headSha: 'h1', by: 'work' },
            { id: 'ev-old', kind: 'screenshot', headSha: 'h0', by: 'work' },
            { id: 'ev-log', kind: 'test-log', headSha: 'h1', by: 'work' },
            { id: 'ev-rep', kind: 'report', headSha: 'h1', by: 'qa' },
            { id: 'ev-rep-self', kind: 'report', headSha: 'h1', by: 'work' },
            { id: 'ev-rep-same', kind: 'report', headSha: 'h1', by: 'qa2' },
            { id: 'ev-rep-unk', kind: 'report', headSha: 'h1', by: 'ghost' },
            { id: 'ev-rep-red', kind: 'report', headSha: 'h1', by: 'qa' },
          ] }
        : piece === 's2' ? { headSha: 'h2', items: [{ id: 'ev-other', kind: 'screenshot', headSha: 'h2', by: 'x' }] }
        : { headSha: null, items: [] },
    }
    web.setCriteriaFactsForTest(F)
    // A slow evidence read: the window in which a concurrent write used to be overwritten (QA M1).
    const slow = (ms = 150) => web.setCriteriaFactsForTest({ ...F, evidenceOf: async p => { await Bun.sleep(ms); return F.evidenceOf(p) } })
    await store.upsertTask({ id: 't1', title: 't1', status: 'in_progress', createdAt: 'x', updatedAt: 'x' }, G)
    await store.upsertSubtask({ id: 's1', taskId: 't1', title: 's1', status: 'in_progress', done: false, createdAt: 'x', updatedAt: 'x' }, G)
    await store.upsertSubtask({ id: 's2', taskId: 't1', title: 's2', status: 'in_progress', done: false, createdAt: 'x', updatedAt: 'x' }, G)
    await registry.add({ id: 'lead', harness: 'claude', cwd: '/tmp/x', createdAt: 'x', taskId: 't1' })
    await registry.add({ id: 'work', harness: 'claude', cwd: '/tmp/x', createdAt: 'x', taskId: 't1', subtaskId: 's1', model: 'claude-opus-5-5' })
    await registry.add({ id: 'qa', harness: 'claude', cwd: '/tmp/x', createdAt: 'x', taskId: 't1', model: 'claude-sonnet-5-5' })
    await registry.add({ id: 'qa2', harness: 'claude', cwd: '/tmp/x', createdAt: 'x', taskId: 't1', model: 'claude-opus-5-5' })
    await registry.add({ id: 'other', harness: 'claude', cwd: '/tmp/x', createdAt: 'x', taskId: 't1', subtaskId: 's2' })
    const add = (key, kind, ref) => web.taskCriteria('t1', { action: 'add', subtaskId: 's1', key, text: key + ' must hold', verify: { kind, ...(ref ? { ref } : {}) } }, LEADER)
    ${body}
  `
  const proc = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, AGENTISTICS_DIR: dir }, stdout: 'pipe', stderr: 'pipe' })
  const out = await new Response(proc.stdout).text()
  const err = await new Response(proc.stderr).text()
  if ((await proc.exited) !== 0) throw new Error(`script failed: ${err.trim().split('\n').slice(-8).join(' | ')}`)
  return JSON.parse(out.trim().split('\n').filter(Boolean).at(-1) ?? '{}')
}

test('add + list: the leader adds a criterion; a worker cannot add or edit one; list prints the chips line', async () => {
  const out = await run(`
    const added = await add('AC-1', 'print', 'desktop')
    const dup = await add('AC-1', 'test')
    const byWorker = await web.taskCriteria('t1', { action: 'add', subtaskId: 's1', key: 'AC-2', text: 'x y', verify: { kind: 'test' } }, WORKER)
    const editByWorker = await web.taskCriteria('t1', { action: 'edit', subtaskId: 's1', key: 'AC-1', text: 'softer' }, WORKER)
    const list = await web.taskCriteria('t1', { action: 'list', subtaskId: 's1' }, G)
    console.log(JSON.stringify({ added: added.ok, dup: dup.error, byWorker: byWorker.error, editByWorker: editByWorker.error, list }))
  `)
  expect(out.added).toBe(true)
  expect(out.dup).toBe('key_taken')
  expect(out.byWorker).toBe('criteria_not_allowed')
  expect(out.editByWorker).toBe('criteria_not_allowed')
  expect(out.list.criteria.map((c: any) => [c.key, c.state, c.verify.kind])).toEqual([['AC-1', 'open', 'print']])
  expect(out.list.line).toBe('Critérios 0/1: AC-1 aberto (print)')
})

test('AC-7: met for a print with another piece\'s evidence is refused evidence_not_on_piece; with this piece\'s screenshot it passes and records headSha', async () => {
  const out = await run(`
    await add('AC-1', 'print')
    const foreign = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1', evidenceIds: ['ev-other'] }, WORKER)
    const stale = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1', evidenceIds: ['ev-old'] }, WORKER)
    const wrongKind = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1', evidenceIds: ['ev-log'] }, WORKER)
    const none = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1' }, WORKER)
    const byOtherSession = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1', evidenceIds: ['ev-shot'] }, OTHER)
    const ok = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1', evidenceIds: ['ev-shot'] }, WORKER)
    const book = await store.read()
    const events = book.events.filter(e => e.kind.startsWith('criterion.'))
    const comments = book.comments.filter(c => c.subtaskId === 's1').map(c => c.body)
    console.log(JSON.stringify({ foreign, stale: stale.error, wrongKind: wrongKind.error, none: none.error, byOtherSession: byOtherSession.error, ok, events, comments }))
  `)
  expect(out.foreign).toMatchObject({ ok: false, error: 'evidence_not_on_piece', missing: ['ev-other'] })
  expect(out.stale).toBe('evidence_stale')
  expect(out.wrongKind).toBe('evidence_kind_mismatch')
  expect(out.none).toBe('evidence_required')
  expect(out.byOtherSession).toBe('criteria_not_allowed')
  expect(out.ok.ok).toBe(true)
  const c = out.ok.criteria.find((x: any) => x.key === 'AC-1')
  expect(c.state).toBe('met')
  expect(c.met).toMatchObject({ evidenceIds: ['ev-shot'], headSha: 'h1' })
  expect(out.events.map((e: any) => [e.kind, e.subtaskId])).toEqual([['criterion.added', 's1'], ['criterion.met', 's1']])
  expect(out.comments.at(-1)).toContain('Critérios 1/1: AC-1 ✓')
})

test('AC-8: a worker waive is refused; the leader with the owner away is stored away:true and listed; no reason refused; role system or a foreign role refused; leader with the owner present refused', async () => {
  const out = await run(`
    await add('AC-1', 'print')
    await add('AC-2', 'test')
    const byWorker = await web.taskCriteria('t1', { action: 'waive', subtaskId: 's1', key: 'AC-1', reason: 'no' }, WORKER)
    const noReason = await web.taskCriteria('t1', { action: 'waive', subtaskId: 's1', key: 'AC-1' }, LEADER)
    const asSystem = await web.taskCriteria('t1', { action: 'waive', subtaskId: 's1', key: 'AC-1', reason: 'x', role: 'system' }, LEADER)
    const asOwner = await web.taskCriteria('t1', { action: 'waive', subtaskId: 's1', key: 'AC-1', reason: 'x', role: 'owner' }, LEADER)
    const ok = await web.taskCriteria('t1', { action: 'waive', subtaskId: 's1', key: 'AC-1', reason: 'sem viewport 390 nesta versão' }, LEADER)
    away = false
    const present = await web.taskCriteria('t1', { action: 'waive', subtaskId: 's1', key: 'AC-2', reason: 'x' }, LEADER)
    const owner = await web.taskCriteria('t1', { action: 'waive', subtaskId: 's1', key: 'AC-2', reason: 'fica para S8' }, OWNER)
    const list = await web.taskCriteria('t1', { action: 'list' }, G)
    console.log(JSON.stringify({ byWorker: byWorker.error, noReason: noReason.error, asSystem: asSystem.error, asOwner: asOwner.error, ok, present: present.error, owner: owner.ok, list }))
  `)
  expect(out.byWorker).toBe('waiver_not_allowed')
  expect(out.noReason).toBe('reason_required')
  expect(out.asSystem).toBe('waiver_not_allowed')
  expect(out.asOwner).toBe('waiver_not_allowed')
  const w = out.ok.criteria.find((x: any) => x.key === 'AC-1')
  expect(w.state).toBe('waived')
  expect(w.waiver).toMatchObject({ role: 'leader', away: true, reason: 'sem viewport 390 nesta versão' })
  expect(typeof w.waiver.commentId).toBe('string')
  expect(out.present).toBe('waiver_not_allowed')
  expect(out.owner).toBe(true)
  expect(out.list.waiversToConfirm.map((x: any) => [x.key, x.role, x.subtaskId])).toEqual([['AC-1', 'leader', 's1']])
})

test('O-5: a manual met on PR-rerun is refused; only the engine (flow) with a rerunId sets it, and the rerunId is stored', async () => {
  const out = await run(`
    await web.taskCriteria('t1', { action: 'add', subtaskId: 's1', key: 'PR-rerun', text: 'Reexecução independente por outro modelo confere', verify: { kind: 'manual' } }, LEADER)
    const byOwner = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'PR-rerun' }, OWNER)
    const byLeader = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'PR-rerun', evidenceIds: ['ev-rep'] }, LEADER)
    const flowNoRun = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'PR-rerun', evidenceIds: ['ev-rep'] }, FLOW)
    const flow = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'PR-rerun', evidenceIds: ['ev-rep'], rerunId: 'run-42' }, FLOW)
    console.log(JSON.stringify({ byOwner: byOwner.error, byLeader: byLeader.error, flowNoRun: flowNoRun.error, flow }))
  `)
  expect(out.byOwner).toBe('rerun_engine_only')
  expect(out.byLeader).toBe('rerun_engine_only')
  expect(out.flowNoRun).toBe('rerun_id_required')
  expect(out.flow.criteria.find((c: any) => c.key === 'PR-rerun').met).toMatchObject({ rerunId: 'run-42', evidenceIds: ['ev-rep'] })
})

test('manual met: the owner needs no evidence; a leader needs a report of the piece; fail needs a reason; an edited text re-opens a met criterion; reopen clears it', async () => {
  const out = await run(`
    await add('AC-1', 'manual')
    await add('AC-2', 'manual')
    await add('AC-3', 'test')
    const ownerMet = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1' }, OWNER)
    const leaderNoReport = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-2' }, LEADER)
    const leaderReport = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-2', evidenceIds: ['ev-rep'] }, LEADER)
    const failNoReason = await web.taskCriteria('t1', { action: 'fail', subtaskId: 's1', key: 'AC-3' }, WORKER)
    const failed = await web.taskCriteria('t1', { action: 'fail', subtaskId: 's1', key: 'AC-3', reason: '2 testes vermelhos' }, WORKER)
    const edited = await web.taskCriteria('t1', { action: 'edit', subtaskId: 's1', key: 'AC-1', text: 'AC-1 must hold harder' }, LEADER)
    const reopened = await web.taskCriteria('t1', { action: 'reopen', subtaskId: 's1', key: 'AC-2' }, LEADER)
    const book = await store.read()
    console.log(JSON.stringify({
      ownerMet: ownerMet.ok, leaderNoReport: leaderNoReport.error, leaderReport: leaderReport.ok,
      failNoReason: failNoReason.error, failedState: failed.criteria.find(c => c.key === 'AC-3').state,
      editedState: edited.criteria.find(c => c.key === 'AC-1').state, reopenedState: reopened.criteria.find(c => c.key === 'AC-2').state,
      kinds: book.events.filter(e => e.kind.startsWith('criterion.')).map(e => e.kind),
    }))
  `)
  expect(out.ownerMet).toBe(true)
  expect(out.leaderNoReport).toBe('evidence_required')
  expect(out.leaderReport).toBe(true)
  expect(out.failNoReason).toBe('reason_required')
  expect(out.failedState).toBe('failed')
  expect(out.editedState).toBe('open')
  expect(out.reopenedState).toBe('open')
  expect(out.kinds).toEqual(['criterion.added', 'criterion.added', 'criterion.added', 'criterion.met', 'criterion.met', 'criterion.failed', 'criterion.edited', 'criterion.reopened', 'criterion.reopened'])
})

test('task-level criteria: no subtaskId targets Task.criteria; an unknown subtask or another task\'s subtask is refused', async () => {
  const out = await run(`
    await store.upsertTask({ id: 't2', title: 't2', status: 'todo', createdAt: 'x', updatedAt: 'x' }, G)
    await store.upsertSubtask({ id: 's9', taskId: 't2', title: 's9', status: 'todo', done: false, createdAt: 'x', updatedAt: 'x' }, G)
    const top = await web.taskCriteria('t1', { action: 'add', key: 'AC-T', text: 'released and verified', verify: { kind: 'manual' } }, OWNER)
    const unknown = await web.taskCriteria('t1', { action: 'list', subtaskId: 's-nope' }, G)
    const foreign = await web.taskCriteria('t1', { action: 'list', subtaskId: 's9' }, G)
    const book = await store.read()
    console.log(JSON.stringify({ top: top.ok, stored: book.tasks.find(t => t.id === 't1').criteria.map(c => c.key), unknown: unknown.error, foreign: foreign.error }))
  `)
  expect(out).toEqual({ top: true, stored: ['AC-T'], unknown: 'no_such_subtask', foreign: 'wrong_delivery' })
})

// ── QA M1: the door's read-modify-write is atomic — a concurrent write is never lost ──────────────────────────────

test('M1 (P2): two met in parallel, each behind a slow evidence read, are BOTH stored', async () => {
  const out = await run(`
    await add('AC-1', 'print')
    await add('AC-2', 'print')
    slow()
    const [a, b] = await Promise.all([
      web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1', evidenceIds: ['ev-shot'] }, WORKER),
      web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-2', evidenceIds: ['ev-shot'] }, WORKER),
    ])
    const book = await store.read()
    console.log(JSON.stringify({ a: a.ok, b: b.ok, stored: book.subtasks.find(s => s.id === 's1').criteria.map(c => [c.key, c.state]) }))
  `)
  expect(out).toEqual({ a: true, b: true, stored: [['AC-1', 'met'], ['AC-2', 'met']] })
})

test('M1 (P3): a fail during a slow met of another criterion survives, and done stays refused criteria_open', async () => {
  const out = await run(`
    await add('AC-1', 'print')
    await add('AC-2', 'print')
    await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1', evidenceIds: ['ev-shot'] }, WORKER)
    slow()
    const metting = web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-2', evidenceIds: ['ev-shot'] }, WORKER)
    await Bun.sleep(30)
    web.setCriteriaFactsForTest(F)
    const failed = await web.taskCriteria('t1', { action: 'fail', subtaskId: 's1', key: 'AC-1', reason: 'regrediu no 390' }, LEADER)
    const met = await metting
    const done = await web.patchSubtask('s1', { status: 'done' }, G)
    const book = await store.read()
    console.log(JSON.stringify({ failed: failed.ok, met: met.ok, done: done.ok ? 'passed' : done.message, stored: book.subtasks.find(s => s.id === 's1').criteria.map(c => [c.key, c.state]) }))
  `)
  expect(out).toEqual({ failed: true, met: true, done: 'criteria_open', stored: [['AC-1', 'failed'], ['AC-2', 'met']] })
})

test('M1 (P4): a status move with notes during a slow met is kept — the door writes only criteria', async () => {
  const out = await run(`
    await add('AC-1', 'print')
    slow()
    const metting = web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1', evidenceIds: ['ev-shot'] }, WORKER)
    await Bun.sleep(30)
    const moved = await web.patchSubtask('s1', { status: 'blocked', notes: 'nota do líder' }, G)
    const met = await metting
    const s1 = (await store.read()).subtasks.find(s => s.id === 's1')
    console.log(JSON.stringify({ moved: moved.ok, met: met.ok, status: s1.status, notes: s1.notes, crit: s1.criteria.map(c => c.state) }))
  `)
  expect(out).toEqual({ moved: true, met: true, status: 'blocked', notes: 'nota do líder', crit: ['met'] })
})

// ── QA M2: the piece never approves its own manual criterion ──────────────────────────────────────────────────────

test('M2: a manual met by the piece\'s own session is refused; a report by the piece, an unknown author, the same model or a REPROVADO verdict is refused; another model with an approving verdict passes', async () => {
  const out = await run(`
    await add('AC-1', 'manual')
    const byPiece = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1', evidenceIds: ['ev-rep'] }, WORKER)
    const selfReport = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1', evidenceIds: ['ev-rep-self'] }, LEADER)
    const unknown = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1', evidenceIds: ['ev-rep-unk'] }, LEADER)
    const sameModel = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1', evidenceIds: ['ev-rep-same'] }, LEADER)
    const red = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1', evidenceIds: ['ev-rep-red'] }, LEADER)
    const stillOpen = (await store.read()).subtasks.find(s => s.id === 's1').criteria[0].state
    const ok = await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1', evidenceIds: ['ev-rep'] }, LEADER)
    console.log(JSON.stringify({ byPiece: byPiece.error, sentence: byPiece.sentence, selfReport: selfReport.error, unknown: unknown.error, sameModel: sameModel.error, red: red.error, stillOpen, ok: ok.ok }))
  `)
  expect(out.byPiece).toBe('manual_self_review')
  expect(out.sentence).toContain('never by the piece\'s own session')
  expect(out.selfReport).toBe('manual_self_review')
  expect(out.unknown).toBe('manual_reviewer_unknown')
  expect(out.sameModel).toBe('manual_same_model')
  expect(out.red).toBe('manual_verdict_not_approved')
  expect(out.stillOpen).toBe('open')
  expect(out.ok).toBe(true)
})

test('QA S6: an edit that changes only verify.ref re-opens a met criterion', async () => {
  const out = await run(`
    await add('AC-1', 'print', 'desktop')
    await web.taskCriteria('t1', { action: 'met', subtaskId: 's1', key: 'AC-1', evidenceIds: ['ev-shot'] }, WORKER)
    const same = await web.taskCriteria('t1', { action: 'edit', subtaskId: 's1', key: 'AC-1', verify: { kind: 'print', ref: 'desktop' } }, LEADER)
    const wider = await web.taskCriteria('t1', { action: 'edit', subtaskId: 's1', key: 'AC-1', verify: { kind: 'print', ref: 'desktop, 390' } }, LEADER)
    console.log(JSON.stringify({ same: same.criteria[0].state, wider: wider.criteria[0].state, ref: wider.criteria[0].verify.ref }))
  `)
  expect(out).toEqual({ same: 'met', wider: 'open', ref: 'desktop, 390' })
})
