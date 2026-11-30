import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * B.2 S1 — the criteria GATE (spec-on-board §4, AC-5, AC-6, AC-9, AC-19, AC-20, AC-21 + O-4). Every door reaches
 * `patchSubtaskInner` / `markTaskInner`, so the gate is asserted there; the CLI/MCP/HTTP/cockpit doors have their own
 * tests on top (task-criteria-doors.test.ts). Out-of-process like task-all-subtasks-done.test.ts: `loadTaskWorld()`
 * resolves its paths from `process.env` once.
 */

const SESSIONS_DIR = import.meta.dir

async function run(body: string): Promise<any> {
  const dir = await mkdtemp(join(tmpdir(), 'agentop-criteria-gate-'))
  const script = `
    const cfg = await import(${JSON.stringify(join(SESSIONS_DIR, '..', 'config.ts'))})
    const { createTaskStore } = await import(${JSON.stringify(join(SESSIONS_DIR, 'task-store.ts'))})
    const { createSessionRegistry } = await import(${JSON.stringify(join(SESSIONS_DIR, 'registry.ts'))})
    const web = await import(${JSON.stringify(join(SESSIONS_DIR, 'task-web.ts'))})
    const store = createTaskStore(cfg.TASKS_FILE)
    const registry = createSessionRegistry(cfg.MANAGED_SESSIONS_FILE)
    const G = { principal: { kind: 'unattributed' } }
    ${body}
  `
  const proc = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, AGENTISTICS_DIR: dir }, stdout: 'pipe', stderr: 'pipe' })
  const out = await new Response(proc.stdout).text()
  const err = await new Response(proc.stderr).text()
  if ((await proc.exited) !== 0) throw new Error(`script failed: ${err.trim().split('\n').slice(-8).join(' | ')}`)
  return JSON.parse(out.trim().split('\n').filter(Boolean).at(-1) ?? '{}')
}

const T0 = '2026-11-29T10:00:00.000Z'
const task = (id: string, over = '') => `await store.upsertTask({ id: '${id}', title: '${id}', status: 'in_progress', createdAt: '${T0}', updatedAt: '${T0}', ${over} }, G)`
const sub = (id: string, taskId: string, over = '') => `await store.upsertSubtask({ id: '${id}', taskId: '${taskId}', title: '${id}', status: 'in_progress', done: false, createdAt: '${T0}', updatedAt: '${T0}', ${over} }, G)`
const sess = (id: string, over = '') => `await registry.add({ id: '${id}', harness: 'claude', cwd: '/tmp/x', createdAt: '${T0}', ${over} })`
const crit = (key: string, state = 'open', kind = 'test', over = '') =>
  `{ id: 'ac-${key}', key: '${key}', text: '${key} text', verify: { kind: '${kind}' }, reqKeys: [], state: '${state}', textHash: 'h', ${over} }`
const MET = (key: string, kind = 'test', head = 'aaa') => crit(key, 'met', kind, `met: { by: 'w', at: '${T0}', evidenceIds: ['ev-1'], headSha: '${head}' }`)
/** A dummy task carrying `in_review`, so the status migration seeds it on this board. */
const SEED_REVIEW = task('t-seed', "status: 'in_review'")

test('AC-5: done on a subtask with an open or failed criterion is refused criteria_open with the keys; met/waived passes; no criteria is unchanged', async () => {
  const out = await run(`
    ${task('t1')}
    ${sub('s1', 't1', `criteria: [${crit('AC-1')}, ${crit('AC-2', 'failed', 'manual', "failed: { by: 'q', at: 'x', reason: 'red', evidenceIds: [] }")}]`)}
    ${sub('s2', 't1', `criteria: [${MET('AC-3')}, ${crit('AC-4', 'waived', 'print', "waiver: { by: 'o', role: 'owner', away: false, reason: 'r', at: 'x' }")}]`)}
    ${sub('s3', 't1')}
    ${sess('a', "taskId: 't1', subtaskId: 's1'")}
    ${sess('b', "taskId: 't1', subtaskId: 's2'")}
    ${sess('c', "taskId: 't1', subtaskId: 's3'")}
    const refused = await web.patchSubtask('s1', { status: 'done' }, G)
    const passed = await web.patchSubtask('s2', { status: 'done' }, G)
    const plain = await web.patchSubtask('s3', { status: 'done' }, G)
    const book = await store.read()
    console.log(JSON.stringify({ refused, passed: passed.ok, plain: plain.ok, s1: book.subtasks.find(s => s.id === 's1').status }))
  `)
  expect(out.refused.ok).toBe(false)
  expect(out.refused.message).toBe('criteria_open')
  expect(out.refused.openCriteria.map((c: any) => [c.key, c.state, c.subtaskId])).toEqual([['AC-1', 'open', 's1'], ['AC-2', 'failed', 's1']])
  expect(out.passed).toBe(true)
  expect(out.plain).toBe(true)
  expect(out.s1).toBe('in_progress')
})

test('AC-6: in_review with an open print is refused criteria_unverified; an open manual is not; allowOpenSubtasks changes neither gate', async () => {
  const out = await run(`
    ${SEED_REVIEW}
    ${task('t1')}
    ${sub('s1', 't1', `criteria: [${crit('AC-1', 'open', 'print')}, ${crit('AC-2', 'open', 'manual')}]`)}
    ${sub('s2', 't1', `criteria: [${crit('AC-3', 'open', 'manual')}]`)}
    ${task('t2', `criteria: [${crit('AC-9', 'open', 'print')}]`)}
    ${sess('a', "taskId: 't2'")}
    const unverified = await web.patchSubtask('s1', { status: 'in_review' }, G)
    const manualOnly = await web.patchSubtask('s2', { status: 'in_review' }, G)
    const taskReview = await web.markTask('t2', 'in_review', 'test', { allowOpenSubtasks: true, guard: G })
    const taskDone = await web.markTask('t2', 'done', 'test', { allowOpenSubtasks: true, guard: G })
    console.log(JSON.stringify({ unverified, manualOnly: manualOnly.ok, taskReview, taskDone }))
  `)
  expect(out.unverified).toMatchObject({ ok: false, message: 'criteria_unverified', missing: ['AC-1'] })
  expect(out.manualOnly).toBe(true)
  expect(out.taskReview).toMatchObject({ ok: false, message: 'criteria_unverified', missing: ['AC-9'] })
  expect(out.taskDone).toMatchObject({ ok: false, message: 'criteria_open' })
  expect(out.taskDone.openCriteria.map((c: any) => c.key)).toEqual(['AC-9'])
})

test('AC-19 (door a): a group moved to done with a non-abandoned member criterion open is refused, listing the member keys with subtaskId; an abandoned member does not count', async () => {
  const out = await run(`
    ${task('t1')}
    ${sub('g1', 't1', 'isGroup: true')}
    ${sub('m1', 't1', `parentGroupId: 'g1', criteria: [${crit('AC-1')}]`)}
    ${sub('m2', 't1', `parentGroupId: 'g1', status: 'abandoned', criteria: [${crit('AC-2')}]`)}
    ${sess('a', "taskId: 't1', subtaskId: 'g1'")}
    const refused = await web.patchSubtask('g1', { status: 'done' }, G)
    await store.upsertSubtask({ ...(await store.read()).subtasks.find(s => s.id === 'm1'), status: 'abandoned' }, G)
    const passed = await web.patchSubtask('g1', { status: 'done' }, G)
    console.log(JSON.stringify({ refused, passed: passed.ok }))
  `)
  expect(out.refused.message).toBe('criteria_open')
  expect(out.refused.openCriteria).toEqual([{ id: 'ac-AC-1', key: 'AC-1', text: 'AC-1 text', state: 'open', kind: 'test', subtaskId: 'm1' }])
  expect(out.passed).toBe(true)
})

test('AC-21 (door d): a member moved to done with its own criterion open is refused although done_needs_session is skipped for members', async () => {
  const out = await run(`
    ${task('t1')}
    ${sub('g1', 't1', 'isGroup: true')}
    ${sub('m1', 't1', `parentGroupId: 'g1', criteria: [${crit('AC-1')}]`)}
    ${sub('m2', 't1', `parentGroupId: 'g1'`)}
    const refused = await web.patchSubtask('m1', { status: 'done' }, G)
    const plainMember = await web.patchSubtask('m2', { status: 'done' }, G)
    console.log(JSON.stringify({ refused, plainMember: plainMember.ok }))
  `)
  expect(out.refused).toMatchObject({ ok: false, message: 'criteria_open' })
  expect(out.refused.openCriteria.map((c: any) => c.key)).toEqual(['AC-1'])
  expect(out.plainMember).toBe(true)
})

test('AC-9 (door b): the parent does not auto-deliver while a criterion is open; the last subtask move succeeds; the log has auto_deliver_held with the keys', async () => {
  const out = await run(`
    ${task('t1', `criteria: [${crit('AC-T', 'open', 'manual')}]`)}
    ${sub('s1', 't1', 'status: "done"')}
    ${sub('s2', 't1')}
    ${sess('a', "taskId: 't1', subtaskId: 's2'")}
    const last = await web.patchSubtask('s2', { status: 'done' }, G)
    const book = await store.read()
    const held = book.events.filter(e => e.kind === 'auto_deliver_held')
    console.log(JSON.stringify({ last: last.ok, s2: book.subtasks.find(s => s.id === 's2').status, task: book.tasks.find(t => t.id === 't1').status, held }))
  `)
  expect(out.last).toBe(true)
  expect(out.s2).toBe('done')
  expect(out.task).toBe('in_progress')
  expect(out.held).toHaveLength(1)
  expect(out.held[0].detail).toContain('AC-T')
})

test('AC-9: with no criteria anywhere the parent still auto-delivers exactly as before', async () => {
  const out = await run(`
    ${task('t1')}
    ${sub('s1', 't1', 'status: "done"')}
    ${sub('s2', 't1')}
    ${sess('a', "taskId: 't1', subtaskId: 's2'")}
    await web.patchSubtask('s2', { status: 'done' }, G)
    const book = await store.read()
    console.log(JSON.stringify({ task: book.tasks.find(t => t.id === 't1').status, held: book.events.filter(e => e.kind === 'auto_deliver_held').length }))
  `)
  expect(out).toEqual({ task: 'done', held: 0 })
})

test('AC-20 (door c): a task moved to done by hand is refused criteria_open while any Task.criteria or non-abandoned subtask/group/member criterion is open', async () => {
  const out = await run(`
    ${task('t1')}
    ${sub('g1', 't1', 'isGroup: true, status: "done"')}
    ${sub('m1', 't1', `parentGroupId: 'g1', status: 'done', criteria: [${crit('AC-M')}]`)}
    ${sub('s9', 't1', `status: 'abandoned', criteria: [${crit('AC-X')}]`)}
    ${task('t2', `criteria: [${crit('AC-T', 'open', 'manual')}]`)}
    ${sess('a', "taskId: 't1'")}
    ${sess('b', "taskId: 't2'")}
    const member = await web.markTask('t1', 'done', 'test', { guard: G })
    const own = await web.markTask('t2', 'done', 'test', { guard: G })
    console.log(JSON.stringify({ member, own }))
  `)
  expect(out.member.message).toBe('criteria_open')
  expect(out.member.openCriteria.map((c: any) => [c.key, c.subtaskId])).toEqual([['AC-M', 'm1']])
  expect(out.own.message).toBe('criteria_open')
  expect(out.own.openCriteria[0].subtaskId).toBeUndefined()
})

test('O-4: a met test criterion whose evidence head is older than the piece head counts as open for done and review', async () => {
  const out = await run(`
    ${SEED_REVIEW}
    ${task('t1')}
    ${sub('s1', 't1', `criteria: [${MET('AC-1', 'test', 'old')}]`)}
    ${sub('s2', 't1', `criteria: [${MET('AC-2', 'test', 'new')}]`)}
    ${sess('a', "taskId: 't1', subtaskId: 's1'")}
    ${sess('b', "taskId: 't1', subtaskId: 's2'")}
    web.setCriteriaFactsForTest({ headOf: async () => 'new' })
    const review = await web.patchSubtask('s1', { status: 'in_review' }, G)
    const done = await web.patchSubtask('s1', { status: 'done' }, G)
    const fresh = await web.patchSubtask('s2', { status: 'done' }, G)
    console.log(JSON.stringify({ review, done, fresh: fresh.ok }))
  `)
  expect(out.review).toMatchObject({ ok: false, message: 'criteria_unverified', missing: ['AC-1'] })
  expect(out.done.message).toBe('criteria_open')
  expect(out.done.openCriteria[0]).toMatchObject({ key: 'AC-1', state: 'met', stale: true })
  expect(out.fresh).toBe(true)
})
