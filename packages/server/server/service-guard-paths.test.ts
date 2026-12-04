/**
 * service-guard-paths.test.ts — E-PUB-1 r2: `harnessScope` binds EVERY way a session is opened:
 * a new start, a hand-off, resume, reopen of what fell, fork, back-to-structured and the host's
 * `spawnManaged` they all end in. Each runs in a child process booted with the runtime under test
 * (the profile is read from the environment at import).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type Outcome = Record<string, { ok: boolean; refused: boolean }>
let root = ''

async function run(runtime: 'edge' | 'full'): Promise<Outcome> {
  const home = join(root, runtime, 'home'), cwd = join(root, runtime, 'work')
  mkdirSync(join(home, '.agentistics'), { recursive: true }); mkdirSync(cwd, { recursive: true })
  const env: Record<string, string | undefined> = {
    ...process.env, HOME: home, AGENTISTICS_DIR: join(home, '.agentistics'), AGENTISTICS_ENGINE: '0',
    AGENTISTICS_RUNTIME: runtime, GUARD_CWD: cwd, PATH: '/usr/bin:/bin', TMUX_TMPDIR: join(root, runtime),
  }
  for (const k of ['AGENTISTICS_FLOWS', 'AGENTISTICS_EXPOSURE', 'AGENTISTICS_ALLOW_LOCAL_SHELL', 'TMUX', 'AGENTOP_MANAGED_ID']) delete env[k]
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, 'testing/service-guard-paths.fixture.ts')], { env, cwd: root, stdout: 'pipe', stderr: 'pipe' })
  const [text, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  await proc.exited
  const line = text.split('\n').find(l => l.startsWith('RESULT '))
  if (!line) throw new Error(`driver said nothing: ${err.slice(0, 800)}`)
  return JSON.parse(line.slice(7)) as Outcome
}

let edge: Outcome, full: Outcome
beforeAll(async () => { root = mkdtempSync(join(tmpdir(), 'guard-paths-')); edge = await run('edge'); full = await run('full') }, 120_000)
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

const PATHS = ['resume', 'backToStructured', 'fork', 'spawn', 'spawnManaged', 'handoff']

describe('edge: a harness outside the scope is refused on every path that opens a session', () => {
  for (const p of PATHS) {
    test(`claude:${p}`, () => { expect(edge[`claude:${p}`]).toEqual({ ok: false, refused: true }) })
  }
  test('claude:reopenFell (the fell group) refuses and reopens nothing', () => {
    expect(edge['claude:reopenFell']).toEqual({ ok: false, refused: true })
  })
})

describe('edge: hermes is never refused for scope', () => {
  for (const p of PATHS) {
    test(`hermes:${p}`, () => { expect(edge[`hermes:${p}`]!.refused).toBe(false) })
  }
})

describe('full: nothing is refused for scope', () => {
  for (const p of PATHS) {
    test(`claude:${p}`, () => { expect(full[`claude:${p}`]!.refused).toBe(false) })
  }
  test('claude:reopenFell', () => { expect(full['claude:reopenFell']!.refused).toBe(false) })
})
