/**
 * cloud/export/gather.ts — reads what a session on THIS computer is made of: the chosen conversation and the state of its
 * repository since the last commit GitHub has. It only reads: nothing is written here, in the repository or anywhere.
 *
 * The runner's own `gatherEntries` is not used: in its sandbox there is one conversation and no secret, here there are dozens
 * of both. What is scanned is exactly what is packed (the same bytes, read once), so a file that changes in between cannot
 * slip past the scanner.
 */
import { constants, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CHECKPOINT_MAX_BYTES, HARNESS_DIR, UNTRACKED_MAX_BYTES, planUntracked, sha256Hex, tarBytes, tarEntryBytes, TAR_TRAILER_BYTES, tarHeader, writeTar, type CheckpointEntry, type CheckpointManifest } from '../../../../vault/src/checkpoint/index'
import type { Exec } from '../../remote-runner/exec'
import { SAFE_GIT } from '../handoff/repo'
import { localizeTranscript } from '../handoff/rules'
import { ExportError, conversationFiles, githubSlug, hasSecret, secretName, secretsInPatch } from './rules'

export interface Source { cwd: string; conversationId: string; /** The absolute path of its transcript. */ transcript: string }

export interface Pack {
  entries: CheckpointEntry[]
  repo: NonNullable<CheckpointManifest['repo']>
  /** `owner/name`. */
  slug: string
  /** What stays here, sorted. */
  excluded: string[]
  /** Commits GitHub does not have yet. */
  commits: number
  size: number
  /** Lines of the conversation that seem to quote a secret: said to the person, who decides. */
  conversationSecrets: number
  /** `stamp()` when this was read. */
  stamp: string
}

/** Where the runner puts the repository: `<root>/<name>` (remote-runner/main.ts, `AGX_WORK_ROOT`). */
const RUNNER_WORK_ROOT = '/work'
const LOCAL_MS = 5 * 60_000
const LISTING_MAX = 64 * 1024 * 1024
/** Content of the local commits, unpacked. Past it the scan alone would take minutes. */
const SCAN_MAX = 2 * 1024 * 1024 * 1024
const BATCH_BYTES = 16 * 1024 * 1024
const MAX_BOUNDARIES = 20
const SLICE = 4 * 1024 * 1024
/** Names kept in the manifest, whose own size has a ceiling. */
const EXCLUDED_MAX = 2_000

const tick = () => new Promise<void>(r => setImmediate(r))
const text = (b: Uint8Array) => new TextDecoder().decode(b)
const entryOf = (name: string, data: Uint8Array): CheckpointEntry => ({ name, size: data.length, sha256: sha256Hex(data), data })

/** Never through a link, and never stuck on a pipe. */
const readPlain = (path: string): Uint8Array => new Uint8Array(readFileSync(path, { flag: constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0) } as unknown as { flag: string }))
const sizeOfPlain = (path: string): number | null => { try { const s = lstatSync(path); return s.isFile() ? s.size : null } catch { return null } }

/**
 * `O_NOFOLLOW` looks at the last name only, so every step below the assistant's own folder is looked at here: a link at any of
 * them would bring files from outside the conversation, and refuses the session. (The folder above may be a link: people keep
 * their configuration elsewhere, and it is where the transcript was found.) false = there is nothing there.
 */
function plain(s: Source, rel: string, kind: 'file' | 'folder'): boolean {
  let at = dirname(s.transcript)
  const steps = rel.split('/')
  for (const [i, step] of steps.entries()) {
    at = join(at, step)
    const st = lstatSync(at, { throwIfNoEntry: false })
    if (!st) return false
    if (st.isSymbolicLink()) throw new ExportError('linked_conversation')
    if (i < steps.length - 1 || kind === 'folder' ? !st.isDirectory() : !st.isFile()) return false
  }
  return true
}

function conversationOf(s: Source): string[] {
  const folder = `${s.conversationId}/subagents`
  // It may have started none.
  const subagents = plain(s, folder, 'folder') ? readdirSync(join(dirname(s.transcript), folder)) : []
  return conversationFiles(s.conversationId, subagents).filter((f, i) => plain(s, f, 'file') || i === 0)
}

/** Changes when the conversation is written to again. */
export function stamp(s: Source): string {
  return conversationOf(s).map(f => { try { const st = statSync(join(dirname(s.transcript), f)); return `${f}:${st.size}:${st.mtimeMs}` } catch { return `${f}:-` } }).join('|')
}

/** The conversation as the runner can resume it (its folder there), line by line so that a long one does not hold the server. */
async function readConversation(s: Source, folder: string): Promise<{ entries: CheckpointEntry[]; secrets: number }> {
  const entries: CheckpointEntry[] = []
  let secrets = 0
  let total = 0
  for (const f of conversationOf(s)) {
    const path = join(dirname(s.transcript), f)
    const size = sizeOfPlain(path)
    if (size === null) { if (f === `${s.conversationId}.jsonl`) throw new ExportError('no_conversation'); continue }
    if ((total += size) > CHECKPOINT_MAX_BYTES) throw new ExportError('too_large')
    const b = readPlain(path)
    // A folder on the way changed for a link just before the read: what was read is not used.
    if (!plain(s, f, 'file')) throw new ExportError('keeps_changing')
    const out: Uint8Array[] = []
    for (let at = 0; at < b.length;) {
      let end = b.indexOf(10, Math.min(b.length, at + SLICE))
      end = end < 0 ? b.length : end + 1
      const part = localizeTranscript(text(b.subarray(at, end)), folder)
      for (const line of part.split('\n')) if (line && hasSecret(new TextEncoder().encode(line))) secrets++
      out.push(new TextEncoder().encode(part))
      at = end
      await tick()
    }
    entries.push(entryOf(`${HARNESS_DIR}${f}`, new Uint8Array(Buffer.concat(out))))
  }
  if (entries[0] === undefined || entries[0].size === 0) throw new ExportError('no_conversation')
  return { entries, secrets }
}

export async function gather(exec: Exec, env: Record<string, string>, s: Source): Promise<Pack> {
  const before = stamp(s)
  const gitEnv = { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1' }
  let top = s.cwd
  const run = (args: readonly string[], o: { stdin?: Uint8Array; max?: number } = {}) =>
    exec(['git', ...SAFE_GIT, '-c', 'core.quotePath=false', ...args], { cwd: top, env: gitEnv, timeoutMs: LOCAL_MS, maxOutput: o.max ?? LISTING_MAX, ...(o.stdin ? { stdin: o.stdin } : {}) })
  const git = async (args: readonly string[], o: { stdin?: Uint8Array; max?: number } = {}) => {
    const r = await run(args, o)
    if (r.code !== 0) throw new ExportError(r.code === 125 ? 'too_large' : 'repo_failed')
    return r.stdout
  }
  const said = async (...args: string[]) => { const r = await run(args).catch(() => null); return r?.code === 0 ? text(r.stdout).trim() : null }
  const list = async (...args: string[]) => text(await git(args)).split('\0').filter(Boolean)

  const root = await said('rev-parse', '--show-toplevel')
  if (!root) throw new ExportError('no_repo')
  top = root

  // `origin` first: the one the Cloud's GitHub App most likely reaches.
  const remotes = ((await said('remote')) ?? '').split('\n').filter(n => /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(n)).sort((a, b) => Number(b === 'origin') - Number(a === 'origin'))
  let remote: { name: string; slug: string } | null = null
  for (const name of remotes) {
    const slug = githubSlug((await said('remote', 'get-url', name)) ?? '')
    if (slug) { remote = { name, slug }; break }
  }
  if (!remote) throw new ExportError('not_github')

  const head = await said('rev-parse', '--verify', '-q', 'HEAD^{commit}')
  if (!head) throw new ExportError('no_base')
  if ((await list('ls-files', '-u', '-z')).length > 0) throw new ExportError('repo_conflict')
  const branch = (await said('symbolic-ref', '-q', '--short', 'HEAD')) ?? 'HEAD'
  const { base, commits } = await baseOf(git, head, remote.name)

  // The commits: everything they bring, a file added and then taken away included, and their messages.
  const blocked = new Set<string>()
  if (commits > 0) for (const f of await secretsInCommits(git, base, head)) blocked.add(f)
  const bundle = commits > 0 ? await git(['bundle', 'create', '-q', '-', `${base}..HEAD`], { max: CHECKPOINT_MAX_BYTES }) : new Uint8Array(0)

  // The changes not committed. Every option that a person's configuration could turn is said, so the patch always applies.
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--no-relative', '--ignore-submodules=dirty', '--submodule=short']
  const patch = await git([...diff, '--binary', '--full-index', '--src-prefix=a/', '--dst-prefix=b/', head], { max: CHECKPOINT_MAX_BYTES })
  for (const path of await list(...diff, '--name-only', '--diff-filter=d', '-z', head)) {
    const size = sizeOfPlain(join(top, path))
    // The patch of a file this large is already over the ceiling; a link's target is in the patch itself.
    if (secretName(path) || (size !== null && size <= CHECKPOINT_MAX_BYTES && hasSecret(readPlain(join(top, path))))) blocked.add(path)
    await tick()
  }
  for (const f of secretsInPatch(patch)) blocked.add(f)

  const untracked = await readUntracked(top, await list('ls-files', '--others', '--exclude-standard', '-z'))
  for (const f of untracked.blocked) blocked.add(f)
  if (blocked.size > 0) throw new ExportError('secret', [...blocked].sort())

  const conversation = await readConversation(s, `${RUNNER_WORK_ROOT}/${remote.slug.split('/')[1]}`)
  // A commit made while this was read would leave the bundle and the changes speaking of two different moments.
  if (await said('rev-parse', '--verify', '-q', 'HEAD^{commit}') !== head) throw new ExportError('keeps_changing')

  const entries = [
    entryOf('journal.ndjson', new Uint8Array(0)), entryOf('repo.bundle', bundle), entryOf('tracked.patch', patch), entryOf('untracked.tar', untracked.tar), ...conversation.entries,
  ].sort((a, b) => (a.name < b.name ? -1 : 1))
  const size = tarBytes(entries)
  if (size > CHECKPOINT_MAX_BYTES - 8 * 1024 * 1024) throw new ExportError('too_large')
  return {
    entries, slug: remote.slug, repo: { host: 'github.com', remote: `github.com/${remote.slug}`, branch, baseCommit: base },
    excluded: untracked.excluded, commits, size, conversationSecrets: conversation.secrets, stamp: before,
  }
}

type Git = (args: readonly string[], o?: { stdin?: Uint8Array; max?: number }) => Promise<Uint8Array>

/**
 * Where the local work left GitHub: the newest commit of HEAD that some branch of the remote has. After a merge of the remote
 * there is more than one such point; the one that leaves the fewest commits to carry is taken.
 */
async function baseOf(git: Git, head: string, remote: string): Promise<{ base: string; commits: number }> {
  const known = text(await git(['for-each-ref', '--count=1', '--format=%(refname)', `refs/remotes/${remote}/`])).trim()
  if (!known) throw new ExportError('no_base')
  const lines = text(await git(['rev-list', '--boundary', head, '--not', `--remotes=${remote}`])).split('\n').filter(Boolean)
  if (lines.length === 0) return { base: head, commits: 0 }
  let best: { base: string; commits: number } | null = null
  for (const base of lines.filter(l => l.startsWith('-')).map(l => l.slice(1)).slice(0, MAX_BOUNDARIES)) {
    const commits = Number(text(await git(['rev-list', '--count', `${base}..${head}`])).trim())
    if (!best || commits < best.commits) best = { base, commits }
  }
  if (!best) throw new ExportError('no_base')
  return best
}

async function secretsInCommits(git: Git, base: string, head: string): Promise<Set<string>> {
  const found = new Set<string>()
  const names = new Map<string, string>()
  for (const line of text(await git(['rev-list', '--objects', `${base}..${head}`])).split('\n')) {
    const m = /^([0-9a-f]{40,64})(?: (.*))?$/.exec(line)
    if (m) names.set(m[1]!, m[2] ?? '')
  }
  const ids = (list: Iterable<string>) => new TextEncoder().encode([...list].join('\n') + '\n')
  const kinds = text(await git(['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], { stdin: ids(names.keys()) })).split('\n').filter(Boolean)
  const objects = kinds.flatMap(l => { const [id, type, size] = l.split(' '); return type === 'blob' || type === 'commit' ? [{ id: id!, type, size: Number(size) }] : [] })
  if (!objects.every(o => Number.isSafeInteger(o.size))) throw new ExportError('repo_failed')
  if (objects.reduce((n, o) => n + o.size, 0) > SCAN_MAX) throw new ExportError('too_large')
  for (let i = 0; i < objects.length;) {
    const batch: typeof objects = []
    let bytes = 0
    while (i < objects.length && (batch.length === 0 || (bytes + objects[i]!.size <= BATCH_BYTES && batch.length < 5_000))) { bytes += objects[i]!.size; batch.push(objects[i++]!) }
    const out = await git(['cat-file', '--batch'], { stdin: ids(batch.map(o => o.id)), max: bytes + batch.length * 200 })
    let at = 0
    for (const o of batch) {
      const eol = out.indexOf(10, at)
      if (eol < 0 || text(out.subarray(at, eol)) !== `${o.id} ${o.type} ${o.size}`) throw new ExportError('repo_failed')
      const name = o.type === 'commit' ? `commit ${o.id.slice(0, 9)}` : names.get(o.id) || o.id.slice(0, 9)
      if ((o.type === 'blob' && secretName(name)) || hasSecret(out.subarray(eol + 1, eol + 1 + o.size))) found.add(name)
      at = eol + 1 + o.size + 1
    }
    await tick()
  }
  return found
}

/** A link is left here: following it would take a file from outside the project. */
async function readUntracked(top: string, paths: readonly string[]): Promise<{ tar: Uint8Array; excluded: string[]; blocked: string[] }> {
  const left = new Set<string>()
  const sized = paths.flatMap(path => {
    const size = sizeOfPlain(join(top, path))
    // A name the format cannot hold stays here too, instead of failing the whole session.
    try { if (size !== null) { tarHeader(path, size); return [{ path, size }] } } catch { /* below */ }
    left.add(path)
    return []
  })
  const kept = new Map<string, Uint8Array>()
  const blocked: string[] = []
  let used = TAR_TRAILER_BYTES
  const plan = await planUntracked(sized, {
    scanner: async path => {
      await tick()
      const size = sizeOfPlain(join(top, path))
      // Not read: the plan leaves it out for its size, by this same count.
      if (size === null || used + tarEntryBytes(size) > UNTRACKED_MAX_BYTES) return false
      const data = readPlain(join(top, path))
      if (hasSecret(data)) { blocked.push(path); return true }
      kept.set(path, data)
      used += tarEntryBytes(data.length)
      return false
    },
  })
  for (const e of plan.excluded) left.add(e.path)
  const files = plan.included.flatMap(c => {
    const data = kept.get(c.path)
    if (!data) { left.add(c.path); return [] }
    return [{ name: c.path, size: data.length, data }]
  })
  const chunks: Uint8Array[] = []
  for await (const c of writeTar(files)) chunks.push(c)
  return { tar: new Uint8Array(Buffer.concat(chunks)), excluded: [...left].filter(p => p.length <= 4096).sort(), blocked }
}

export const manifestExcluded = (excluded: readonly string[]): string[] => excluded.slice(0, EXCLUDED_MAX)
