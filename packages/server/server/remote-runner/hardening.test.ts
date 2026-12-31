/**
 * RN9-P1 security QA, the findings the probe file does not reach: a fetch that failed is not `base_gone`, a hostile manifest never
 * reaches git, the manifest records the cloned repository, the exit codes and the clock budget. Real git in tmp dirs.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localCheckpointKms } from '../../../vault/src/checkpoint/index'
import { checkRepo, RestoreError, restoreCheckpoint, takeCheckpoint, type CheckpointPorts, type Restored } from './checkpoint-io'
import { bunExec, text, type Exec, type ExecResult } from './exec'
import { directoryFiles } from './harness-files'
import { BASE_GONE_EXIT_CODE, exitCode, readTail } from './main'
import { INTERRUPT_WAIT_MS, runRemote, type RunnerConfig, type RunnerPorts } from './runner'

const roots: string[] = []
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), `rn9h-${p}-`)); roots.push(d); return d }
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

const ENV = { PATH: process.env.PATH ?? '', HOME: tmp('home'), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null' }
const git = async (cwd: string, ...a: string[]) => { const r = await bunExec(['git', ...a], { cwd, env: ENV }); if (r.code) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return text(r.stdout).trim() }
const kms = localCheckpointKms(new Uint8Array(randomBytes(32)), n => new Uint8Array(randomBytes(n)))
const ID = { sessionId: 'rs_1', executionId: 'ex_1', seq: 1 }
const URL = 'https://github.com/acme/app.git'
const real: Exec = (a, o) => bunExec(a, { ...o, env: o?.env ?? ENV })

/** A git that answers `subcommand` itself and runs everything else for real; `seen` records every argv. */
function faked(answers: Record<string, (n: number) => ExecResult | null>, seen: string[][] = []): Exec {
  const counts: Record<string, number> = {}
  return async (a, o) => {
    seen.push([...a])
    const sub = a[1]!
    const answer = answers[sub]?.((counts[sub] = (counts[sub] ?? 0) + 1))
    return answer ?? real(a, o)
  }
}
const says = (stdout: string, code = 0, stderr = ''): ExecResult => ({ code, stdout: new TextEncoder().encode(stdout), stderr })

const ports = (workDir: string, o: Partial<CheckpointPorts> = {}): CheckpointPorts => ({
  exec: real, workDir, harness: 'claude', harnessSessionRef: () => 'c', kms, repo: 'acme/app', retryMs: 1,
  harnessFiles: directoryFiles(tmp('h'), r => r.endsWith('.jsonl')), journal: async () => ({ bytes: new Uint8Array(0), seq: 0 }), ...o,
})

async function world() {
  const remote = tmp('remote'); await git(remote, 'init', '-q', '-b', 'main')
  writeFileSync(join(remote, 'app.ts'), 'a1\n'); await git(remote, 'add', '.'); await git(remote, 'commit', '-qm', 'base')
  const clone = async () => { const d = tmp('c'); await git(tmp('x'), 'clone', '-q', remote, d); await git(d, 'remote', 'set-url', 'origin', URL); await git(d, 'config', `url.${remote}.insteadOf`, URL); return d }
  return { remote, clone }
}
async function take(p: CheckpointPorts, base: string): Promise<Uint8Array[]> {
  const s: Uint8Array[] = []
  await takeCheckpoint(p, { ...ID, baseCommit: base }, async (_n, st) => { for await (const c of st) s.push(c) })
  return s
}
const restore = (p: CheckpointPorts, s: Uint8Array[]): Promise<Restored> => restoreCheckpoint(p, ID, (async function* () { yield* s })())
const fail = (p: CheckpointPorts, s: Uint8Array[]) => restore(p, s).then(() => null, e => e as Error)

/** A checkpoint whose base commit the clone to restore into does not have. */
async function gone() {
  const w = await world(); const a = await w.clone()
  writeFileSync(join(a, 'app.ts'), 'a2\n'); await git(a, 'commit', '-qam', 'only here')
  const stored = await take(ports(a), await git(a, 'rev-parse', 'HEAD'))
  return { stored, b: await w.clone() }
}

describe('a fetch that failed is not `base_gone`', () => {
  const down = says('', 128, "fatal: unable to access 'https://github.com/acme/app.git/': The requested URL returned error: 502")

  test('proxy down: three attempts, then an ordinary failure', async () => {
    const { stored, b } = await gone(); const seen: string[][] = []
    const err = await fail(ports(b, { exec: faked({ fetch: () => down }, seen) }), stored)
    expect(err).not.toBeInstanceOf(RestoreError)
    expect(err!.message).toContain('could not be fetched')
    expect(seen.filter(a => a[1] === 'fetch')).toHaveLength(3)
  })
  test('the server saying the commit is not there, or a fetch that succeeds without it, is `base_gone` at once', async () => {
    for (const answer of [says('', 128, 'fatal: remote error: upload-pack: not our ref 0123'), says('', 128, 'error: Server does not allow request for unadvertised object 0123'), says('')]) {
      const { stored, b } = await gone(); const seen: string[][] = []
      const err = await fail(ports(b, { exec: faked({ fetch: () => answer }, seen) }), stored)
      expect((err as RestoreError).code).toBe('base_gone')
      expect(seen.filter(a => a[1] === 'fetch')).toHaveLength(1)
    }
  })
  test('the fetch leaves with the runner environment and asks for untranslated messages', async () => {
    const { stored, b } = await gone(); const envs: (Record<string, string> | undefined)[] = []
    const exec: Exec = async (a, o) => { if (a[1] === 'fetch') { envs.push(o?.env); return says('') } return real(a, o) }
    await fail(ports(b, { exec, netEnv: { ...ENV, HTTPS_PROXY: 'http://127.0.0.1:1' } }), stored)
    expect(envs[0]).toMatchObject({ HTTPS_PROXY: 'http://127.0.0.1:1', LC_ALL: 'C' })
  })
})

describe('the manifest is not trusted, and records what the runner cloned', () => {
  test('a hostile branch or base commit is `bad_manifest`, before any checkout or fetch', async () => {
    const w = await world(); const a = await w.clone(); const base = await git(a, 'rev-parse', 'HEAD')
    for (const branch of ['-f\n', 'a..b\n']) {
      const stored = await take(ports(a, { exec: faked({ 'symbolic-ref': () => says(branch) }) }), base)
      const seen: string[][] = []
      const err = await fail(ports(await w.clone(), { exec: faked({}, seen) }), stored)
      expect((err as RestoreError).code).toBe('bad_manifest')
      expect(seen.filter(c => c[1] === 'checkout' || c[1] === 'fetch')).toEqual([])
    }
    // The format refuses a base that is not a hex id before the runner sees it; the runner's own door is asked directly.
    const repo = { host: 'github.com', remote: 'github.com/acme/app', branch: 'main', baseCommit: base }
    await checkRepo(ports(a), repo)
    for (const hostile of [{ baseCommit: '--upload-pack=x' }, { baseCommit: 'HEAD' }, { branch: '-f' }]) {
      const err = await checkRepo(ports(a), { ...repo, ...hostile }).then(() => null, e => e as RestoreError)
      expect(err?.code).toBe('bad_manifest')
    }
  })
  test('the repository is the cloned one, never the sandbox `origin` or a credential in it', async () => {
    const w = await world(); const a = await w.clone(); const base = await git(a, 'rev-parse', 'HEAD')
    await git(a, 'remote', 'set-url', 'origin', 'https://token:secret@github.com/someone/else.git')
    const r = await restore(ports(await w.clone()), await take(ports(a), base))
    expect(r.manifest.repo).toMatchObject({ host: 'github.com', remote: 'github.com/acme/app' })
    expect(JSON.stringify(r.manifest)).not.toContain('secret')
  })
  test('a checkpoint with no repository is refused when one is expected', async () => {
    const w = await world(); const a = await w.clone(); const base = await git(a, 'rev-parse', 'HEAD')
    await git(a, 'remote', 'remove', 'origin')
    const stored = await take(ports(a, { repo: null }), base)
    expect((await fail(ports(await w.clone()), stored) as RestoreError).code).toBe('wrong_repo')
  })
  test('an orphan branch with no commit keeps its files and name', async () => {
    const w = await world(); const a = await w.clone(); const base = await git(a, 'rev-parse', 'HEAD')
    await git(a, 'checkout', '-q', '--orphan', 'fresh'); writeFileSync(join(a, 'new.ts'), 'n\n'); await git(a, 'add', 'new.ts')
    const b = await w.clone(); await restore(ports(b), await take(ports(a), base))
    expect(await git(b, 'symbolic-ref', '--short', 'HEAD')).toBe('fresh')
    expect(await git(b, 'show', ':new.ts')).toBe('n')
  })
  test('the bundle starts at the base the manifest records', async () => {
    const w = await world(); const a = await w.clone()
    const first = await git(a, 'rev-parse', 'HEAD')
    writeFileSync(join(a, 'app.ts'), 'a2\n'); await git(a, 'commit', '-qam', 'second')
    const base = await git(a, 'rev-parse', 'HEAD')
    await git(a, 'reset', '-q', '--hard', first)
    const seen: string[][] = []
    await take(ports(a, { exec: faked({}, seen) }), base)
    expect(seen.find(c => c[1] === 'bundle')!.at(-1)).toBe(`${first}..HEAD`)
  })
})

const S = 1000
const cfg: RunnerConfig = { sessionId: 'r', executionId: 'e', workspaceId: 'w', projectId: 'p', harness: 'claude', resume: true, tickMs: 5 * S, heartbeatMs: 30 * S }
function fake(o: { state: (t: number) => string; stopAt: number; model?: boolean; afterSeq?: number; putFails?: boolean; hang?: boolean }) {
  let t = 0
  const ev: string[] = []
  const p: RunnerPorts = {
    oomKilled: null, untilSignal: null, history: async () => {}, now: () => t, sleep: async ms => { t += ms }, alive: () => t < o.stopAt, signalled: () => t >= o.stopAt,
    prepareWorkspace: async () => ({ baseCommit: 'a', resumeRef: 'c', nextSeq: 3 }), startTunnel: async () => ({ stop() {}, viewers: () => 1 }),
    openSession: async () => ({ ok: true, sessionId: 's' }), resumeSession: async () => ({ ok: true, sessionId: 's' }),
    fleet: async () => ({ sessionId: 's', state: o.state(t), conversationId: 'c' }), measure: async () => ({ treeCpu: 0, totalCpu: 0, children: [] }),
    lastModelCallAt: () => (o.model !== false && o.state(t) === 'working' ? t : null),
    heartbeat: async () => 'ok', checkpoint: async seq => { ev.push('ckpt'); return { seq, sha256: '', size: 1, checkpointId: 'c', excluded: [], lost: [] } }, committed: async () => {},
    interrupt: async () => { ev.push('interrupt'); if (o.hang) await new Promise<never>(() => {}); return true }, sendPrompt: async () => { ev.push('send'); return true },
    openTurn: { put: async () => { ev.push('put'); if (o.putFails) throw new Error('503') }, get: async () => (o.afterSeq === undefined ? null : { afterSeq: o.afterSeq, at: '', redo: true, prompt: 'lost' }) },
    turnPrompt: async () => (t < 5 * S ? { id: 'old', prompt: 'old' } : { id: 'one', prompt: 'one' }), log: () => {},
  }
  return { p, ev, t: () => t }
}

describe('the runner loop', () => {
  test('only the turn after the last committed checkpoint is redone', async () => {
    const stale = fake({ state: () => 'waiting', stopAt: 30 * S, afterSeq: 1 })
    await runRemote(cfg, stale.p)
    expect(stale.ev).not.toContain('send')
    const next = fake({ state: () => 'waiting', stopAt: 30 * S, afterSeq: 2 })
    await runRemote(cfg, next.p)
    expect(next.ev.filter(e => e === 'send')).toHaveLength(1)
  })
  test('a stop that arrives on the tick the harness is ready sends nothing', async () => {
    const f = fake({ state: () => 'waiting', stopAt: 30 * S, afterSeq: 2 })
    let told = false
    f.p.alive = () => !told
    const read = f.p.fleet
    f.p.fleet = async () => { told = true; return read() }
    expect(await runRemote(cfg, f.p)).toMatchObject({ kind: 'stopped' })
    expect(f.ev).not.toContain('send')
  })
  test('a frame that says working with no model call tells nothing', async () => {
    const f = fake({ state: t => (t < 10 * S ? 'waiting' : 'working'), stopAt: 60 * S, model: false })
    await runRemote(cfg, f.p)
    expect(f.ev).not.toContain('put')
  })
  test('a request that never gets through is given up after three attempts', async () => {
    const f = fake({ state: t => (t < 10 * S ? 'waiting' : 'working'), stopAt: 60 * S, putFails: true })
    await runRemote(cfg, f.p)
    expect(f.ev.filter(e => e === 'put')).toHaveLength(3)
  })
  test('one `waiting` between two repaints is not a stopped harness', async () => {
    let reads = 0
    const f = fake({ state: () => 'working', stopAt: 10 * S })
    f.p.fleet = async () => ({ sessionId: 's', state: f.t() >= 10 * S && ++reads === 2 ? 'waiting' : 'working', conversationId: 'c' })
    expect(await runRemote(cfg, f.p)).toEqual({ kind: 'stopped' })
    expect(f.ev).not.toContain('ckpt')
  })
  test('a call that never answers does not stretch the 10 s', async () => {
    const f = fake({ state: () => 'working', stopAt: 10 * S, hang: true })
    expect(await runRemote({ ...cfg, interruptWaitMs: 50 }, f.p)).toEqual({ kind: 'stopped' })
    expect(f.ev).toContain('interrupt')
    expect(INTERRUPT_WAIT_MS).toBe(10_000)
  })
})

describe('wire and files', () => {
  test('`base_gone` leaves with 87, every other refusal with 1', () => {
    expect(BASE_GONE_EXIT_CODE).toBe(87)
    expect([exitCode({ kind: 'refused', reason: 'base_gone' }), exitCode({ kind: 'refused', reason: 'wrong_repo' }), exitCode({ kind: 'oom' })]).toEqual([87, 1, 86])
  })
  test('the transcript is read from its end only', async () => {
    const d = tmp('tail'); const f = join(d, 'c.jsonl')
    writeFileSync(f, `${'x'.repeat(5000)}\nlast line\n`)
    expect(await readTail(f, 12)).toBe('x\nlast line\n')
    expect(await readTail(join(d, 'none.jsonl'))).toBeNull()
  })
})
