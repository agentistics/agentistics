/**
 * BENCH.FIX C7 (QA P2a) — `flow reconcile --board` as a person runs it: the real CLI over a throwaway data directory whose board
 * was never seeded. A seeding or migrating read would rewrite the book, so every board file must keep its exact bytes.
 */
import { expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newDelivery } from './machine'

test('flow reconcile --board reads the board without writing a byte of it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'c7-cli-'))
  try {
    const at = '2026-11-01T00:00:00.000Z'
    const piece = (id: string, status: string) => ({ id, taskId: 't1', title: id, status, createdAt: at, updatedAt: at })
    writeFileSync(join(dir, 'tasks.json'), JSON.stringify({ tasks: [piece('t1', 'in_progress')], subtasks: [piece('s1', 'in_review'), piece('s2', 'done')] }))
    const record = (id: string) => newDelivery({ subtaskId: id, taskId: 't1', at, phase: 'executando' })
    writeFileSync(join(dir, 'deliveries.json'), JSON.stringify({ version: 1, deliveries: { s1: record('s1'), s2: record('s2') } }))
    const board = () => readdirSync(dir).filter(n => n.startsWith('tasks')).sort().map(n => [n, readFileSync(join(dir, n), 'base64')])
    const before = board()

    const env: Record<string, string | undefined> = { ...process.env, HOME: dir, AGENTISTICS_DIR: dir, AGENTISTICS_FLOWS: '0' }
    delete env.AGENTOP_MANAGED_ID
    const run = Bun.spawn([process.execPath, join(import.meta.dir, '../../bin/cli.ts'), 'flow', 'reconcile', '--board', '--json'], { env, stdout: 'pipe', stderr: 'pipe' })
    const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited])

    expect({ code, err }).toMatchObject({ code: 0 })
    expect(JSON.parse(out)).toMatchObject({ executando: 2, move: { in_review: 1, done: 1 } })
    expect(board()).toEqual(before)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}, 60_000)
