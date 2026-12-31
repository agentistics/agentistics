/**
 * remote-runner/checkpoint-io.ts — taking a checkpoint of the workspace (RN.1 `agentistics-checkpoint/v1`) and putting one back.
 *
 * The library is `@agentistics/vault/checkpoint` (pure: bytes in, sealed stream out). This file is the IO around it:
 *   - `gatherEntries`: the journal, the harness's own transcript, `git bundle` of the local commits, the binary diff of the
 *     tracked changes, and the untracked files that pass the exclusion rules (`.env*`, class `secret`, the scanner, 100 MiB);
 *   - `takeCheckpoint`: seal with the `kms-l2` envelope, hand the stream to the transport, report what was left out;
 *   - `restoreCheckpoint`: verify and open, then write the harness files back, apply the repo parts, extract the untracked files.
 * Nothing here names a path outside the workspace and the harness's own directory; every entry name goes through the library's
 * `isSafeEntryPath` before it touches the disk.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import {
  CheckpointError, HARNESS_DIR, isSafeEntryPath, looksLikeSecret, openCheckpoint, planUntracked, readTar, sealCheckpoint, sha256Hex, writeTar,
  zstdCompress, zstdDecompress, type CheckpointEntry, type CheckpointKms, type CheckpointManifest, type EnvelopeOpener, type EnvelopeTarget, type ManifestBase,
} from '../../../vault/src/checkpoint/index'
import { text, type Exec } from './exec'

export interface HarnessFile { /** Relative path under the harness's own directory, `/`-separated. */ path: string; data: Uint8Array }
/** The harness's own transcript(s), as the harness's `--resume` needs them. */
export interface HarnessFiles {
  list(): Promise<HarnessFile[]>
  restore(files: HarnessFile[]): Promise<void>
}

export interface CheckpointPorts {
  exec: Exec
  /** The workspace: `/work/<project>`. */
  workDir: string
  harness: string
  /** The harness's own id for the conversation (what `--resume` takes). */
  harnessSessionRef: () => string | null
  harnessFiles: HarnessFiles
  /** The canonical journal up to `journalSeq`; empty when the runner keeps none. */
  journal: () => Promise<{ bytes: Uint8Array; seq: number }>
  kms: CheckpointKms
  /** `owner/name` this execution serves: a checkpoint of another repository is refused before anything is written. */
  repo?: string
  now?: () => Date
  /** Extra file-content scanner on top of the library's (the Cloud's own secret scanner, say). */
  scanner?: (path: string) => boolean | Promise<boolean>
}

export interface Identity { sessionId: string; executionId: string }

const sha256 = (b: Uint8Array) => sha256Hex(b)
const entryOf = (name: string, data: Uint8Array): CheckpointEntry => ({ name, size: data.length, sha256: sha256(data), data })

async function git(p: CheckpointPorts, args: string[], stdin?: Uint8Array) {
  return p.exec(['git', ...args], { cwd: p.workDir, ...(stdin ? { stdin } : {}), env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/home/runner', GIT_TERMINAL_PROMPT: '0' } })
}

export interface RepoFacts { host: string; remote: string; branch: string; baseCommit: string }

/** What the repository looks like now. `baseCommit` is the commit the clone (or the previous restore) started from. */
export async function repoFacts(p: CheckpointPorts, baseCommit: string): Promise<RepoFacts | null> {
  const url = await git(p, ['config', '--get', 'remote.origin.url'])
  const branch = await git(p, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (url.code !== 0 || branch.code !== 0) return null
  const remote = text(url.stdout).trim().replace(/^https?:\/\//, '').replace(/\.git$/, '')
  // The recorded base is the common point of the starting commit and HEAD: a branch reset behind it (HEAD is an ancestor) or a
  // rewritten one restores to exactly what was here. No common point (an orphan branch): the start stays.
  const common = await git(p, ['merge-base', baseCommit, 'HEAD'])
  return { host: remote.split('/')[0] ?? '', remote, branch: text(branch.stdout).trim(), baseCommit: common.code === 0 ? text(common.stdout).trim() : baseCommit }
}

export type RestoreRefusal = 'base_gone' | 'wrong_repo' | 'bad_manifest'

/** Why a restore cannot be done at all, as opposed to a damaged checkpoint (`CheckpointError`). */
export class RestoreError extends Error {
  override readonly name = 'RestoreError'
  constructor(readonly code: RestoreRefusal) { super(code) }
}

/** The manifest was written inside the sandbox: its repository and names are checked before git sees them. */
async function checkRepo(p: CheckpointPorts, repo: NonNullable<CheckpointManifest['repo']>): Promise<void> {
  if (p.repo && repo.remote.toLowerCase() !== `github.com/${p.repo}`.toLowerCase()) throw new RestoreError('wrong_repo')
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(repo.baseCommit)) throw new RestoreError('bad_manifest')
  if (repo.branch !== 'HEAD' && (repo.branch.startsWith('-') || (await git(p, ['check-ref-format', `refs/heads/${repo.branch}`])).code !== 0)) throw new RestoreError('bad_manifest')
}

/** Puts HEAD on the manifest's branch at its base commit; a commit the clone lacks (force-push) is asked for by SHA. */
async function checkoutBase(p: CheckpointPorts, repo: NonNullable<CheckpointManifest['repo']>): Promise<void> {
  const has = async () => (await git(p, ['cat-file', '-e', `${repo.baseCommit}^{commit}`])).code === 0
  if (!await has()) {
    // The runner's default environment (with its proxy), not the local-only one.
    await p.exec(['git', 'fetch', '--no-tags', 'origin', repo.baseCommit], { cwd: p.workDir })
    if (!await has()) throw new RestoreError('base_gone')
  }
  const r = await git(p, repo.branch === 'HEAD' ? ['checkout', '--detach', repo.baseCommit] : ['checkout', '-B', repo.branch, repo.baseCommit])
  if (r.code !== 0) throw new CheckpointError('malformed')
}

export interface Gathered { entries: CheckpointEntry[]; excluded: string[]; journalSeq: number; repo: RepoFacts | null }

export async function gatherEntries(p: CheckpointPorts, baseCommit: string, lost: readonly string[] = [], history: unknown = null): Promise<Gathered> {
  const entries: CheckpointEntry[] = []
  if (history) entries.push(entryOf(HISTORY_ENTRY, new TextEncoder().encode(JSON.stringify(history))))
    entries.push(entryOf(LOST_ENTRY, new TextEncoder().encode(JSON.stringify([...lost]))))
  const journal = await p.journal()
  // TODO s-5965fbbf87: the harness transcript below travels raw; pack text must never reach checkpoints or history.
  entries.push(entryOf('journal.ndjson', journal.bytes))
  for (const f of await p.harnessFiles.list()) {
    if (!isSafeEntryPath(f.path)) continue
    entries.push(entryOf(`${HARNESS_DIR}${f.path}`, f.data))
  }
  const repo = await repoFacts(p, baseCommit)
  let excluded: string[] = []
  if (repo) {
    const bundle = await git(p, ['bundle', 'create', '-', `${baseCommit}..HEAD`])
    // An empty range is not a failure: there are simply no local commits.
    entries.push(entryOf('repo.bundle', bundle.code === 0 ? bundle.stdout : new Uint8Array(0)))
    const diff = await git(p, ['diff', '--binary', 'HEAD'])
    entries.push(entryOf('tracked.patch', diff.code === 0 ? diff.stdout : new Uint8Array(0)))
    const others = await git(p, ['ls-files', '--others', '--exclude-standard', '-z'])
    const paths = text(others.stdout).split('\0').filter(Boolean)
    const sized = paths.flatMap(path => { try { const st = statSync(join(p.workDir, path)); return st.isFile() ? [{ path, size: st.size }] : [] } catch { return [] } })
    const plan = await planUntracked(sized, {
      scanner: async path => looksLikeSecret(new Uint8Array(readFileSync(join(p.workDir, path)))) || (p.scanner ? await p.scanner(path) : false),
    })
    const files = plan.included.map(c => ({ name: c.path, size: c.size, data: new Uint8Array(readFileSync(join(p.workDir, c.path))) }))
    const tar = new Uint8Array(Buffer.concat(await collectChunks(writeTar(files))))
    entries.push(entryOf('untracked.tar', tar))
    excluded = plan.excluded.map(e => e.path)
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return { entries, excluded: excluded.sort(), journalSeq: journal.seq, repo }
}

async function collectChunks(it: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> {
  const out: Uint8Array[] = []
  for await (const c of it) out.push(c)
  return out
}

/**
 * The command lines of background processes that did not survive the checkpoint (a dev server, a watch). The format's entry names are a
 * closed set (fixed names + the harness directory), so this rides under the harness directory with a reserved name and is filtered out
 * of the files written back to the harness.
 */
export const LOST_ENTRY = `${HARNESS_DIR}.agx-lost.json`

/** What the hub confirmed of the session's history when this checkpoint was taken (history.ts): a resume's proof. Same reserved place as `LOST_ENTRY`. */
export const HISTORY_ENTRY = `${HARNESS_DIR}.agx-history.json`

export interface TakeResult { seq: number; sha256: string; size: number; checkpointId: string; excluded: string[]; lost: string[] }

/** The transport takes the sealed stream; it answers with nothing — a throw means it did not land. */
export type PutCheckpoint = (seq: number, sealed: AsyncIterable<Uint8Array>) => Promise<void>

export async function takeCheckpoint(p: CheckpointPorts, id: Identity & { seq: number; baseCommit: string; lost?: readonly string[]; history?: unknown }, put: PutCheckpoint): Promise<TakeResult> {
  const g = await gatherEntries(p, id.baseCommit, id.lost, id.history)
  const base: ManifestBase = {
    v: 1, checkpointId: randomUUID(), sessionId: id.sessionId, seq: id.seq, journalSeq: g.journalSeq, createdAt: (p.now?.() ?? new Date()).toISOString(),
    source: { kind: 'remote-runner', id: id.executionId }, harness: p.harness, harnessSessionRef: p.harnessSessionRef(), repo: g.repo,
    excluded: g.excluded, env: { lockfiles: [], toolchains: {} }, credentialRefs: [], artifactManifestSha256: null,
  }
  const target: EnvelopeTarget = { kind: 'kms-l2', kms: p.kms }
  const sealed = await sealCheckpoint({ manifest: base, entries: g.entries, envelope: target, compress: zstdCompress })
  // Hash and count what actually goes out, so `committed` names the bytes the store holds.
  const hash = createHash('sha256')
  let size = 0
  await put(id.seq, (async function* () { for await (const c of sealed.stream) { hash.update(c); size += c.length; yield c } })())
  return { seq: id.seq, sha256: hash.digest('hex'), size, checkpointId: base.checkpointId, excluded: g.excluded, lost: [...(id.lost ?? [])] }
}

export interface Restored { manifest: CheckpointManifest; harnessSessionRef: string | null; baseCommit: string | null; /** What the previous run lost when it was suspended. */ lost: string[]; /** The history cursor the checkpoint kept, unread (history.ts checks it); null: none. */ history: unknown }

/** Opens `source`, writes the harness files back and applies the repo parts on top of a fresh clone at `workDir`. */
export async function restoreCheckpoint(p: CheckpointPorts, id: Identity & { seq: number }, source: AsyncIterable<Uint8Array>, opener?: EnvelopeOpener): Promise<Restored> {
  const parts = new Map<string, Uint8Array[]>()
  const opened = await openCheckpoint({
    source, expect: { sessionId: id.sessionId, seq: id.seq }, opener: opener ?? { kind: 'kms-l2', kms: p.kms }, decompress: zstdDecompress,
    onEntry: name => { const arr: Uint8Array[] = []; parts.set(name, arr); return { write: c => { arr.push(new Uint8Array(c)) }, end: () => {} } },
  })
  const bytes = (name: string) => new Uint8Array(Buffer.concat(parts.get(name) ?? []))
  const m = opened.manifest

  if (m.repo) {
    await checkRepo(p, m.repo)
    await checkoutBase(p, m.repo)
  }
  await p.harnessFiles.restore([...parts.keys()].filter(n => n.startsWith(HARNESS_DIR) && n !== LOST_ENTRY && n !== HISTORY_ENTRY).map(n => ({ path: n.slice(HARNESS_DIR.length), data: bytes(n) })))

  if (m.repo) {
    const bundle = bytes('repo.bundle')
    if (bundle.length > 0) {
      const f = join(p.workDir, '.git', 'agx-restore.bundle')
      writeFileSync(f, bundle)
      const r = await git(p, ['fetch', f, '+HEAD:refs/agx/restored'])
      if (r.code !== 0) throw new CheckpointError('malformed')
      // The clone was just put on the base: the branch moves to the bundle's head, whatever history led there.
      const m2 = await git(p, ['reset', '--hard', 'refs/agx/restored'])
      if (m2.code !== 0) throw new CheckpointError('malformed')
    }
    const patch = bytes('tracked.patch')
    if (patch.length > 0) {
      const r = await git(p, ['apply', '--index', '--whitespace=nowarn', '-'], patch)
      if (r.code !== 0) throw new CheckpointError('malformed')
    }
    const root = resolve(p.workDir)
    await extractTar(bytes('untracked.tar'), root)
  }
  let lost: string[] = []
  try { const j = JSON.parse(new TextDecoder().decode(bytes(LOST_ENTRY))) as unknown; if (Array.isArray(j)) lost = j.filter((x): x is string => typeof x === 'string') } catch { /* an older checkpoint has none */ }
  let history: unknown = null
  try { history = JSON.parse(new TextDecoder().decode(bytes(HISTORY_ENTRY))) } catch { /* none kept */ }
  return { manifest: m, harnessSessionRef: m.harnessSessionRef, baseCommit: m.repo?.baseCommit ?? null, lost, history }
}

async function extractTar(tar: Uint8Array, root: string): Promise<void> {
  if (tar.length === 0) return
  let name: string | null = null
  let chunks: Uint8Array[] = []
  for await (const ev of readTar([tar])) {
    if (ev.kind === 'start') { name = ev.name; chunks = [] }
    else if (ev.kind === 'data') chunks.push(ev.chunk)
    else if (name !== null) {
      if (!isSafeEntryPath(name)) throw new CheckpointError('malformed')
      const dest = resolve(root, name)
      if (dest !== root && !dest.startsWith(root + sep)) throw new CheckpointError('malformed')
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, Buffer.concat(chunks))
      name = null
    }
  }
}
