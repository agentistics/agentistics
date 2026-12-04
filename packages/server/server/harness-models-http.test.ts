/**
 * harness-models-http.test.ts — the REAL route (a server child process with its own HOME and data
 * dir, random port): a catalog is read from the asked account's root, never from another's.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Subprocess } from 'bun'

const root = mkdtempSync(join(tmpdir(), 'harness-models-http-'))
const home = join(root, 'home')
const data = join(home, '.agentistics')
const port = 20000 + Math.floor(Math.random() * 20000)
let server: Subprocess | null = null

const codexRoot = (name: string, slug: string): string => {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'models_cache.json'), JSON.stringify({ models: [{ slug, visibility: 'list' }] }))
  return dir
}

beforeAll(async () => {
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'preferences.json'), JSON.stringify({ archiveMode: 'off' }))
  codexRoot('home/.codex', 'default-root-model')
  const a = codexRoot('a', 'only-in-a')
  const b = codexRoot('b', 'only-in-b')
  const account = (id: string, accountRoot: string | null, firstSeen: number) => ({
    id, harness: 'codex', key: id, label: id, root: accountRoot, available: true, firstSeen, lastSeen: firstSeen,
  })
  writeFileSync(join(data, 'accounts.json'), JSON.stringify({
    version: 2,
    accounts: [account('acc_a', a, 1), account('acc_b', b, 2), account('acc_out', null, 3)],
    bindings: { [`codex:${a}`]: 'acc_a', [`codex:${b}`]: 'acc_b' },
    segments: {},
    aliases: { acc_merged: 'acc_b' },
  }))
  const env: Record<string, string | undefined> = {
    ...process.env, HOME: home, AGENTISTICS_DIR: data, AGENTISTICS_ENGINE: '0', AGENTISTICS_EXPOSURE: 'local',
    SERVE_STATIC: '0', PORT: String(port), WEB_PORT: String(port),
  }
  for (const k of ['AGENTISTICS_FLOWS', 'TMUX', 'TMUX_PANE', 'AGENTOP_MANAGED_ID', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CODEX_DIR', 'XDG_RUNTIME_DIR']) delete env[k]
  server = Bun.spawn([process.execPath, join(import.meta.dir, 'index.ts')], { env, cwd: root, stdout: 'ignore', stderr: 'ignore' })
  const deadline = Date.now() + 40_000
  while (Date.now() < deadline && server.exitCode === null) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return } catch { /* not up yet */ }
    await Bun.sleep(200)
  }
  throw new Error('server did not come up')
}, 60_000)

afterAll(async () => {
  server?.kill('SIGKILL')
  await server?.exited
  rmSync(root, { recursive: true, force: true })
})

const get = async (path: string) => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`)
  return { status: res.status, body: await res.json() as { error?: string; account?: string | null; models?: { id: string }[]; harnesses?: { id: string; models?: { id: string }[] }[] } }
}
const ids = (models: { id: string }[] | undefined) => (models ?? []).map(m => m.id)

describe('GET /api/fleet/harness-models', () => {
  test('each account reads its own root', async () => {
    const a = await get('/api/fleet/harness-models?harness=codex&account=acc_a')
    const b = await get('/api/fleet/harness-models?harness=codex&account=acc_b')
    expect(ids(a.body.models)).toEqual(['only-in-a'])
    expect(ids(b.body.models)).toEqual(['only-in-b'])
    expect(b.body.account).toBe('acc_b')
  }, 30_000)

  test('a signed-out account is refused, never answered with the default root', async () => {
    const out = await get('/api/fleet/harness-models?harness=codex&account=acc_out')
    expect(out.status).toBe(409)
    expect(out.body.error).toBe('account_signed_out')
    expect(out.body.models).toBeUndefined()
    const wizard = await get('/api/fleet/new?harness=codex&account=acc_out')
    expect(wizard.status).toBe(409)
  }, 30_000)

  test('the old id of a merged account is the account it was merged into', async () => {
    const merged = await get('/api/fleet/harness-models?harness=codex&account=acc_merged')
    expect(merged.status).toBe(200)
    expect(ids(merged.body.models)).toEqual(['only-in-b'])
    expect(merged.body.account).toBe('acc_b')
  }, 30_000)

  test('account=default is the harness default root, not the router pick for a new session', async () => {
    const dflt = await get('/api/fleet/harness-models?harness=codex&account=default')
    expect(ids(dflt.body.models)).toEqual(['default-root-model'])
    expect(dflt.body.account).toBeNull()
  }, 30_000)

  test('/api/fleet/new reads the asked account for that harness', async () => {
    const wizard = await get('/api/fleet/new?harness=codex&account=acc_b')
    expect(ids(wizard.body.harnesses?.find(h => h.id === 'codex')?.models)).toEqual(['only-in-b'])
  }, 30_000)
})
