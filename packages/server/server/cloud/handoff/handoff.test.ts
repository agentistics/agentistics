// A session taken from the Cloud to this computer, end to end on a real disk with a real git: the "GitHub" is a local bare
// repository reached through `insteadOf`, the Cloud is a function, the checkpoint is the runner's own, re-wrapped as the
// Cloud does. Threat A7: the content of a checkpoint is hostile until shown otherwise.
import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
import { gitEnv } from './repo'
import { createHandoffs, type Brought, type HandoffDeps, type HandoffRow } from './service'
import { conversationFile, filesToReview, folderName, isGitSegment, isSafeName, localizeTranscript, projectsFolder, readHandoffs } from './rules'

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
  store: SealedStore; projects: string; conversations: string; spool: string; log: string[]; ledger: Map<string, Brought>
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
  const w = { store, projects: tmp('projects'), conversations: tmp('conv'), spool: tmp('spool'), log: [] as string[], ledger: new Map<string, Brought>(), answers: new Map<string, Answer>(), clock: { now: Date.parse('2026-12-31T12:00:00Z') } }
  const deps: HandoffDeps = {
    store, exec: bunExec, gitEnv: () => gitEnv({ PATH: process.env.PATH, HOME: personHome, ...ID }), tmp: w.spool, now: () => w.clock.now,
    ledger: { get: async id => w.ledger.get(id) ?? null, set: async (id, b) => { w.log.push(`ledger ${b.seq}`); w.ledger.set(id, b) } },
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
  expect(w.ledger.size).toBe(0); expect(w.log.some(l => l.includes('/done'))).toBe(false)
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
    expect(got?.job).toEqual({ state: 'done', folder, resumable: true, review: [] })
    expect(tree(folder)).toEqual(tree(box))
    expect(await git(folder, 'rev-parse', 'HEAD')).toBe(await git(box, 'rev-parse', 'HEAD'))
    expect(await git(folder, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('agentistics/work')
    const conv = join(w.conversations, readdirSync(w.conversations)[0]!)
    expect(tree(conv)).toEqual({ [`${CONV}.jsonl`]: `${JSON.stringify({ type: 'user', cwd: folder, permissionMode: 'default', sessionId: CONV })}\n`, [`${CONV}/subagents/agent-1.jsonl`]: '{"a":1}\n' })
    // The order: downloaded, recorded, and `done` last, with the point brought.
    expect(w.log.filter(l => l !== 'token' && l !== `GET ${PATHS.handoffs}`)).toEqual([`GET ${path(PATHS.handoffCheckpoint)}`, 'ledger 3', `POST ${path(PATHS.handoffDone)} {"seq":3}`])
    expect(existsSync(mark)).toBe(false) // the person's own hooks did not run either
    expect(readdirSync(w.spool)).toEqual([])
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
    expect((await bring(w))?.job).toMatchObject({ state: 'done', review: ['.claude/settings.local.json', '.mcp.json'] })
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
    expect((await hit('GET', '/api/cloud/handoffs', asked))?.status).toBe(404); expect((await hit('POST', '/api/cloud/handoffs/h1/bring', asked))?.status).toBe(404)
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
    expect(localizeTranscript('{"cwd":"/home/me/.ssh"}\nnot json "cwd"\n', '/p')).toBe('{"cwd":"/p"}\nnot json "cwd"\n')
    expect(folderName({ sessionId: 'AB-12', repo: 'a/..x' })).toBe('x-nuvem-ab12'); expect(folderName({ sessionId: 'z' }, 2)).toBe('sessao-nuvem-z-2')
    expect(filesToReview(['.claude/a', '.claude/settings.json', 'src/a', '.vscode/tasks.json'])).toEqual(['.claude/', '.claude/settings.json', '.vscode/tasks.json'])
    // A flood in one folder hides nothing.
    expect(filesToReview([...Array.from({ length: 500 }, (_, i) => `.claude/a${i}`), '.mcp.json', '.CLAUDE/Settings.json'])).toEqual(['.claude/', '.claude/settings.json', '.mcp.json'])
    const known = [{ path: '/h/a/one' }, { path: '/h/a/two' }, { path: '/h/b/api', remote: 'github.com/acme/api' }, { path: '/h/c/.worktrees/x' }]
    expect(projectsFolder(known, 'acme/api', '/h', () => true)).toBe('/h/b'); expect(projectsFolder(known, undefined, '/h', () => true)).toBe('/h/a'); expect(projectsFolder(known, undefined, '/h', () => false)).toBe('/h')
  })
})
