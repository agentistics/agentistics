import { expect, test, setDefaultTimeout } from 'bun:test'

// Real board stores, file locks and fsync: each test is tens-to-hundreds of ms alone and several times that on a loaded machine. A bound well above the quiet cost keeps the 5 s default from judging the machine instead of the code; a real hang still fails.
setDefaultTimeout(30_000)
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * B.2 S1 r3 (re-QA r2 MUST) — the criteria gate of a STATUS move is judged and written ATOMICALLY under the store's lock,
 * against the CURRENT record. Each race is deterministic: the moving door is paused inside its HEAD read (outside the
 * lock, after it has read the board), a `fail` is committed and confirmed meanwhile, then the HEAD read is released.
 * Before r3 the door judged its snapshot, answered ok and wrote `{...snapshot}` back, restoring the failed criterion to met.
 * One race per door: subtask status (door a), task status (doors c/e), group with a member criterion, auto-deliver (door b).
 */

const SESSIONS_DIR = import.meta.dir

async function run(body: string): Promise<any> {
  const dir = await mkdtemp(join(tmpdir(), 'agentop-criteria-race-'))
  try {
    const script = `
      const cfg = await import(${JSON.stringify(join(SESSIONS_DIR, '..', 'config.ts'))})
      const { createTaskStore } = await import(${JSON.stringify(join(SESSIONS_DIR, 'task-store.ts'))})
      const { createSessionRegistry } = await import(${JSON.stringify(join(SESSIONS_DIR, 'registry.ts'))})
      const web = await import(${JSON.stringify(join(SESSIONS_DIR, 'task-web.ts'))})
      const store = createTaskStore(cfg.TASKS_FILE)
      const registry = createSessionRegistry(cfg.MANAGED_SESSIONS_FILE)
      const G = { principal: { kind: 'unattributed' } }
      const O = { principal: { kind: 'owner', via: 'legacy-browser' } }
      const met = (key, kind = 'test') => ({ id: 'c-' + key, key, text: key, verify: { kind }, state: 'met', reqKeys: [], textHash: 'x', met: { by: 'w', at: 'x', evidenceIds: ['e'], headSha: 'h' } })
      const facts = { evidenceOf: async () => ({ headSha: 'h', items: [{ id: 'e', kind: 'test-log', headSha: 'h', by: 'w' }] }) }
      web.setCriteriaFactsForTest(facts)
      // Pause the NEXT head read until release(): the window between the door's board read and its write.
      const pauseHead = () => {
        let entered, release
        const started = new Promise(r => (entered = r))
        const wait = new Promise(r => (release = r))
        web.setCriteriaFactsForTest({ ...facts, headOf: async () => { entered(); await wait; return 'h' } })
        return { started, release: () => { web.setCriteriaFactsForTest(facts); release() } }
      }
      await store.upsertTask({ id: 't', title: 't', status: 'in_progress', createdAt: 'x', updatedAt: 'x' }, G)
      await registry.add({ id: 'w', harness: 'claude', cwd: '/tmp/x', createdAt: 'x', taskId: 't', subtaskId: 's', model: 'author' })
      ${body}
    `
    const p = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, AGENTISTICS_DIR: dir }, stdout: 'pipe', stderr: 'pipe' })
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
    if (code !== 0) throw new Error(err || out)
    return JSON.parse(out.trim().split('\n').at(-1)!)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('race (subtask status): a fail committed during the done move survives and refuses done', async () => {
  const r = await run(`
    await store.upsertSubtask({ id: 's', taskId: 't', title: 's', status: 'in_progress', done: false, criteria: [met('AC-1')], createdAt: 'x', updatedAt: 'x' }, G)
    const p = pauseHead()
    const moving = web.patchSubtask('s', { status: 'done' }, G)
    await p.started
    const failed = await web.taskCriteria('t', { action: 'fail', subtaskId: 's', key: 'AC-1', reason: 'regression found' }, O)
    const before = (await store.read()).subtasks.find(x => x.id === 's')
    p.release()
    const moved = await moving
    const after = (await store.read()).subtasks.find(x => x.id === 's')
    console.log(JSON.stringify({ failed, before, moved, after }))
  `)
  expect(r.failed.ok).toBe(true)
  expect(r.before.criteria[0].state).toBe('failed')
  expect(r.moved.message).toBe('criteria_open')
  expect(r.moved.openCriteria.map((c: any) => c.key)).toEqual(['AC-1'])
  expect(r.after.criteria[0].state).toBe('failed')
  expect(r.after.status).toBe('in_progress')
})

test('race (subtask status): a field another door wrote during the move is merged, never rewritten from the snapshot', async () => {
  const r = await run(`
    await store.upsertSubtask({ id: 's', taskId: 't', title: 's', status: 'in_progress', done: false, criteria: [met('AC-1')], createdAt: 'x', updatedAt: 'x' }, G)
    const p = pauseHead()
    const moving = web.patchSubtask('s', { status: 'in_review' }, G)
    await p.started
    const noted = await web.patchSubtask('s', { notes: 'written meanwhile' }, G)
    p.release()
    const moved = await moving
    const after = (await store.read()).subtasks.find(x => x.id === 's')
    console.log(JSON.stringify({ noted, moved, after }))
  `)
  expect(r.noted.ok).toBe(true)
  expect(r.moved.ok).toBe(true)
  expect(r.after.status).toBe('in_review')
  expect(r.after.notes).toBe('written meanwhile')
  expect(r.after.criteria[0].state).toBe('met')
})

test('race (task status): a fail on the task criterion during markTask done refuses it', async () => {
  const r = await run(`
    await store.updateCriteria('t', () => [met('AC-T')], G)
    const p = pauseHead()
    const moving = web.markTask('t', 'done', 'qa', { guard: G, allowOpenSubtasks: true })
    await p.started
    const failed = await web.taskCriteria('t', { action: 'fail', key: 'AC-T', reason: 'regression found' }, O)
    p.release()
    const moved = await moving
    const after = (await store.read()).tasks.find(x => x.id === 't')
    console.log(JSON.stringify({ failed, moved, after }))
  `)
  expect(r.failed.ok).toBe(true)
  expect(r.moved.message).toBe('criteria_open')
  expect(r.after.criteria[0].state).toBe('failed')
  expect(r.after.status).toBe('in_progress')
})

test('race (task status): a fail on a MEMBER criterion during markTask done refuses it', async () => {
  const r = await run(`
    await store.upsertSubtask({ id: 'g', taskId: 't', title: 'g', status: 'done', done: true, isGroup: true, createdAt: 'x', updatedAt: 'x' }, G)
    await store.upsertSubtask({ id: 's', taskId: 't', title: 's', status: 'done', done: true, parentGroupId: 'g', criteria: [met('AC-M')], createdAt: 'x', updatedAt: 'x' }, G)
    const p = pauseHead()
    const moving = web.markTask('t', 'done', 'qa', { guard: G })
    await p.started
    const failed = await web.taskCriteria('t', { action: 'fail', subtaskId: 's', key: 'AC-M', reason: 'regression found' }, O)
    p.release()
    const moved = await moving
    const b = await store.read()
    console.log(JSON.stringify({ failed, moved, task: b.tasks.find(x => x.id === 't'), member: b.subtasks.find(x => x.id === 's') }))
  `)
  expect(r.failed.ok).toBe(true)
  expect(r.moved.message).toBe('criteria_open')
  expect(r.moved.openCriteria.map((c: any) => c.key)).toEqual(['AC-M'])
  expect(r.task.status).toBe('in_progress')
  expect(r.member.criteria[0].state).toBe('failed')
})

test('race (group): a fail on a member criterion during the group done move refuses it', async () => {
  const r = await run(`
    await registry.add({ id: 'wg', harness: 'claude', cwd: '/tmp/x', createdAt: 'x', taskId: 't', subtaskId: 'g', model: 'author' })
    await store.upsertSubtask({ id: 'g', taskId: 't', title: 'g', status: 'in_progress', done: false, isGroup: true, createdAt: 'x', updatedAt: 'x' }, G)
    await store.upsertSubtask({ id: 's', taskId: 't', title: 's', status: 'in_progress', done: false, parentGroupId: 'g', criteria: [met('AC-M')], createdAt: 'x', updatedAt: 'x' }, G)
    const p = pauseHead()
    const moving = web.patchSubtask('g', { status: 'done' }, G)
    await p.started
    const failed = await web.taskCriteria('t', { action: 'fail', subtaskId: 's', key: 'AC-M', reason: 'regression found' }, O)
    p.release()
    const moved = await moving
    const b = await store.read()
    console.log(JSON.stringify({ failed, moved, group: b.subtasks.find(x => x.id === 'g'), member: b.subtasks.find(x => x.id === 's') }))
  `)
  expect(r.failed.ok).toBe(true)
  expect(r.moved.message).toBe('criteria_open')
  expect(r.group.status).toBe('in_progress')
  expect(r.member.criteria[0].state).toBe('failed')
})

test('race (auto-deliver): a fail during the parent auto-deliver holds the parent and keeps the fail', async () => {
  const r = await run(`
    await store.upsertSubtask({ id: 's', taskId: 't', title: 's', status: 'in_progress', done: false, createdAt: 'x', updatedAt: 'x' }, G)
    await store.updateCriteria('t', () => [met('AC-T')], G)
    const p = pauseHead()
    const moving = web.patchSubtask('s', { status: 'done' }, G)
    await p.started
    const failed = await web.taskCriteria('t', { action: 'fail', key: 'AC-T', reason: 'regression found' }, O)
    p.release()
    const moved = await moving
    const b = await store.read()
    console.log(JSON.stringify({ failed, moved, task: b.tasks.find(x => x.id === 't'), sub: b.subtasks.find(x => x.id === 's'), held: b.events.filter(e => e.kind === 'auto_deliver_held') }))
  `)
  expect(r.failed.ok).toBe(true)
  expect(r.moved.ok).toBe(true)
  expect(r.sub.status).toBe('done')
  expect(r.task.status).toBe('in_progress')
  expect(r.task.criteria[0].state).toBe('failed')
  expect(r.held[0].detail).toContain('AC-T')
})

test('exhaustion (re-QA r3 S-r3-1): criteria keep moving under the door → the last attempt judges the unread HEAD stale and refuses', async () => {
  // Every HEAD read makes a new met `test` criterion appear on another piece, so each attempt needs a HEAD it has not
  // read. After CRITERIA_ATTEMPTS the door stops reading and judges the missing HEAD as unread = stale: refused (fails
  // closed), never "unknown → allow". Kills the mutant that answers an unread HEAD on the last attempt as null.
  const r = await run(`
    for (const id of ['s1', 's2', 's3', 's4', 's5']) await store.upsertSubtask({ id, taskId: 't', title: id, status: 'done', done: true, criteria: id === 's1' ? [met('AC-s1')] : [], createdAt: 'x', updatedAt: 'x' }, G)
    const reads = []
    let n = 1
    web.setCriteriaFactsForTest({ ...facts, headOf: async k => { reads.push(k); n++; if (n <= 5) { const id = 's' + n; await store.updateCriteria(id, () => [met('AC-' + id)], G) } return 'h' } })
    const moved = await web.markTask('t', 'done', 'qa', { guard: G })
    const b = await store.read()
    console.log(JSON.stringify({ moved, reads, status: b.tasks.find(x => x.id === 't').status }))
  `)
  expect(r.moved.ok).not.toBe(true)
  expect(r.moved.message).toBe('criteria_open')
  expect(r.reads.length).toBe(3)
  expect(r.moved.openCriteria.length).toBeGreaterThan(0)
  for (const o of r.moved.openCriteria) expect(o.stale).toBe(true)
  expect(r.status).toBe('in_progress')
})

test('HEAD read that throws (re-QA r3 S-r3-2) = unreadable = fails CLOSED on every gated move', async () => {
  const r = await run(`
    await store.upsertSubtask({ id: 's', taskId: 't', title: 's', status: 'in_progress', done: false, criteria: [met('AC-1')], createdAt: 'x', updatedAt: 'x' }, G)
    web.setCriteriaFactsForTest({ ...facts, headOf: async () => { throw new Error('git down') } })
    const done = await web.patchSubtask('s', { status: 'done' }, G)
    const review = await web.patchSubtask('s', { status: 'in_review' }, G)
    const task = await web.markTask('t', 'done', 'qa', { guard: G })
    web.setCriteriaFactsForTest(facts)
    const healthy = await web.patchSubtask('s', { status: 'done' }, G)
    const b = await store.read()
    console.log(JSON.stringify({ done, review, task, healthy, sub: b.subtasks.find(x => x.id === 's').status }))
  `)
  expect(r.done.message).toBe('criteria_open')
  expect(r.done.openCriteria.map((o: any) => [o.key, o.stale])).toEqual([['AC-1', true]])
  expect(r.review.message).toBe('criteria_unverified')
  expect(r.review.missing).toEqual(['AC-1'])
  expect(r.task.message).toBe('criteria_open')
  expect(r.task.openCriteria.map((o: any) => o.key)).toEqual(['AC-1'])
  // The same piece with a readable HEAD at the met sha closes: the refusal was the unreadable HEAD, nothing else.
  expect(r.healthy.ok).toBe(true)
  expect(r.sub).toBe('done')
})

test('joining a group already done (re-QA r3 note F): a member with an open criterion is refused, a clean one joins', async () => {
  const r = await run(`
    const open = key => ({ id: 'c-' + key, key, text: key, verify: { kind: 'print' }, state: 'open', reqKeys: [], textHash: 'x' })
    await store.upsertSubtask({ id: 'g', taskId: 't', title: 'g', status: 'done', done: true, isGroup: true, createdAt: 'x', updatedAt: 'x' }, G)
    await store.upsertSubtask({ id: 'm', taskId: 't', title: 'm', status: 'in_progress', done: false, criteria: [open('AC-M')], createdAt: 'x', updatedAt: 'x' }, G)
    await store.upsertSubtask({ id: 'k', taskId: 't', title: 'k', status: 'done', done: true, criteria: [met('AC-K')], createdAt: 'x', updatedAt: 'x' }, G)
    const refused = await web.patchSubtask('m', { parentGroupId: 'g' }, G)
    const joined = await web.patchSubtask('k', { parentGroupId: 'g' }, G)
    const b = await store.read()
    const s = id => b.subtasks.find(x => x.id === id)
    console.log(JSON.stringify({ refused, joined, m: s('m').parentGroupId ?? null, k: s('k').parentGroupId ?? null, g: s('g').status }))
  `)
  expect(r.refused.message).toBe('criteria_open')
  expect(r.refused.openCriteria.map((o: any) => [o.key, o.subtaskId])).toEqual([['AC-M', 'm']])
  expect(r.m).toBeNull()
  expect(r.joined.ok).toBe(true)
  expect(r.k).toBe('g')
  expect(r.g).toBe('done')
})

test('no criteria: a done move reads no HEAD and behaves exactly as before', async () => {
  const r = await run(`
    let heads = 0
    web.setCriteriaFactsForTest({ ...facts, headOf: async () => { heads++; return 'h' } })
    await store.upsertSubtask({ id: 's', taskId: 't', title: 's', status: 'in_progress', done: false, createdAt: 'x', updatedAt: 'x' }, G)
    const moved = await web.patchSubtask('s', { status: 'done', notes: 'n' }, G)
    const b = await store.read()
    console.log(JSON.stringify({ moved, heads, sub: b.subtasks.find(x => x.id === 's'), task: b.tasks.find(x => x.id === 't') }))
  `)
  expect(r.moved.ok).toBe(true)
  expect(r.heads).toBe(0)
  expect(r.sub.status).toBe('done')
  expect(r.sub.done).toBe(true)
  expect(r.sub.notes).toBe('n')
  expect(typeof r.sub.deliveredAt).toBe('string')
  expect(r.task.status).toBe('done')
})
