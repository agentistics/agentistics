// A session sent from this computer to the Cloud, end to end on a real disk with a real git. The Cloud is a function that logs
// every byte it is given; `fetch` itself is replaced, so a request by any other way fails the test that made it.
import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PATHS } from '@agentistics/contract'
import { KMS_PURPOSE, checkpointAad, localCheckpointKms, openCheckpoint, readTar, zstdDecompress, type CheckpointManifest } from '../../../../vault/src/checkpoint/index'
import { bunExec, text, type Exec } from '../../remote-runner/exec'
import { saveCredential, type SealedStore } from '../identity'
import { handleCloudRoute, type CloudRouteEnv, type CloudRoutesDeps } from '../../cloud-routes'
import { setCloudLaunchedForTests } from '../launch'
import { validCloudRunIntentBody } from '../run-intent'
import { gitEnv } from '../handoff/repo'
import { handleExportOp } from './op'
import { conversationFiles, exportSentence, githubSlug, hasSecret, readImport, rowRefusal, secretName, secretsInPatch, type SentRecord, type SourceRow } from './rules'
import { createExports, type ExportDeps, type ExportJob, type Exports } from './service'

const CLOUD = 'https://cloud.example.test'
const roots: string[] = []
const tmp = (p: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `rn9p3-${p}-`))); roots.push(d); return d }
const realFetch = globalThis.fetch
const strays: string[] = []
globalThis.fetch = (async (i: unknown) => { strays.push(String(i)); throw new Error('no network here') }) as unknown as typeof fetch
afterAll(() => { globalThis.fetch = realFetch; setCloudLaunchedForTests(null); for (const r of roots) rmSync(r, { recursive: true, force: true }) })
beforeEach(() => { setCloudLaunchedForTests(true); strays.length = 0 })

const utf8 = (s: string) => new TextEncoder().encode(s)
/** Put together here so that this file carries no secret-looking text of its own. */
const SECRET = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_')
const ID = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const HOME = tmp('home')
const PLAIN = { PATH: process.env.PATH ?? '', HOME, GIT_CONFIG_GLOBAL: '/dev/null', ...ID }
const git = async (cwd: string, ...a: string[]) => { const r = await bunExec(['git', ...a], { cwd, env: PLAIN }); if (r.code !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return text(r.stdout).trim() }

const seed = tmp('seed')
await git(seed, 'init', '-q', '-b', 'main')
writeFileSync(join(seed, 'app.ts'), 'export const a = 1\n')
writeFileSync(join(seed, '.gitignore'), 'ignored/\n')
await git(seed, 'add', '.'); await git(seed, 'commit', '-qm', 'base')
const base = await git(seed, 'rev-parse', 'HEAD')

const CONV = '11111111-2222-4333-8444-555555555555'
const NEIGHBOUR = '99999999-2222-4333-8444-555555555555'
const ROW = 'a1b2c3d4'

class MemoryStore implements SealedStore {
  readonly dir = `memory-${Math.random()}`
  private readonly files = new Map<string, Uint8Array>()
  async read(f: string) { const b = this.files.get(f); return b ? new Uint8Array(b) : null }
  async write(f: string, _p: string, b: Uint8Array) { this.files.set(f, new Uint8Array(b)) }
  async remove(f: string) { this.files.delete(f) }
}

interface Seen { at: string; body: Uint8Array }
interface World {
  repo: string; talks: string; seen: Seen[]; store: SealedStore; ledger: Map<string, SentRecord>; row: { current: (SourceRow & { transcript: string | null }) | null }
  closed: string[]; ran: string[][]
  cloud: { state: string; status: Partial<Record<'state' | 'key' | 'put' | 'committed' | 'intent', number | (() => number | undefined)>>; held: Uint8Array | null; accepted: number }
  /** What the clock waits on: each wait runs it. */
  onWait: { f: (n: number) => void | Promise<void> }
  kms: ReturnType<typeof localCheckpointKms>; deps: ExportDeps; exports: Exports
}
const IMPORT = /^\/v1\/machine\/imports\/([0-9a-f-]{36})(\/key|\/checkpoint|\/committed)?$/

async function world(): Promise<World> {
  const repo = tmp('repo'); await git(tmp('x'), 'clone', '-q', seed, repo)
  await git(repo, 'remote', 'set-url', 'origin', 'git@github.com:acme/api.git')
  const talks = tmp('talks')
  const line = (o: object) => `${JSON.stringify(o)}\n`
  writeFileSync(join(talks, `${CONV}.jsonl`), line({ type: 'user', cwd: repo, text: 'mine' }))
  mkdirSync(join(talks, CONV, 'subagents'), { recursive: true }); writeFileSync(join(talks, CONV, 'subagents', 'agent-1.jsonl'), line({ cwd: repo, text: 'helper' }))
  writeFileSync(join(talks, `${NEIGHBOUR}.jsonl`), line({ text: 'NEIGHBOUR-TALK' }))
  const store = new MemoryStore()
  await saveCredential(store, { cloudUrl: CLOUD, machineId: 'm1', workspaceId: 'w1', refreshToken: 'r' })
  const kms = localCheckpointKms(new Uint8Array(randomBytes(32)), n => new Uint8Array(randomBytes(n)))
  const w = {
    repo, talks, seen: [], store, ledger: new Map(), closed: [], ran: [], kms, onWait: { f: () => {} },
    row: { current: { id: ROW, harness: 'claude', state: 'waiting', cwd: repo, conversationId: CONV, model: 'claude-opus-4-8', transcript: join(talks, `${CONV}.jsonl`) } },
    cloud: { state: 'waiting', status: {}, held: null, accepted: 0 },
  } as unknown as World
  let waits = 0
  const exec: Exec = (argv, o) => { w.ran.push([...argv]); return bunExec(argv, o) }
  w.deps = {
    store, exec, gitEnv: () => gitEnv({ PATH: process.env.PATH, HOME, ...ID }),
    session: async () => w.row.current, close: async id => { w.closed.push(id); return true },
    ledger: { all: async () => Object.fromEntries(w.ledger), set: async (c, r) => { if (r) w.ledger.set(c, r); else w.ledger.delete(c) } },
    sleep: async () => { await w.onWait.f(++waits); await new Promise(r => setTimeout(r, 1)) },
    fetch: async req => {
      const url = new URL(req.url)
      expect(url.origin).toBe(CLOUD)
      if (url.pathname === PATHS.token) return Response.json({ access_token: `t${w.seen.length}`, token_type: 'DPoP', expires_in: 3600 })
      const body = new Uint8Array(await req.arrayBuffer())
      w.seen.push({ at: `${req.method} ${url.pathname}`, body })
      const forced = (k: keyof World['cloud']['status']) => { const s = w.cloud.status[k]; const n = typeof s === 'function' ? s() : s; return n ? Response.json({ error: 'x' }, { status: n }) : null }
      if (url.pathname === '/v1/machine/run-intents') return forced('intent') ?? Response.json({ ok: true }, { status: 201 })
      const m = IMPORT.exec(url.pathname)!
      const json = () => JSON.parse(text(body)) as Record<string, string>
      if (!m[2]) return forced('state') ?? Response.json({ state: w.cloud.state, expiresAt: new Date(Date.now() + 600_000).toISOString() })
      if (m[2] === '/key') {
        const no = forced('key'); if (no) return no
        // The Cloud computes the AAD from what it knows and refuses another name.
        const b = json(); expect(b.name).toBe(`${m[1]}/1`)
        const r = await kms.wrap({ purpose: KMS_PURPOSE, name: b.name!, aad: new Uint8Array(Buffer.from(b.aad!, 'base64')) }, new Uint8Array(Buffer.from(b.cek!, 'base64')))
        return Response.json({ keyRef: r.keyRef, wrapped: Buffer.from(r.wrapped).toString('base64') })
      }
      if (m[2] === '/checkpoint') {
        const no = forced('put'); if (no) return no
        expect(req.headers.get('content-type')).toBe('application/octet-stream')
        w.cloud.held = body
        return Response.json({ size: body.length, sha256: createHash('sha256').update(body).digest('hex') }, { status: 201 })
      }
      const no = forced('committed'); if (no) return no
      const b = json() as unknown as { sha256: string; size: number }
      if (!w.cloud.held || b.sha256 !== createHash('sha256').update(w.cloud.held).digest('hex') || b.size !== w.cloud.held.length) return Response.json({ error: 'mismatch' }, { status: 409 })
      w.cloud.accepted++; w.cloud.state = 'done'
      return Response.json({ sessionId: m[1], state: 'queued' }, { status: 202 })
    },
  }
  w.exports = createExports(w.deps)
  return w
}
const at = (w: World) => w.seen.map(s => s.at.replace(/[0-9a-f-]{36}/, ':id'))
const uploads = (w: World) => w.seen.filter(s => /\/(key|checkpoint|committed)$/.test(s.at))
const jobOf = async (w: World): Promise<ExportJob> => (await w.exports.list()).jobs[0]!
async function send(w: World): Promise<ExportJob> {
  expect(await w.exports.start(ROW)).toMatchObject({ ok: true })
  await w.exports.settled()
  return jobOf(w)
}
/** The person accepts on the page at the n-th time this computer asks. */
const acceptAt = (w: World, n: number) => { w.onWait.f = k => { if (k === n) w.cloud.state = 'receiving' } }

async function opened(w: World): Promise<{ manifest: CheckpointManifest; manifestSha256: string; files: Record<string, string>; raw: Record<string, Uint8Array> }> {
  const id = w.seen.find(s => s.at.endsWith('/checkpoint'))!.at.split('/')[4]!
  const raw: Record<string, Uint8Array> = {}
  const r = await openCheckpoint({
    source: [w.cloud.held!], expect: { sessionId: id, seq: 1 }, opener: { kind: 'kms-l2', kms: w.kms },
    decompress: zstdDecompress,
    onEntry: name => { const parts: Uint8Array[] = []; return { write: c => { parts.push(new Uint8Array(c)) }, end: () => { raw[name] = new Uint8Array(Buffer.concat(parts)) } } },
  })
  return { manifest: r.manifest, manifestSha256: r.header.manifestSha256, raw, files: Object.fromEntries(Object.entries(raw).map(([n, b]) => [n, text(b)])) }
}
async function untrackedOf(tar: Uint8Array): Promise<string[]> {
  const names: string[] = []
  for await (const e of readTar([tar])) if (e.kind === 'start') names.push(e.name)
  return names.sort()
}

describe('nothing leaves before the person accepts', () => {
  test('while it waits only the request and its state are asked; then key, upload, committed, and only then the session ends', async () => {
    const w = await world()
    writeFileSync(join(w.repo, 'app.ts'), 'export const a = 42\n'); writeFileSync(join(w.repo, 'new.txt'), 'UNTRACKED-TEXT')
    let quiet = false
    w.onWait.f = n => {
      if (n < 4) { expect(uploads(w)).toEqual([]); expect(w.closed).toEqual([]) }
      if (n === 4) { quiet = true; w.cloud.state = 'receiving' }
    }
    w.deps.close = async id => { expect(w.cloud.accepted).toBe(1); w.closed.push(id); return true }
    const job = await send(w)
    expect(job.state).toBe('done'); expect(quiet).toBe(true)
    expect(at(w)).toEqual([
      'POST /v1/machine/run-intents', ...Array<string>(5).fill('GET /v1/machine/imports/:id'),
      'POST /v1/machine/imports/:id/key', 'PUT /v1/machine/imports/:id/checkpoint', 'POST /v1/machine/imports/:id/committed',
    ])
    // The request names the repository and the branch; no path of this computer, no talk, no file.
    const intent = JSON.parse(text(w.seen[0]!.body)) as Record<string, unknown>
    expect(intent).toMatchObject({ target: 'cloud', import: true, harness: 'claude', repo: 'acme/api', branch: 'main', model: 'claude-opus-4-8', mode: 'ask' })
    expect(validCloudRunIntentBody(intent)).toBe(true)
    for (const leak of [w.repo, 'mine', 'UNTRACKED-TEXT', CONV]) expect(text(w.seen[0]!.body)).not.toContain(leak)
    for (const s of w.seen.filter(x => x.at.startsWith('GET'))) expect(s.body.length).toBe(0)
    expect(w.closed).toEqual([ROW])
    expect(w.ledger.get(CONV)).toEqual({ cloudId: job.id, rowId: ROW, at: expect.any(String) as unknown as string })
    // git only reads, and never goes to the network.
    const verbs = new Set(w.ran.map(a => a.slice(1).find((x, i, all) => !x.startsWith('-') && all[i - 1] !== '-c')))
    for (const v of ['fetch', 'push', 'pull', 'clone', 'remote-https', 'add', 'commit', 'stash', 'checkout']) expect(verbs.has(v)).toBe(false)
    expect(strays).toEqual([])
  })

  test('canceled in the browser: nothing went, nothing stays here, the session goes on', async () => {
    const w = await world()
    writeFileSync(join(w.repo, 'new.txt'), 'x')
    const before = await git(w.repo, 'status', '--porcelain'); const talks = readdirSync(w.talks).sort(); const inGit = readdirSync(join(w.repo, '.git')).sort()
    w.onWait.f = n => { if (n === 3) w.cloud.state = 'over' }
    expect(await send(w)).toMatchObject({ state: 'failed', code: 'canceled' })
    expect(uploads(w)).toEqual([]); expect(w.closed).toEqual([]); expect(w.ledger.size).toBe(0)
    expect(await git(w.repo, 'status', '--porcelain')).toBe(before); expect(readdirSync(w.talks).sort()).toEqual(talks); expect(readdirSync(join(w.repo, '.git')).sort()).toEqual(inGit)
  })

  test('an unknown state, an unknown request and an expired one never become an upload', async () => {
    for (const set of [(w: World) => { w.cloud.state = 'ready' }, (w: World) => { w.cloud.status.state = 404 }]) {
      const w = await world(); set(w)
      let t = Date.now(); w.deps.now = () => (t += 60_000)
      w.exports = createExports(w.deps)
      expect((await send(w)).state).toBe('failed')
      expect(uploads(w)).toEqual([]); expect(w.closed).toEqual([])
    }
  })
})

describe('what goes', () => {
  test('the chosen conversation and its helpers, never a neighbour; the commits, the changes and the new files', async () => {
    const w = await world()
    writeFileSync(join(w.repo, 'feature.ts'), 'export const f = 2\n'); await git(w.repo, 'add', '.'); await git(w.repo, 'commit', '-qm', 'feature')
    writeFileSync(join(w.repo, 'app.ts'), 'export const a = 42\n'); writeFileSync(join(w.repo, 'new.txt'), 'n')
    writeFileSync(join(w.repo, '.env'), 'A=1'); mkdirSync(join(w.repo, 'ignored')); writeFileSync(join(w.repo, 'ignored', 'x'), 'x'); symlinkSync('/etc/hostname', join(w.repo, 'link'))
    acceptAt(w, 1)
    const job = await send(w)
    expect(job.facts).toMatchObject({ repo: 'acme/api', branch: 'main', commits: 1, excluded: ['.env', 'link'], moreExcluded: 0 })
    const o = await opened(w)
    expect(Object.keys(o.files).filter(n => n.startsWith('harness/')).sort()).toEqual([`harness/${CONV}.jsonl`, `harness/${CONV}/subagents/agent-1.jsonl`])
    for (const b of Object.values(o.files)) expect(b).not.toContain('NEIGHBOUR-TALK')
    // Where the runner opens it, not where it was here.
    expect(JSON.parse(o.files[`harness/${CONV}.jsonl`]!)).toMatchObject({ cwd: '/work/api', text: 'mine' })
    expect(await untrackedOf(o.raw['untracked.tar']!)).toEqual(['new.txt'])
    expect(o.manifest).toMatchObject({ seq: 1, journalSeq: 0, harness: 'claude', harnessSessionRef: CONV, source: { kind: 'machine', id: 'm1' }, excluded: ['.env', 'link'], repo: { host: 'github.com', remote: 'github.com/acme/api', branch: 'main', baseCommit: base } })
    // The repository comes back whole on the other side.
    const there = tmp('there'); await git(tmp('y'), 'clone', '-q', seed, there)
    writeFileSync(join(there, '.git', 'b'), o.raw['repo.bundle']!); writeFileSync(join(there, '.git', 'p'), o.raw['tracked.patch']!)
    await git(there, 'pull', '-q', '.git/b', 'HEAD'); await git(there, 'apply', '.git/p')
    expect(await git(there, 'rev-parse', 'HEAD')).toBe(await git(w.repo, 'rev-parse', 'HEAD'))
    expect(readFileSync(join(there, 'app.ts'), 'utf8')).toBe('export const a = 42\n')
  })

  test('the key is asked for the first point only, bound to this checkpoint', async () => {
    const w = await world(); acceptAt(w, 1); await send(w)
    const k = JSON.parse(text(w.seen.find(s => s.at.endsWith('/key'))!.body)) as { name: string; aad: string; cek: string }
    const { manifest, manifestSha256 } = await opened(w)
    expect(Buffer.from(k.aad, 'base64').equals(Buffer.from(checkpointAad({ sessionId: manifest.sessionId, seq: 1, manifestSha256 })))).toBe(true)
    expect(Buffer.from(k.cek, 'base64').length).toBe(32)
    expect(w.seen.filter(s => s.at.endsWith('/key'))).toHaveLength(1)
  })

  test('the base is where the work left GitHub, a merge included', async () => {
    const w = await world()
    await git(w.repo, 'checkout', '-qb', 'work'); await git(w.repo, 'commit', '-q', '--allow-empty', '-m', 'one')
    await git(w.repo, 'checkout', '-q', 'main'); await git(w.repo, 'commit', '-q', '--allow-empty', '-m', 'theirs'); await git(w.repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    await git(w.repo, 'checkout', '-q', 'work'); await git(w.repo, 'merge', '-q', '--no-edit', 'main')
    acceptAt(w, 1)
    expect((await send(w)).facts).toMatchObject({ branch: 'work', commits: 2 })
    expect((await opened(w)).manifest.repo?.baseCommit).toBe(await git(w.repo, 'rev-parse', 'main'))
  })
})

describe('a secret stops it before anything is asked of the Cloud', () => {
  const places: [string, string, (w: World) => Promise<void>][] = [
    ['in a tracked change', 'app.ts', async w => { writeFileSync(join(w.repo, 'app.ts'), `const t = '${SECRET}'\n`) }],
    ['in a staged change put back on the disk', 'app.ts', async w => { writeFileSync(join(w.repo, 'app.ts'), `const t = '${SECRET}'\n`); await git(w.repo, 'add', '.') }],
    ['past the first MB of a tracked file', 'app.ts', async w => { writeFileSync(join(w.repo, 'app.ts'), `${'x\n'.repeat(900_000)}${SECRET}\n`) }],
    ['in a new file', 'notes.txt', async w => { writeFileSync(join(w.repo, 'notes.txt'), SECRET) }],
    ['in a new UTF-16 file', 'notes.txt', async w => { writeFileSync(join(w.repo, 'notes.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(SECRET, 'utf16le')])) }],
    ['in a commit not on GitHub, taken away by the next one', 'gone.ts', async w => {
      writeFileSync(join(w.repo, 'gone.ts'), SECRET); await git(w.repo, 'add', '.'); await git(w.repo, 'commit', '-qm', 'a')
      await git(w.repo, 'rm', '-q', 'gone.ts'); await git(w.repo, 'commit', '-qm', 'b')
    }],
    // In the patch a binary file is packed and encoded: only reading it from the disk shows what it holds.
    ['in a binary file git follows', 'data.bin', async w => {
      const bin = (s: string) => Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(s), Buffer.from([0])])
      writeFileSync(join(w.repo, 'data.bin'), bin('v1')); await git(w.repo, 'add', '.'); await git(w.repo, 'commit', '-qm', 'bin'); await git(w.repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
      writeFileSync(join(w.repo, 'data.bin'), bin(SECRET))
    }],
    ['a .env in a commit not on GitHub, whatever it holds', '.env', async w => { writeFileSync(join(w.repo, '.env'), 'A=1\n'); await git(w.repo, 'add', '-f', '.env'); await git(w.repo, 'commit', '-qm', 'env') }],
    ['a .env git follows', '.env', async w => { writeFileSync(join(w.repo, '.env'), 'A=1\n'); await git(w.repo, 'add', '-f', '.env') }],
  ]
  for (const [name, file, plant] of places) test(name, async () => {
    const w = await world(); await plant(w)
    for (const r of [await w.exports.check(ROW), await w.exports.start(ROW)]) {
      expect(r).toEqual({ ok: false, code: 'secret', files: [file] })
      expect(exportSentence('secret', 'pt', r.ok ? [] : r.files)).toContain(file)
      expect(JSON.stringify(r)).not.toContain(SECRET)
    }
    expect(w.seen).toEqual([])
  })

  test('in a commit message, named by the commit', async () => {
    const w = await world(); await git(w.repo, 'commit', '-q', '--allow-empty', '-m', `use ${SECRET}`)
    expect(await w.exports.start(ROW)).toMatchObject({ ok: false, code: 'secret', files: [expect.stringMatching(/^commit [0-9a-f]{9}$/)] })
    expect(w.seen).toEqual([])
  })

  test('one written after the request, while the page was open, stops it too', async () => {
    const w = await world()
    w.onWait.f = n => { if (n === 2) { writeFileSync(join(w.repo, 'app.ts'), SECRET); w.cloud.state = 'receiving' } }
    expect(await send(w)).toMatchObject({ state: 'failed', code: 'secret', files: ['app.ts'] })
    expect(uploads(w)).toEqual([]); expect(w.closed).toEqual([])
  })

  test('in the talk it is counted and said, not blocked', async () => {
    const w = await world(); appendFileSync(join(w.talks, `${CONV}.jsonl`), `{"text":"${SECRET}"}\n`)
    expect(await w.exports.check(ROW)).toMatchObject({ ok: true, facts: { conversationSecrets: 1 } })
    expect(w.seen).toEqual([])
  })
})

describe('refused before the request', () => {
  /** A folder of somebody else, shaped like a conversation's. */
  const outside = () => { const d = tmp('outside'); mkdirSync(join(d, 'subagents')); writeFileSync(join(d, 'subagents', 'stolen.jsonl'), '{"text":"OUTSIDE"}\n'); return d }
  const cases: [string, string, (w: World) => void | Promise<void>][] = [
    ...['working', 'approval', 'starting', 'something-new'].map((s): [string, string, (w: World) => void] => [`state ${s}`, 'working', w => { w.row.current!.state = s }]),
    ['something it started still runs', 'working', w => { w.row.current!.background = true }],
    ['it waits for its workers', 'working', w => { w.row.current!.waitingOnWorkers = 1 }],
    ['another assistant', 'other_assistant', w => { w.row.current!.harness = 'gemini' }],
    ['opened outside', 'not_hosted', w => { w.row.current!.state = 'unknown' }],
    ['gone', 'no_session', w => { w.row.current = null }],
    ['no transcript', 'no_conversation', w => { w.row.current!.transcript = null }],
    ['the conversation’s folder is a link', 'linked_conversation', w => { const out = outside(); rmSync(join(w.talks, CONV), { recursive: true }); symlinkSync(out, join(w.talks, CONV)) }],
    ['the helpers’ folder is a link', 'linked_conversation', w => { const out = outside(); rmSync(join(w.talks, CONV, 'subagents'), { recursive: true }); symlinkSync(join(out, 'subagents'), join(w.talks, CONV, 'subagents')) }],
    ['one helper is a link', 'linked_conversation', w => { symlinkSync(join(outside(), 'subagents', 'stolen.jsonl'), join(w.talks, CONV, 'subagents', 'agent-2.jsonl')) }],
    ['the transcript is a link', 'linked_conversation', w => { const f = join(w.talks, `${CONV}.jsonl`); rmSync(f); symlinkSync(join(outside(), 'subagents', 'stolen.jsonl'), f) }],
    ['a commit made while it was read', 'keeps_changing', w => {
      const run = w.deps.exec
      w.deps.exec = async (argv, o) => { if (argv.includes('--others')) await git(w.repo, 'commit', '-q', '--allow-empty', '-m', 'meanwhile'); return run(argv, o) }
      w.exports = createExports(w.deps)
    }],
    ['not on GitHub', 'not_github', w => git(w.repo, 'remote', 'set-url', 'origin', 'https://gitlab.com/acme/api.git').then(() => {})],
    ['not a repository', 'no_repo', w => { w.row.current!.cwd = w.talks }],
    ['nothing of it on GitHub', 'no_base', w => git(w.repo, 'remote', 'remove', 'origin').then(() => git(w.repo, 'remote', 'add', 'origin', 'https://github.com/acme/api')).then(() => {})],
    ['over the ceiling', 'too_large', async w => { await bunExec(['truncate', '-s', '600M', join(w.talks, `${CONV}.jsonl`)], { env: PLAIN }) }],
    ['not connected', 'not_connected', async w => { await w.store.remove('machine-credential.json'); const s = new MemoryStore(); w.deps.store = s; w.exports = createExports(w.deps) }],
  ]
  for (const [name, code, set] of cases) test(name, async () => {
    const w = await world(); await set(w)
    expect(await w.exports.start(ROW)).toMatchObject({ ok: false, code })
    expect(await w.exports.check(ROW)).toMatchObject({ ok: false, code })
    expect(w.seen).toEqual([]); expect(w.closed).toEqual([])
  })
  test('asking twice answers the same request', async () => {
    const w = await world()
    const a = await w.exports.start(ROW); const b = await w.exports.start(ROW)
    expect(b).toEqual(a); expect(at(w).filter(x => x.startsWith('POST'))).toHaveLength(1)
    w.cloud.state = 'over'; await w.exports.settled()
  })
})

describe('the session goes on here until the Cloud has it', () => {
  test('a refused or lost `committed` ends nothing', async () => {
    for (const [status, code] of [[409, 'refused'], [410, 'canceled'], [401, 'access_lost']] as const) {
      const w = await world(); acceptAt(w, 1); w.cloud.status.committed = status
      expect(await send(w)).toMatchObject({ state: 'failed', code }); expect(w.closed).toEqual([]); expect(w.ledger.size).toBe(0)
      // A refusal is an answer: it is not asked again.
      expect(w.seen.filter(s => s.at.endsWith('/committed'))).toHaveLength(1)
    }
  })
  test('silence on `committed` keeps the record, and the next look settles it with the same words', async () => {
    const w = await world(); acceptAt(w, 1); w.cloud.status.committed = 503
    expect((await send(w)).state).toBe('failed'); expect(w.closed).toEqual([])
    const facts = w.ledger.get(CONV)!.commit!
    expect((await w.exports.list()).sent).toEqual({}); await w.exports.settled()
    w.cloud.status = {}
    const again = createExports(w.deps); await again.list(); await again.settled()
    expect(JSON.parse(text(w.seen.at(-1)!.body))).toEqual(facts)
    expect(w.closed).toEqual([ROW]); expect((await again.list()).sent[CONV]).toMatchObject({ rowId: ROW })
  })
  test('an answer that comes late does not cut a turn the person started meanwhile', async () => {
    const w = await world(); acceptAt(w, 1); w.cloud.status.committed = 503
    await send(w); w.cloud.status = {}; w.row.current!.state = 'working'
    const again = createExports(w.deps); await again.list(); await again.settled()
    expect(w.closed).toEqual([]); expect(w.ledger.get(CONV)).toMatchObject({ stillOpen: true }); expect(w.ledger.get(CONV)!.commit).toBeUndefined()
  })
  test('the Cloud has it and the local one could not be ended: both are said', async () => {
    const w = await world(); acceptAt(w, 1); w.deps.close = async () => false; w.exports = createExports(w.deps)
    expect(await send(w)).toMatchObject({ state: 'done', stillOpen: true }); expect(w.ledger.get(CONV)).toMatchObject({ stillOpen: true })
  })
  test('it went back to work while the page was open: waited for, then sent as it ended', async () => {
    const w = await world()
    w.onWait.f = n => {
      if (n === 1) { w.cloud.state = 'receiving'; w.row.current!.state = 'working' }
      if (n === 3) { expect(uploads(w)).toEqual([]); appendFileSync(join(w.talks, `${CONV}.jsonl`), '{"text":"LATER"}\n'); w.row.current!.state = 'waiting' }
    }
    expect((await send(w)).state).toBe('done'); expect((await opened(w)).files[`harness/${CONV}.jsonl`]).toContain('LATER')
  })
  test('it changed during the upload: read and sent again before `committed`', async () => {
    const w = await world(); acceptAt(w, 1); let n = 0
    w.cloud.status.put = () => { if (++n === 1) appendFileSync(join(w.talks, `${CONV}.jsonl`), '{"text":"LATER"}\n'); return undefined }
    expect((await send(w)).state).toBe('done')
    expect(w.seen.filter(s => s.at.endsWith('/checkpoint'))).toHaveLength(2); expect(w.seen.filter(s => s.at.endsWith('/committed'))).toHaveLength(1)
    const last = w.cloud.held!; expect(last.length).toBeGreaterThan(0)
  })
  test('access lost: a 401 after the renewed token stops it, without asking on', async () => {
    for (const step of ['state', 'key', 'put'] as const) {
      const w = await world(); acceptAt(w, 1)
      w.cloud.status[step] = 401
      expect(await send(w)).toMatchObject({ state: 'failed', code: 'access_lost' })
      const n = w.seen.length; await new Promise(r => setTimeout(r, 20)); expect(w.seen.length).toBe(n); expect(n).toBeLessThan(8); expect(w.closed).toEqual([])
    }
  })
  /** `invalid_token` on the first `times` uploads; counts the tokens asked and the readings made. */
  async function expired(times: number) {
    const w = await world(); acceptAt(w, 1); let tokens = 0; let puts = 0
    const cloud = w.deps.fetch!
    w.deps.fetch = async req => {
      const p = new URL(req.url).pathname
      if (p === PATHS.token) tokens++
      if (p.endsWith('/checkpoint') && ++puts <= times) { await req.arrayBuffer(); return Response.json({ error: 'invalid_token' }, { status: 401 }) }
      return cloud(req)
    }
    w.exports = createExports(w.deps)
    const job = await send(w)
    return { w, job, tokens, puts, readings: w.ran.filter(a => a.includes('--others')).length }
  }
  test('the token expired on the upload: renewed once, sealed again from the same reading', async () => {
    const r = await expired(1)
    expect(r.job.state).toBe('done'); expect(r).toMatchObject({ tokens: 2, puts: 2, readings: 2 }) // one reading to check, one to send
    expect((await opened(r.w)).files[`harness/${CONV}.jsonl`]).toContain('mine')
  })
  test('refused again right after a good renewal: access lost, no third try', async () => {
    const r = await expired(9)
    expect(r.job).toMatchObject({ state: 'failed', code: 'access_lost' }); expect(r).toMatchObject({ tokens: 2, puts: 2, readings: 2 }); expect(r.w.closed).toEqual([])
  })
  test('without the consent there is no key, and without the key no upload', async () => {
    const w = await world(); acceptAt(w, 1); w.cloud.status.key = 403
    expect((await send(w)).state).toBe('failed'); expect(w.cloud.held).toBeNull(); expect(w.seen.some(s => s.at.endsWith('/checkpoint'))).toBe(false)
  })
})

describe('the switch and the routes', () => {
  const env = { cors: {}, peer: '127.0.0.1', origins: { allowlist: [], dev: false }, caller: () => ({ kind: 'person' }) } as unknown as CloudRouteEnv
  const deps = (asked: unknown[], urls: string[], here = true) => ({
    ask: async (q: { action?: string }) => { asked.push(q); return q.action === 'list' ? { ok: true, jobs: [{ id: 'i', link: 'https://x/#k=1' }], sent: {} } : q.action === 'start' ? { ok: true, id: 'i', link: 'https://x/#k=1' } : { ok: true } },
    allowed: () => ({ ok: true }), loopback: () => here, lang: () => 'pt', openUrl: async (u: string) => { urls.push(u); return true },
  }) as unknown as CloudRoutesDeps
  const hit = (method: string, p: string, o: { asked?: unknown[]; urls?: string[]; here?: boolean; env?: unknown; body?: unknown } = {}) =>
    handleCloudRoute(new Request(`http://127.0.0.1${p}`, { method, ...(method === 'POST' ? { body: JSON.stringify(o.body ?? { sessionId: ROW }) } : {}) }), new URL(`http://127.0.0.1${p}`), (o.env ?? env) as CloudRouteEnv, deps(o.asked ?? [], o.urls ?? [], o.here ?? true))

  test('off: no route, no question to the service, no call to the Cloud', async () => {
    setCloudLaunchedForTests(false)
    const asked: unknown[] = []
    for (const [m, p] of [['GET', ''], ['POST', ''], ['POST', '/check']] as const) expect((await hit(m, `/api/cloud/exports${p}`, { asked }))?.status).toBe(404)
    expect(asked).toEqual([])
    const w = await world()
    for (const action of ['list', 'check', 'start']) expect(await handleExportOp({ action, sessionId: ROW }, { store: w.store, fetch: w.deps.fetch })).toMatchObject({ ok: false, code: 'bad-request' })
    expect(w.seen).toEqual([])
  })
  test('on: asked only here and by the person; the link stays on this computer', async () => {
    const asked: unknown[] = []; const urls: string[] = []
    for (const p of ['', '/check']) {
      expect((await hit('POST', `/api/cloud/exports${p}`, { asked, here: false }))?.status).toBe(403)
      expect((await hit('POST', `/api/cloud/exports${p}`, { asked, env: { ...env, caller: () => ({ kind: 'session', id: 's' }) } }))?.status).toBe(403)
      expect((await hit('POST', `/api/cloud/exports${p}`, { asked, body: { sessionId: ROW, mode: 'bypass' } }))?.status).toBe(400)
    }
    expect(asked).toEqual([])
    expect(await (await hit('POST', '/api/cloud/exports', { asked, urls }))!.json()).toMatchObject({ ok: true, opened: true }); expect(urls).toEqual(['https://x/#k=1'])
    expect(asked).toEqual([{ op: 'cloud-export', action: 'start', sessionId: ROW, lang: 'pt' }])
    expect(JSON.stringify(await (await hit('GET', '/api/cloud/exports'))!.json())).toContain('#k=1')
    expect(JSON.stringify(await (await hit('GET', '/api/cloud/exports', { here: false }))!.json())).not.toContain('#k=1')
  })
})

test('this folder only reads the disk, and writes one thing: `cloud.sent`', () => {
  const src = Object.fromEntries(['rules.ts', 'gather.ts', 'service.ts', 'op.ts'].map(f => [f, readFileSync(join(import.meta.dir, f), 'utf8')]))
  expect(Object.keys(src).filter(f => /from 'node:fs|import\('node:fs|Bun\.(write|file|spawn)|child_process/.test(src[f]!))).toEqual(['gather.ts'])
  expect(/import \{ ([^}]+) \} from 'node:fs'/.exec(src['gather.ts']!)?.[1]).toBe('constants, lstatSync, readdirSync, readFileSync, statSync')
  expect(Object.values(src).join('\n').match(/updatePreferences\(/g)).toHaveLength(1)
  expect(src['op.ts']).toContain('return { cloud: { ...p.cloud, sent: ')
  for (const s of Object.values(src)) expect(s).not.toMatch(/tasks\.json|deliveries\.json|task-store|delivery\/store/)
})

describe('rules', () => {
  test('rows, names, addresses and states', () => {
    const row = (o: Partial<SourceRow>): SourceRow => ({ id: 'x', harness: 'claude', state: 'idle', cwd: '/p', conversationId: CONV, ...o })
    for (const state of ['waiting', 'idle', 'exited', 'lost', 'closed']) expect(rowRefusal(row({ state }))).toBeNull()
    expect(rowRefusal(row({ conversationId: '../x' }))).toBe('no_conversation')
    expect(conversationFiles(CONV, ['b.jsonl', 'a.jsonl', 'x.txt', '../y.jsonl'])).toEqual([`${CONV}.jsonl`, `${CONV}/subagents/a.jsonl`, `${CONV}/subagents/b.jsonl`])
    for (const [u, s] of [['git@github.com:a/b.git', 'a/b'], ['https://github.com/a/b', 'a/b'], ['ssh://git@github.com/a/b.git', 'a/b'], ['https://gitlab.com/a/b', null], ['https://evil.com/github.com/a/b', null], ['https://github.com/a', null], ['', null]] as const) expect(githubSlug(u)).toBe(s)
    // The Cloud's own rule (contract 1.37): refused here, early, not by the intent later.
    for (const u of ['https://github.com/acme-/app', 'https://github.com/acme/.', 'https://github.com/acme/..', `https://github.com/acme/${'n'.repeat(101)}`]) expect({ u, slug: githubSlug(u) }).toEqual({ u, slug: null })
    expect(secretName('.env')).toBe(true); expect(secretName('x/id_rsa')).toBe(true); expect(secretName('.env.example')).toBe(false); expect(secretName('src/a.ts')).toBe(false)
    expect(readImport({ state: 'receiving', expiresAt: 'x' })).toEqual({ state: 'receiving', expiresAt: null }); expect(readImport({ state: 'yes' })).toBeNull(); expect(readImport({})).toBeNull()
  })
  test('the scanner reads everything, and a patch names its file', () => {
    expect(hasSecret(utf8(`${'x '.repeat(1_500_000)}${SECRET}`))).toBe(true); expect(hasSecret(utf8('plain'))).toBe(false); expect(hasSecret(new Uint8Array())).toBe(false)
    const patch = (l: string) => utf8(`diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-x\n+y\ndiff --git a/c d.ts b/c d.ts\n--- a/c d.ts\n+++ b/c d.ts\n@@ -1 +1 @@\n${l}\n`)
    expect(secretsInPatch(patch(`+${SECRET}`))).toEqual(['c d.ts']); expect(secretsInPatch(patch(`-${SECRET}`))).toEqual([])
  })
  test('the contract’s own example of the request passes here, and `import` asks for a Claude session with a repository', () => {
    const b = { intentId: '9f4c2c5a-1d1e-4a5e-8a51-0c8f9a3b7d11', target: 'cloud', harness: 'claude', repo: 'acme/api', import: true, pc: 'x' }
    const ok = (o: object) => validCloudRunIntentBody({ ...b, ...o })
    expect(ok({ harness: 'gemini' })).toBe(false); expect(ok({ repo: undefined })).toBe(false); expect(ok({ import: 'yes' })).toBe(false)
  })
  test('no sentence speaks of what cannot be done by us, and every code has its two languages', () => {
    for (const code of ['not_connected', 'access_lost', 'secret', 'canceled', 'keeps_changing'] as const) { expect(exportSentence(code, 'pt').length).toBeGreaterThan(10); expect(exportSentence(code, 'en')).not.toBe(exportSentence(code, 'pt')) }
    expect(exportSentence('secret', 'en', ['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toContain('a, b, c, d, e and 2 more')
  })
})
