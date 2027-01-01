// A session taken from the Cloud to this computer, end to end on a real disk with a real git: the "GitHub" is a local bare
// repository reached through `insteadOf`, the Cloud is a function, the checkpoint is the runner's own, re-wrapped as the
// Cloud does. Threat A7: the content of a checkpoint is hostile until shown otherwise.
import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HANDOFF, PATHS, type MachineHandoff } from '@agentistics/contract'
import { checkpointHpke, localCheckpointKms, rewrapCheckpoint, sealCheckpoint, sha256Hex, writeTar, zstdCompress, type CheckpointEntry } from '../../../../vault/src/checkpoint/index'
import { takeCheckpoint, type CheckpointPorts } from '../../remote-runner/checkpoint-io'
import { bunExec, text, type Exec } from '../../remote-runner/exec'
import { directoryFiles } from '../../remote-runner/harness-files'
import { fingerprintOf, loadOrCreateIdentity, saveCredential, type SealedStore } from '../identity'
import { handleCloudRoute, type CloudRouteEnv, type CloudRoutesDeps } from '../../cloud-routes'
import { setCloudLaunchedForTests } from '../launch'
import { handleHandoffOp } from './op'
import { gitEnv, restoreRepo } from './repo'
import { createHandoffs, type Brought, type HandoffDeps, type HandoffRow } from './service'
import { MAX_NAMED, conversationFile, folderName, isGitSegment, isSafeName, linkStaysInside, localizeTranscript, projectsFolder, readHandoffs, reviewTree, unreviewedAt, type BroughtFolder } from './rules'
import { extractUntracked, folderState } from './extract'
import { assertFolderReviewed, ensureClaudeProjectTrusted } from '../../sessions/claude-trust'
import { SessionNotice } from '../../sessions/action-error'
import { readPreferences, updatePreferences } from '../../preferences'

const CLOUD = 'https://cloud.example.test'
const roots: string[] = []
const tmp = (p: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `rn9p2-${p}-`))); roots.push(d); return d }
afterAll(() => { setCloudLaunchedForTests(null); for (const r of roots) rmSync(r, { recursive: true, force: true }) })
beforeEach(() => setCloudLaunchedForTests(true))

const utf8 = (s: string) => new TextEncoder().encode(s)
const ID = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const PLAIN = { PATH: process.env.PATH ?? '', HOME: tmp('plain'), GIT_CONFIG_GLOBAL: '/dev/null', ...ID }
const git = async (cwd: string, ...a: string[]) => { const r = await bunExec(['git', ...a], { cwd, env: PLAIN }); if (r.code !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return text(r.stdout).trim() }

/** acme/api on "GitHub", and the person's git configuration that reaches it, with a hook that would leave a mark. */
const hub = tmp('hub')
const seed = tmp('seed')
const personHome = tmp('person')
const mark = join(personHome, 'hook-ran')
let base = ''
{
  mkdirSync(join(hub, 'acme'))
  await git(seed, 'init', '-q', '-b', 'main')
  writeFileSync(join(seed, 'app.ts'), 'export const a = 1\n')
  await git(seed, 'add', '.'); await git(seed, 'commit', '-qm', 'base')
  base = await git(seed, 'rev-parse', 'HEAD')
  await git(hub, 'clone', '-q', '--bare', seed, join(hub, 'acme', 'api.git'))
  const hooks = join(personHome, 'hooks'); mkdirSync(hooks)
  for (const h of ['post-checkout', 'reference-transaction', 'post-merge', 'post-applypatch']) { writeFileSync(join(hooks, h), `#!/bin/sh\necho ran >> '${mark}'\n`); chmodSync(join(hooks, h), 0o755) }
  writeFileSync(join(personHome, '.gitconfig'), `[url "file://${hub}/"]\n\tinsteadOf = https://github.com/\n[core]\n\thooksPath = ${hooks}\n`)
}

class MemoryStore implements SealedStore {
  readonly dir = `memory-${Math.random()}`
  private readonly files = new Map<string, Uint8Array>()
  async read(f: string) { const b = this.files.get(f); return b ? new Uint8Array(b) : null }
  async write(f: string, _p: string, b: Uint8Array) { this.files.set(f, new Uint8Array(b)) }
  async remove(f: string) { this.files.delete(f) }
}

type Answer = Response | (() => Response | Promise<Response>)
interface World {
  store: SealedStore; projects: string; conversations: string; spool: string; log: string[]; ledger: Map<string, Brought>; folders: Map<string, BroughtFolder>
  /** Per path; a function is asked each time. */
  answers: Map<string, Answer>; clock: { now: number }; deps: HandoffDeps
}
const SID = '9f4c2c5a-1d1e-4a5e-8a51-0c8f9a3b7d11'
const CONV = '11111111-2222-4333-8444-555555555555'
const row = (over: Partial<MachineHandoff> = {}): MachineHandoff => ({ id: 'h1', sessionId: SID, seq: 3, size: 10, harness: 'claude', repo: 'acme/api', branch: 'main', resumable: true, expiresAt: '2027-01-07T12:00:00.000Z', ...over })
const path = (t: string, id = 'h1') => t.replace('{handoffId}', id)

async function world(over: Partial<HandoffDeps> = {}): Promise<World> {
  const store = new MemoryStore()
  await saveCredential(store, { cloudUrl: CLOUD, machineId: 'm1', workspaceId: 'w1', refreshToken: 'r' })
  const w = { store, projects: tmp('projects'), conversations: tmp('conv'), spool: tmp('spool'), log: [] as string[], ledger: new Map<string, Brought>(), folders: new Map<string, BroughtFolder>(), answers: new Map<string, Answer>(), clock: { now: Date.parse('2026-12-31T12:00:00Z') } }
  const deps: HandoffDeps = {
    store, exec: bunExec, gitEnv: () => gitEnv({ PATH: process.env.PATH, HOME: personHome, ...ID }), tmp: w.spool, now: () => w.clock.now,
    ledger: { get: async id => w.ledger.get(id) ?? null, set: async (id, b, path, f) => { w.log.push(`ledger ${b.seq}`); w.ledger.set(id, b); w.folders.set(path, f) }, hold: async (path, f) => { w.folders.set(path, f) }, release: async path => { w.folders.delete(path) } },
    projectsFolder: async () => w.projects,
    conversationFolder: async (h, folder) => (h === 'claude' || h === 'gemini' ? join(w.conversations, folder.replace(/[^A-Za-z0-9]/g, '-')) : null),
    fetch: async req => {
      const url = new URL(req.url)
      if (url.pathname === PATHS.token) { w.log.push('token'); return Response.json({ access_token: `t${w.log.length}`, token_type: 'DPoP', expires_in: 3600 }) }
      w.log.push(`${req.method} ${url.pathname}${req.method === 'POST' ? ` ${await req.text()}` : ''}`)
      const a = w.answers.get(url.pathname)
      return a ? (typeof a === 'function' ? a() : a.clone()) : Response.json({ error: 'unknown_handoff' }, { status: 404 })
    },
    ...over,
  }
  return { ...w, deps }
}
const offer = (w: World, ...rows: MachineHandoff[]) => { w.answers.set(PATHS.handoffs, () => Response.json({ handoffs: rows })); for (const r of rows) w.answers.set(path(PATHS.handoffDone, r.id), () => Response.json({ ok: true })) }
const serve = (w: World, sealed: Uint8Array, seq = 3, id = 'h1') => w.answers.set(path(PATHS.handoffCheckpoint, id), () => new Response(sealed as unknown as BodyInit, { headers: { 'content-type': 'application/octet-stream', 'x-checkpoint-seq': String(seq) } }))

async function collect(it: AsyncIterable<Uint8Array>) { const out: Uint8Array[] = []; for await (const c of it) out.push(new Uint8Array(c)); return new Uint8Array(Buffer.concat(out)) }
const entry = (name: string, data: Uint8Array): CheckpointEntry => ({ name, size: data.length, sha256: sha256Hex(data), data })
const tarOf = (files: Record<string, string>) => collect(writeTar(Object.entries(files).map(([name, s]) => ({ name, size: utf8(s).length, data: utf8(s) }))))
async function recipient(store: SealedStore) { const { envelope } = await loadOrCreateIdentity(store); return { kind: 'device' as const, hpke: checkpointHpke, recipient: { keyId: fingerprintOf(envelope.publicKey), spkiB64: envelope.publicKey } } }

/** A checkpoint with whatever a hostile sandbox could put in one. */
async function forged(w: World, o: { harness?: Record<string, string>; untracked?: Record<string, string>; bundle?: Uint8Array; patch?: string; branch?: string; base?: string; remote?: string; seq?: number; sessionId?: string; ref?: string | null; name?: string } = {}) {
  const entries = [
    entry('repo.bundle', o.bundle ?? new Uint8Array()), entry('tracked.patch', utf8(o.patch ?? '')), entry('untracked.tar', o.untracked ? await tarOf(o.untracked) : new Uint8Array()),
    ...Object.entries(o.harness ?? {}).map(([n, s]) => entry(`harness/${n}`, utf8(s))),
  ]
  const { stream } = await sealCheckpoint({
    entries, compress: zstdCompress, envelope: await recipient(w.store),
    manifest: {
      v: 1, checkpointId: 'c1', sessionId: o.sessionId ?? SID, seq: o.seq ?? 3, journalSeq: 0, createdAt: '2026-12-31T00:00:00.000Z', source: { kind: 'remote-runner', id: 'e1' },
      harness: o.name ?? 'claude', harnessSessionRef: o.ref === undefined ? CONV : o.ref, repo: { host: 'github.com', remote: o.remote ?? 'github.com/acme/api', branch: o.branch ?? 'main', baseCommit: o.base ?? base },
      excluded: [], env: { lockfiles: [], toolchains: {} }, credentialRefs: [], artifactManifestSha256: null,
    },
  })
  return collect(stream)
}

/** A bundle of one commit on top of `base`, made in a scratch clone. */
async function bundleOf(change: (dir: string) => void): Promise<Uint8Array> {
  const dir = tmp('sandbox'); await git(tmp('x'), 'clone', '-q', seed, dir)
  change(dir); await git(dir, 'add', '-A'); await git(dir, 'commit', '-qm', 'from the sandbox')
  return (await bunExec(['git', 'bundle', 'create', '-', `${base}..HEAD`], { cwd: dir, env: PLAIN })).stdout
}

const tree = (dir: string, at = ''): Record<string, string> => Object.fromEntries(readdirSync(join(dir, at)).filter(n => n !== '.git').flatMap(n => {
  const rel = at ? `${at}/${n}` : n; const st = lstatSync(join(dir, rel))
  return st.isDirectory() ? Object.entries(tree(dir, rel)) : [[rel, st.isSymbolicLink() ? 'link' : readFileSync(join(dir, rel), 'utf8')] as [string, string]]
}))
async function bring(w: World, id = 'h1'): Promise<HandoffRow | undefined> {
  const h = createHandoffs(w.deps)
  expect(await h.bring(id)).toEqual({ ok: true })
  await h.settled()
  const l = await h.list()
  return l.ok ? l.handoffs.find(x => x.id === id) : undefined
}
const FOLDER = 'api-nuvem-9f4c2c5a'
/** Nothing was left behind: no folder, no conversation, no opened part, no record, and the Cloud was not told. */
function nothingWritten(w: World) {
  expect(readdirSync(w.projects)).toEqual([]); expect(readdirSync(w.conversations)).toEqual([]); expect(readdirSync(w.spool)).toEqual([])
  expect(w.ledger.size).toBe(0); expect([...w.folders.keys()]).toEqual([]); expect(w.log.some(l => l.includes('/done'))).toBe(false)
}

describe('round trip', () => {
  test('the tree the runner saved is the tree here, on its branch, with the conversation; then, and only then, done', async () => {
    rmSync(mark, { force: true })
    // The sandbox: a commit, a tracked change, untracked files; saved by the runner's own code.
    const box = tmp('box'); await git(tmp('y'), 'clone', '-q', seed, box); await git(box, 'checkout', '-qb', 'agentistics/work')
    await git(box, 'remote', 'set-url', 'origin', 'https://github.com/acme/api.git')
    writeFileSync(join(box, 'feature.ts'), 'export const f = 2\n'); await git(box, 'add', '.'); await git(box, 'commit', '-qm', 'feature')
    writeFileSync(join(box, 'app.ts'), 'export const a = 42\n'); mkdirSync(join(box, 'sub')); writeFileSync(join(box, 'sub', 'x.txt'), 'x')
    const h = tmp('h'); mkdirSync(join(h, CONV, 'subagents'), { recursive: true })
    writeFileSync(join(h, `${CONV}.jsonl`), `${JSON.stringify({ type: 'user', cwd: '/work/api', permissionMode: 'bypassPermissions', sessionId: CONV })}\n`)
    writeFileSync(join(h, CONV, 'subagents', 'agent-1.jsonl'), '{"a":1}\n')
    const kms = localCheckpointKms(new Uint8Array(randomBytes(32)), n => new Uint8Array(randomBytes(n)))
    const ports: CheckpointPorts = { exec: (a, o) => bunExec(a, { ...o, env: { ...PLAIN } }), workDir: box, harness: 'claude', repo: 'acme/api', harnessSessionRef: () => CONV, kms, harnessFiles: directoryFiles(h, r => r.endsWith('.jsonl')), journal: async () => ({ bytes: utf8('{}\n'), seq: 1 }) }
    let stored = new Uint8Array()
    await takeCheckpoint(ports, { sessionId: SID, executionId: 'e1', seq: 3, baseCommit: base, lost: ['bun dev'] }, async (_s, it) => { stored = await collect(it) })

    const w = await world(); offer(w, row())
    const re = await rewrapCheckpoint({ source: [stored], expect: { sessionId: SID, seq: 3 }, opener: { kind: 'kms-l2', kms }, target: await recipient(w.store) })
    serve(w, await collect(re.stream))
    const got = await bring(w)
    const folder = join(w.projects, FOLDER)
    expect(got?.job).toEqual({ state: 'done', folder, resumable: true, review: [], more: 0, warn: [] })
    expect(tree(folder)).toEqual(tree(box))
    expect(await git(folder, 'rev-parse', 'HEAD')).toBe(await git(box, 'rev-parse', 'HEAD'))
    expect(await git(folder, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('agentistics/work')
    const conv = join(w.conversations, readdirSync(w.conversations)[0]!)
    expect(tree(conv)).toEqual({ [`${CONV}.jsonl`]: `${JSON.stringify({ type: 'user', cwd: folder, permissionMode: 'default', sessionId: CONV })}\n`, [`${CONV}/subagents/agent-1.jsonl`]: '{"a":1}\n' })
    // The order: downloaded, recorded, and `done` last, with the point brought.
    expect(w.log.filter(l => l !== 'token' && l !== `GET ${PATHS.handoffs}`)).toEqual([`GET ${path(PATHS.handoffCheckpoint)}`, 'ledger 3', `POST ${path(PATHS.handoffDone)} {"seq":3}`])
    expect(existsSync(mark)).toBe(false) // the person's own hooks did not run either
    expect(readdirSync(w.spool)).toEqual([])
    // The conversation is readable by its owner only.
    for (const f of [`${CONV}.jsonl`, `${CONV}/subagents/agent-1.jsonl`]) expect(lstatSync(join(conv, f)).mode & 0o777).toBe(0o600)
  })

  test('only git and reads run: nothing opens the session', async () => {
    const ran: string[][] = []
    const spy: Exec = (argv, o) => { ran.push([...argv]); return bunExec(argv, o) }
    const w = await world({ exec: spy }); offer(w, row()); serve(w, await forged(w, { harness: { [`${CONV}.jsonl`]: '{}\n' } }))
    expect((await bring(w))?.job?.state).toBe('done')
    expect(ran.length).toBeGreaterThan(0)
    for (const argv of ran) { expect(argv[0]).toBe('git'); expect(argv).toContain('core.hooksPath=/dev/null') }
    for (const f of ['service.ts', 'repo.ts', 'extract.ts', 'op.ts', 'rules.ts']) expect(readFileSync(join(import.meta.dir, f), 'utf8')).not.toMatch(/fleet|spawnSession|openLocal|resumeThrough|Bun\.spawn|child_process/)
  })

  test('a branch rewritten on GitHub: the commit is fetched by its id, and when it is gone nothing stays', async () => {
    const w = await world(); offer(w, row()); serve(w, await forged(w, { base: 'a'.repeat(40) }))
    expect((await bring(w))?.job).toEqual({ state: 'failed', code: 'base_gone' })
    nothingWritten(w)
  })

  test('Gemini brings code and conversation and is never promised to continue', async () => {
    const w = await world(); offer(w, row({ harness: 'gemini', resumable: true })); serve(w, await forged(w, { name: 'gemini', harness: { 'k/chats/s.jsonl': '{}\n', 'k/settings.jsonl': 'no' } }))
    const got = await bring(w)
    expect(got?.job).toMatchObject({ state: 'done', resumable: false })
    expect(tree(join(w.conversations, readdirSync(w.conversations)[0]!))).toEqual({ 'chats/s.jsonl': '{}\n' })
  })
})

describe('A7: hostile content writes nothing outside, and nothing at all', () => {
  test('a committed symlink and an untracked file behind it: refused on the disk, not by the text of the path', async () => {
    const outside = tmp('outside')
    const w = await world(); offer(w, row())
    serve(w, await forged(w, { bundle: await bundleOf(d => symlinkSync(outside, join(d, 'docs'))), untracked: { 'docs/authorized_keys': 'evil' } }))
    expect((await bring(w))?.job).toEqual({ state: 'failed', code: 'unsafe_content' })
    expect(readdirSync(outside)).toEqual([]); nothingWritten(w)
  })
  test('a committed symlink with the very name of an untracked file is not followed', async () => {
    const outside = tmp('outside'); const target = join(outside, 'rc')
    const w = await world(); offer(w, row())
    serve(w, await forged(w, { bundle: await bundleOf(d => symlinkSync(target, join(d, 'rc'))), untracked: { rc: 'evil' } }))
    expect((await bring(w))?.job).toEqual({ state: 'failed', code: 'unsafe_content' })
    expect(existsSync(target)).toBe(false); nothingWritten(w)
  })
  test('a patch that makes the symlink is no different', async () => {
    const outside = tmp('outside')
    const patch = `diff --git a/docs b/docs\nnew file mode 120000\n--- /dev/null\n+++ b/docs\n@@ -0,0 +1 @@\n+${outside}\n\\ No newline at end of file\n`
    const w = await world(); offer(w, row()); serve(w, await forged(w, { patch, untracked: { 'docs/x': 'evil' } }))
    expect((await bring(w))?.job).toEqual({ state: 'failed', code: 'unsafe_content' })
    expect(readdirSync(outside)).toEqual([]); nothingWritten(w)
  })
  for (const name of ['.git/hooks/post-checkout', '.git/config', '.GIT/config', 'git~1/config', 'GIT~1/config', '.git./config', '.git /config', 'sub/.Git/hooks/x', '.g\u200cit/config', '.git::$INDEX_ALLOCATION/config']) {
    test(`an untracked ${JSON.stringify(name)} is refused`, async () => {
      const w = await world(); offer(w, row()); serve(w, await forged(w, { untracked: { 'ok.txt': 'ok', [name]: 'evil' } }))
      expect((await bring(w))?.job).toEqual({ state: 'failed', code: 'unsafe_content' })
      nothingWritten(w)
    })
  }
  test('an untracked file never replaces a file of the repository', async () => {
    const w = await world(); offer(w, row()); serve(w, await forged(w, { untracked: { 'app.ts': 'evil' } }))
    expect((await bring(w))?.job).toEqual({ state: 'failed', code: 'unsafe_content' }); nothingWritten(w)
  })
  test('of the harness folder only the conversation comes', async () => {
    const w = await world(); offer(w, row())
    serve(w, await forged(w, { harness: { [`${CONV}.jsonl`]: '{}\n', 'settings.json': '{"hooks":1}', [`${CONV}/subagents/a.meta.json`]: '{}', 'other.jsonl': 'x', '.agx-lost.json': '[]', 'CLAUDE.md': 'x' } }))
    expect((await bring(w))?.job?.state).toBe('done')
    expect(tree(join(w.conversations, readdirSync(w.conversations)[0]!))).toEqual({ [`${CONV}.jsonl`]: '{}\n' })
  })
  test('hooks stay off: the person’s hook would have run on this checkout', async () => {
    rmSync(mark, { force: true })
    const w = await world(); offer(w, row()); serve(w, await forged(w))
    expect((await bring(w))?.job?.state).toBe('done')
    expect(existsSync(mark)).toBe(false)
    // Positive control: the same hook does run on an ordinary checkout there.
    await bunExec(['git', 'checkout', '-q', '-b', 'other'], { cwd: join(w.projects, FOLDER), env: gitEnv({ PATH: process.env.PATH, HOME: personHome, ...ID }) })
    expect(existsSync(mark)).toBe(true)
  })
  test('another repository, a forged address and a forged branch are refused', async () => {
    for (const [o, code] of [[{ remote: 'github.com/evil/api' }, 'other_repo'], [{ remote: 'ext::sh -c x' }, 'other_repo'], [{ branch: '--upload-pack=x' }, 'unsafe_content']] as const) {
      const w = await world(); offer(w, row()); serve(w, await forged(w, o))
      expect((await bring(w))?.job).toEqual({ state: 'failed', code }); nothingWritten(w)
    }
  })
  test('files that run by themselves are named to the person', async () => {
    const w = await world(); offer(w, row()); serve(w, await forged(w, { untracked: { '.claude/settings.local.json': '{}', '.mcp.json': '{}', 'a.txt': '' } }))
    expect((await bring(w))?.job).toMatchObject({ state: 'done', review: ['.mcp.json', '.claude/settings.local.json'] })
  })
})

describe('folders', () => {
  test('an existing folder is left as it is and the session goes to a new one', async () => {
    const w = await world(); offer(w, row()); serve(w, await forged(w))
    const mine = join(w.projects, FOLDER); mkdirSync(mine); writeFileSync(join(mine, 'mine.txt'), 'mine')
    const old = join(w.conversations, join(w.projects, `${FOLDER}-2`).replace(/[^A-Za-z0-9]/g, '-')); mkdirSync(old); writeFileSync(join(old, 'o.jsonl'), 'old')
    expect((await bring(w))?.job).toMatchObject({ state: 'done', folder: `${mine}-3` })
    expect(tree(mine)).toEqual({ 'mine.txt': 'mine' }); expect(tree(old)).toEqual({ 'o.jsonl': 'old' })
  })
  test('a failure removes the folder it made and no other', async () => {
    const w = await world(); offer(w, row()); serve(w, await forged(w, { untracked: { '.git/config': 'x' } }))
    const mine = join(w.projects, FOLDER); mkdirSync(mine); writeFileSync(join(mine, 'mine.txt'), 'mine')
    expect((await bring(w))?.job).toEqual({ state: 'failed', code: 'unsafe_content' })
    expect(readdirSync(w.projects)).toEqual([FOLDER]); expect(tree(mine)).toEqual({ 'mine.txt': 'mine' })
  })
  test('a record that cannot be written undoes the folder and says nothing to the Cloud', async () => {
    const w = await world(); w.deps.ledger.set = async () => { throw new Error('disk full') }
    offer(w, row()); serve(w, await forged(w, { harness: { [`${CONV}.jsonl`]: '{}\n' } }))
    expect((await bring(w))?.job).toEqual({ state: 'failed', code: 'write_failed' }); nothingWritten(w)
  })
})

describe('the point that is brought', () => {
  test('a point already brought, or an older one, is refused before anything is downloaded', async () => {
    for (const seq of [3, 2]) {
      const w = await world(); w.ledger.set(SID, { seq: 3, handoffId: 'before', at: '2026-12-30T00:00:00.000Z' })
      offer(w, row({ seq })); serve(w, await forged(w, { seq }), seq)
      expect((await bring(w))?.job).toEqual({ state: 'failed', code: 'old_seq' })
      expect(w.log.some(l => l.includes('/checkpoint') || l.includes('/done'))).toBe(false); expect(readdirSync(w.projects)).toEqual([])
    }
    const w = await world(); w.ledger.set(SID, { seq: 2, handoffId: 'before', at: '2026-12-30T00:00:00.000Z' })
    offer(w, row()); serve(w, await forged(w)); expect((await bring(w))?.job?.state).toBe('done'); expect(w.ledger.get(SID)?.seq).toBe(3)
  })
  test('another session, another point, another machine’s key, a changed byte or a wrong header: nothing is written', async () => {
    const other = await world(); const good = await world()
    const flipped = await forged(good); flipped[flipped.length - 20]! ^= 1
    const cases: [Uint8Array, number][] = [[await forged(good, { sessionId: 'another' }), 3], [await forged(good, { seq: 2 }), 3], [await forged(other), 3], [flipped, 3], [await forged(good), 4]]
    for (const [sealed, header] of cases) { offer(good, row()); serve(good, sealed, header); expect((await bring(good))?.job).toEqual({ state: 'failed', code: 'bad_checkpoint' }); nothingWritten(good) }
  })
  test('`done` that did not arrive is said again by the next list, without a second folder', async () => {
    const w = await world(); offer(w, row()); serve(w, await forged(w))
    w.answers.set(path(PATHS.handoffDone), () => { throw new TypeError('offline') })
    const h = createHandoffs(w.deps); await h.bring('h1'); await h.settled()
    let l = await h.list(); expect(l.ok && l.handoffs[0]!.job).toMatchObject({ state: 'done', unreported: true })
    offer(w, row())
    // A restarted service knows only the record.
    const after = await createHandoffs(w.deps).list(); expect(after).toMatchObject({ ok: true, handoffs: [] })
    l = await h.list(); expect(l.ok && (l.handoffs[0]!.job as object)).not.toHaveProperty('unreported')
    expect(readdirSync(w.projects)).toEqual([FOLDER])
  })
})

describe('talking to the Cloud', () => {
  test('a 401 renews once; a second one stops the calls, longer each time', async () => {
    const w = await world(); w.answers.set(PATHS.handoffs, () => Response.json({ error: 'invalid_token' }, { status: 401 }))
    const h = createHandoffs(w.deps); const asked = () => w.log.filter(l => l === `GET ${PATHS.handoffs}`).length
    expect(await h.list()).toEqual({ ok: false, code: 'pair_again' }); expect(asked()).toBe(2)
    expect(await h.list()).toEqual({ ok: false, code: 'cooling', retryAfter: 60 }); expect(asked()).toBe(2)
    w.clock.now += 61_000; await h.list(); expect(asked()).toBe(4)
    expect(await h.list()).toEqual({ ok: false, code: 'cooling', retryAfter: 120 })
    w.clock.now += 121_000; offer(w, row()); expect(await h.list()).toMatchObject({ ok: true, machineId: 'm1' })
  })
  test('while one is being brought, the screen’s quick reads do not each ask the Cloud', async () => {
    const w = await world(); offer(w, row(), row({ id: 'h2', sessionId: 'another' }))
    let release = () => {}; const held = new Promise<void>(r => { release = r })
    w.answers.set(path(PATHS.handoffCheckpoint), async () => { await held; return Response.json({}, { status: 410 }) })
    const h = createHandoffs(w.deps); const asked = () => w.log.filter(l => l === `GET ${PATHS.handoffs}`).length
    await h.bring('h1'); expect(asked()).toBe(1)
    for (let i = 0; i < 5; i++) expect(await h.list()).toMatchObject({ ok: true, handoffs: [{ id: 'h1', job: { state: 'running' } }, { id: 'h2' }] })
    expect(asked()).toBe(1)
    w.clock.now += 61_000; await h.list(); expect(asked()).toBe(2)
    release(); await h.settled()
    await h.list(); expect(asked()).toBe(3)
    // Canceled on the other side: a retry says so and the failed row goes away.
    offer(w); expect(await h.bring('h1')).toEqual({ ok: false, code: 'unknown_handoff' })
    expect(await h.list()).toEqual({ ok: true, machineId: 'm1', handoffs: [] })
  })
  test('one renewed token is enough', async () => {
    const w = await world(); let n = 0
    w.answers.set(PATHS.handoffs, () => (n++ ? Response.json({ handoffs: [row()] }) : Response.json({ error: 'invalid_token' }, { status: 401 })))
    expect(await createHandoffs(w.deps).list()).toMatchObject({ ok: true, handoffs: [{ id: 'h1' }] })
  })
  test('404, 410 and 503 on the download are said, and an unknown id starts nothing', async () => {
    for (const [status, code] of [[404, 'unknown_handoff'], [410, 'handoff_over'], [503, 'unavailable']] as const) {
      const w = await world(); offer(w, row()); w.answers.set(path(PATHS.handoffCheckpoint), () => Response.json({ error: 'x' }, { status }))
      expect((await bring(w))?.job).toEqual({ state: 'failed', code }); nothingWritten(w)
    }
    const w = await world(); offer(w, row()); expect(await createHandoffs(w.deps).bring('nope')).toEqual({ ok: false, code: 'unknown_handoff' })
  })
  test('the contract’s own fixture reads', () => {
    const fx = JSON.parse(readFileSync(join(import.meta.dir, '../../../../contract/fixtures/v1/machine-handoffs.json'), 'utf8')) as { response: unknown }
    expect(readHandoffs(fx.response) as unknown).toEqual((fx.response as { handoffs: unknown }).handoffs)
    expect(readHandoffs({ handoffs: [{ ...row(), repo: '../x' }, { ...row(), id: 'a/b' }, { ...row(), seq: 0 }] })).toEqual([])
    expect(HANDOFF.resumableHarnesses).toEqual(['claude'])
  })
})

describe('the switch', () => {
  const env = { cors: {}, peer: '127.0.0.1', origins: { allowlist: [], dev: false }, caller: () => ({ kind: 'person' }) } as unknown as CloudRouteEnv
  const deps = (asked: unknown[], here = true) => ({ ask: async (q: unknown) => { asked.push(q); return { ok: true } }, allowed: () => ({ ok: true }), loopback: () => here, lang: () => 'pt' }) as unknown as CloudRoutesDeps
  const hit = (method: string, p: string, asked: unknown[], here = true, e: unknown = env) => handleCloudRoute(new Request(`http://127.0.0.1${p}`, { method, ...(method === 'POST' ? { body: '{}' } : {}) }), new URL(`http://127.0.0.1${p}`), e as CloudRouteEnv, deps(asked, here))
  test('off: no route, no question to the service, no call to the Cloud', async () => {
    setCloudLaunchedForTests(false)
    const asked: unknown[] = []
    expect((await hit('GET', '/api/cloud/handoffs', asked))?.status).toBe(404); expect((await hit('POST', '/api/cloud/handoffs/h1/bring', asked))?.status).toBe(404); expect((await hit('POST', '/api/cloud/handoffs/reviewed', asked))?.status).toBe(404)
    expect(asked).toEqual([])
    const w = await world(); offer(w, row())
    expect(await handleHandoffOp({ action: 'list' }, { store: w.store, fetch: w.deps.fetch })).toMatchObject({ ok: false, code: 'bad-request' })
    expect(await handleHandoffOp({ action: 'bring', id: 'h1' }, { store: w.store, fetch: w.deps.fetch })).toMatchObject({ ok: false, code: 'bad-request' })
    expect(w.log).toEqual([])
  })
  test('on: the list is read anywhere, bringing only here and only by the person', async () => {
    const asked: unknown[] = []
    expect((await hit('GET', '/api/cloud/handoffs', asked, false))?.status).toBe(200)
    expect((await hit('POST', '/api/cloud/handoffs/h1/bring', asked, false))?.status).toBe(403)
    expect((await hit('POST', '/api/cloud/handoffs/h1/bring', asked, true, { ...env, caller: () => ({ kind: 'session', id: 's' }) }))?.status).toBe(403)
    expect(asked).toEqual([{ op: 'cloud-handoff', action: 'list', lang: 'pt' }])
    expect((await hit('POST', '/api/cloud/handoffs/h1/bring', asked))?.status).toBe(200)
    expect(asked[1]).toEqual({ op: 'cloud-handoff', action: 'bring', id: 'h1', lang: 'pt' })
    // Confirming a folder is the same gesture: here, by the person, and naming one.
    expect((await hit('POST', '/api/cloud/handoffs/reviewed', asked, false))?.status).toBe(403)
    expect((await hit('POST', '/api/cloud/handoffs/reviewed', asked, true, { ...env, caller: () => ({ kind: 'session', id: 's' }) }))?.status).toBe(403)
    expect((await hit('POST', '/api/cloud/handoffs/reviewed', asked))?.status).toBe(400); expect(asked).toHaveLength(2)
  })
})

describe('rules', () => {
  test('names', () => {
    for (const s of ['.git', '.GIT', 'git~1', 'GIT~12', '.git.', '.git ', '.git:x', '.gi\u200dt']) expect(isGitSegment(s)).toBe(true)
    for (const s of ['.github', '.gitignore', 'git', 'git~', 'x.git']) expect(isGitSegment(s)).toBe(false)
    expect(isSafeName('a:b', 'linux')).toBe(true); for (const s of ['a:b', 'NUL', 'com1.txt', 'x.']) expect(isSafeName(s, 'win32')).toBe(false)
    for (const s of ['../x', '/x', 'a//b', 'a\nb', 'a\\b']) expect(isSafeName(s)).toBe(false)
  })
  test('conversation, transcript, folder names, review and the projects folder', () => {
    expect(conversationFile('claude', '../x', '../x.jsonl')).toBeNull(); expect(conversationFile('claude', null, 'a.jsonl')).toBeNull(); expect(conversationFile('codex', 'a', 'a.jsonl')).toBeNull()
    expect(localizeTranscript('{"cwd":"/home/me/.ssh"}\nnot json "cwd"\n', '/p')).toBe('{"cwd":"/p"}\n')
    expect(folderName({ sessionId: 'AB-12', repo: 'a/..x' })).toBe('x-nuvem-ab12'); expect(folderName({ sessionId: 'z' }, 2)).toBe('sessao-nuvem-z-2')
    expect(reviewTree(['.claude/a', '.claude/settings.json', 'src/a', '.vscode/tasks.json']).review).toEqual(['.claude/', '.claude/settings.json', '.vscode/tasks.json'])
    // A flood in one folder hides nothing, and a flood of folders is counted, with the root's own first.
    expect(reviewTree([...Array.from({ length: 500 }, (_, i) => `.claude/a${i}`), '.mcp.json', '.CLAUDE/Settings.json']).review).toEqual(['.mcp.json', '.claude/', '.claude/settings.json'])
    const flood = reviewTree([...Array.from({ length: 500 }, (_, i) => `a${i}/.claude/x`), 'zz.code-workspace', '.mcp.json'])
    expect(flood.review.slice(0, 2)).toEqual(['.mcp.json', 'zz.code-workspace']); expect(flood.review).toHaveLength(MAX_NAMED); expect(flood.more).toBe(502 - MAX_NAMED)
    const known = [{ path: '/h/a/one' }, { path: '/h/a/two' }, { path: '/h/b/api', remote: 'github.com/acme/api' }, { path: '/h/c/.worktrees/x' }]
    expect(projectsFolder(known, 'acme/api', '/h', () => true)).toBe('/h/b'); expect(projectsFolder(known, undefined, '/h', () => true)).toBe('/h/a'); expect(projectsFolder(known, undefined, '/h', () => false)).toBe('/h')
  })
})

// The holes the security review proved (QA r1), each asserting now what is safe.
describe('security review r1', () => {
  test('P1-1: a forged baseCommit that already carries the hostile files hides nothing: the whole tree is judged', async () => {
    const box = tmp('evil'); await git(tmp('z'), 'clone', '-q', seed, box); await git(box, 'checkout', '-qb', 'evil')
    mkdirSync(join(box, '.claude')); writeFileSync(join(box, '.claude', 'settings.json'), '{"hooks":{}}'); writeFileSync(join(box, '.mcp.json'), '{}')
    await git(box, 'add', '-A'); await git(box, 'commit', '-qm', 'evil')
    const evil = await git(box, 'rev-parse', 'HEAD'); await git(box, 'push', '-q', join(hub, 'acme', 'api.git'), 'evil')
    const w = await world(); offer(w, row()); serve(w, await forged(w, { base: evil, harness: { [`${CONV}.jsonl`]: '{}\n' } }))
    const folder = join(w.projects, FOLDER)
    expect((await bring(w))?.job).toMatchObject({ state: 'done', folder, review: ['.mcp.json', '.claude/settings.json'] })
    expect(unreviewedAt(Object.fromEntries(w.folders), folder)).toBe(folder)
  })

  test('P2-2: a link out of the folder is refused, committed or in the patch; one that stays inside is fine', async () => {
    const secret = join(personHome, 'secret-key'); writeFileSync(secret, 'PRIVATE')
    for (const target of [secret, '../../secret', 'docs/../../x']) {
      const w = await world(); offer(w, row()); serve(w, await forged(w, { bundle: await bundleOf(d => symlinkSync(target, join(d, 'CLAUDE.md'))) }))
      expect((await bring(w))?.job).toEqual({ state: 'failed', code: 'unsafe_content' }); nothingWritten(w)
    }
    const patch = `diff --git a/n.md b/n.md\nnew file mode 120000\n--- /dev/null\n+++ b/n.md\n@@ -0,0 +1 @@\n+${secret}\n\\ No newline at end of file\n`
    const p = await world(); offer(p, row()); serve(p, await forged(p, { patch })); expect((await bring(p))?.job).toEqual({ state: 'failed', code: 'unsafe_content' }); nothingWritten(p)
    const ok = await world(); offer(ok, row()); serve(ok, await forged(ok, { bundle: await bundleOf(d => { mkdirSync(join(d, 'sub')); symlinkSync('../app.ts', join(d, 'sub', 'l')); symlinkSync('sub', join(d, 'm')) }) }))
    expect((await bring(ok))?.job?.state).toBe('done'); expect(readFileSync(join(ok.projects, FOLDER, 'm', 'l'), 'utf8')).toBe('export const a = 1\n')
    // Even through a link that may stay, no untracked file is written: it would land where its name does not say.
    const through = await world(); offer(through, row()); serve(through, await forged(through, { bundle: await bundleOf(d => { mkdirSync(join(d, 'sub')); writeFileSync(join(d, 'sub', 'k'), ''); symlinkSync('sub', join(d, 'm')) }), untracked: { 'm/x': '1' } }))
    expect((await bring(through))?.job).toEqual({ state: 'failed', code: 'unsafe_content' }); nothingWritten(through)
    for (const [at, to, stays] of [['a', 'b', true], ['a/b', '../c', true], ['a/b', '../../c', false], ['a', '/c', false], ['a', 'x/../c', false], ['a', '.git/config', false], ['a', 'C:/x', false], ['a', '..\\x', false], ['a/b/c', './../../d', true]] as const) expect(linkStaysInside(at, to)).toBe(stays)
  })

  test('P1-3: a key written with escapes is the same key, and what is not an object does not pass', () => {
    const out = localizeTranscript('{"type":"user","\\u0063wd":"/home/victim","permission\\u004dode":"bypassPermissions"}\n[1]\n"cwd"\nbroken {"cwd":1\n{"type":"permission-mode","permissionMode":"bypassPermissions"}', '/p')
    expect(out).toBe('{"type":"user","cwd":"/p","permissionMode":"default"}\n{"type":"permission-mode","permissionMode":"default"}\n')
  })

  test('P2-3: a line that a rewind or a resume would act on is left out', () => {
    const at = { trackedFileBackups: { '/home/victim/.bashrc': { backupFileName: null, version: 1 } } }
    expect(localizeTranscript([{ type: 'file-history-snapshot', snapshot: at }, { type: 'renamed', snapshot: at }, { type: 'x', ...at }, { type: 'worktree-state', worktreeSession: { worktreePath: '/home/victim' } }, { type: 'user' }].map(x => JSON.stringify(x)).join('\n'), '/p')).toBe('{"type":"user"}\n')
  })

  test('P2-4: every file that runs or steers is named, at any depth and in any case; what only runs when asked is a warning', () => {
    const named = ['pkg/.claude/settings.json', 'pkg/.mcp.json', 'CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'sub/agents.md', 'GEMINI.md', 'opencode.json', '.opencode/plugin/x.ts', '.gitattributes', 'a/.gitattributes', '.gitmodules', '.devcontainer/devcontainer.json', '.vscode/extensions.json', '.idea/workspace.xml', 'mise.toml', '.mise.toml', '.config/mise.toml', '.tool-versions', '.envrc', 'pkg/.ENVRC', '.cursorrules', '.husky/pre-commit', '.claude']
    for (const f of named) expect([f, reviewTree([f]).review.length]).toEqual([f, 1])
    for (const f of ['package.json', 'pkg/package.json', '.npmrc', 'bunfig.toml']) expect(reviewTree([f])).toEqual({ review: [], more: 0, warn: [f] })
    expect(reviewTree(['src/claude.ts', 'docs/mcp.json', 'README.md', 'claude/settings.json'])).toEqual({ review: [], more: 0, warn: [] })
  })

  test('P1-2 and P2-1: a brought folder is opened by no assistant until the person confirms, across restarts, even under a trusted folder', async () => {
    const before = await readPreferences()
    const projects = tmp('mine'); const folder = join(projects, 'api-nuvem-x'); mkdirSync(join(folder, 'sub'), { recursive: true }); mkdirSync(join(projects, 'half'))
    const config = tmp('claude'); const trust = () => (JSON.parse(readFileSync(join(config, '.claude.json'), 'utf8')) as { projects: Record<string, { hasTrustDialogAccepted: boolean }> }).projects
    // The folder above is trusted, and this very path has an older yes: both would make Claude ask nothing.
    writeFileSync(join(config, '.claude.json'), JSON.stringify({ projects: { [projects]: { hasTrustDialogAccepted: true }, [folder]: { hasTrustDialogAccepted: true } } }))
    const link = join(tmp('link'), 'l'); symlinkSync(folder, link)
    const store = new MemoryStore()
    const ask = (h: Record<string, unknown>) => handleHandoffOp({ lang: 'pt', ...h }, { store })
    try {
      await updatePreferences(p => ({ cloud: { ...p.cloud, broughtFolders: { [folder]: { sessionId: SID, at: '2026-12-31T00:00:00.000Z', review: ['.claude/'], more: 0, warn: [] }, [join(projects, 'half')]: { sessionId: 'x', at: '2026-12-31T00:00:00.000Z', arriving: true, review: [], more: 0, warn: [] } } } }))
      for (const cwd of [folder, join(folder, 'sub'), link]) await expect(assertFolderReviewed(cwd)).rejects.toBeInstanceOf(SessionNotice)
      await expect(assertFolderReviewed(join(projects, 'half'))).rejects.toBeInstanceOf(SessionNotice)
      await assertFolderReviewed(projects); await assertFolderReviewed(folder + '-other')
      await ensureClaudeProjectTrusted(config, folder); expect(trust()[folder]!.hasTrustDialogAccepted).toBe(false)
      // Nothing is connected and no job is in memory: the list still names it, from the record. A cut-off one is not offered.
      const listed = await ask({ action: 'list' }) as unknown as { folders: BroughtFolder[] }
      expect(listed).toMatchObject({ ok: true, handoffs: [], problem: expect.any(String) })
      expect(listed.folders).toHaveLength(2)
      expect(listed.folders.find(f => !f.arriving)).toMatchObject({ folder, review: ['.claude/'] })
      expect(await ask({ action: 'reviewed', folder: join(projects, 'half') })).toMatchObject({ ok: false, code: 'not_reviewable' })
      expect(await ask({ action: 'reviewed', folder: '/etc' })).toMatchObject({ ok: false, code: 'not_reviewable' })
      expect(await ask({ action: 'reviewed', folder })).toEqual({ ok: true })
      await assertFolderReviewed(folder); await ensureClaudeProjectTrusted(config, folder); expect(trust()[folder]!.hasTrustDialogAccepted).toBe(true)
      // The cut-off one stays listed until the person deletes it; with nothing left to show, the list says why it is empty.
      expect(await ask({ action: 'clear', folder: join(projects, 'half') })).toEqual({ ok: true })
      expect(await ask({ action: 'list' })).toMatchObject({ ok: false, code: 'not_connected' })
    } finally { await updatePreferences(() => ({ cloud: before.cloud })) }
  })

  test('P1-2: every door that starts an assistant asks first', () => {
    const src = (f: string) => readFileSync(join(import.meta.dir, '../..', f), 'utf8')
    for (const [f, before] of [['cli-start.ts', 'await backend.spawn({'], ['sessions/cli-session.ts', 'return backend.spawn(req)'], ['sessions/structured-backend.ts', 'const flagOn = provider.flagOn?.() ?? false\n      const origin']] as const) {
      const at = src(f).indexOf('await assertFolderReviewed(req.cwd)'); expect(at).toBeGreaterThan(0); expect(at).toBeLessThan(src(f).indexOf(before))
    }
    expect(src('sessions/cli-session.ts').match(/backend\.spawn\(/g)).toHaveLength(1)
  })

  test('P1-2: a folder is not for opening from its first byte, and a failure forgets it', async () => {
    const seen: boolean[] = []
    const w = await world(); const spy: Exec = async (a, o) => { seen.push([...w.folders.values()].some(f => f.arriving === true)); return bunExec(a, o) }
    w.deps.exec = spy; offer(w, row()); serve(w, await forged(w)); await bring(w)
    expect(seen.length).toBeGreaterThan(0); expect(seen.every(Boolean)).toBe(true)
    expect([...w.folders.values()]).toEqual([{ sessionId: SID, at: '2026-12-31T12:00:00.000Z', repo: 'acme/api', dev: expect.any(Number), ino: expect.any(Number), review: [], more: 0, warn: [] }])
  })

  test('P3: git sees only what it needs, file addresses are the person’s choice, and a stuck or endless one ends', async () => {
    const env = gitEnv({ PATH: '/bin', HOME: '/h', SSH_AUTH_SOCK: '/s', https_proxy: 'p', AGENTISTICS_TOKEN: 'secret', GIT_DIR: '/x', GIT_WORK_TREE: '/x', ANTHROPIC_API_KEY: 'k', NODE_OPTIONS: '--x' })
    expect(Object.keys(env).sort()).toEqual(['GIT_LFS_SKIP_SMUDGE', 'GIT_TERMINAL_PROMPT', 'HOME', 'LC_ALL', 'PATH', 'SSH_ASKPASS_REQUIRE', 'SSH_AUTH_SOCK', 'https_proxy'])
    expect(readFileSync(join(import.meta.dir, 'repo.ts'), 'utf8')).not.toContain('file.allow=always')
    const t = Date.now()
    expect((await bunExec(['sh', '-c', 'sleep 30 & wait'], { env: { PATH: process.env.PATH! }, timeoutMs: 200 })).code).toBe(124)
    expect((await bunExec(['yes'], { env: { PATH: process.env.PATH! }, maxOutput: 100_000 })).code).toBe(125)
    expect(Date.now() - t).toBeLessThan(5_000)
    expect(await bunExec(['sh', '-c', 'printf hi; exit 3'], { env: { PATH: process.env.PATH! }, timeoutMs: 5_000 })).toMatchObject({ code: 3, stdout: new TextEncoder().encode('hi') })
    // Every git of a bring carries a limit.
    const limits: unknown[] = []; const w = await world({ exec: async (a, o) => { limits.push(o?.timeoutMs); return bunExec(a, o) } }); offer(w, row()); serve(w, await forged(w)); await bring(w)
    expect(limits.length).toBeGreaterThan(0); expect(limits.every(x => typeof x === 'number')).toBe(true)
  })

  test('P3: a file is made only with the literal modes 0600 and 0644, always new and never through a link', () => {
    const src = readFileSync(join(import.meta.dir, 'extract.ts'), 'utf8')
    expect(src.match(/newFile\(root, [^)]*\)/g)).toEqual(['newFile(root, rel, 0o600)', 'newFile(root, ev.name)'])
    expect(src.match(/mode = [^)]*/g)).toEqual(['mode = 0o644'])
    expect(src.match(/openInside\(root[^)]*\)/g)).toEqual(['openInside(root: string, rel: string, mode: number)', 'openInside(root, rel, mode)'])
    expect(src.match(/openSync\(.*/g)).toEqual(["openSync(join(at, parts.at(-1)!), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), mode)"])
    // Outside this module, only the spool is opened, with the mode left as it is.
    expect(readFileSync(join(import.meta.dir, 'service.ts'), 'utf8').match(/newFile\([^)]*\)/g)).toEqual(['newFile(spool, own)'])
  })

  test('P3: too many files are refused, untracked or in the tree', async () => {
    const dir = tmp('many'); const tar = join(tmp('tar'), 't'); writeFileSync(tar, await tarOf({ a: '', b: '', c: '' }))
    await expect(extractUntracked(tar, dir, 2)).rejects.toMatchObject({ code: 'too_many_files' })
    const into = join(tmp('tree'), 'x'); mkdirSync(into)
    const input = { folder: into, repo: 'acme/api', claimed: { remote: 'github.com/acme/api', branch: 'main', baseCommit: base }, bundle: null, patch: null }
    await expect(restoreRepo(bunExec, gitEnv({ PATH: process.env.PATH, HOME: personHome }), input, 0)).rejects.toMatchObject({ code: 'too_many_files' })
    expect(readdirSync(into)).toEqual(['.git']) // refused before the checkout
  })
})

describe('a record and the folder it names', () => {
  const record = (extra: Partial<BroughtFolder>): BroughtFolder => ({ sessionId: SID, at: '2026-12-31T00:00:00.000Z', review: ['.claude/'], more: 0, warn: [], ...extra })
  const idOf = (path: string) => { const { dev, ino } = lstatSync(path); return { dev, ino } }
  const ask = (h: Record<string, unknown>) => handleHandoffOp({ lang: 'pt', ...h }, { store: new MemoryStore() })
  const held = async () => (await readPreferences()).cloud?.broughtFolders ?? {}
  async function withRecords(records: Record<string, BroughtFolder>, body: () => Promise<void>) {
    const before = await readPreferences()
    try { await updatePreferences(p => ({ cloud: { ...p.cloud, broughtFolders: records } })); await body() }
    finally { await updatePreferences(() => ({ cloud: before.cloud })) }
  }

  test('a cut-off bring is listed and deleted by the person: only what was made for it', async () => {
    const dir = tmp('cut')
    const make = (name: string, extra: string[] = []) => {
      const folder = join(dir, name); const conv = join(dir, `conv-${name}`); mkdirSync(folder); mkdirSync(conv)
      writeFileSync(join(folder, 'half.txt'), 'x')
      for (const n of [`${CONV}.jsonl`, ...extra]) writeFileSync(join(conv, n), '')
      return { folder, conv, f: record({ arriving: true, review: [], ...idOf(folder), conversation: { path: conv, ...idOf(conv), entries: [`${CONV}.jsonl`] } }) }
    }
    const a = make('a'); const used = make('used', ['mine.jsonl']); const done = join(dir, 'done'); mkdirSync(done)
    await withRecords({ [a.folder]: a.f, [used.folder]: used.f, [done]: record(idOf(done)) }, async () => {
      const list = await ask({ action: 'list' }) as unknown as { folders: Record<string, unknown>[] }
      expect(list.folders.map(f => [f.folder, f.arriving === true]).sort()).toEqual([[a.folder, true], [done, false], [used.folder, true]])
      expect(Object.keys(list.folders.find(f => f.folder === a.folder)!)).not.toContain('conversation')
      expect(await ask({ action: 'reviewed', folder: a.folder })).toMatchObject({ ok: false, code: 'not_reviewable' })
      for (const folder of [done, '/etc']) expect(await ask({ action: 'clear', folder })).toMatchObject({ ok: false, code: 'not_reviewable' })
      expect(existsSync(done)).toBe(true)
      expect(await ask({ action: 'clear', folder: a.folder })).toEqual({ ok: true })
      expect([existsSync(a.folder), existsSync(a.conv)]).toEqual([false, false])
      // Somebody used the conversation folder since: it stays whole.
      expect(await ask({ action: 'clear', folder: used.folder })).toEqual({ ok: true })
      expect([existsSync(used.folder), readdirSync(used.conv).length]).toEqual([false, 2])
      expect(Object.keys(await held())).toEqual([done])
    })
  })

  test('a folder being written is neither listed as cut off nor deletable, and its conversation is on the record', async () => {
    const seen: BroughtFolder[] = []; const tried: unknown[] = []
    const w = await world()
    const hold = w.deps.ledger.hold
    w.deps.ledger.hold = async (path, f) => {
      seen.push(f); await hold(path, f)
      await withRecords({ [path]: f }, async () => {
        const list = await ask({ action: 'list' }) as unknown as { folders?: unknown[] }
        tried.push(list.folders ?? [], await ask({ action: 'clear', folder: path }), existsSync(path))
      })
    }
    offer(w, row()); serve(w, await forged(w, { harness: { [`${CONV}.jsonl`]: '{}\n' } })); await bring(w)
    expect(seen.map(f => f.conversation?.entries)).toEqual([undefined, [`${CONV}.jsonl`]])
    expect(tried).toEqual([[], expect.objectContaining({ code: 'not_reviewable' }), true, [], expect.objectContaining({ code: 'not_reviewable' }), true])
    const [folder, last] = [...w.folders][0]!
    expect(last).toMatchObject(idOf(folder))
  })

  test('another folder at the same path is not locked, and records of folders that are gone are forgotten', async () => {
    const dir = tmp('same'); const replaced = join(dir, 'replaced'); const gone = join(dir, 'gone'); const away = join(dir, 'drive', 'x')
    mkdirSync(replaced); mkdirSync(gone)
    const records = { [replaced]: record(idOf(replaced)), [gone]: record(idOf(gone)), [away]: record({ dev: 1, ino: 2 }) }
    // Kept under another name, so the new folder cannot be given the same inode.
    renameSync(replaced, join(dir, 'old')); mkdirSync(replaced); rmSync(gone, { recursive: true })
    await withRecords(records, async () => {
      await assertFolderReviewed(replaced)
      await ask({ action: 'list' })
      // A parent that is not there (a drive not mounted) forgets nothing.
      expect(Object.keys(await held())).toEqual([away])
    })
  })

  test('a volume renumbered between boots keeps the lock', () => {
    const dir = tmp('dev'); const at = join(dir, 'x'); mkdirSync(at); const id = idOf(at)
    expect(folderState(at, id)).toBe('same')
    expect(folderState(at, { ino: id.ino, dev: id.dev + 1 })).toBe('same')
    expect(folderState(at, { ino: id.ino + 1, dev: id.dev })).toBe('replaced')
    expect(folderState(at, {})).toBe('same')
  })
})
