/**
 * cloud/handoff/service.ts — a session taken from the Cloud to THIS computer (contract 1.33, "take to a machine").
 *
 * It runs where the machine's envelope key is (the service). `list` asks the Cloud what waits for this machine; `bring` is
 * the person's gesture here and works in the background, one session at a time:
 *   refuse a point already brought → download → open with this machine's key → a NEW folder → the repository with the
 *   person's git → untracked files → the conversation → remember the point → and only then `done`.
 * A failure removes the folders made for it and nothing else. The session is never opened from here: it arrives closed.
 */
import { createPrivateKey } from 'node:crypto'
import { join } from 'node:path'
import { PATHS, type MachineHandoff } from '@agentistics/contract'
import { CHECKPOINT_MAX_BYTES, CheckpointError, checkpointHpke, openCheckpoint, zstdDecompress, type CheckpointManifest } from '../../../../vault/src/checkpoint/index'
import { HARNESS_DIR } from '../../../../vault/src/checkpoint/manifest'
import type { Exec } from '../../remote-runner/exec'
import { cloudFetch, readCappedObject, readCappedObjectOrEmpty, streamCapped, CappedBodyError, SMALL_BODY_MAX } from '../capped-body'
import { MachineClient, PairingRequiredError, type CloudFetch } from '../client'
import { fingerprintOf, loadCredential, onCredentialChange, type SealedStore, type StoredCredential } from '../identity'
import { createFresh, createSpool, extractUntracked, isFree, newFile, readSpooled, removeFresh, writeFresh, type FreshFolder } from './extract'
import { restoreRepo } from './repo'
import { HandoffError, conversationFile, folderName, localizeTranscript, readHandoffs, reviewTree, type BroughtFolder, type HandoffCode } from './rules'

/** The last point brought of each session: a lower or equal one is a replay (A3). */
export interface Brought { seq: number; handoffId: string; at: string }
export interface HandoffLedger {
  get(sessionId: string): Promise<Brought | null>
  /** The point and its folder, in one write. */
  set(sessionId: string, b: Brought, path: string, folder: BroughtFolder): Promise<void>
  /** Before anything is written in it: a folder cut off in the middle is never one to open. */
  hold(path: string, folder: BroughtFolder): Promise<void>
  /** The folder is gone again. */
  release(path: string): Promise<void>
}

export interface HandoffDeps {
  store: SealedStore
  ledger: HandoffLedger
  exec: Exec
  gitEnv: () => Record<string, string>
  /** The real path of the folder the new one goes in; null = none usable. */
  projectsFolder: (repo: string | undefined) => Promise<string | null>
  /** Where a harness keeps the conversations of `folder`; its parent is made to exist. null = this harness has no known place. */
  conversationFolder: (harness: string, folder: string) => Promise<string | null>
  tmp: string
  fetch?: CloudFetch
  now?: () => number
}

export type HandoffJob =
  | { state: 'waiting' | 'running' }
  | { state: 'done'; folder: string; resumable: boolean; review: string[]; more: number; warn: string[]; /** The Cloud has not been told yet: the next list tries again. */ unreported?: true }
  | { state: 'failed'; code: HandoffCode }

export interface HandoffRow extends MachineHandoff { job?: HandoffJob }
export type HandoffList = { ok: true; machineId: string; handoffs: HandoffRow[] } | { ok: false; code: HandoffCode; retryAfter?: number }

/** 512 MiB of sealed content plus its slack: the ceiling the Cloud itself cuts at. */
const DOWNLOAD_MAX = CHECKPOINT_MAX_BYTES + 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000
const LIST_MAX = 512 * 1024
const COOL_FIRST_MS = 60_000
const COOL_MAX_MS = 15 * 60_000
const MAX_WAITING = 20
const LIST_KEPT_MS = 60_000
const MAX_FOLDER_TRIES = 50

interface Session { key: string; client: MachineClient; coolUntil: number; refusals: number }

export interface Handoffs {
  list(): Promise<HandoffList>
  /** Starts (or finds) the work for one offered session. Resolves as soon as it is accepted. */
  bring(id: string): Promise<{ ok: true } | { ok: false; code: HandoffCode; retryAfter?: number }>
  /** Tests: everything accepted so far has ended. */
  settled(): Promise<void>
}

/** The folders this process is writing right now. A record `arriving` for any other was cut off. */
const writing = new Set<string>()
export const isWriting = (path: string): boolean => writing.has(path)

export function createHandoffs(d: HandoffDeps): Handoffs {
  const now = d.now ?? Date.now
  let session: Session | null = null
  const jobs = new Map<string, { row: MachineHandoff; job: HandoffJob }>()
  let queue: Promise<void> = Promise.resolve()
  let last: { rows: MachineHandoff[]; at: number } | null = null
  const busy = () => [...jobs.values()].some(j => j.job.state === 'waiting' || j.job.state === 'running')
  onCredentialChange(() => { session = null; last = null; for (const [id, j] of jobs) if (j.job.state !== 'waiting' && j.job.state !== 'running') jobs.delete(id) })

  async function paired(): Promise<{ s: Session; credential: StoredCredential }> {
    const credential = await loadCredential(d.store)
    if (!credential) throw new HandoffError('not_connected')
    const key = `${credential.cloudUrl}|${credential.workspaceId}|${credential.machineId}`
    if (session?.key !== key) session = { key, client: new MachineClient({ cloudUrl: credential.cloudUrl, store: d.store, fetch: d.fetch ?? cloudFetch, now }), coolUntil: 0, refusals: 0 }
    return { s: session, credential }
  }

  /** One call as this machine. The client renews its token once; a refusal after that stops every call for a while. */
  async function call(path: string, init: RequestInit = {}, timeoutMs?: number): Promise<Response> {
    const { s } = await paired()
    if (now() < s.coolUntil) throw new HandoffError('cooling', Math.ceil((s.coolUntil - now()) / 1000))
    const cool = () => { s.refusals++; s.coolUntil = now() + Math.min(COOL_MAX_MS, COOL_FIRST_MS * 2 ** (s.refusals - 1)) }
    let res: Response
    try { res = await s.client.request(path, init, timeoutMs) } catch (e) {
      if (e instanceof PairingRequiredError) { cool(); throw new HandoffError('pair_again') }
      throw e
    }
    if (res.status === 401) { cool(); void res.body?.cancel().catch(() => {}); throw new HandoffError('pair_again') }
    if (res.status === 429) {
      const wait = Math.min(3600, Math.max(1, Number(res.headers.get('retry-after')) || 60))
      s.coolUntil = now() + wait * 1000
      void res.body?.cancel().catch(() => {})
      throw new HandoffError('cooling', wait)
    }
    s.refusals = 0
    return res
  }

  const refusalOf = (e: unknown): { ok: false; code: HandoffCode; retryAfter?: number } =>
    e instanceof HandoffError ? { ok: false, code: e.code, ...(e.retryAfter ? { retryAfter: e.retryAfter } : {}) }
      // A failed checkpoint says only its code; the transport's own words can quote the request.
      : { ok: false, code: e instanceof CheckpointError ? 'bad_checkpoint' : e instanceof Error && (e.name === 'VaultRefusalError' || e.name === 'CloudStoreError') ? 'unavailable' : 'unreachable' }

  const pathOf = (template: string, id: string) => template.replace('{handoffId}', encodeURIComponent(id))

  async function offered(): Promise<MachineHandoff[]> {
    const res = await call(PATHS.handoffs)
    if (res.status !== 200) { void res.body?.cancel().catch(() => {}); throw new HandoffError('unavailable') }
    const rows = readHandoffs(await readCappedObject(res, LIST_MAX))
    last = { rows, at: now() }
    return rows
  }

  /** Tells the Cloud the session is here. true = nothing more to say about this handoff. */
  async function report(h: MachineHandoff): Promise<boolean> {
    try {
      const res = await call(pathOf(PATHS.handoffDone, h.id), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seq: h.seq }) })
      await readCappedObjectOrEmpty(res, SMALL_BODY_MAX)
      return res.status < 500
    } catch { return false }
  }

  async function download(h: MachineHandoff, spool: string): Promise<{ manifest: CheckpointManifest; parts: Map<string, string> }> {
    const res = await call(pathOf(PATHS.handoffCheckpoint, h.id), { headers: { accept: 'application/octet-stream' } }, DOWNLOAD_TIMEOUT_MS)
    if (res.status !== 200) {
      void res.body?.cancel().catch(() => {})
      throw new HandoffError(res.status === 404 ? 'unknown_handoff' : res.status === 410 ? 'handoff_over' : 'unavailable')
    }
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
    if (type !== 'application/octet-stream' || res.headers.get('x-checkpoint-seq') !== String(h.seq)) {
      void res.body?.cancel().catch(() => {})
      throw new HandoffError('bad_checkpoint')
    }
    const { envelope } = await (await paired()).s.client.loadIdentity()
    const parts = new Map<string, string>()
    let file: ReturnType<typeof newFile> | null = null
    try {
      const { manifest } = await openCheckpoint({
        source: streamCapped(res, DOWNLOAD_MAX), expect: { sessionId: h.sessionId, seq: h.seq }, decompress: zstdDecompress,
        opener: { kind: 'device', hpke: checkpointHpke, key: { keyId: fingerprintOf(envelope.publicKey), privateKey: createPrivateKey({ key: Buffer.from(envelope.privateKey, 'base64'), format: 'der', type: 'pkcs8' }) } },
        onEntry: name => {
          // The spool's names are ours: a counter, never the entry's.
          const own = `part-${parts.size}`
          file = newFile(spool, own)
          parts.set(name, join(spool, own))
          return file
        },
      })
      return { manifest, parts }
    } catch (e) {
      throw e instanceof CappedBodyError && e.code === 'stream_error' ? new HandoffError('unreachable') : e
    } finally { (file as ReturnType<typeof newFile> | null)?.end() }
  }

  /** Everything on disk, or nothing: the folders made here are gone when this throws. */
  async function write(h: MachineHandoff, manifest: CheckpointManifest, parts: Map<string, string>): Promise<Extract<HandoffJob, { state: 'done' }>> {
    if (manifest.harness !== h.harness) throw new HandoffError('bad_checkpoint')
    if ((manifest.repo !== null) !== (h.repo !== undefined)) throw new HandoffError('other_repo')
    const parent = await d.projectsFolder(h.repo)
    if (!parent) throw new HandoffError('no_folder')
    const made: FreshFolder[] = []
    let held: string | null = null
    try {
      let folder: FreshFolder | null = null
      let conversation: string | null = null
      for (let n = 1; !folder && n <= MAX_FOLDER_TRIES; n++) {
        const path = join(parent, folderName(h, n))
        conversation = await d.conversationFolder(h.harness, path)
        // A conversation folder left by an older session of the same name is somebody's history: take another name.
        if (conversation && !isFree(conversation)) continue
        folder = createFresh(path)
      }
      if (!folder) throw new HandoffError('no_folder')
      made.push(folder)
      const kept = { sessionId: h.sessionId, at: new Date(now()).toISOString(), ...(h.repo ? { repo: h.repo } : {}), dev: folder.dev, ino: folder.ino }
      held = folder.path
      const arriving: BroughtFolder = { ...kept, arriving: true, review: [], more: 0, warn: [] }
      writing.add(folder.path)
      await d.ledger.hold(folder.path, arriving)

      let paths: string[] = []
      if (manifest.repo && h.repo) {
        const sized = (name: string) => (manifest.files.some(f => f.name === name && f.size > 0) ? parts.get(name) ?? null : null)
        paths = await restoreRepo(d.exec, d.gitEnv(), { folder: folder.path, repo: h.repo, claimed: manifest.repo, bundle: sized('repo.bundle'), patch: sized('tracked.patch') })
        const untracked = sized('untracked.tar')
        if (untracked) paths = [...paths, ...await extractUntracked(untracked, folder.path)]
      }

      let main = false
      const files = [...parts].flatMap(([name, path]) => {
        const rel = name.startsWith(HARNESS_DIR) ? conversationFile(h.harness, manifest.harnessSessionRef, name.slice(HARNESS_DIR.length)) : null
        return rel ? [{ rel, path }] : []
      })
      if (conversation && files.length > 0) {
        const root = createFresh(conversation)
        if (!root) throw new HandoffError('write_failed')
        made.push(root)
        await d.ledger.hold(folder.path, { ...arriving, conversation: { ...root, entries: [...new Set(files.map(f => f.rel.split('/')[0]!))] } })
        for (const f of files) {
          writeFresh(root.path, f.rel, localizeTranscript(readSpooled(f.path), folder.path))
          if (f.rel === `${manifest.harnessSessionRef}.jsonl`) main = true
        }
      }
      // From here on this point is brought: written down before the Cloud is told, and a failure to do so undoes the folder.
      const found = reviewTree(paths)
      await d.ledger.set(h.sessionId, { seq: h.seq, handoffId: h.id, at: kept.at }, folder.path, { ...kept, ...found })
      return { state: 'done', folder: folder.path, resumable: h.resumable && main, ...found }
    } catch (e) {
      for (const f of made.reverse()) removeFresh(f)
      if (held) await d.ledger.release(held).catch(() => {})
      throw e instanceof HandoffError || e instanceof CheckpointError ? e : new HandoffError('write_failed')
    } finally { if (held) writing.delete(held) }
  }

  async function run(h: MachineHandoff): Promise<HandoffJob> {
    const before = await d.ledger.get(h.sessionId)
    if (before && h.seq <= before.seq) throw new HandoffError('old_seq')
    const spool = createSpool(d.tmp)
    let out: Extract<HandoffJob, { state: 'done' }>
    try {
      const { manifest, parts } = await download(h, spool.path)
      out = await write(h, manifest, parts)
    } finally { removeFresh(spool) }
    return await report(h) ? out : { ...out, unreported: true }
  }

  return {
    async list() {
      try {
        const { credential } = await paired()
        // The screen reads every few seconds while one is being brought: those reads do not each become a call to the Cloud.
        const rows = busy() && last && now() - last.at < LIST_KEPT_MS ? last.rows : await offered()
        const open: MachineHandoff[] = []
        for (const h of rows) {
          const b = await d.ledger.get(h.sessionId)
          if (b?.handoffId !== h.id || b.seq !== h.seq) { open.push(h); continue }
          // Written here, but the Cloud was not told (offline, restarted): only `done` is missing, and it is said again.
          const j = jobs.get(h.id)?.job
          if (j?.state === 'done' && !j.unreported) continue
          if (await report(h) && j?.state === 'done') delete j.unreported
        }
        const ended = [...jobs].filter(([id]) => !open.some(h => h.id === id)).map(([, j]) => ({ ...j.row, job: j.job }))
        return { ok: true, machineId: credential.machineId, handoffs: [...open.map(h => ({ ...h, ...(jobs.has(h.id) ? { job: jobs.get(h.id)!.job } : {}) })), ...ended] }
      } catch (e) { return refusalOf(e) }
    },
    async bring(id) {
      const current = jobs.get(id)?.job.state
      if (current === 'waiting' || current === 'running' || current === 'done') return { ok: true }
      if ([...jobs.values()].filter(j => j.job.state === 'waiting').length >= MAX_WAITING) return { ok: false, code: 'busy' }
      let row: MachineHandoff | undefined
      try { row = (await offered()).find(h => h.id === id) } catch (e) { return refusalOf(e) }
      // Canceled or expired meanwhile: a failed try at it has nothing more to offer.
      if (!row) { jobs.delete(id); return { ok: false, code: 'unknown_handoff' } }
      const again = jobs.get(id)?.job.state
      if (again === 'waiting' || again === 'running') return { ok: true }
      const entry: { row: MachineHandoff; job: HandoffJob } = { row, job: { state: 'waiting' } }
      jobs.set(id, entry)
      queue = queue.then(async () => {
        entry.job = { state: 'running' }
        try { entry.job = await run(entry.row) } catch (e) { entry.job = { state: 'failed', code: refusalOf(e).code } }
      })
      return { ok: true }
    },
    settled: () => queue,
  }
}
