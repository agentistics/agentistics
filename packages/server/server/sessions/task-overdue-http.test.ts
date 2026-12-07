/**
 * OVERDUE.REACAO through the REAL `/api/tasks` (server booted in a child process with its own HOME and data dir): moving a
 * late date without a reason is a 422 carrying the code and the sentence; with `reason` forwarded it is accepted.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Subprocess } from 'bun'

const SERVER_INDEX = join(import.meta.dir, '..', 'index.ts')
const EX_TEMPFAIL = 75 // index.ts exits with this when its port is already in use

let root = ''
let base = ''
let proc: Subprocess | undefined

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'overdue-http-'))
  const home = join(root, 'home')
  const dir = join(home, '.agentistics')
  mkdirSync(dir, { recursive: true })
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(dir, 'preferences.json'), JSON.stringify({ archiveMode: 'off' }))
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, AGENTISTICS_DIR: dir, AGENTISTICS_ENGINE: '0', AGENTISTICS_EXPOSURE: 'local', SERVE_STATIC: '' }
  delete env.AGENTISTICS_FLOWS
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = 20000 + Math.floor(Math.random() * 20000)
    const child = Bun.spawn([process.execPath, SERVER_INDEX], { env: { ...env, PORT: String(port) }, stdout: 'ignore', stderr: 'ignore' })
    proc = child
    base = `http://127.0.0.1:${port}`
    const deadline = Date.now() + 40_000
    while (Date.now() < deadline && child.exitCode === null) {
      try { if ((await fetch(`${base}/api/health`)).ok) return } catch { /* not up yet */ }
      await Bun.sleep(200)
    }
    if (child.exitCode !== EX_TEMPFAIL) break
  }
  throw new Error('the server did not come up')
}, 60_000)

afterAll(async () => { proc?.kill(); await proc?.exited; rmSync(root, { recursive: true, force: true }) })

async function post(path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, 'sec-fetch-site': 'same-origin' }, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json() as Record<string, unknown> }
}

const idOf = (b: Record<string, unknown>) => (b.id ?? (b.task as { id?: string } | undefined)?.id) as string

describe('a late date through /api/tasks', () => {
  test('task and subtask: 422 with code and sentence without a reason, accepted with one', async () => {
    const task = idOf((await post('/api/tasks', { title: 'late-over-http', dueDate: '2020-01-01' })).body)
    expect(typeof task).toBe('string')
    const sub = idOf((await post(`/api/tasks/${task}/subtasks`, { title: 'piece', dueDate: '2020-01-01' })).body)
    expect(typeof sub).toBe('string')

    for (const [path, body] of [[`/api/tasks/${task}`, {}], [`/api/tasks/${task}/subtasks`, { id: sub }]] as const) {
      const refused = await post(path, { ...body, dueDate: '2099-01-01' })
      expect(refused.status).toBe(422)
      expect(refused.body.code).toBe('overdue_needs_reason')
      expect(String(refused.body.sentence)).toContain('`reason`')
      const accepted = await post(path, { ...body, dueDate: '2099-01-01', reason: 'waiting on the vendor' })
      expect(accepted.status).toBe(200)
      expect(accepted.body.ok).toBe(true)
    }
  }, 30_000)
})
