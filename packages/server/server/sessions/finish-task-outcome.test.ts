import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finishTaskOnBoard, finishTaskOutcome, type FinishTaskDeps } from './finish-task-outcome'

const say = {
  criteriaOpen: (t: string, keys: readonly string[]) => `"${t}" was not finished: ${keys.join(', ')}`,
  finished: (t: string) => `"${t}" marked finished.`,
  reopened: (t: string) => `"${t}" reopened.`,
}
function deps(answer: unknown, start: string[] = []): FinishTaskDeps & { writes: string[][]; asked: string[] } {
  const writes: string[][] = []
  const asked: string[] = []
  let current = start
  return {
    writes, asked, say,
    markDone: async t => { asked.push(t); if (answer instanceof Error) throw answer; return answer },
    finished: async () => current,
    setFinished: async next => { writes.push(next); current = next },
  }
}

describe('AC-20 (door e): the cockpit finishTask surfaces criteria_open instead of "task finished"', () => {
  test('a criteria_open refusal is not finished and names the keys', () => {
    expect(finishTaskOutcome({ ok: false, message: 'criteria_open', openCriteria: [{ key: 'AC-1' }, { key: 'AC-4' }] })).toEqual({ finished: false, code: 'criteria_open', keys: ['AC-1', 'AC-4'] })
  })
  test('success, a thrown/absent answer and other refusals keep the old behaviour', () => {
    expect(finishTaskOutcome({ ok: true })).toEqual({ finished: true })
    expect(finishTaskOutcome(null)).toEqual({ finished: true })
    expect(finishTaskOutcome({ ok: false, message: 'done_needs_session' })).toEqual({ finished: true })
  })

  test('QA S3: finishTaskOnBoard — criteria_open answers ok:false with the keys and does NOT hide the task', async () => {
    const d = deps({ ok: false, message: 'criteria_open', openCriteria: [{ key: 'AC-1' }, { key: 'AC-4' }] })
    const r = await finishTaskOnBoard('t1', true, d)
    expect(r).toEqual({ ok: false, message: '"t1" was not finished: AC-1, AC-4' })
    expect(d.asked).toEqual(['t1'])
    expect(d.writes).toEqual([])
  })
  test('QA S3: a finished board, a thrown door and another refusal hide the task as before; reopen never asks the board', async () => {
    for (const answer of [{ ok: true }, new Error('boom'), { ok: false, message: 'done_needs_session' }]) {
      const d = deps(answer, ['t0'])
      expect(await finishTaskOnBoard('t1', true, d)).toEqual({ ok: true, message: '"t1" marked finished.' })
      expect(d.writes).toEqual([['t0', 't1']])
    }
    const back = deps({ ok: true }, ['t0', 't1'])
    expect(await finishTaskOnBoard('t1', false, back)).toEqual({ ok: true, message: '"t1" reopened.' })
    expect(back.asked).toEqual([])
    expect(back.writes).toEqual([['t0']])
  })

  test('QA S3: against a REAL board, an open task criterion refuses the cockpit finish with its key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agentop-finish-task-'))
    const S = import.meta.dir
    const script = `
      const cfg = await import(${JSON.stringify(join(S, '..', 'config.ts'))})
      const { createTaskStore } = await import(${JSON.stringify(join(S, 'task-store.ts'))})
      const { createSessionRegistry } = await import(${JSON.stringify(join(S, 'registry.ts'))})
      const web = await import(${JSON.stringify(join(S, 'task-web.ts'))})
      const { finishTaskOnBoard } = await import(${JSON.stringify(join(S, 'finish-task-outcome.ts'))})
      const store = createTaskStore(cfg.TASKS_FILE)
      const G = { principal: { kind: 'unattributed' } }
      await store.upsertTask({ id: 't1', title: 't1', status: 'in_progress', createdAt: 'x', updatedAt: 'x',
        criteria: [{ id: 'ac-t', key: 'AC-T', text: 'released and verified', verify: { kind: 'manual' }, reqKeys: [], state: 'open', textHash: 'h' }] }, G)
      await createSessionRegistry(cfg.MANAGED_SESSIONS_FILE).add({ id: 'w1', harness: 'claude', cwd: '/tmp/x', createdAt: 'x', taskId: 't1' })
      const writes = []
      const r = await finishTaskOnBoard('t1', true, {
        markDone: t => web.markTask(t, 'done', 'cockpit', { guard: G }),
        finished: async () => [], setFinished: async n => { writes.push(n) },
        say: { criteriaOpen: (t, k) => 'open:' + k.join(','), finished: t => 'fin', reopened: t => 're' },
      })
      const status = (await store.read()).tasks.find(t => t.id === 't1').status
      console.log(JSON.stringify({ r, writes, status }))
    `
    const proc = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, AGENTISTICS_DIR: dir }, stdout: 'pipe', stderr: 'pipe' })
    const out = await new Response(proc.stdout).text()
    const err = await new Response(proc.stderr).text()
    if ((await proc.exited) !== 0) throw new Error(`script failed: ${err.trim().split('\n').slice(-8).join(' | ')}`)
    expect(JSON.parse(out.trim().split('\n').filter(Boolean).at(-1)!)).toEqual({ r: { ok: false, message: 'open:AC-T' }, writes: [], status: 'in_progress' })
  })

  test('cli-start.ts finishTask goes through finishTaskOnBoard with the criteria sentence (the wiring)', () => {
    const src = readFileSync(join(import.meta.dir, '..', 'cli-start.ts'), 'utf8')
    const body = src.slice(src.indexOf('async finishTask('), src.indexOf('async finishTask(') + 2000)
    expect(body).toContain('finishTaskOnBoard(task, done')
    expect(body).toContain('criteriaOpen: s.sessTaskCriteriaOpen')
    expect(body).not.toContain('writePreferences({ finishedTasks: next })\n      return')
  })
})
