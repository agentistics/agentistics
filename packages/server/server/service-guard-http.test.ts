/**
 * service-guard-http.test.ts — E-PUB-1 through a REAL server (child process, own HOME, data dir and
 * port) booted with `AGENTISTICS_RUNTIME=edge`. The assistant is the protocol fixture of
 * `testing/service-guard-preload.fixture.ts`; nothing contacts a provider.
 *
 * What it proves: every door that would start a process the edge may not run answers 403
 * `service_disabled` BEFORE the capability check, a start of another harness answers 403
 * `harness_out_of_scope`, and a start of hermes goes through. A control server on the `full`
 * runtime shows the same requests are not refused for a service reason there.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Subprocess } from 'bun'

const SERVER_INDEX = join(import.meta.dir, 'index.ts')
const EX_TEMPFAIL = 75
const BUN = process.execPath

interface Booted { base: string; proc: Subprocess; root: string; work: string }

/** A harness binary that answers `--version` and otherwise exits: only its presence on PATH matters here. */
const fixtureBin = `#!${BUN}
if (process.argv.includes('--version')) { console.log('0.0.0 (fixture)'); process.exit(0) }
process.exit(0)
`

async function boot(runtime: 'edge' | 'full'): Promise<Booted> {
  const root = mkdtempSync(join(tmpdir(), 'service-guard-'))
  const home = join(root, 'home'), data = join(home, '.agentistics'), bin = join(root, 'bin'), work = join(root, 'work'), tmux = join(root, 'tmux')
  for (const d of [data, join(home, '.claude'), bin, work, tmux]) mkdirSync(d, { recursive: true })
  writeFileSync(join(data, 'preferences.json'), JSON.stringify({ archiveMode: 'off' }))
  for (const name of ['claude', 'codex', 'hermes']) writeFileSync(join(bin, name), fixtureBin, { mode: 0o700 })
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = 20000 + Math.floor(Math.random() * 20000)
    const env: Record<string, string | undefined> = {
      ...process.env, HOME: home, AGENTISTICS_DIR: data, AGENTISTICS_ENGINE: '0', AGENTISTICS_RUNTIME: runtime,
      AGENTISTICS_TLS: '', AGENTISTICS_TRUST_PROXY: '', AGENTISTICS_ALLOWED_ORIGINS: '',
      SERVE_STATIC: '0', PORT: String(port), WEB_PORT: String(port), TMUX_TMPDIR: tmux, PATH: `${bin}:/usr/bin:/bin`,
      PUBLIC_CHAT_RECEIVED: join(root, 'received.txt'), PUBLIC_CHAT_WORK: work,
    }
    // The edge refuses a local exposure and a local shell; the full control runs as a local server.
    for (const k of ['AGENTISTICS_FLOWS', 'AGENTISTICS_EXPOSURE', 'AGENTISTICS_ALLOW_LOCAL_SHELL', 'TMUX', 'TMUX_PANE', 'AGENTOP_MANAGED_ID', 'CLAUDE_CONFIG_DIR', 'XDG_RUNTIME_DIR']) delete env[k]
    if (runtime === 'full') env.AGENTISTICS_EXPOSURE = 'local'
    const proc = Bun.spawn([BUN, '--preload', join(import.meta.dir, 'testing/service-guard-preload.fixture.ts'), SERVER_INDEX], { env, cwd: root, stdout: 'ignore', stderr: process.env.SG_DEBUG ? 'inherit' : 'ignore' })
    const base = `http://127.0.0.1:${port}`
    const deadline = Date.now() + 40_000
    while (Date.now() < deadline && proc.exitCode === null) {
      try { if ((await fetch(`${base}/api/health`)).ok) return { base, proc, root, work } } catch { /* not up yet */ }
      await Bun.sleep(200)
    }
    proc.kill()
    await proc.exited
    if (proc.exitCode !== EX_TEMPFAIL) break
  }
  rmSync(root, { recursive: true, force: true })
  throw new Error('the server did not come up')
}

async function shutdown(server: Booted) {
  server.proc.kill('SIGKILL')
  await server.proc.exited
  rmSync(server.root, { recursive: true, force: true })
}

let edge: Booted | undefined
let full: Booted | undefined
beforeAll(async () => { edge = await boot('edge'); full = await boot('full') }, 120_000)
afterAll(async () => { if (edge) await shutdown(edge); if (full) await shutdown(full) })

const post = (s: Booted, path: string, body: unknown) =>
  fetch(`${s.base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const refusal = async (res: Response) => {
  expect(res.status).toBe(403)
  return await res.json() as { error: string; service?: string; harness?: string; profile?: string }
}

describe('edge: every service route answers 403 service_disabled', () => {
  const GETS: Array<[string, string]> = [
    ['/api/browser/status', 'browser'],
    ['/api/browser/never-written-yet', 'browser'],
    ['/api/shell/list', 'terminals'],
    ['/api/fleet/stream?id=x', 'terminals'],
    ['/api/fleet/input?id=x', 'terminals'],
    ['/api/fleet/attach?id=x', 'terminals'],
    ['/api/chat-harnesses', 'foreignHarnesses'],
    ['/api/claude-sessions', 'foreignHarnesses'],
    ['/api/nay-sessions/never-written-yet', 'foreignHarnesses'],
    ['/api/projects-list', 'foreignHarnesses'],
    ['/api/plan-limits', 'foreignHarnesses'],
    ['/api/clean/job', 'housekeeping'],
  ]
  for (const [path, service] of GETS) {
    test(`GET ${path}`, async () => {
      expect(await refusal(await fetch(`${edge!.base}${path}`))).toEqual({ error: 'service_disabled', service, profile: 'edge' })
    })
  }
  const POSTS: Array<[string, string]> = [
    ['/api/browser/session/navigate', 'browser'],
    ['/api/shell/open', 'terminals'],
    ['/api/fleet/resize', 'terminals'],
    ['/api/exec', 'terminals'],
    ['/api/chat-tty', 'foreignHarnesses'],
    ['/api/journal/import', 'foreignHarnesses'],
    ['/api/fleet/transcribe', 'stt'],
    ['/api/clean/apply', 'housekeeping'],
    ['/api/upgrade', 'updateCheck'],
  ]
  for (const [path, service] of POSTS) {
    test(`POST ${path}`, async () => {
      expect(await refusal(await post(edge!, path, { id: 'x' }))).toEqual({ error: 'service_disabled', service, profile: 'edge' })
    })
  }

  test('the terminal socket is refused before any upgrade (WS /api/fleet/input, /api/shell/input, /api/browser/input)', async () => {
    for (const path of ['/api/fleet/input', '/api/shell/input', '/api/browser/input']) {
      const res = await fetch(`${edge!.base}${path}?id=x`, { headers: { Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', Origin: edge!.base } })
      expect({ path, status: res.status, error: (await res.json() as { error: string }).error }).toEqual({ path, status: 403, error: 'service_disabled' })
    }
  })

  test('the edge keeps the chat doors and the orchestration answering', async () => {
    for (const path of ['/api/health', '/api/fleet', '/api/fleet/closed', '/api/session', '/api/tasks']) {
      const res = await fetch(`${edge!.base}${path}`)
      expect({ path, refused: res.status === 403 && (await res.clone().text()).includes('service_disabled') }).toEqual({ path, refused: false })
    }
  })
})

describe('edge: a start is scoped to the harness list', () => {
  test('/api/fleet/new {harness:"claude"} → 403 harness_out_of_scope', async () => {
    expect(await refusal(await post(edge!, '/api/fleet/new', { harness: 'claude', cwd: edge!.work })))
      .toEqual({ error: 'harness_out_of_scope', harness: 'claude', profile: 'edge' })
  })
  test('/api/fleet/new {harness:"codex"} → 403 harness_out_of_scope', async () => {
    expect((await refusal(await post(edge!, '/api/fleet/new', { harness: 'codex', cwd: edge!.work }))).error).toBe('harness_out_of_scope')
  })
  test('/api/fleet/nay → 403 harness_out_of_scope (the default is claude)', async () => {
    expect((await refusal(await post(edge!, '/api/fleet/nay', {}))).error).toBe('harness_out_of_scope')
    expect((await refusal(await post(edge!, '/api/fleet/nay', { harness: 'codex' }))).error).toBe('harness_out_of_scope')
  })
  test('/api/fleet/new {harness:"hermes"} → 200 and a session id', async () => {
    const res = await post(edge!, '/api/fleet/new', { harness: 'hermes', cwd: edge!.work })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true })
  }, 60_000)
})

describe('full: the same requests are not refused for a service reason', () => {
  test('no route of the table answers service_disabled or harness_out_of_scope', async () => {
    for (const path of ['/api/chat-harnesses', '/api/fleet/stream?id=x', '/api/shell/list', '/api/browser/status']) {
      const res = await fetch(`${full!.base}${path}`)
      const text = await res.text()
      expect({ path, text: /service_disabled|harness_out_of_scope/.test(text) }).toEqual({ path, text: false })
    }
    const res = await post(full!, '/api/fleet/new', { harness: 'codex', cwd: full!.work })
    expect(await res.text()).not.toContain('harness_out_of_scope')
  }, 60_000)
})
