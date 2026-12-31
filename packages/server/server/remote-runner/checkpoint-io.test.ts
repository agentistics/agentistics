import { afterAll, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { readdirSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localCheckpointKms, CheckpointError } from '../../../vault/src/checkpoint/index'
import { restoreCheckpoint, takeCheckpoint, type CheckpointPorts } from './checkpoint-io'
import { bunExec, text } from './exec'
import { directoryFiles } from './harness-files'
import { createTurnWatcher, runRemote, type RunnerPorts } from './runner'

const roots: string[] = []
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), `rn4a-${p}-`)); roots.push(d); return d }
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

const GIT_ENV = { PATH: process.env.PATH ?? '', HOME: tmp('home'), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null' }
const git = async (cwd: string, ...a: string[]) => { const r = await bunExec(['git', ...a], { cwd, env: GIT_ENV }); if (r.code !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return text(r.stdout).trim() }
const kek = new Uint8Array(randomBytes(32))
const kms = localCheckpointKms(kek, n => new Uint8Array(randomBytes(n)))
const ID = { sessionId: 'rs_1', executionId: 'ex_1' }

/** A repo as the runner would have cloned it: a commit, the origin URL a clone would have. */
async function makeClone(): Promise<{ dir: string; base: string }> {
  const dir = tmp('work')
  await git(dir, 'init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'app.ts'), 'export const a = 1\n')
  await git(dir, 'add', '.'); await git(dir, 'commit', '-qm', 'base')
  await git(dir, 'remote', 'add', 'origin', 'https://github.com/acme/app.git')
  return { dir, base: await git(dir, 'rev-parse', 'HEAD') }
}
const ports = (workDir: string, harnessRoot: string, ref: string | null): CheckpointPorts => ({
  exec: (a, o) => bunExec(a, { ...o, env: o?.env ?? GIT_ENV }), workDir, harness: 'claude', harnessSessionRef: () => ref, kms, repo: null,
  harnessFiles: directoryFiles(harnessRoot, rel => rel.endsWith('.jsonl')), journal: async () => ({ bytes: new TextEncoder().encode('{"seq":1}\n'), seq: 1 }),
})
async function collect(it: AsyncIterable<Uint8Array>) { const out: Uint8Array[] = []; for await (const c of it) out.push(c); return out }

describe('checkpoint of a workspace and its restoration', () => {
  test('local commit, tracked change, untracked file and the harness transcript survive; .env and keys do not', async () => {
    const a = await makeClone(); const harnessA = tmp('hA')
    // work done in the sandbox
    writeFileSync(join(a.dir, 'feature.ts'), 'export const f = 2\n'); await git(a.dir, 'add', 'feature.ts'); await git(a.dir, 'commit', '-qm', 'feature')
    writeFileSync(join(a.dir, 'app.ts'), 'export const a = 42\n') // tracked, uncommitted
    writeFileSync(join(a.dir, 'notes.md'), 'todo\n'); mkdirSync(join(a.dir, 'sub')); writeFileSync(join(a.dir, 'sub', 'x.txt'), 'x')
    writeFileSync(join(a.dir, '.env'), 'TOKEN=abc'); writeFileSync(join(a.dir, 'id_rsa'), 'k'); writeFileSync(join(a.dir, 'leak.txt'), '-----BEGIN RSA PRIVATE KEY-----\nx')
    writeFileSync(join(harnessA, 'conv-1.jsonl'), '{"turn":1}\n')

    let stored: Uint8Array[] = []
    const t = await takeCheckpoint(ports(a.dir, harnessA, 'conv-1'), { ...ID, seq: 3, baseCommit: a.base }, async (_s, stream) => { stored = await collect(stream) })
    expect(t.seq).toBe(3); expect(t.size).toBeGreaterThan(0); expect(t.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(t.excluded).toEqual(['.env', 'id_rsa', 'leak.txt'])
    expect(Buffer.concat(stored).includes(Buffer.from('export const f'))).toBe(false) // sealed: no plaintext in the stored bytes

    // a fresh sandbox: the clone the resume would make, then the restore
    const b = tmp('workB'); await git(tmp('x'), 'clone', '-q', a.dir, b); await git(b, 'reset', '-q', '--hard', a.base)
    await git(b, 'remote', 'set-url', 'origin', 'https://github.com/acme/app.git')
    const harnessB = tmp('hB')
    const r = await restoreCheckpoint(ports(b, harnessB, null), { ...ID, seq: 3 }, (async function* () { yield* stored })())
    expect(r.harnessSessionRef).toBe('conv-1'); expect(r.baseCommit).toBe(a.base)
    expect(await git(b, 'log', '--format=%s', '-1')).toBe('feature')
    expect(readFileSync(join(b, 'app.ts'), 'utf8')).toBe('export const a = 42\n')
    expect(readFileSync(join(b, 'feature.ts'), 'utf8')).toBe('export const f = 2\n')
    expect(readFileSync(join(b, 'sub', 'x.txt'), 'utf8')).toBe('x'); expect(readFileSync(join(b, 'notes.md'), 'utf8')).toBe('todo\n')
    for (const left of ['.env', 'id_rsa', 'leak.txt']) expect(existsSync(join(b, left))).toBe(false)
    expect(readFileSync(join(harnessB, 'conv-1.jsonl'), 'utf8')).toBe('{"turn":1}\n')
  })

  test('the processes lost at the suspension are kept with the checkpoint and come back on restore', async () => {
    const a = await makeClone(); const h = tmp('hl'); writeFileSync(join(h, 'c.jsonl'), '{}\n')
    let stored: Uint8Array[] = []
    const t = await takeCheckpoint(ports(a.dir, h, 'c'), { ...ID, seq: 2, baseCommit: a.base, lost: ['bun run dev', 'tsc -w'] }, async (_s, s) => { stored = await collect(s) })
    expect(t.lost).toEqual(['bun run dev', 'tsc -w'])
    const r = await restoreCheckpoint(ports(a.dir, tmp('hl2'), null), { ...ID, seq: 2 }, (async function* () { yield* stored })())
    expect(r.lost).toEqual(['bun run dev', 'tsc -w'])
    const none = await takeCheckpoint(ports(a.dir, h, 'c'), { ...ID, seq: 3, baseCommit: a.base }, async (_s, s) => { stored = await collect(s) })
    expect(none.lost).toEqual([])
    expect((await restoreCheckpoint(ports(a.dir, tmp('hl3'), null), { ...ID, seq: 3 }, (async function* () { yield* stored })())).lost).toEqual([])
  })

  test('the history cursor rides with the checkpoint and is never written into the harness directory', async () => {
    const a = await makeClone(); const h = tmp('hh'); writeFileSync(join(h, 'c.jsonl'), '{}\n')
    const cursor = { epoch: 1, turns: 4, hash: 'ab' }
    let stored: Uint8Array[] = []
    for (const [seq, history, want] of [[2, cursor, cursor], [3, null, null]] as const) {
      await takeCheckpoint(ports(a.dir, h, 'c'), { ...ID, seq, baseCommit: a.base, history }, async (_s, s) => { stored = await collect(s) })
      const into = tmp('hh2')
      const r = await restoreCheckpoint(ports(a.dir, into, null), { ...ID, seq }, (async function* () { yield* stored })())
      expect(r.history).toEqual(want)
      expect(readdirSync(into)).toEqual(['c.jsonl'])
    }
  })

  test('a checkpoint for another session or sequence does not open', async () => {
    const a = await makeClone(); const h = tmp('h'); writeFileSync(join(h, 'c.jsonl'), '{}\n')
    let stored: Uint8Array[] = []
    await takeCheckpoint(ports(a.dir, h, 'c'), { ...ID, seq: 1, baseCommit: a.base }, async (_s, s) => { stored = await collect(s) })
    const p = ports(a.dir, tmp('h2'), null)
    for (const wrong of [{ sessionId: 'rs_other', executionId: 'ex_1', seq: 1 }, { ...ID, seq: 2 }]) {
      const err = await restoreCheckpoint(p, wrong, (async function* () { yield* stored })()).catch(e => e)
      expect(err).toBeInstanceOf(CheckpointError); expect((err as CheckpointError).code).toBe('binding')
    }
  })
})

describe('end to end with a fake harness: turn-end checkpoint, suspension, resume', () => {
  test('the transcript written during run 1 is what run 2 reopens with --resume', async () => {
    const a = await makeClone(); const harness1 = tmp('h1'); const store = new Map<number, Uint8Array[]>()
    const MIN = 60_000; let t = 0; const calls: string[] = []
    const mk = (workDir: string, harnessRoot: string, ref: () => string | null, state: (t: number) => string): RunnerPorts => {
      const cp = ports(workDir, harnessRoot, null); cp.harnessSessionRef = ref
      return {
        oomKilled: null, untilSignal: null,
        now: () => t, sleep: async ms => { t += ms }, alive: () => t < 100 * MIN, log: l => calls.push(`log:${l}`),
        prepareWorkspace: async resume => {
          if (!resume) return { baseCommit: a.base, resumeRef: null, nextSeq: 1 }
          const seq = Math.max(...store.keys())
          const r = await restoreCheckpoint(cp, { ...ID, seq }, (async function* () { yield* store.get(seq)! })())
          return { baseCommit: a.base, resumeRef: r.harnessSessionRef, nextSeq: seq + 1 }
        },
        startTunnel: async () => ({ stop: () => {}, viewers: () => 1 }),
        openSession: async i => { calls.push(`open:${i.mode}`); writeFileSync(join(harnessRoot, 'conv-1.jsonl'), '{"turn":1}\n'); return { ok: true } },
        resumeSession: async r => { calls.push(`--resume ${r}`); return { ok: true } },
        fleet: async () => ({ sessionId: 's', state: state(t), conversationId: 'conv-1' }), measure: async () => ({ treeCpu: 0, totalCpu: 0, children: [] }),
        heartbeat: async () => 'ok', history: async () => {},
        checkpoint: (seq, lost) => takeCheckpoint(cp, { ...ID, seq, baseCommit: a.base, ...(lost ? { lost } : {}) }, async (s, stream) => { store.set(s, await collect(stream)) }),
        committed: async r => { calls.push(`committed:${r.seq}`) },
      }
    }
    const cfg = { ...ID, workspaceId: 'ws', projectId: 'p', harness: 'claude', tickMs: 30_000 }
    const exit1 = await runRemote({ ...cfg, resume: false, initial: { harness: 'claude', mode: 'plan' } }, mk(a.dir, harness1, () => 'conv-1', tt => (tt < 2 * MIN ? 'working' : 'waiting')))
    expect(exit1.kind).toBe('suspended')
    expect([...store.keys()].length).toBeGreaterThanOrEqual(2) // end of turn AND the suspension
    expect(calls.filter(c => c.startsWith('committed')).length).toBe(store.size)

    const b = tmp('workB'); await git(tmp('x'), 'clone', '-q', a.dir, b); await git(b, 'remote', 'set-url', 'origin', 'https://github.com/acme/app.git')
    const harness2 = tmp('h2'); t = 0
    const exit2 = await runRemote({ ...cfg, resume: true }, mk(b, harness2, () => 'conv-1', () => 'waiting'))
    expect(exit2.kind).toBe('suspended')
    expect(calls).toContain('--resume conv-1')
    expect(readFileSync(join(harness2, 'conv-1.jsonl'), 'utf8')).toBe('{"turn":1}\n')
    expect(createTurnWatcher).toBeDefined()
  })
})
