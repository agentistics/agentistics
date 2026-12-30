/** DOCKER.AMBIENTES slice 0c — when a session's environment may end. Real git (a bare "remote", a linked worktree), no Docker. */
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitTestEnv } from '@agentistics/core/gitTestEnv'
import { worktreeTarget } from '../flows/host-ops'
import { treeState } from '../clean/clean-io'
import { emptySession, readLedger, withLedger, type SessionEntry } from '../docker-env/ledger'
import type { CleanupRecord } from './record'
import { cleanedNotice, cleanSession, deliveryOf, forgetWaiting, planSession, resolveSession, sweepSessions, type Delivery, type SessionCleanDeps } from './session'
import { readCleanups } from './store'
import { markWorktree } from './worktree-mark'

setDefaultTimeout(60_000)
const NOW = Date.parse('2026-12-29T12:00:00Z'), LONG_AGO = '2026-12-28T12:00:00Z'
const DEAD = { pid: 2 ** 22 - 3, start: 1, boot: null, ns: null }
let dir: string, data: string, repo: string, remote: string, wt: string, removals: string[], procs: string[] | null
let rows: any[], delivery: Record<string, Delivery>, forge: string, env: Record<string, string | undefined>, lsFails: boolean, hidden: number, dockerLog: string, dockerState: string

const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-C', cwd, ...a], { encoding: 'utf8', env: gitTestEnv({ PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' }) })
  if (r.status !== 0) throw new Error(r.stderr)
  return r.stdout
}
const commit = (cwd: string, name: string) => { writeFileSync(join(cwd, name), name); git(cwd, 'add', name); git(cwd, 'commit', '-qm', name) }
const deps = (): SessionCleanDeps => {
  const g = async (cwd: string, args: string[]) => args[0] === 'remote' ? forge : args[0] === 'ls-remote' && lsFails ? Promise.reject(new Error('no network')) : git(cwd, ...args)
  return {
    flag: true, env, now: NOW, dataDir: data,
    processes: async inside => procs && { live: procs.filter(inside).length, unreadable: hidden }, rows: async () => rows, git: g,
    target: id => worktreeTarget(id, { registry: async () => rows, git: g, procCwds: async () => procs }),
    delivery: async r => delivery[r.id] ?? { settled: false, handedBack: false },
    // Never the inherited environment: under a git hook GIT_DIR / GIT_INDEX_FILE name the outer checkout.
    tree: p => treeState(p, { env: gitTestEnv({ PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' }) }),
    removeWorktree: async (r, p) => { removals.push(p); try { git(r, 'worktree', 'remove', p); return [] } catch (e) { return [String(e)] } },
  }
}
const row = (over: object = {}) => ({ id: 'w1', cwd: wt, endedAt: LONG_AGO, parentSessionId: 'boss', subtaskId: 's-1', taskId: 't-1', repo: { repo: 'o/r', rootPath: repo, worktree: true }, ...over })
const codes = async (requested = false) => (await planSession('w1', requested, deps())).refusals.map(r => r.code)
const auto = { apply: true, requested: false }
const ledger = (sid: string, over: Partial<SessionEntry>) => withLedger(data, l => { l.sessions[sid] = { ...emptySession(false, LONG_AGO), ...over } as SessionEntry })

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'agentistics-session-')))
  data = join(dir, 'data'); repo = join(dir, 'repo'); remote = join(dir, 'remote.git'); wt = join(repo, '.worktrees', 'w1')
  mkdirSync(data); mkdirSync(repo)
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote); git(repo, 'init', '-q', '-b', 'main')
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n.env.local\n.worktrees/\n.husky/_/\n'); mkdirSync(join(repo, '.husky')); writeFileSync(join(repo, '.husky/pre-commit'), ''); git(repo, 'add', '.gitignore', '.husky'); commit(repo, 'a')
  git(repo, 'remote', 'add', 'origin', remote); git(repo, 'push', '-q', 'origin', 'main')
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/w1', wt); commit(wt, 'work'); git(wt, 'push', '-q', 'origin', 'feat/w1'); markWorktree(wt)
  rows = [row(), { id: 'boss', cwd: repo, repo: { rootPath: repo, worktree: false } }]
  delivery = { w1: { settled: true, handedBack: true } }
  removals = []; procs = []; hidden = 0; forge = 'https://github.com/o/r.git\n'; dockerLog = join(dir, 'docker.log'); dockerState = join(dir, 'state.json')
  // A fake Docker always: nothing here may ever reach the machine's own daemon.
  writeFileSync(join(dir, 'docker'), `#!/bin/sh\nexec '${process.execPath}' '${join(import.meta.dir, '../docker-env/fake-docker.testing.ts')}' "$@"\n`, { mode: 0o755 }); writeFileSync(dockerState, '{}')
  env = { PATH: process.env.PATH, HOME: dir, AGENTISTICS_DOCKER_BIN: join(dir, 'docker'), AGENTISTICS_FAKE_DOCKER_LOG: dockerLog, AGENTISTICS_FAKE_DOCKER_STATE: dockerState }; lsFails = false
  forgetWaiting()
})
const FLAG = process.env.AGENTISTICS_DOCKER_ENV
afterEach(() => { if (FLAG === undefined) delete process.env.AGENTISTICS_DOCKER_ENV; else process.env.AGENTISTICS_DOCKER_ENV = FLAG; rmSync(dir, { recursive: true, force: true }) })

describe('a delivered session', () => {
  test('its worktree goes, the branch stays, the record says each step', async () => {
    const r = await cleanSession('w1', auto, deps())
    expect(existsSync(wt)).toBe(false)
    expect(git(repo, 'branch', '--list', 'feat/w1')).toContain('feat/w1')
    const rec = readCleanups(data)[0]!
    expect(rec.id).toBe(r.cleaned[0]!.id)
    expect([rec.state, rec.target.id, rec.steps.find(s => s.id === 'worktree')!.state, rec.steps.find(s => s.id === 'volumes')!.state]).toEqual(['done', 'w1', 'done', 'skipped'])
  })
  test('a dry run, and any call inside a throwaway, removes nothing and writes nothing', async () => {
    expect((await cleanSession('w1', { apply: false, requested: true }, deps())).targets).toEqual([{ kind: 'worktree', path: wt }])
    env.AGENTISTICS_THROWAWAY = 'x'
    expect((await cleanSession('w1', auto, deps())).dryRun).toBe(true)
    expect((await sweepSessions({}, deps())).targets).toHaveLength(1)
    expect([existsSync(wt), removals.length, readCleanups(data).length]).toEqual([true, 0, 0])
  })
  test('the commit counts as saved through a pull request ref after the branch was deleted, or once merged', async () => {
    const head = git(wt, 'rev-parse', 'HEAD').trim()
    git(remote, 'update-ref', 'refs/pull/7/head', head); git(remote, 'update-ref', '-d', 'refs/heads/feat/w1')
    expect(await codes()).toEqual([])
    git(remote, 'update-ref', '-d', 'refs/pull/7/head')
    expect(await codes()).toEqual(['nao_enviado'])
    git(repo, 'merge', '-q', '--no-ff', '-m', 'm', 'feat/w1'); git(repo, 'push', '-q', 'origin', 'main')
    expect(await codes()).toEqual([])
  })
})

describe('never while the work is unfinished or unsaved', () => {
  const cases: [string, () => void, string][] = [
    ['still open', () => { rows[0] = row({ endedAt: undefined }) }, 'sessao_aberta'],
    ['uncommitted file', () => writeFileSync(join(wt, 'new'), 'x'), 'nao_commitado'],
    ['commit not pushed', () => commit(wt, 'later'), 'nao_enviado'],
    ['no forge remote', () => { forge = '/some/folder\n' }, 'sem_remoto'],
    ['remote does not answer', () => { lsFails = true }, 'remoto_inacessivel'],
    ['another open session inside', () => rows.push({ id: 'x', cwd: join(wt, 'node_modules') }), 'sessao_viva'],
    ['a process inside', () => { procs = [wt] }, 'processo_vivo'],
    ['processes unreadable', () => { procs = null }, 'processos_ilegiveis'],
    ['a process that could not be read', () => { hidden = 1 }, 'processos_ilegiveis'],
    ['locked worktree', () => git(repo, 'worktree', 'lock', wt), 'pasta_nao_verificada'],
  ]
  for (const [name, arrange, code] of cases) test(`${name} → ${code}, even when a person asks`, async () => {
    arrange()
    expect(await codes(true)).toEqual([code])
    const r = await cleanSession('w1', { apply: true, requested: true }, deps())
    expect([r.cleaned.length, r.kept[0]!.why.startsWith(code), existsSync(wt), removals.length]).toEqual([0, true, true, 0])
    // What stayed, and why, is in the history the screen reads.
    expect(readCleanups(data).map(x => [x.state, x.refusals[0]!.code, x.target.id])).toEqual([['refused', code, 'w1']])
  })
  test('the sweep also waits for the handback and for the session to settle; a person may ask sooner', async () => {
    delivery = {}
    expect(await codes()).toEqual(['sem_entrega'])
    expect(await codes(true)).toEqual([])
    delivery = { w1: { settled: true, handedBack: false } }
    rows[0] = row({ endedAt: new Date(NOW - 60_000).toISOString() })
    expect(await codes()).toEqual(['encerrada_agora'])
    expect(await codes(true)).toEqual([])
  })
  test('work that appears while cleaning keeps the worktree', async () => {
    const d = deps(), tree = d.tree
    let n = 0
    d.tree = async p => { if (n++ === 1) writeFileSync(join(wt, 'late'), 'x'); return tree(p) }
    const r = await cleanSession('w1', auto, d)
    expect([existsSync(wt), removals.length, r.cleaned[0]!.steps.find(s => s.id === 'worktree')!.state]).toEqual([true, 0, 'skipped'])
  })
})

describe('the worktree stays, with the reason', () => {
  const why = async () => { const p = await planSession('w1', true, deps()); expect(p.refusals).toEqual([]); expect(p.worktree).toBeNull(); return p.worktreeWhy }
  test('handed back but not published', async () => { delivery = { w1: { settled: false, handedBack: true } }; expect(await why()).toContain('not published') })
  test('another ended session of the folder has unfinished work', async () => { rows.push(row({ id: 'w2' })); expect(await why()).toContain('another session') })
  test('an ignored file no build brings back; a hook folder is not one', async () => {
    process.env.AGENTISTICS_DOCKER_ENV = '1'
    mkdirSync(join(wt, '.husky/_'), { recursive: true }); writeFileSync(join(wt, '.husky/_/h'), '')
    expect((await planSession('w1', true, deps())).worktree).not.toBeNull()
    writeFileSync(join(wt, '.env.local'), 'K=1'); expect(await why()).toContain('ignored')
  })
  test('a worktree somewhere a person chose', async () => {
    const other = join(dir, 'mine'); git(repo, 'worktree', 'move', wt, other); rows[0] = row({ cwd: other })
    expect(await why()).toContain('not in a folder')
  })
  test('one a person made by hand in the same place, for the same worker: kept by the sweep and on request, and said', async () => {
    const mine = join(repo, '.worktrees', 'mine'); git(repo, 'worktree', 'add', '-q', '-b', 'mine', mine)
    rows[0] = row({ cwd: mine }); mkdirSync(join(mine, 'node_modules')); writeFileSync(join(mine, 'node_modules/x'), '')
    expect(await why()).toContain('nothing proves agentistics made it')
    await sweepSessions({}, deps()); await cleanSession('w1', { apply: true, requested: true }, deps())
    expect([existsSync(join(mine, 'node_modules/x')), removals, readCleanups(data).map(r => [r.state, r.refusals[0]!.code])]).toEqual([true, [], [['refused', 'pasta_mantida']]])
  })
  test('the main checkout', async () => { rows[0] = row({ cwd: repo, repo: { rootPath: repo, worktree: false } }); expect(await why()).toContain('main checkout') })
})

describe('the sweep', () => {
  test('takes ended workers only, and does not ask the remote again for hours about one it kept', async () => {
    rows[0] = row({ parentSessionId: undefined })
    expect((await sweepSessions({}, deps())).targets).toEqual([])
    rows[0] = row(); commit(wt, 'later')
    expect((await sweepSessions({}, deps())).kept[0]!.why).toContain('nao_enviado')
    git(wt, 'push', '-q', 'origin', 'feat/w1')
    expect((await sweepSessions({}, deps())).targets).toEqual([])
    const later = deps(); later.now = NOW + 7 * 3_600_000
    expect((await sweepSessions({}, later)).cleaned).toHaveLength(1)
    expect(existsSync(wt)).toBe(false)
  })
  test('an environment of a forgotten session answers to its folder; a throwaway whose launcher died goes at once', async () => {
    rows = rows.slice(1)
    ledger('gone1', { root: wt }); ledger('run1', { perRun: true, owner: DEAD })
    writeFileSync(join(wt, 'new'), 'x')
    const r = await sweepSessions({ dryRun: true }, deps())
    expect(r.targets).toEqual([{ kind: 'docker', path: 'run1' }])
    expect(r.kept[0]).toEqual({ path: 'gone1', why: 'nao_commitado: its folder has uncommitted changes' })
    rmSync(join(wt, 'new'))
    expect((await sweepSessions({ dryRun: true }, deps())).targets.map(t => t.path)).toEqual(['run1', 'gone1'])
    rows.push({ id: 'live', cwd: wt })
    expect((await sweepSessions({ dryRun: true }, deps())).kept[0]!.why).toContain('sessao_viva')
  })
})

test('a delivery is the piece settled, or past the worker with this session\'s own handback', () => {
  const r = { id: 'w1', cwd: '', subtaskId: 's-1', taskId: 't-1', conversationId: 'c1' }
  const book = (status: string, comments: any[] = [], statuses?: any[]) => ({ tasks: [{ id: 't-1', status: 'done' }], subtasks: [{ id: 's-1', status }], comments, ...(statuses ? { statuses } : {}) })
  const said = { kind: 'handback', sessionId: 'c1', taskId: 't-1', subtaskId: 's-1' }
  expect(deliveryOf(r, book('done'))).toEqual({ settled: true, handedBack: false })
  expect(deliveryOf(r, book('pub', [], [{ id: 'pub', stage: 'published' }])).settled).toBe(true)
  expect(deliveryOf(r, book('in_review', [said]))).toEqual({ settled: false, handedBack: true })
  expect(deliveryOf(r, book('m', [said], [{ id: 'm', stage: 'merge' }])).handedBack).toBe(true)
  for (const [s, c] of [['in_progress', [said]], ['in_review', []], ['in_review', [{ ...said, sessionId: 'other' }]], ['in_review', [{ ...said, subtaskId: 's-2' }]], ['in_review', [{ ...said, kind: 'block' }]]] as const) expect(deliveryOf(r, book(s, [...c]))).toEqual({ settled: false, handedBack: false })
  expect(deliveryOf({ id: 'w1', cwd: '' }, book('done'))).toEqual({ settled: false, handedBack: false })
})

test('a session is named by id, conversation or a prefix only it has', () => {
  const rs = [{ id: 'abcdef12', cwd: '', conversationId: 'conv-1' }, { id: 'abcdef99', cwd: '' }]
  expect([resolveSession('conv-1', rs, []), resolveSession('abcdef1', rs, []), resolveSession('abcdef', rs, []), resolveSession('abc', [rs[0]!], []), resolveSession('ledger0', [], ['ledger01'])]).toEqual(['abcdef12', 'abcdef12', 'abcdef', 'abc', 'ledger01'])
})

test('only a finished SESSION cleanup becomes a notice, with what it freed', () => {
  const rec = { id: 'c1', target: { kind: 'session', id: 'w1', label: 'My work' }, state: 'done', steps: [{ id: 'cache', state: 'done', bytes: 5 }], snapshot: { path: '/x', files: 1, bytes: 1, verified: true }, refusals: [] } as never as CleanupRecord
  expect(cleanedNotice(rec)).toEqual({ type: 'success', code: 'env.cleaned', meta: { session: 'w1', name: 'My work', freed: 5, copy: true, record: 'c1' } })
  expect(cleanedNotice({ ...rec, snapshot: undefined })!.meta.copy).toBe(false)
  for (const over of [{ state: 'failed' as const }, { state: 'refused' as const }, { target: { kind: 'run' as const, id: 'r' } }]) expect(cleanedNotice({ ...rec, ...over })).toBeNull()
})

describe('the Docker environment of a folder that is not a worktree of its own', () => {
  const VOL = 'agentistics-x-scratch-w1'
  const calls = (): string[][] => existsSync(dockerLog) ? readFileSync(dockerLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []
  const removals_ = () => calls().filter(a => a[0] === 'rm' || a[0] === 'kill' || (a[0] === 'volume' && a[1] === 'rm'))
  const state = () => readLedger(data).sessions.w1!.state
  /** A ready environment with one volume, proven ours, that nothing ever ran in. */
  const docker = (root: string, sid = 'w1') => {
    ledger(sid, { state: 'pronto', root, volumes: [{ name: VOL, kind: 'scratch', attemptId: 'a', nonce: 'n', createdAfter: LONG_AGO }] })
    writeFileSync(dockerState, JSON.stringify({ volumes: { [VOL]: { createdAt: LONG_AGO, labels: { 'agentistics.install': readLedger(data).installId, 'agentistics.session': sid, 'agentistics.kind': 'scratch', 'agentistics.attempt': 'a' }, size: '1MB' } } }))
  }
  const main = () => { rows = [row({ cwd: repo, repo: { rootPath: repo, worktree: false } })]; docker(repo) }

  const held: [string, () => void, string][] = [
    ['uncommitted work', () => writeFileSync(join(repo, 'new'), 'x'), 'nao_commitado'],
    ['a commit that was not pushed', () => commit(repo, 'later'), 'nao_enviado'],
    ['another open session', () => { rows.push({ id: 'other', cwd: join(repo, 'packages') }) }, 'sessao_viva'],
    ['a process at work', () => { procs = [repo] }, 'processo_vivo'],
    ['a process that could not be read', () => { hidden = 1 }, 'processos_ilegiveis'],
  ]
  for (const [name, arrange, code] of held) test(`the main checkout with ${name}: refused, nothing of Docker goes`, async () => {
    main(); arrange()
    for (const o of [auto, { apply: true, requested: true }]) expect((await cleanSession('w1', o, deps())).kept[0]!.why).toStartWith(code)
    expect([removals_(), state(), readCleanups(data)[0]!.refusals[0]!.code]).toEqual([[], 'pronto', code])
  })
  test('the main checkout with everything saved: its Docker goes, the folder is never touched, not even an empty one we made', async () => {
    main(); mkdirSync(join(repo, 'node_modules')); withLedger(data, l => { l.sessions.w1!.mountpoints = [join(repo, 'node_modules')] })
    // Another agent's worktree below the checkout is another folder's business.
    rows.push({ id: 'other', cwd: wt }); procs = [wt]
    const r = await cleanSession('w1', auto, deps())
    expect([r.cleaned[0]!.state, state(), existsSync(join(repo, 'node_modules')), existsSync(wt), removals]).toEqual(['done', 'removido', true, true, []])
    expect(removals_()).toEqual([['volume', 'rm', VOL]])
  })
  test('made for another folder than the session\'s own: that folder is asked too', async () => {
    const other = join(repo, '.worktrees', 'w9'); git(repo, 'worktree', 'add', '-q', '-b', 'feat/w9', other); docker(other)
    commit(other, 'only-here')
    expect((await cleanSession('w1', auto, deps())).kept[0]!.why).toStartWith('nao_enviado')
    expect([removals_(), existsSync(wt)]).toEqual([[], true])
  })
  for (const registered of [true, false]) test(`the folder is gone (${registered ? 'registered' : 'forgotten'} session): what is left in Docker stays; with nothing left only the row closes`, async () => {
    git(repo, 'worktree', 'remove', '--force', wt); docker(wt)
    if (!registered) rows = []
    const go = () => cleanSession('w1', { apply: true, requested: true }, deps())
    expect((await go()).kept[0]!.why).toStartWith('pasta_ausente')
    const s = JSON.parse(readFileSync(dockerState, 'utf8')); writeFileSync(dockerState, JSON.stringify({ ...s, down: true }))
    expect((await go()).kept[0]!.why).toStartWith('docker_inacessivel')
    expect(state()).toBe('pronto')
    writeFileSync(dockerState, '{}')
    expect((await go()).cleaned).toEqual([])
    expect([state(), removals_()]).toEqual(['removido', []])
  })
  test('with docker-env off nothing is judged, recorded or removed', async () => {
    docker(wt); delivery = { w1: { settled: true, handedBack: true } }
    const off = { ...deps(), flag: false }
    for (const f of [() => cleanSession('w1', { apply: true, requested: true }, off), () => sweepSessions({}, off)]) expect(await f()).toEqual({ dryRun: true, targets: [], kept: [], cleaned: [] })
    expect([existsSync(wt), state(), calls(), readCleanups(data)]).toEqual([true, 'pronto', [], []])
  })
})
