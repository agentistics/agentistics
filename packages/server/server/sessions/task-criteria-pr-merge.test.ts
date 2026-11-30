import { expect, test } from 'bun:test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * B.2 S1 — QA S2: the PRODUCTION wiring of the pr_merge criteria gate (AC-24). `service.test.ts` proves the gate with a
 * fake `criteria` dependency; this proves the host actually hands the real one to the service: `deliveryDeps()` (what
 * `deliveryService()` builds from) carries `criteria.pending`, and it reads THIS board's open criteria of the piece.
 * Dropping the binding in `delivery/host.ts` fails here.
 */

const SERVER = join(import.meta.dir, '..')

async function run(body: string): Promise<any> {
  const dir = await mkdtemp(join(tmpdir(), 'agentop-criteria-prmerge-'))
  const script = `
    const cfg = await import(${JSON.stringify(join(SERVER, 'config.ts'))})
    const { createTaskStore } = await import(${JSON.stringify(join(SERVER, 'sessions', 'task-store.ts'))})
    const { createDeliveryStore } = await import(${JSON.stringify(join(SERVER, 'delivery', 'store.ts'))})
    const host = await import(${JSON.stringify(join(SERVER, 'delivery', 'host.ts'))})
    const store = createTaskStore(cfg.TASKS_FILE)
    const G = { principal: { kind: 'unattributed' } }
    const crit = (key, state, kind) => ({ id: 'ac-' + key, key, text: key + ' holds', verify: { kind }, reqKeys: [], state, textHash: 'h' })
    ${body}
  `
  const proc = Bun.spawn([process.execPath, '-e', script], { env: { ...process.env, AGENTISTICS_DIR: dir }, stdout: 'pipe', stderr: 'pipe' })
  const out = await new Response(proc.stdout).text()
  const err = await new Response(proc.stderr).text()
  if ((await proc.exited) !== 0) throw new Error(`script failed: ${err.trim().split('\n').slice(-8).join(' | ')}`)
  return JSON.parse(out.trim().split('\n').filter(Boolean).at(-1) ?? '{}')
}

test('QA S2: deliveryDeps() wires criteria.pending to the board — the open keys of the piece, none for a piece with all met', async () => {
  const out = await run(`
    await store.upsertTask({ id: 't1', title: 't1', status: 'in_progress', createdAt: 'x', updatedAt: 'x' }, G)
    await store.upsertSubtask({ id: 's1', taskId: 't1', title: 's1', status: 'in_progress', done: false, createdAt: 'x', updatedAt: 'x',
      criteria: [crit('AC-1', 'met', 'manual'), crit('AC-2', 'open', 'print'), crit('AC-3', 'failed', 'manual')] }, G)
    await store.upsertSubtask({ id: 's2', taskId: 't1', title: 's2', status: 'in_progress', done: false, createdAt: 'x', updatedAt: 'x',
      criteria: [crit('AC-4', 'waived', 'manual')] }, G)
    const deps = host.deliveryDeps({ store: createDeliveryStore(cfg.TASKS_FILE + '.deliveries.json') })
    const wired = typeof deps.criteria?.pending === 'function'
    const s1 = wired ? (await deps.criteria.pending('s1')).map(c => c.key) : null
    const s2 = wired ? (await deps.criteria.pending('s2')).map(c => c.key) : null
    console.log(JSON.stringify({ wired, s1, s2 }))
  `)
  expect(out).toEqual({ wired: true, s1: ['AC-2', 'AC-3'], s2: [] })
})
