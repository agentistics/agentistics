/**
 * RN.9 F1 — restoring puts the workspace where the manifest says, whatever the remote did meanwhile. Real git in tmp dirs.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localCheckpointKms } from '../../../vault/src/checkpoint/index'
import { RestoreError, restoreCheckpoint, takeCheckpoint, type CheckpointPorts } from './checkpoint-io'
import { bunExec, text } from './exec'
import { directoryFiles } from './harness-files'
import { runRemote, type RunnerPorts } from './runner'

const roots: string[] = []
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), `rn9-${p}-`)); roots.push(d); return d }
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

const GIT_ENV = { PATH: process.env.PATH ?? '', HOME: tmp('home'), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null' }
const git = async (cwd: string, ...a: string[]) => { const r = await bunExec(['git', ...a], { cwd, env: GIT_ENV }); if (r.code !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return text(r.stdout).trim() }
const kms = localCheckpointKms(new Uint8Array(randomBytes(32)), n => new Uint8Array(randomBytes(n)))
const ID = { sessionId: 'rs_1', executionId: 'ex_1', seq: 1 }
const URL = 'https://github.com/acme/app.git'

const write = async (dir: string, file: string, body: string, msg?: string) => {
  writeFileSync(join(dir, file), body)
  if (msg) { await git(dir, 'add', file); await git(dir, 'commit', '-qm', msg) }
}

/** The repository on GitHub (a plain dir standing in) and a clone of it with the real origin URL. */
async function world() {
  const remote = tmp('remote')
  await git(remote, 'init', '-q', '-b', 'main')
  await git(remote, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
  await write(remote, 'app.ts', 'a1\n', 'base')
  const clone = async (p: string) => {
    const d = tmp(p)
    await git(tmp('x'), 'clone', '-q', remote, d)
    await git(d, 'remote', 'set-url', 'origin', URL)
    await git(d, 'config', `url.${remote}.insteadOf`, URL)
    return d
  }
  return { remote, clone }
}

const ports = (workDir: string, repo = 'acme/app'): CheckpointPorts => ({
  exec: (a, o) => bunExec(a, { ...o, env: o?.env ?? GIT_ENV }), workDir, harness: 'claude', harnessSessionRef: () => 'c', kms, repo,
  harnessFiles: directoryFiles(tmp('harness'), rel => rel.endsWith('.jsonl')), journal: async () => ({ bytes: new Uint8Array(0), seq: 0 }),
})

async function take(dir: string, base: string): Promise<Uint8Array[]> {
  const stored: Uint8Array[] = []
  await takeCheckpoint(ports(dir), { ...ID, baseCommit: base }, async (_s, stream) => { for await (const c of stream) stored.push(c) })
  return stored
}
const restore = (dir: string, stored: Uint8Array[], p = ports(dir)) => restoreCheckpoint(p, ID, (async function* () { yield* stored })())

/** Everything the manifest stands for: branch, commits, tracked and untracked content. */
const facts = async (d: string) => ({
  branch: await git(d, 'rev-parse', '--abbrev-ref', 'HEAD'),
  head: await git(d, 'rev-parse', 'HEAD'),
  // What differs from HEAD and what is new; staged or not is not part of the manifest (the patch is applied to the index).
  changed: await git(d, 'diff', 'HEAD', '--name-status'),
  untracked: await git(d, 'ls-files', '--others', '--exclude-standard'),
  app: readFileSync(join(d, 'app.ts'), 'utf8'),
})

describe('restore goes back to the manifest (F1)', () => {
  test('the remote moved on: the branch restores at its base, not at the new tip', async () => {
    const w = await world(); const a = await w.clone('a'); const base = await git(a, 'rev-parse', 'HEAD')
    await write(a, 'dirty.ts', 'untracked\n'); await write(a, 'app.ts', 'a1 edited\n')
    const was = await facts(a); const stored = await take(a, base)
    await write(w.remote, 'app.ts', 'a2 from someone else\n', 'moved')
    const b = await w.clone('b'); await restore(b, stored)
    expect(await facts(b)).toEqual(was)
  })

  test('with local commits and a moved remote', async () => {
    const w = await world(); const a = await w.clone('a'); const base = await git(a, 'rev-parse', 'HEAD')
    await write(a, 'feature.ts', 'f\n', 'feature')
    const was = await facts(a); const stored = await take(a, base)
    await write(w.remote, 'other.ts', 'x\n', 'moved')
    const b = await w.clone('b'); await restore(b, stored)
    expect(await facts(b)).toEqual(was)
    expect(existsSync(join(b, 'other.ts'))).toBe(false)
  })

  test('its own branch is recreated', async () => {
    const w = await world(); const a = await w.clone('a'); const base = await git(a, 'rev-parse', 'HEAD')
    await git(a, 'checkout', '-qb', 'agent/work'); await write(a, 'feature.ts', 'f\n', 'feature')
    const was = await facts(a); const stored = await take(a, base)
    const b = await w.clone('b'); await restore(b, stored)
    expect(await facts(b)).toEqual(was)
    expect(was.branch).toBe('agent/work')
  })

  test('a branch reset behind the start, and history rewritten in the sandbox', async () => {
    const w = await world(); await write(w.remote, 'app.ts', 'a2\n', 'second')
    const a = await w.clone('a'); const base = await git(a, 'rev-parse', 'HEAD')
    await git(a, 'reset', '-q', '--hard', 'HEAD~1')
    const behind = await facts(a); const s1 = await take(a, base)
    const b = await w.clone('b'); await restore(b, s1)
    expect(await facts(b)).toEqual(behind)
    await write(a, 'app.ts', 'rewritten\n', 'instead of second')
    const rewritten = await facts(a); const s2 = await take(a, base)
    const c = await w.clone('c'); await restore(c, s2)
    expect(await facts(c)).toEqual(rewritten)
  })

  test('the remote was force-pushed: the base is asked for by SHA', async () => {
    const w = await world(); await write(w.remote, 'app.ts', 'a2\n', 'second')
    const a = await w.clone('a'); const base = await git(a, 'rev-parse', 'HEAD')
    const was = await facts(a); const stored = await take(a, base)
    await git(w.remote, 'reset', '-q', '--hard', 'HEAD~1')
    const b = tmp('b'); await git(tmp('x'), 'clone', '-q', '--no-local', w.remote, b)
    await git(b, 'remote', 'set-url', 'origin', URL); await git(b, 'config', `url.${w.remote}.insteadOf`, URL)
    expect((await bunExec(['git', 'cat-file', '-e', base], { cwd: b, env: GIT_ENV })).code).not.toBe(0)
    await restore(b, stored)
    expect(await facts(b)).toEqual(was)
  })

  test('a base that no longer exists anywhere stops with base_gone, nothing touched', async () => {
    const w = await world(); await write(w.remote, 'app.ts', 'a2\n', 'second')
    const a = await w.clone('a'); const base = await git(a, 'rev-parse', 'HEAD')
    const stored = await take(a, base)
    const other = await world(); const b = await other.clone('b'); const before = await facts(b)
    const p = ports(b)
    const err = await restore(b, stored, p).catch(e => e)
    expect(err).toBeInstanceOf(RestoreError); expect((err as RestoreError).code).toBe('base_gone')
    expect(await facts(b)).toEqual(before)
    expect(await p.harnessFiles.list()).toEqual([])
  })

  test('a manifest of another repository is refused', async () => {
    const w = await world(); const a = await w.clone('a'); const base = await git(a, 'rev-parse', 'HEAD')
    await write(a, 'feature.ts', 'f\n', 'feature')
    const stored = await take(a, base)
    const b = await w.clone('b'); const before = await facts(b)
    const err = await restore(b, stored, ports(b, 'acme/other')).catch(e => e)
    expect((err as RestoreError).code).toBe('wrong_repo')
    expect(await facts(b)).toEqual(before)
  })

  test('a restore that cannot be done refuses the run by name', async () => {
    const lines: string[] = []
    const p = { now: () => 0, heartbeat: async () => 'ok', prepareWorkspace: async () => { throw new RestoreError('base_gone') }, log: (l: string) => lines.push(l) } as unknown as RunnerPorts
    expect(await runRemote({ sessionId: 'rs', executionId: 'ex', workspaceId: 'ws', projectId: 'p', harness: 'claude', resume: true }, p)).toEqual({ kind: 'refused', reason: 'base_gone' })
    expect(lines.join()).toContain('base_gone')
  })
})
