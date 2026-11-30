import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * B.2 S1 — AC-23: a handback whose move to `in_review` is refused `criteria_unverified` returns to the sender
 * `{held, code:'criteria_unverified', missing:[keys]}` and the piece stays in its status. Before S1 only a delivery-guard
 * refusal (`'guard' in out`) came back as `held`; a plain refusal was dropped and the sender believed the piece moved.
 */

const SESSIONS_DIR = import.meta.dir

async function run(body: string): Promise<any> {
  const dir = await mkdtemp(join(tmpdir(), 'agentop-criteria-handback-'))
  const script = `
    const cfg = await import(${JSON.stringify(join(SESSIONS_DIR, '..', 'config.ts'))})
    const { createTaskStore } = await import(${JSON.stringify(join(SESSIONS_DIR, 'task-store.ts'))})
    const msg = await import(${JSON.stringify(join(SESSIONS_DIR, 'session-message.ts'))})
    const store = createTaskStore(cfg.TASKS_FILE)
    const G = { principal: { kind: 'unattributed' } }
    await store.upsertTask({ id: 't-seed', title: 'seed', status: 'in_review', createdAt: 'x', updatedAt: 'x' }, G)
    await store.upsertTask({ id: 't1', title: 't1', status: 'in_progress', createdAt: 'x', updatedAt: 'x' }, G)
    ${body}
  `
  const proc = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, AGENTISTICS_DIR: dir }, stdout: 'pipe', stderr: 'pipe' })
  const out = await new Response(proc.stdout).text()
  const err = await new Response(proc.stderr).text()
  if ((await proc.exited) !== 0) throw new Error(`script failed: ${err.trim().split('\n').slice(-8).join(' | ')}`)
  return JSON.parse(out.trim().split('\n').filter(Boolean).at(-1) ?? '{}')
}

const crit = (key: string, kind: string) => `{ id: 'ac-${key}', key: '${key}', text: '${key} text', verify: { kind: '${kind}' }, reqKeys: [], state: 'open', textHash: 'h' }`

test('AC-23: a handback refused criteria_unverified returns held with the code and the keys; the piece stays where it was', async () => {
  const out = await run(`
    await store.upsertSubtask({ id: 's1', taskId: 't1', title: 's1', status: 'in_progress', done: false, createdAt: 'x', updatedAt: 'x', criteria: [${crit('AC-1', 'print')}, ${crit('AC-2', 'manual')}] }, G)
    const deps = await msg.defaultMessageDeps()
    const held = await deps.handbackSubtask('s1', 'work')
    const book = await store.read()
    console.log(JSON.stringify({ held, status: book.subtasks.find(s => s.id === 's1').status }))
  `)
  expect(out.held).toMatchObject({ code: 'criteria_unverified', missing: ['AC-1'] })
  expect(out.held.held).toContain('AC-1')
  expect(out.status).toBe('in_progress')
})

test('AC-23: with only a manual criterion open the handback moves the piece to review (nothing held)', async () => {
  const out = await run(`
    await store.upsertSubtask({ id: 's1', taskId: 't1', title: 's1', status: 'in_progress', done: false, createdAt: 'x', updatedAt: 'x', criteria: [${crit('AC-2', 'manual')}] }, G)
    const deps = await msg.defaultMessageDeps()
    const held = await deps.handbackSubtask('s1', 'work')
    const book = await store.read()
    console.log(JSON.stringify({ held: held ?? null, status: book.subtasks.find(s => s.id === 's1').status }))
  `)
  expect(out).toEqual({ held: null, status: 'in_review' })
})
