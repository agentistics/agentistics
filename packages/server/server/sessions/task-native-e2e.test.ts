import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Native sessions filed on the board, END TO END through the host's real write path (what
 * `EngineHostServices.tasks` calls — `fileNativeSession`, `reportNativeSessionUsage`, `detachSession`)
 * and the real read path (`showTask` / `listTasks`), against a real file-backed board. Out of process,
 * one per scenario, because `config.ts` resolves `AGENTISTICS_DIR` once at load.
 */
const SESSIONS_DIR = import.meta.dir
const SID = 'ses_' + 'a'.repeat(32)

async function run(body: string): Promise<any> {
  const dir = await mkdtemp(join(tmpdir(), 'agentop-native-'))
  const script = `
    const cfg = await import(${JSON.stringify(join(SESSIONS_DIR, '..', 'config.ts'))})
    const { createTaskStore } = await import(${JSON.stringify(join(SESSIONS_DIR, 'task-store.ts'))})
    const web = await import(${JSON.stringify(join(SESSIONS_DIR, 'task-web.ts'))})
    const store = createTaskStore(cfg.TASKS_FILE)
    const at = '2026-10-03T10:00:00.000Z'
    await store.upsertTask({ id: 't-1', title: 'Delivery', status: 'todo', createdAt: at, updatedAt: at })
    await store.upsertSubtask({ id: 's-1', taskId: 't-1', title: 'Sub', status: 'todo', done: false, createdAt: at, updatedAt: at })
    await store.upsertSubtask({ id: 's-2', taskId: 't-1', title: 'Blocked', status: 'todo', done: false, createdAt: at, updatedAt: at, blockedBy: ['s-1'] })
    const usage = (cost, when) => ({ responses: 2, rounds: 1, tokens: 900, costUSD: cost, costMeasured: true, model: 'm', updatedAt: when })
    ${body}
  `
  // The provider flag ON: only the central switch (NATIVE_HARNESS_ENABLED, off) hides the harness here,
  // so flipping that switch turns the hidden-state assertions below red.
  const proc = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, AGENTISTICS_DIR: dir, AGENTISTICS_PROVIDER: '1' }, stdout: 'pipe', stderr: 'pipe' })
  const out = await new Response(proc.stdout).text()
  const err = await new Response(proc.stderr).text()
  if ((await proc.exited) !== 0) throw new Error(`script failed: ${err.trim().split('\n').slice(-8).join(' | ')}`)
  return JSON.parse(out.trim().split('\n').filter(Boolean).at(-1) ?? '{}')
}

test('filed under a subtask, reported: its spend rolls up, but the hidden harness is listed nowhere', async () => {
  const out = await run(`
    // An OLD record of the same native session left in the consolidate store by an earlier build.
    const { mkdirSync, writeFileSync } = await import('node:fs')
    mkdirSync(cfg.CONSOLIDATED_DIR, { recursive: true })
    writeFileSync(cfg.CONSOLIDATED_DIR + '/${SID}.json', JSON.stringify({ session_id: '${SID}', harness: 'agentistics', project_path: '/w', start_time: at, user_message_count: 1, assistant_message_count: 1, tool_counts: {}, tool_output_tokens: {}, agent_file_reads: {}, languages: [], git_commits: 0, git_pushes: 0, input_tokens: 1, output_tokens: 1, first_prompt: 'x', user_interruptions: 0, user_response_times: [], tool_errors: 0 }))
    const filed = await web.fileNativeSession({ sessionId: '${SID}', taskId: 't-1', subtaskId: 's-1', label: 'Native one', cwd: '/w' })
    const reported = await web.reportNativeSessionUsage('${SID}', usage(0.75, '2026-10-03T11:00:00.000Z'))
    const detail = (await web.showTask('t-1')).task
    const list = await web.listTasks()
    console.log(JSON.stringify({
      filed, reported,
      status: detail.task.status,
      rollup: detail.rollup,
      sub: detail.subtaskRollups.find(v => v.id === 's-1').rollup.costUSD,
      sessions: detail.sessions,
      listCost: list.tasks.find(t => t.task.id === 't-1').rollup.costUSD,
      listHarnesses: list.tasks.find(t => t.task.id === 't-1').harnesses,
      events: (await store.read()).events.filter(e => e.kind === 'session').map(e => e.detail),
      activity: (await web.taskActivity({ ref: 't-1' })).filter(e => e.kind === 'session').map(e => e.detail ?? null),
      activityJson: JSON.stringify([await web.taskActivity({ ref: 't-1' }), await web.taskActivity({})]),
      statusActors: (await web.taskActivity({ ref: 't-1' })).filter(e => e.kind === 'status').map(e => e.actor),
      storedActors: (await store.read()).events.filter(e => e.kind === 'status').map(e => e.actor),
      detailJson: JSON.stringify(detail),
      where: await web.nativeFilingOf('${SID}'),
      nowhere: await web.nativeFilingOf('ses_' + 'c'.repeat(32)),
      all: await web.nativeFilingsAll(),
    }))
  `)
  expect(out.filed).toEqual({ ok: true, id: `native:${SID}` })
  expect(out.reported).toBe(true)
  expect(out.status).not.toBe('todo')
  expect(out.rollup).toMatchObject({ sessionsUsed: 0, costUSD: 0.75, tokens: 900, rounds: 1, costMeasuredSessions: 1 })
  expect(out.sub).toBe(0.75)
  // Owner, 2026-12-01: the native harness is off and not visible. Spend stays in the totals above;
  // no row, chip, activity line or filing lookup names it.
  expect(out.sessions).toEqual([])
  expect(out.listCost).toBe(0.75)
  expect(out.listHarnesses).toEqual([])
  expect(out.events).toEqual(['agentistics · native']) // the stored log is untouched…
  expect(out.activity).toEqual([]) // …and the filing event is not served at all
  // RE-QA r3 F1: neither the native session's title nor its id reaches any activity read.
  expect(out.activityJson).not.toContain('Native one')
  expect(out.activityJson).not.toContain('ses_')
  expect(out.storedActors).toEqual(['Native one']) // stored log untouched
  expect(out.statusActors).toEqual(['assistant']) // the move happened, anonymously
  expect(out.detailJson).not.toContain('agentistics')
  expect(out.where).toBeNull()
  expect(out.nowhere).toBeNull()
  expect(out.all).toEqual({})
}, 60000)

test('refused like a fleet filing: no task, foreign subtask, blocked subtask, a forged id', async () => {
  const out = await run(`
    console.log(JSON.stringify([
      await web.fileNativeSession({ sessionId: '${SID}', taskId: 'nope' }),
      await web.fileNativeSession({ sessionId: '${SID}', taskId: 't-1', subtaskId: 'nope' }),
      await web.fileNativeSession({ sessionId: '${SID}', taskId: 't-1', subtaskId: 's-2' }),
      await web.fileNativeSession({ sessionId: '../etc', taskId: 't-1' }),
      (await store.read()).nativeSessions.length,
    ]))
  `)
  expect(out[0]).toEqual({ ok: false, reason: 'no_such_task' })
  expect(out[1].ok).toBe(false)
  expect(out[2]).toMatchObject({ ok: false, reason: 'blocked', blockedBy: ['s-1'] })
  expect(out[3]).toEqual({ ok: false, reason: 'bad_session' })
  expect(out[4]).toBe(0)
}, 60000)

test('a usage report never files; detach by the link id unfiles it', async () => {
  const out = await run(`
    const before = await web.reportNativeSessionUsage('${SID}', usage(1, '2026-10-03T11:00:00.000Z'))
    await web.fileNativeSession({ sessionId: '${SID}', taskId: 't-1' })
    const detached = await web.detachSession('${SID}')
    console.log(JSON.stringify({ before, detached, left: (await store.read()).nativeSessions.length }))
  `)
  expect(out).toEqual({ before: false, detached: true, left: 0 })
}, 60000)

test('RE-QA r4 F1: a comment/thread signed by a hidden native session names neither its title nor its ses_ id', async () => {
  const out = await run(`
    await web.fileNativeSession({ sessionId: '${SID}', taskId: 't-1', label: 'Old native', cwd: '/w' })
    await store.addComment({ id: 'c-1', taskId: 't-1', author: 'Old native', role: 'session', sessionId: '${SID}', body: 'handback text stays', kind: 'handback', createdAt: at, threadId: 'th-1', deliveries: [{ sessionId: '${SID}', state: 'delivered', at }] })
    await store.addComment({ id: 'c-2', taskId: 't-1', author: 'Owner', role: 'owner', body: 'owner words', createdAt: '2026-10-03T10:05:00.000Z', threadId: 'th-1' })
    await store.upsertThread({ id: 'th-1', taskId: 't-1', title: 'Topic', kind: 'topic', openedBy: 'Old native', openedBySession: '${SID}', createdAt: at, participants: [{ sessionId: '${SID}', label: 'Old native', joinedAt: at }], mutedSessions: ['${SID}'] })
    const detail = (await web.showTask('t-1')).task
    console.log(JSON.stringify({
      json: JSON.stringify(detail),
      comments: detail.comments.map(c => ({ id: c.id, author: c.author, body: c.body, sessionId: c.sessionId ?? null })),
      grouped: detail.commentThreads.flatMap(g => g.comments.map(c => c.author)),
      stored: (await store.read()).comments.find(c => c.id === 'c-1').author,
    }))
  `)
  expect(out.json).not.toContain('Old native')
  expect(out.json).not.toContain('ses_')
  expect(out.comments).toEqual([
    { id: 'c-1', author: 'assistant', body: 'handback text stays', sessionId: null },
    { id: 'c-2', author: 'Owner', body: 'owner words', sessionId: null },
  ])
  expect(out.grouped).toContain('assistant')
  expect(out.stored).toBe('Old native') // the stored record is untouched
}, 60000)

test('RE-QA r5 F1: after the LAST native session is detached, its old comments/threads still name neither title nor ses_ id', async () => {
  const out = await run(`
    await web.fileNativeSession({ sessionId: '${SID}', taskId: 't-1', label: 'Old native', cwd: '/w' })
    await store.addComment({ id: 'c-1', taskId: 't-1', author: 'Old native', role: 'session', sessionId: '${SID}', body: 'handback text stays', kind: 'handback', createdAt: at, threadId: 'th-1', deliveries: [{ sessionId: '${SID}', state: 'delivered', at }] })
    await store.upsertThread({ id: 'th-1', taskId: 't-1', title: 'Topic', kind: 'topic', openedBy: 'Old native', openedBySession: '${SID}', createdAt: at, participants: [{ sessionId: '${SID}', label: 'Old native', joinedAt: at }], mutedSessions: ['${SID}'] })
    const detached = await web.detachSession('${SID}')
    const detail = (await web.showTask('t-1')).task
    const listed = JSON.stringify(await web.listTasks())
    console.log(JSON.stringify({
      detached,
      left: (await store.read()).nativeSessions.length,
      json: JSON.stringify(detail),
      listed,
      authors: detail.comments.map(c => c.author),
      stored: (await store.read()).comments.find(c => c.id === 'c-1').author,
    }))
  `)
  expect(out.detached).toBe(true)
  expect(out.left).toBe(0)
  expect(out.json).not.toContain('Old native')
  expect(out.json).not.toContain('ses_')
  expect(out.listed).not.toContain('Old native')
  expect(out.listed).not.toContain('ses_')
  expect(out.authors).toEqual(['assistant'])
  expect(out.stored).toBe('Old native') // the stored record is untouched
}, 60000)

test('RE-QA r6: a thread send and the review-clean plan name no hidden native session (title or ses_ id)', async () => {
  const tt = JSON.stringify(join(SESSIONS_DIR, 'task-threads.ts'))
  const rc = JSON.stringify(join(SESSIONS_DIR, 'review-clean.ts'))
  const out = await run(`
    const threads = await import(${tt})
    const review = await import(${rc})
    await web.fileNativeSession({ sessionId: '${SID}', taskId: 't-1', subtaskId: 's-1', label: 'Old native', cwd: '/w' })
    await store.upsertSubtask({ id: 's-1', taskId: 't-1', title: 'Sub', status: 'in_review', done: false, createdAt: at, updatedAt: at })
    await store.addComment({ id: 'c-1', taskId: 't-1', subtaskId: 's-1', author: 'Old native', role: 'session', sessionId: '${SID}', body: 'handback text stays', kind: 'handback', createdAt: at, threadId: 'th-1' })
    await store.upsertThread({ id: 'th-1', taskId: 't-1', subtaskId: 's-1', title: 'Topic', kind: 'topic', openedBy: 'Old native', openedBySession: '${SID}', createdAt: at, participants: [{ sessionId: '${SID}', label: 'Old native', joinedAt: at }] })
    const filedPlan = JSON.stringify(await review.buildReviewCleanPlan())
    await web.detachSession('${SID}')
    const sent = await threads.sendFromThread('t-1', 'th-1', { body: 'hello', author: 'Owner' }, 'en')
    const detachedPlan = JSON.stringify(await review.buildReviewCleanPlan())
    const stored = (await store.read()).comments.find(c => c.body === 'hello')
    console.log(JSON.stringify({ sent: JSON.stringify(sent), ok: sent.ok, filedPlan, detachedPlan, storedDeliveries: (stored?.deliveries ?? []).length }))
    process.exit(0) // the fleet read leaves boot logs behind; the reply is the line above
  `)
  expect(out.ok).toBe(true)
  for (const k of ['sent', 'filedPlan', 'detachedPlan']) {
    expect(out[k]).not.toContain('Old native')
    expect(out[k]).not.toContain('ses_')
  }
  expect(out.storedDeliveries).toBe(1) // the stored record keeps what happened
}, 60000)

test('RE-QA r8: a claim held by a hidden native session names neither title nor ses_ id (filed and after the last detach)', async () => {
  const out = await run(`
    await web.fileNativeSession({ sessionId: '${SID}', taskId: 't-1', label: 'Old native', cwd: '/w' })
    await web.claimTask({ ref: 't-1', by: 'Old native', sessionId: '${SID}', leaseMs: 3600000 })
    const read = async () => JSON.stringify({
      detail: (await web.showTask('t-1')).task,
      list: await web.listTasks(),
      next: await web.nextTasks({}),
      nextHolder: await web.nextTasks({ actor: 'Old native' }),
      activity: await web.taskActivity({ ref: 't-1' }),
      activityAll: await web.taskActivity({}),
      refused: await web.claimTask({ ref: 't-1', by: 'someone else' }),
      release: await web.releaseTask({ ref: 't-1', by: 'someone else' }),
    })
    const filed = await read()
    await web.detachSession('${SID}')
    const detached = await read()
    const stored = (await store.read()).tasks.find(t => t.id === 't-1').claim
    console.log(JSON.stringify({ filed, detached, storedBy: stored?.by, storedSession: stored?.sessionId }))
  `)
  for (const k of ['filed', 'detached']) {
    expect(out[k]).not.toContain('Old native')
    expect(out[k]).not.toContain('ses_')
  }
  expect(out.storedBy).toBe('Old native') // the stored lease is untouched
  expect(out.storedSession).toBe(SID)
}, 60000)
