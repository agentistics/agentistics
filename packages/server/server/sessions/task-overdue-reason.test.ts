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

/** Start a write while the day is in the future, move the day to the past under the store's lock, then let the write in. */
const race = (write: string, row: string) => `
  const { readFileSync, writeFileSync } = await import('node:fs')
  const { withFileLock } = await import(${JSON.stringify(join(SESSIONS_DIR, 'file-lock.ts'))})
  let pending
  await withFileLock(cfg.TASKS_FILE, async () => {
    pending = ${write}
    await Bun.sleep(400)
    const book = JSON.parse(readFileSync(cfg.TASKS_FILE, 'utf8'))
    ${row}.dueDate = '2020-01-01'
    writeFileSync(cfg.TASKS_FILE, JSON.stringify(book))
  })
`

test('the rule is judged on the CURRENT task: a day that became late before the write refuses it', async () => {
  const out = await run(`
    ${task('t1', "dueDate: '2099-01-01',")}
    const report = {}
    ${race("web.editTask('t1', { dueDate: '2099-02-02' }, report)", 'book.tasks[0]')}
    const ok = await pending
    console.log(JSON.stringify({ ok, why: report.refused ?? null, due: (await store.read()).tasks[0].dueDate }))
  `)
  expect(out).toEqual({ ok: false, why: 'overdue_needs_reason', due: '2020-01-01' })
})

test('the same for a SUBTASK moved under the writer', async () => {
  const out = await run(`
    ${task('t1')}
    ${subtask('s1', 't1', "dueDate: '2099-01-01', status: 'in_progress',")}
    ${race(`web.patchSubtask('s1', { dueDate: '2099-02-02' }, ${G})`, 'book.subtasks[0]')}
    const result = await pending
    console.log(JSON.stringify({ result, due: (await store.read()).subtasks[0].dueDate }))
  `)
  expect(out).toEqual({ result: { ok: false, message: 'overdue_needs_reason' }, due: '2020-01-01' })
})

test('recording a reaction twice, or finishing a half-written one, never doubles the entry or the comment', async () => {
  const out = await run(`
    ${task('t1', "dueDate: '2020-01-01', status: 'in_progress',")}
    ${subtask('s1', 't1', "dueDate: '2020-02-02', status: 'in_progress',")}
    const reaction = await import(${JSON.stringify(join(SESSIONS_DIR, 'overdue-reaction.ts'))})
    const now = Date.parse('2026-12-06T12:00:00Z')
    const plan = reaction.planOverdue({ items: await web.overdueItems(), now })
    const [t, s] = [plan.find(r => r.id === 't1'), plan.find(r => r.id === 's1')]
    await web.recordOverdueReaction(t, 'lead1')
    await web.recordOverdueReaction(t, 'lead1')
    // The half-written case: the entry landed, the comment did not.
    await web.recordOverdueReaction(s, 'owner')
    const { readFileSync, writeFileSync } = await import('node:fs')
    const raw = JSON.parse(readFileSync(cfg.TASKS_FILE, 'utf8'))
    raw.comments = raw.comments.filter(c => c.subtaskId !== 's1')
    writeFileSync(cfg.TASKS_FILE, JSON.stringify(raw))
    await web.recordOverdueReaction(s, 'owner')
    const book = await store.read()
    const count = (list, sub) => list.filter(x => (x.subtaskId ?? '') === sub).length
    const events = book.events.filter(e => e.kind === 'overdue')
    const comments = book.comments.filter(c => c.author === 'agentistics')
    console.log(JSON.stringify({
      events: [count(events, ''), count(events, 's1')], comments: [count(comments, ''), count(comments, 's1')],
      told: [await web.overdueDeliveredTo(t), await web.overdueDeliveredTo(s)],
    }))
  `)
  expect(out).toEqual({ events: [1, 1], comments: [1, 1], told: ['lead1', 'owner'] })
})

/** Runs the REAL wiring (`attachRetireRunner`) over a fake hub and a fake send door. */
const wired = (before: string, notices = true) => `
  const { appendFileSync, mkdirSync } = await import('node:fs')
  const runner = await import(${JSON.stringify(join(SESSIONS_DIR, 'retire-runner.ts'))})
  ${task('t1', "dueDate: '2020-01-01', status: 'in_progress',")}
  ${before}
  const observers = []
  const sent = []
  await runner.attachRetireRunner(() => {}, {
    hub: { subscribe: () => () => {}, observe: o => { observers.push(o); return () => {} }, refresh: async () => ({ sessions: [] }) },
    fleetAction: async (lang, body) => { sent.push(body); return { ok: true, message: 'sent' } },
    ${notices ? 'overdueNotices: true,' : ''}
  })
  for (const o of observers) o({ sessions: [{ id: 'lead1', status: 'running' }] })
  const marked = async () => (await store.read()).tasks[0].overdueNotice?.day ?? null
`

test('production wiring (no override): a late item sends no prompt, rings no bell and writes nothing', async () => {
  const out = await run(`
    ${wired(session('lead1', "leader: true, taskId: 't1',"), false)}
    await Bun.sleep(1500)
    const book = await store.read()
    console.log(JSON.stringify({ sent: sent.length, marked: await marked(), events: book.events.filter(e => e.kind === 'overdue').length, comments: book.comments.length }))
    process.exit(0)
  `)
  expect(out).toEqual({ sent: 0, marked: null, events: 0, comments: 0 })
})

test("the server wiring: the hub's poll reaches the sweep, which prompts the task's live leader and marks the item", async () => {
  const out = await run(`
    const { waitFor } = await import(${JSON.stringify(join(SESSIONS_DIR, 'wait-for.testing.ts'))})
    ${wired(session('lead1', "leader: true, taskId: 't1',"))}
    await waitFor(async () => (await marked()) !== null, 'overdue notice mark from hub poll', 5000, 50)
    console.log(JSON.stringify({ sent, marked: await marked() }))
    process.exit(0)
  `) as { sent: Array<{ action: string; id: string; text: string }>; marked: string | null }
  expect(out.sent.map(b => [b.action, b.id])).toEqual([['prompt', 'lead1']])
  expect(out.sent[0]!.text).toContain('agentistics_task_edit')
  expect(out.marked).not.toBeNull()
}, 10_000)

test("the owner's bell is awaited: a notification that could not be stored leaves no mark; a stored one marks", async () => {
  for (const broken of [true, false]) {
    const out = await run(`
      const { NOTIFICATIONS_FILE } = await import(${JSON.stringify(join(SESSIONS_DIR, '..', 'notifications-store.ts'))})
      ${wired(broken ? "mkdirSync(NOTIFICATIONS_FILE, { recursive: true })" : '')}
      for (let i = 0; i < ${broken ? 30 : 100} && !(await marked()); i++) await Bun.sleep(50)
      const book = await store.read()
      console.log(JSON.stringify({ marked: (await marked()) !== null, events: book.events.filter(e => e.kind === 'overdue').length }))
      process.exit(0)
    `)
    expect(out).toEqual(broken ? { marked: false, events: 0 } : { marked: true, events: 1 })
  }
})

test('the entry failing to be written, then a restart: no second send, and the next sweep completes the record', async () => {
  const out = await run(`
    ${task('t1', "dueDate: '2020-01-01', status: 'in_progress',")}
    ${subtask('s1', 't1', "dueDate: '2020-02-02', status: 'in_progress',")}
    const reaction = await import(${JSON.stringify(join(SESSIONS_DIR, 'overdue-reaction.ts'))})
    const now = Date.parse('2026-12-06T12:00:00Z')
    const sent = []
    /** A server's dependencies, built anew: everything it remembers comes from the board. */
    const sweep = async () => reaction.sweepOverdue({
      now, items: await web.overdueItems(),
      leaderOf: async () => 'lead1',
      messageLeader: async id => { sent.push(id); return true },
      notifyOwner: async () => {},
      deliveredTo: web.overdueDeliveredTo, stampSent: web.stampOverdueSent, unstamped: new Map(),
      record: web.recordOverdueReaction, mark: web.markOverdueReaction,
    })
    const real = web.overdueRecordWriters.event
    web.overdueRecordWriters.event = async () => { throw new Error('disk') }
    const first = (await sweep()).length
    const between = (await store.read()).subtasks[0].overdueNotice
    web.overdueRecordWriters.event = real
    const second = (await sweep()).map(d => d.to)
    const third = (await sweep()).length
    const book = await store.read()
    console.log(JSON.stringify({
      first, between, second, third, sent: sent.length,
      events: book.events.filter(e => e.kind === 'overdue').length,
      comments: book.comments.filter(c => c.author === 'agentistics').length,
      marked: [book.tasks[0].overdueNotice, book.subtasks[0].overdueNotice],
    }))
  `)
  expect(out).toEqual({
    first: 0, between: { sentDay: '2026-12-06', sentTo: 'lead1' }, second: ['lead1', 'lead1'], third: 0, sent: 2,
    events: 2, comments: 2, marked: [{ day: '2026-12-06' }, { day: '2026-12-06' }],
  })
})

for (const kind of ['task', 'subtask'] as const) {
  for (const broken of [['comment'], ['event'], ['event', 'comment']]) {
    test(`a late ${kind}'s day moves WITH its reason even when the ${broken.join(' and ')} write fails; retrying completes the record once`, async () => {
      const move = kind === 'task'
        ? `await web.editTask('t1', { dueDate: '2030-01-01', reason: 'vendor slipped' }, {})`
        : `(await web.patchSubtask('s1', { dueDate: '2030-01-01', reason: 'vendor slipped' }, ${G})).ok`
      const out = await run(`
        ${task('t1', kind === 'task' ? "dueDate: '2020-01-01'," : '')}
        ${kind === 'subtask' ? subtask('s1', 't1', "dueDate: '2020-01-01', status: 'in_progress',") : ''}
        const writers = web.overdueRecordWriters
        const real = { ...writers }
        for (const name of ${JSON.stringify(broken)}) writers[name] = async () => { throw new Error('disk') }
        const ok = ${move}
        const snapshot = async () => {
          const book = await store.read()
          const row = ${kind === 'task' ? 'book.tasks[0]' : 'book.subtasks[0]'}
          return {
            due: row.dueDate, why: row.dueReason && [row.dueReason.from, row.dueReason.to, row.dueReason.reason],
            events: book.events.filter(e => e.kind === 'overdue').length,
            comments: book.comments.filter(c => c.body.includes('vendor slipped')).length,
          }
        }
        const after = await snapshot()
        Object.assign(writers, real)
        const retried = ${move};
        ;${move}
        console.log(JSON.stringify({ ok, after, retried, done: await snapshot() }))
      `)
      const stored = { due: '2030-01-01', why: ['2020-01-01', '2030-01-01', 'vendor slipped'] }
      expect(out).toEqual({
        ok: true,
        after: { ...stored, events: broken.includes('event') ? 0 : 1, comments: broken.includes('comment') ? 0 : 1 },
        retried: true,
        done: { ...stored, events: 1, comments: 1 },
      })
    })
  }
}

for (const kind of ['task', 'subtask'] as const) {
  for (const broken of ['comment', 'event']) {
    for (const retry of ['the same clear', 'the estimated day']) {
      test(`a session clears a late ${kind}'s day, the ${broken} write fails, and retrying ${retry} records it once`, async () => {
        const row = kind === 'task' ? 'book.tasks[0]' : 'book.subtasks[0]'
        const out = await run(`
          ${task('t1', kind === 'task' ? "dueDate: '2020-01-01'," : '')}
          ${kind === 'subtask' ? subtask('s1', 't1', "dueDate: '2020-01-01', status: 'in_progress',") : ''}
          const move = async dueDate => {
            const patch = { dueDate, reason: 'vendor slipped', bySession: true }
            return ${kind === 'task' ? "await web.editTask('t1', patch, {})" : `(await web.patchSubtask('s1', patch, ${G})).ok`}
          }
          const writers = web.overdueRecordWriters
          const real = { ...writers }
          writers['${broken}'] = async () => { throw new Error('disk') }
          const ok = await move('')
          const snapshot = async () => {
            const book = await store.read()
            return {
              due: ${row}.dueDate, to: ${row}.dueReason?.to, requested: ${row}.dueReason?.requested,
              events: book.events.filter(e => e.kind === 'overdue').length,
              comments: book.comments.filter(c => c.body.includes('vendor slipped')).length,
            }
          }
          const after = await snapshot()
          Object.assign(writers, real)
          const again = ${retry === 'the same clear' ? "''" : 'after.due'}
          const retried = await move(again)
          await move(again)
          console.log(JSON.stringify({ ok, after, retried, done: await snapshot() }))
        `) as { ok: boolean; retried: boolean; after: Record<string, unknown>; done: Record<string, unknown> }
        expect(out.ok).toBe(true)
        expect(out.retried).toBe(true)
        expect(out.after).toMatchObject({
          to: out.after.due, requested: '',
          events: broken === 'event' ? 0 : 1, comments: broken === 'comment' ? 0 : 1,
        })
        expect(out.after.due).toMatch(/^\d{4}-\d{2}-\d{2}$/)
        expect(out.done).toMatchObject({ to: out.after.due, events: 1, comments: 1 })
      })
    }
  }
}

test('without a fleet-door override the overdue reaction sends through the REAL runFleetAction', async () => {
  const out = await run(`
    const runner = await import(${JSON.stringify(join(SESSIONS_DIR, 'retire-runner.ts'))})
    const fleet = await import(${JSON.stringify(join(SESSIONS_DIR, 'fleet-web.ts'))})
    const stand = async () => ({ ok: true })
    console.log(JSON.stringify({
      production: (await runner.overdueSender()) === fleet.runFleetAction,
      overridden: (await runner.overdueSender(stand)) === stand,
    }))
    process.exit(0)
  `)
  expect(out).toEqual({ production: true, overridden: true })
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
