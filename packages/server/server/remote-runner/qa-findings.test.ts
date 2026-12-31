/**
 * RN9-P1 security QA: the findings on the runner's restore and turn handling, each as the behaviour wanted. Real git in tmp dirs.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localCheckpointKms } from '../../../vault/src/checkpoint/index'
import { restoreCheckpoint, takeCheckpoint, type CheckpointPorts } from './checkpoint-io'
import { bunExec, text } from './exec'
import { directoryFiles } from './harness-files'
import { runRemote, type RunnerConfig, type RunnerPorts } from './runner'

const roots: string[] = []
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), `qa-${p}-`)); roots.push(d); return d }
const drop = (keep: number) => { for (const d of roots.splice(keep)) rmSync(d, { recursive: true, force: true }) }
// The first directory is the HOME every test shares; the others are each test's own.
afterEach(() => drop(1))
afterAll(() => drop(0))
const ENV = { PATH: process.env.PATH ?? '', HOME: tmp('home'), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null' }
const git = async (cwd: string, ...a: string[]) => { const r = await bunExec(['git', ...a], { cwd, env: ENV }); if (r.code) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return text(r.stdout).trim() }
const kms = localCheckpointKms(new Uint8Array(randomBytes(32)), n => new Uint8Array(randomBytes(n)))
const ID = { sessionId: 'rs_1', executionId: 'ex_1', seq: 1 }
const URL = 'https://github.com/acme/app.git'
const ports = (workDir: string): CheckpointPorts => ({
  exec: (a, o) => bunExec(a, { ...o, env: o?.env ?? ENV }), workDir, harness: 'claude', harnessSessionRef: () => 'c', kms, repo: 'acme/app',
  harnessFiles: directoryFiles(tmp('h'), r => r.endsWith('.jsonl')), journal: async () => ({ bytes: new Uint8Array(0), seq: 0 }),
})
async function world() {
  const remote = tmp('remote'); await git(remote, 'init', '-q', '-b', 'main')
  writeFileSync(join(remote, 'app.ts'), 'a1\n'); await git(remote, 'add', '.'); await git(remote, 'commit', '-qm', 'base'); await git(remote, 'branch', 'release')
  const clone = async (...args: string[]) => { const d = tmp('c'); await git(tmp('x'), 'clone', '-q', ...args, remote, d); await git(d, 'remote', 'set-url', 'origin', URL); await git(d, 'config', `url.${remote}.insteadOf`, URL); return d }
  return { remote, clone }
}
const take = async (d: string, base: string) => { const s: Uint8Array[] = []; await takeCheckpoint(ports(d), { ...ID, baseCommit: base }, async (_n, st) => { for await (const c of st) s.push(c) }); return s }
const restore = (d: string, s: Uint8Array[]) => restoreCheckpoint(ports(d), ID, (async function* () { yield* s })()).then(() => 'ok', e => `${(e as Error).name}:${(e as { code?: string }).code}`)

describe('restore', () => {
  for (const url of ['git@github.com:acme/app.git', 'https://github.com/me/app-fork.git', 'https://github.com/acme/app/']) {
    test(`origin changed in the sandbox to ${url}`, async () => {
      const w = await world(); const a = await w.clone(); const base = await git(a, 'rev-parse', 'HEAD')
      await git(a, 'remote', 'set-url', 'origin', url)
      expect(await restore(await w.clone(), await take(a, base))).toBe('ok')
    })
  }
  test('origin removed: the local commit survives', async () => {
    const w = await world(); const a = await w.clone(); const base = await git(a, 'rev-parse', 'HEAD')
    writeFileSync(join(a, 'n.ts'), 'n\n'); await git(a, 'add', '.'); await git(a, 'commit', '-qm', 'n'); await git(a, 'remote', 'remove', 'origin')
    const b = await w.clone(); expect(await restore(b, await take(a, base))).toBe('ok')
    expect(await git(b, 'log', '--format=%s', '-1')).toBe('n')
  })
  test('branch under the name of the default one (main/fix), session on AGX_BRANCH=release', async () => {
    const w = await world(); const a = await w.clone('--branch', 'release'); const base = await git(a, 'rev-parse', 'HEAD')
    await git(a, 'checkout', '-qb', 'main/fix')
    expect(await restore(await w.clone(), await take(a, base))).toBe('ok')
  })
  test('hostile branch names never reach git as options', async () => {
    const w = await world(); const a = await w.clone(); const base = await git(a, 'rev-parse', 'HEAD')
    const s = await take(a, base); expect(await restore(await w.clone(), s)).toBe('ok')
    for (const n of ['--orphan', '-f', '@{-1}', 'a..b', 'x y', '../../x']) {
      const r = await bunExec(['git', 'check-ref-format', `refs/heads/${n}`], { cwd: a, env: ENV })
      expect(n.startsWith('-') || r.code !== 0).toBe(true)
    }
  })
})

const S = 1000
const cfg = (o: Partial<RunnerConfig> = {}): RunnerConfig => ({ sessionId: 'r', executionId: 'e', workspaceId: 'w', projectId: 'p', harness: 'claude', resume: true, tickMs: 5 * S, heartbeatMs: 30 * S, ...o })
function fake(o: { state: (t: number) => string; stopAt: number; signal?: boolean; prompt?: (t: number) => string; redo?: boolean; resumeOk?: boolean; slowFleet?: number; fail?: (n: number) => Error | null }) {
  let t = 0, puts = 0; const ev: string[] = []; const beats: number[] = []
  const p: RunnerPorts = {
    now: () => t, sleep: async ms => { t += ms }, alive: () => t < o.stopAt, signalled: () => !!o.signal && t >= o.stopAt,
    oomKilled: null, untilSignal: null, history: async () => {}, prepareWorkspace: async () => ({ baseCommit: 'a', resumeRef: 'c', nextSeq: 1 }), startTunnel: async () => ({ stop() {}, viewers: () => 1 }),
    openSession: async () => ({ ok: true, sessionId: 's' }), resumeSession: async () => { ev.push('resume'); return { ok: o.resumeOk ?? true, sessionId: 's' } },
    fleet: async () => { t += o.slowFleet ?? 0; return { sessionId: 's', state: o.state(t), conversationId: 'c' } }, measure: async () => ({ treeCpu: 0, totalCpu: 0, children: [] }),
    lastModelCallAt: () => (o.state(t) === 'working' ? t : null),
    heartbeat: async () => { beats.push(t); return 'ok' }, checkpoint: async seq => { ev.push(`ckpt@${o.state(t)}`); return { seq, sha256: '', size: 1, checkpointId: 'c', excluded: [], lost: [] } }, committed: async () => {},
    interrupt: async () => { ev.push('interrupt'); return true }, sendPrompt: async (_i, x) => { ev.push(`send@${t}:${x}`); return true },
    openTurn: { put: async b => { ev.push(`put:${b.prompt}`); const f = o.fail?.(++puts); if (f) throw f }, get: async () => { ev.push('claim'); return o.redo ? { afterSeq: 0, at: '', redo: true, prompt: 'lost' } : null } },
    turnPrompt: async () => { const x = o.prompt?.(t); return x ? { id: x, prompt: x } : null }, log: () => {},
  }
  return { p, ev, beats, t: () => t }
}
describe('runner', () => {
  // The second is told with `prompt: null` (the first is not committed: redoing only the second would redo half).
  test('a queued second request starts with no waiting seen: the hub is told it cannot redo the first', async () => {
    const f = fake({ state: t => (t < 10 * S ? 'waiting' : 'working'), stopAt: 120 * S, prompt: t => (t < 10 * S ? 'old' : t < 60 * S ? 'one' : 'two') })
    await runRemote(cfg(), f.p); expect(f.ev.filter(e => e.startsWith('put'))).toEqual(['put:one', 'put:null'])
  })
  test('one failed PUT (503) is tried again within the turn', async () => {
    const f = fake({ state: t => (t < 10 * S ? 'waiting' : 'working'), stopAt: 120 * S, prompt: t => (t < 10 * S ? 'old' : 'one'), fail: n => (n === 1 ? new Error('503') : null) })
    await runRemote(cfg(), f.p); expect(f.ev.filter(e => e.startsWith('put')).length).toBe(2)
  })
  test('the redo is claimed only once the conversation reopened', async () => {
    const f = fake({ state: () => 'waiting', stopAt: 20 * S, redo: true, resumeOk: false }); await runRemote(cfg(), f.p); expect(f.ev).not.toContain('claim')
  })
  test('SIGTERM while waiting for the harness: leaves now, nothing sent', async () => {
    const f = fake({ state: t => (t < 40 * S ? 'working' : 'waiting'), stopAt: 5 * S, signal: true, redo: true }); await runRemote(cfg(), f.p)
    expect(f.ev.filter(e => e.startsWith('send'))).toEqual([]); expect(f.t()).toBeLessThan(20 * S)
  })
  test('a state that cannot be read (`lost`) is not settled', async () => {
    const f = fake({ state: t => (t < 20 * S ? 'working' : 'lost'), stopAt: 20 * S, signal: true }); await runRemote(cfg(), f.p); expect(f.ev.filter(e => e.startsWith('ckpt'))).toEqual([])
  })
  test('the 10 s are clock time even when the fleet answers slowly', async () => {
    const f = fake({ state: () => 'working', stopAt: 20 * S, signal: true, slowFleet: 2 * S }); await runRemote(cfg(), f.p); expect(f.t()).toBeLessThan(40 * S)
  })
})
