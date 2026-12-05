/**
 * VM-EDGE 3.2 (QA r2 finding 5): the exposure profile is the floor of two host acts even when a caller
 * forgets the `localShell` flag. `CAPS` is fixed at module load, so each case runs in a child process with
 * its own HOME/data dir and a real `AGENTISTICS_EXPOSURE`, and passes NO access flag at all:
 *
 * - kill: the owed hand-off relay must not be typed into a TERMINAL successor on `public`;
 * - resume: the takeover must not signal the host process that holds the conversation on `public`.
 *
 * The `local` runs are the controls: the same setup does act there, so the `public` result is the guard's.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const roots: string[] = []
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

const mod = (path: string) => JSON.stringify(join(import.meta.dir, path))

function run(exposure: 'public' | 'local', script: string): Record<string, unknown> {
  const root = mkdtempSync(join(tmpdir(), 'public-floor-'))
  roots.push(root)
  const home = join(root, 'home'), bin = join(root, 'bin')
  mkdirSync(join(home, '.agentistics'), { recursive: true })
  mkdirSync(bin)
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexit 0\n')
  chmodSync(join(bin, 'claude'), 0o755)
  const env: Record<string, string | undefined> = {
    ...process.env, HOME: home, AGENTISTICS_DIR: join(home, '.agentistics'), AGENTISTICS_ENGINE: '0',
    AGENTISTICS_EXPOSURE: exposure, AGENTISTICS_ALLOW_LOCAL_SHELL: '1', PATH: `${bin}:/usr/bin:/bin`,
  }
  for (const k of ['AGENTISTICS_FLOWS', 'TMUX', 'TMUX_PANE', 'AGENTOP_MANAGED_ID', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']) delete env[k]
  const out = Bun.spawnSync([process.execPath, '-e', script], { env, cwd: root, stdout: 'pipe', stderr: 'pipe' })
  const line = new TextDecoder().decode(out.stdout).split('\n').find(l => l.startsWith('RESULT '))
  if (!line) throw new Error(`no result: ${new TextDecoder().decode(out.stderr).slice(-2000)}`)
  return JSON.parse(line.slice('RESULT '.length)) as Record<string, unknown>
}

const killScript = `
  import { mkdir, writeFile } from 'node:fs/promises'
  import { join } from 'node:path'
  import { CODEX_SESSIONS_DIR } from ${mod('../config')}
  import { createControlHost } from ${mod('../cli-start')}
  import { writePreferences } from ${mod('../preferences')}
  import { __setSessionBackendForTest } from ${mod('./index')}
  import { addSession } from ${mod('./registry')}
  import { __setHoldObserverForTest } from ${mod('./hold-guard')}

  // Same seam as scripts/test-preload.ts: a 'bun -e' child gets no preload, and must never ask the
  // developer's real server (PORT 47291) whether anything holds 'pred'.
  __setHoldObserverForTest(async () => ({ state: 'none' }))

  const conversationId = '44444444-4444-4444-8444-444444444444'
  const at = new Date(Date.now() - 60_000).toISOString()
  const dir = join(CODEX_SESSIONS_DIR, '2026', '12', '03')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'rollout-2026-12-03T00-00-00-' + conversationId + '.jsonl'), JSON.stringify({ timestamp: new Date().toISOString(), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'pending owner message' }] } }) + '\\n')
  const row = { id: 'pred', harness: 'codex', cwd: '/tmp', conversationId, createdAt: at, handoffTo: 'succ', handoffRelayedAt: at }
  await addSession(row as never)
  await addSession({ ...row, id: 'succ', conversationId: undefined, handoffTo: undefined } as never)
  await writePreferences({ chatEnabled: true })
  const sent: string[] = [], killed: string[] = []
  __setSessionBackendForTest({ id: 'tmux', unavailable: async () => undefined, list: async () => [{ id: 'succ', alive: true }], isStructured: () => false, capture: async () => [], sendText: async (_: string, text: string) => { sent.push(text); return true }, kill: async (s: string) => { killed.push(s); return true } } as never)
  const host = createControlHost('en', { suspend: async fn => fn() })
  const out = await host.killSession!('pred', true, 'final')
  console.log('RESULT ' + JSON.stringify({ ok: out.ok, sent: sent.length, killed }))
  process.exit(0)
`

const resumeScript = `
  import { randomUUID } from 'node:crypto'
  import { createControlHost } from ${mod('../cli-start')}
  import { __setHarnessAgentsReaderForTest } from ${mod('./harness-agents-io')}
  import { __setSessionBackendForTest } from ${mod('./index')}
  import { __setSpawnBudgetForTest } from ${mod('./memory-probe')}

  __setSessionBackendForTest({ id: 'tmux', unavailable: async () => undefined, spawn: async () => {}, list: async () => [], capture: async () => [], kill: async () => true, attachCommand: () => [], detachHint: async () => 'test' } as never)
  __setSpawnBudgetForTest({ value: null })
  const holder = Bun.spawn(['sleep', '60'], { stdout: 'ignore', stderr: 'ignore' })
  const conversationId = randomUUID()
  __setHarnessAgentsReaderForTest(async () => [{ sessionId: conversationId, pid: holder.pid, name: 'owner-terminal' }] as never)
  const out = await createControlHost('en', { async suspend() { throw new Error('no terminal') } }).resumeSession!({
    sessionId: conversationId, harness: 'claude', cwd: process.cwd(), label: 'x', attach: false, origin: 'web',
  })
  let alive = true
  try { process.kill(holder.pid, 0) } catch { alive = false }
  holder.kill()
  await holder.exited
  console.log('RESULT ' + JSON.stringify({ ok: out.ok, message: out.message, alive }))
  process.exit(0)
`

describe('kill without an access flag', () => {
  test('public: nothing is typed into a terminal successor', () => {
    expect(run('public', killScript)).toEqual({ ok: true, sent: 0, killed: ['pred'] })
  }, 60_000)
  test('control, local: the same relay is typed', () => {
    expect(run('local', killScript)).toEqual({ ok: true, sent: 1, killed: ['pred'] })
  }, 60_000)
})

describe('resume without the localShell flag', () => {
  test('public: refused with the takeover sentence, the holder stays alive', () => {
    const out = run('public', resumeScript)
    expect(out.ok).toBe(false)
    expect(out.message).toContain('machine that hosts this server')
    expect(out.alive).toBe(true)
  }, 60_000)
  test('control, local: the takeover path is not this refusal', () => {
    expect(String(run('local', resumeScript).message)).not.toContain('machine that hosts this server')
  }, 60_000)
})
