/**
 * What the proof of 2.255.0 asked of S2: the worktree's credentials never reach the container (every family of
 * the mask list, untracked and ignored, against a REAL git), and a signalled launcher leaves no container behind
 * (against the fake docker, the launcher in a process of its own).
 */
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gitTestEnv } from '@agentistics/core/gitTestEnv'
import { worktreeEntries } from './docker-run'
import { maskMounts } from './masks'

setDefaultTimeout(60_000)
let dir: string, repo: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentistics-s2-proof-'))
  repo = join(dir, 'repo')
  mkdirSync(repo)
  git('init', '-q')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const git = (...args: string[]) => expect(spawnSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { env: gitTestEnv() }).status).toBe(0)
const put = (path: string, body = 'dummy\n') => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), body) }
const masked = () => {
  const w = worktreeEntries(repo)
  return maskMounts(repo, w.entries, { foreignDirs: w.foreignDirs })
}

const FILES = ['.env', '.env.local', '.npmrc', '.yarnrc.yml', '.pypirc', '.netrc', '.git-credentials', 'keys/x.pem', 'x.key', 'x.p12', 'id_rsa', 'id_ed25519', 'x.sealed', 'credentials.json', 'service-account-x.json']
// Names no name rule matches: only the DIRECTORY rule hides these.
const IN_DIRS = ['.ssh/config', '.aws/config', 'deploy/.ssh/known_hosts']

describe('credential masks over a real worktree (SPEC §5.2)', () => {
  for (const state of ['untracked', 'ignored'] as const) {
    test(`${state}: every file family becomes /dev/null and .ssh/.aws an empty read-only tmpfs`, () => {
      const all = [...FILES, ...IN_DIRS, '.ssh/id_rsa', '.aws/credentials']
      for (const f of all) put(f)
      put('normal.txt', 'hello\n')
      if (state === 'ignored') put('.gitignore', `${all.map(f => `/${f}`).join('\n')}\n`)
      const m = masked()
      for (const f of FILES) expect(m.mounts).toContainEqual({ type: 'bind', source: '/dev/null', target: `${repo}/${f}`, readonly: true })
      for (const d of ['.ssh', '.aws', 'deploy/.ssh']) expect(m.mounts).toContainEqual({ type: 'tmpfs', target: `${repo}/${d}`, readonly: true })
      expect(m.masked).not.toContain('normal.txt')
    })
  }

  test('a committed secret is repo content and stays visible', () => {
    put('.ssh/id_rsa'); put('id_ed25519')
    git('add', '-A'); git('commit', '-qm', 'init')
    expect(masked().masked).toEqual([])
  })
})

describe('a signalled launcher leaves no container (fake docker)', () => {
  const FAKE_TS = join(import.meta.dir, 'fake-docker.testing.ts')
  const run = (signalAt: object, extra: object = {}) => {
    const data = join(dir, 'data'), log = join(dir, 'docker.log'), state = join(dir, 'state.json'), fake = join(dir, 'docker')
    mkdirSync(data, { recursive: true })
    writeFileSync(state, JSON.stringify({ signalAt, ...extra }))
    writeFileSync(fake, `#!/bin/sh\nexec '${process.execPath}' '${FAKE_TS}' "$@"\n`, { mode: 0o755 })
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, AGENTISTICS_DOCKER_BIN: fake, AGENTISTICS_FAKE_DOCKER_LOG: log, AGENTISTICS_FAKE_DOCKER_STATE: state }
    const input = { command: ['sleep', '300'], cwd: repo, ttlSec: 600, dataDir: data, env }
    const r = spawnSync(process.execPath, [join(import.meta.dir, 'signal-launcher.testing.ts'), JSON.stringify(input)], { encoding: 'utf8', env: { ...gitTestEnv(), PATH: process.env.PATH }, timeout: 45_000 })
    const calls: string[][] = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []
    const st = JSON.parse(readFileSync(state, 'utf8'))
    const line = (r.stdout ?? '').split('\n').find(l => l.startsWith('OUTCOME '))
    return { r, calls, st, outcome: line ? JSON.parse(line.slice(8)) : null }
  }
  const idOf = (st: any, kind: string) => Object.entries(st.containers).find(([, c]: any) => c.argv[c.argv.indexOf('--name') + 1].includes(`-${kind}-`))?.[0]
  const removed = (calls: string[][], id: string) => calls.some(a => a[0] === 'rm' && a[1] === '-f' && a[2] === id)

  for (const stage of ['create', 'inspect'] as const) {
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
      test(`${signal} during docker ${stage}: never started, removed by id, volumes gone`, () => {
        const { calls, st, outcome, r } = run({ stage, signal })
        expect(r.signal).toBeNull()
        const id = idOf(st, 'cmd')!
        expect(removed(calls, id)).toBe(true)
        expect(calls.some(a => a[0] === 'start' && a.includes(id))).toBe(false)
        expect(Object.keys(st.volumes)).toEqual([])
        expect(outcome).toMatchObject({ ran: false, fallback: false, code: { SIGTERM: 143, SIGINT: 130, SIGHUP: 129 }[signal] })
      })
    }
  }

  test('SIGTERM while start -a has not begun the command: TERM, then gone', () => {
    const { calls, st, r } = run({ stage: 'start' })
    expect(r.signal).toBeNull()
    const id = idOf(st, 'cmd')!
    expect(calls.some(a => a[0] === 'kill' && a.includes('TERM') && a.includes(id))).toBe(true)
    expect(st.containers[id].gone).toBe(true) // its own `--rm`, or ours by id
    expect(Object.keys(st.volumes)).toEqual([])
  })

  test('a container `kill` calls not running is removed at once and the run reports the signal', () => {
    const { calls, st, outcome } = run({ stage: 'start' }, { notRunning: true })
    const id = idOf(st, 'cmd')!
    expect(removed(calls, id)).toBe(true)
    expect(calls.some(a => a[0] === 'kill' && a.length === 2)).toBe(false) // no second, delayed kill was needed
    expect(outcome).toMatchObject({ ran: true, code: 143 })
  })

  test('SIGTERM while a volume is being initialised: no command container, never the namespace fallback', () => {
    const { calls, outcome, r } = run({ stage: 'create', kind: 'init' })
    expect(r.signal).toBeNull()
    expect(outcome).toMatchObject({ ran: false, fallback: false, code: 143 })
    expect(calls.some(a => a[0] === 'create' && a.some(x => /-cmd-/.test(x)))).toBe(false)
  })
})

describe('agentop heavy --term-grace', () => {
  const job = async (flags: string[]) => {
    const ready = join(dir, 'ready'), cleaned = join(dir, 'cleaned')
    const script = 'trap \'sleep 0.5; echo ok > "$2"; exit 0\' TERM; echo > "$1"; sleep 30 & wait'
    const js = `const { runHeavy } = await import(${JSON.stringify(join(import.meta.dir, '..', 'resources', 'heavy-io.ts'))}); process.exit(await runHeavy(${JSON.stringify([...flags, '--', 'sh', '-c', script, 'job', ready, cleaned])}, () => {}, ${JSON.stringify(join(dir, 'state'))}, ${JSON.stringify(dir)}))`
    const child = Bun.spawn([process.execPath, '-e', js], { stdout: 'ignore', stderr: 'ignore' })
    for (const end = Date.now() + 20_000; !existsSync(ready) && Date.now() < end;) await Bun.sleep(25)
    child.kill('SIGTERM')
    return { code: await child.exited, cleaned: existsSync(cleaned) }
  }

  test.skipIf(process.platform !== 'linux' || !Bun.which('flock'))('the job gets TERM and finishes cleaning before heavy exits', async () => {
    expect(await job(['--term-grace'])).toEqual({ code: 143, cleaned: true })
  })

  test('the docker launcher is wrapped with it', () => {
    expect(readFileSync(join(import.meta.dir, '..', 'cli-run.ts'), 'utf8')).toContain("'heavy', '--term-grace', '--', ...launcher, 'run'")
  })
})
