import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * B.2 S1 — the CLI doors: `agentop task criteria <ref> list` prints the list and the §8.2 chips line (AC-16a, D-24), and
 * `agentop task deliver` over an open criterion names `criteria_open` and the keys instead of "No task matches" (AC-5/AC-20).
 */

const SESSIONS_DIR = import.meta.dir

async function run(body: string): Promise<{ code: number; out: string; err: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'agentop-criteria-cli-'))
  const script = `
    const cfg = await import(${JSON.stringify(join(SESSIONS_DIR, '..', 'config.ts'))})
    const { createTaskStore } = await import(${JSON.stringify(join(SESSIONS_DIR, 'task-store.ts'))})
    const { createSessionRegistry } = await import(${JSON.stringify(join(SESSIONS_DIR, 'registry.ts'))})
    const cli = await import(${JSON.stringify(join(SESSIONS_DIR, 'cli-task.ts'))})
    const store = createTaskStore(cfg.TASKS_FILE)
    const registry = createSessionRegistry(cfg.MANAGED_SESSIONS_FILE)
    const G = { principal: { kind: 'unattributed' } }
    await store.upsertTask({ id: 't1', title: 't1', status: 'in_progress', createdAt: 'x', updatedAt: 'x', criteria: [
      { id: 'ac-1', key: 'AC-1', text: 'released and verified', verify: { kind: 'manual' }, reqKeys: [], state: 'open', textHash: 'h' },
    ] }, G)
    await store.upsertSubtask({ id: 's1', taskId: 't1', title: 's1', status: 'in_progress', done: false, createdAt: 'x', updatedAt: 'x', criteria: [
      { id: 'ac-2', key: 'AC-2', text: 'print at 390', verify: { kind: 'print', ref: '390' }, reqKeys: [], state: 'open', textHash: 'h' },
      { id: 'ac-3', key: 'AC-3', text: 'tests pass', verify: { kind: 'test' }, reqKeys: [], state: 'met', met: { by: 'w', at: 'x', evidenceIds: ['e'] }, textHash: 'h' },
    ] }, G)
    await registry.add({ id: 'a', harness: 'claude', cwd: '/tmp/x', createdAt: 'x', taskId: 't1' })
    ${body}
  `
  const proc = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, AGENTISTICS_DIR: dir, AGENTOP_MANAGED_ID: '' }, stdout: 'pipe', stderr: 'pipe' })
  const out = await new Response(proc.stdout).text()
  const err = await new Response(proc.stderr).text()
  return { code: await proc.exited, out, err }
}

test('agentop task criteria <ref> list --subtask prints the chips line and one line per criterion', async () => {
  const r = await run(`process.exitCode = await cli.runTask(['criteria', 't1', 'list', '--subtask', 's1'])`)
  expect(r.code).toBe(0)
  expect(r.out).toContain('Critérios 1/2: AC-2 aberto (print) · AC-3 ✓')
  expect(r.out).toMatch(/AC-2\s+open\s+print:390\s+print at 390/)
})

test('agentop task criteria <ref> --json returns the door answer', async () => {
  const r = await run(`process.exitCode = await cli.runTask(['criteria', 't1', '--json'])`)
  expect(r.code).toBe(0)
  const body = JSON.parse(r.out)
  expect(body.ok).toBe(true)
  expect(body.criteria.map((c: any) => c.key)).toEqual(['AC-1'])
})

test('agentop task criteria refuses a worker-only act in words with the code (exit 1)', async () => {
  const r = await run(`process.exitCode = await cli.runTask(['criteria', 't1', 'waive', '--subtask', 's1', '--key', 'AC-2', '--reason', 'x'])`)
  expect(r.code).toBe(1)
  expect(r.err).toContain('waiver_not_allowed')
})

test('agentop task deliver over an open criterion says criteria_open and the keys (exit 1)', async () => {
  const r = await run(`process.exitCode = await cli.runTask(['deliver', 't1'])`)
  expect(r.code).toBe(1)
  expect(r.err).toContain('criteria_open')
  expect(r.err).toContain('AC-1')
  expect(r.err).toContain('AC-2')
  expect(r.err).not.toContain('No task matches')
})
