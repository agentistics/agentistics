import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * OVERDUE.REACAO — the door half: an OVERDUE task/subtask's due day moves only with a written `reason` (recorded as a comment
 * and an `overdue` history entry), the sweep's board helpers list and mark items, and the mark makes a second sweep a no-op.
 * Same out-of-process shape as `task-all-subtasks-done.test.ts` (one `AGENTISTICS_DIR` per scenario).
 */

const SESSIONS_DIR = import.meta.dir

async function run(body: string): Promise<unknown> {
  const dir = await mkdtemp(join(tmpdir(), 'agentop-overdue-reason-'))
  const script = `
    const cfg = await import(${JSON.stringify(join(SESSIONS_DIR, '..', 'config.ts'))})
    const { createTaskStore } = await import(${JSON.stringify(join(SESSIONS_DIR, 'task-store.ts'))})
    const { createSessionRegistry } = await import(${JSON.stringify(join(SESSIONS_DIR, 'registry.ts'))})
    const web = await import(${JSON.stringify(join(SESSIONS_DIR, 'task-web.ts'))})
    const store = createTaskStore(cfg.TASKS_FILE)
    const registry = createSessionRegistry(cfg.MANAGED_SESSIONS_FILE)
    ${body}
  `
  const proc = Bun.spawn([process.execPath, '-e', script], {
    env: { ...process.env, AGENTISTICS_DIR: dir },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const out = await new Response(proc.stdout).text()
  const err = await new Response(proc.stderr).text()
  const code = await proc.exited
  if (code !== 0) {
    throw new Error(`script failed (${code}): ${err.trim().split('\n').slice(-8).join(' | ')}`)
  }
  const line = out.trim().split('\n').filter(Boolean).at(-1) ?? '{}'
  return JSON.parse(line)
}

const task = (id: string, over = '') => `
  await store.upsertTask({
    id: '${id}', title: '${id}', status: 'todo',
    createdAt: '2026-09-19T10:00:00.000Z', updatedAt: '2026-09-19T10:00:00.000Z',
    ${over}
  })
`
const subtask = (id: string, taskId: string, over = '') => `
  await store.upsertSubtask({
    id: '${id}', taskId: '${taskId}', title: '${id}', status: 'todo', done: false,
    createdAt: '2026-09-19T10:00:00.000Z', updatedAt: '2026-09-19T10:00:00.000Z',
    ${over}
  })
`
const session = (id: string, over = '') => `
  await registry.add({
    id: '${id}', harness: 'claude', cwd: '/tmp/x',
    createdAt: '2026-09-19T10:00:00.000Z',
    ${over}
  })
`


const G = `{ principal: { kind: 'unattributed' } }`

test('a late TASK refuses a new due day without a reason, accepts it with one, and records why', async () => {
  const out = await run(`
    ${task('t1', "dueDate: '2020-01-01',")}
    const refusedReport = {}
    const refused = await web.editTask('t1', { dueDate: '2030-01-01' }, refusedReport)
    const cleared = await web.editTask('t1', { dueDate: '' }, {})
    const sameDay = await web.editTask('t1', { dueDate: '2020-01-01' }, {})
    const other = await web.editTask('t1', { detail: 'still editable' }, {})
    const accepted = await web.editTask('t1', { dueDate: '2030-01-01', reason: 'waiting on the vendor' }, {})
    const after = await store.read()
    console.log(JSON.stringify({
      refused, why: refusedReport.refused ?? null, cleared, sameDay, other, accepted,
      due: after.tasks[0].dueDate,
      event: after.events.find(e => e.kind === 'overdue')?.detail ?? null,
      comment: after.comments.find(c => c.body.includes('waiting on the vendor'))?.body ?? null,
    }))
  `) as Record<string, unknown>
  expect(out.refused).toBe(false)
  expect(out.why).toBe('overdue_needs_reason')
  expect(out.cleared).toBe(false)
  expect(out.sameDay).toBe(true)
  expect(out.other).toBe(true)
  expect(out.accepted).toBe(true)
  expect(out.due).toBe('2030-01-01')
  expect(out.event).toContain('waiting on the vendor')
  expect(out.comment).toContain('2020-01-01')
})

test('a task that is NOT late moves its day freely', async () => {
  const out = await run(`
    ${task('t1', "dueDate: '2099-01-01',")}
    const ok = await web.editTask('t1', { dueDate: '2099-02-02' }, {})
    console.log(JSON.stringify({ ok, due: (await store.read()).tasks[0].dueDate }))
  `) as { ok: boolean; due: string }
  expect(out).toEqual({ ok: true, due: '2099-02-02' })
})

test('a late SUBTASK is refused without a reason (clear message code) and accepted with one', async () => {
  const out = await run(`
    ${task('t1')}
    ${subtask('s1', 't1', "dueDate: '2020-01-01', status: 'in_progress',")}
    const refused = await web.patchSubtask('s1', { dueDate: '2030-01-01' }, ${G})
    const blank = await web.patchSubtask('s1', { dueDate: '2030-01-01', reason: ' ' }, ${G})
    const accepted = await web.patchSubtask('s1', { dueDate: '2030-01-01', reason: 'QA found a regression' }, ${G})
    const after = await store.read()
    console.log(JSON.stringify({
      refused, blank, accepted,
      due: after.subtasks[0].dueDate,
      event: after.events.find(e => e.kind === 'overdue' && e.subtaskId === 's1')?.detail ?? null,
      comment: after.comments.find(c => c.subtaskId === 's1')?.body ?? null,
    }))
  `) as { refused: { ok: boolean; message: string }; blank: { ok: boolean; message: string }; accepted: { ok: boolean }; due: string; event: string; comment: string }
  expect(out.refused).toEqual({ ok: false, message: 'overdue_needs_reason' })
  expect(out.blank).toEqual({ ok: false, message: 'overdue_needs_reason' })
  expect(out.accepted.ok).toBe(true)
  expect(out.due).toBe('2030-01-01')
  expect(out.event).toContain('QA found a regression')
  expect(out.comment).toContain('QA found a regression')
})

test('the sweep helpers: list the late items, record the reaction, mark it once per day', async () => {
  const out = await run(`
    ${task('t1', "dueDate: '2020-01-01', status: 'in_progress',")}
    ${subtask('s1', 't1', "dueDate: '2020-02-02', status: 'in_progress',")}
    ${subtask('s2', 't1', "dueDate: '2099-02-02', status: 'in_progress',")}
    const reaction = await import(${JSON.stringify(join(SESSIONS_DIR, 'overdue-reaction.ts'))})
    const now = Date.parse('2026-12-06T12:00:00Z')
    const items = await web.overdueItems()
    const plan = reaction.planOverdue({ items, now })
    for (const r of plan) { await web.recordOverdueReaction(r, 'owner'); await web.markOverdueReaction(r) }
    const after = await web.overdueItems()
    const book = await store.read()
    console.log(JSON.stringify({
      first: plan.map(r => r.id).sort(),
      second: reaction.planOverdue({ items: after, now }).map(r => r.id),
      nextDay: reaction.planOverdue({ items: after, now: now + 86400000 }).map(r => r.id).sort(),
      events: book.events.filter(e => e.kind === 'overdue').length,
      comments: book.comments.filter(c => c.author === 'agentistics').length,
      marked: [book.tasks[0].overdueNotice?.day, book.subtasks.find(s => s.id === 's1').overdueNotice?.day],
    }))
  `) as { first: string[]; second: string[]; nextDay: string[]; events: number; comments: number; marked: string[] }
  expect(out.first).toEqual(['s1', 't1'])
  expect(out.second).toEqual([])
  expect(out.nextDay).toEqual(['s1', 't1'])
  expect(out.events).toBe(2)
  expect(out.comments).toBe(2)
  expect(out.marked).toEqual(['2026-12-06', '2026-12-06'])
})
