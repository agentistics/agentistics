/**
 * cloud/export/service.ts — a session of THIS computer sent to the Cloud (contract 1.34, "send to the Cloud").
 *
 *   refuse here what cannot go → the intent → the person accepts on the Cloud's page (phrase, key, step-up) → read, scan and
 *   seal → upload → `committed` → 202 → and only then the local session ends.
 *
 * Until the Cloud answers `receiving`, nothing of the session has left: the intent names the repository, the branch and the
 * model, and that is all. Nothing is written to the disk on the way, so a request given up in the browser leaves nothing here.
 * A failure at any point leaves the local session as it was.
 */
import { createHash, randomUUID } from 'node:crypto'
import { PATHS } from '@agentistics/contract'
import { CheckpointError, sealCheckpoint, zstdCompress, type CheckpointKms } from '../../../../vault/src/checkpoint/index'
import type { Exec } from '../../remote-runner/exec'
import { cloudFetch, readCappedObjectOrEmpty, SMALL_BODY_MAX } from '../capped-body'
import { MachineClient, PairingRequiredError, type CloudFetch } from '../client'
import { loadCredential, onCredentialChange, type SealedStore, type StoredCredential } from '../identity'
import { makeCloudRunIntent } from '../run-intent'
import { gather, manifestExcluded, stamp, type Pack, type Source } from './gather'
import { ExportError, readImport, rowRefusal, type ExportCode, type ImportState, type SentRecord, type SourceRow } from './rules'

export interface ExportLedger {
  all(): Promise<Record<string, SentRecord>>
  /** null = forget it. */
  set(conversationId: string, r: SentRecord | null): Promise<void>
}

export interface ExportDeps {
  store: SealedStore
  ledger: ExportLedger
  exec: Exec
  gitEnv: () => Record<string, string>
  /** The session as it is NOW, and where its transcript is (null: none on the disk). */
  session: (id: string) => Promise<(SourceRow & { transcript: string | null }) | null>
  /** Ends the local session. false = it is still there. */
  close: (id: string) => Promise<boolean>
  fetch?: CloudFetch
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export interface ExportFacts { repo: string; branch: string; commits: number; size: number; excluded: string[]; moreExcluded: number; conversationSecrets: number }
type Progress =
  | { state: 'waiting' | 'holding' | 'packing' | 'sending' }
  | { state: 'done'; /** The local session could not be ended. */ stillOpen?: true }
  | { state: 'failed'; code: ExportCode; files?: readonly string[] }
export type ExportJob = Progress & { sessionId: string; id: string; link: string; facts: ExportFacts }
export type Refusal = { ok: false; code: ExportCode; files?: readonly string[]; retryAfter?: number }

export interface Exports {
  /** What would go and what would stay. Asks nothing of the Cloud. */
  check(sessionId: string): Promise<{ ok: true; facts: ExportFacts } | Refusal>
  /** Makes the request the person confirms on the Cloud's page; the rest goes on by itself. */
  start(sessionId: string): Promise<{ ok: true; id: string; link: string } | Refusal>
  list(): Promise<{ jobs: ExportJob[]; sent: Record<string, SentRecord> }>
  /** Tests: everything started so far has ended. */
  settled(): Promise<void>
}

const POLL_MS = 3_000
/** An intent lives 10 minutes until the Cloud says otherwise. */
const INTENT_MS = 10 * 60_000
const MAX_OPEN = 5
const TRIES = 5
const UPLOAD_TIMEOUT_MS = 25 * 60_000
const NAMED_MAX = 200
const MODEL = /^[a-z][a-z0-9.-]{1,63}(\[1m\])?$/

const isOpen = (j: ExportJob) => j.state !== 'done' && j.state !== 'failed'
const factsOf = (p: Pack): ExportFacts => ({
  repo: p.slug, branch: p.repo.branch, commits: p.commits, size: p.size, conversationSecrets: p.conversationSecrets,
  excluded: p.excluded.slice(0, NAMED_MAX), moreExcluded: Math.max(0, p.excluded.length - NAMED_MAX),
})
const refusalOf = (e: unknown): { ok: false; code: ExportCode; files?: readonly string[]; retryAfter?: number } => {
  if (e instanceof ExportError) return { ok: false, code: e.code, ...(e.files.length ? { files: e.files } : {}), ...(e.retryAfter ? { retryAfter: e.retryAfter } : {}) }
  if (e instanceof CheckpointError) return { ok: false, code: e.code === 'too-large' ? 'too_large' : 'refused' }
  // The transport's own words can quote the request: they are never repeated.
  return { ok: false, code: e instanceof Error && (e.name === 'VaultRefusalError' || e.name === 'CloudStoreError') ? 'unavailable' : 'unreachable' }
}
/** What may pass by itself: the line, the Cloud's own trouble, a pause it asked for. */
const passes = (code: ExportCode) => code === 'unreachable' || code === 'unavailable' || code === 'cooling'

export function createExports(d: ExportDeps): Exports {
  const now = d.now ?? Date.now
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  const jobs = new Map<string, ExportJob>()
  const starting = new Set<string>()
  const running = new Set<Promise<void>>()
  let client: { key: string; c: MachineClient } | null = null
  /** One session is read and sealed at a time: each is held in memory. */
  let line: Promise<unknown> = Promise.resolve()
  let recovering: Promise<void> | null = null
  onCredentialChange(() => { client = null })

  async function paired(): Promise<{ c: MachineClient; credential: StoredCredential }> {
    const credential = await loadCredential(d.store)
    if (!credential) throw new ExportError('not_connected')
    const key = `${credential.cloudUrl}|${credential.workspaceId}|${credential.machineId}`
    if (client?.key !== key) client = { key, c: new MachineClient({ cloudUrl: credential.cloudUrl, store: d.store, fetch: d.fetch ?? cloudFetch, now }) }
    return { c: client.c, credential }
  }

  /**
   * One call as this machine. The client renews its token once; a 401 after that means the access is gone, and it is the end:
   * asking again, or pairing again, would only repeat the question.
   */
  async function call(path: string, init: RequestInit = {}, timeoutMs?: number): Promise<{ status: number; body: Record<string, unknown> }> {
    const { c } = await paired()
    let res: Response
    try { res = await c.request(path, init, timeoutMs) } catch (e) {
      throw e instanceof PairingRequiredError ? new ExportError('access_lost') : e
    }
    const body = await readCappedObjectOrEmpty(res, SMALL_BODY_MAX)
    // An expired token on a streamed body: the client renews it, and `upload` makes the body again.
    if (res.status === 401 && !(init.body instanceof ReadableStream && body.error === 'invalid_token')) throw new ExportError('access_lost')
    if (res.status === 429) throw new ExportError('cooling', [], Math.min(300, Math.max(1, Number(res.headers.get('retry-after')) || 30)))
    if (res.status >= 500) throw new ExportError('unavailable')
    return { status: res.status, body }
  }
  const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const pathOf = (template: string, id: string) => template.replace('{intentId}', encodeURIComponent(id))

  async function source(sessionId: string): Promise<{ row: SourceRow; from: Source }> {
    const row = await d.session(sessionId)
    const no = rowRefusal(row)
    if (no) throw new ExportError(no)
    if (!row!.transcript) throw new ExportError('no_conversation')
    return { row: row!, from: { cwd: row!.cwd, conversationId: row!.conversationId!, transcript: row!.transcript } }
  }
  const inLine = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = line.then(work)
    line = mine.catch(() => {})
    return mine
  }
  const read = (from: Source) => inLine(() => gather(d.exec, d.gitEnv(), from))

  /** What a refused step means: 404 and 410 say the request is over, anything else that it was not accepted. */
  const ended = (status: number): ExportError => new ExportError(status === 404 || status === 410 || status === 403 ? 'canceled' : status === 413 ? 'too_large' : 'refused')

  async function stateOf(id: string): Promise<ImportState> {
    const r = await call(pathOf(PATHS.importIntent, id))
    if (r.status === 404) return { state: 'over', expiresAt: null }
    const s = r.status === 200 ? readImport(r.body) : null
    if (!s) throw new ExportError('unavailable')
    return s
  }

  function kmsOf(id: string): CheckpointKms {
    return {
      async wrap(ctx, cek) {
        const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
        const r = await call(pathOf(PATHS.importKey, id), post({ name: ctx.name, aad: b64(ctx.aad), cek: b64(cek) }))
        if (r.status !== 200) throw ended(r.status)
        if (typeof r.body.keyRef !== 'string' || typeof r.body.wrapped !== 'string') throw new ExportError('unavailable')
        return { keyRef: r.body.keyRef, wrapped: new Uint8Array(Buffer.from(r.body.wrapped, 'base64')) }
      },
      // Wrap only: this computer has no way, and no need, to open what it sent.
      async unwrap() { throw new CheckpointError('key') },
    }
  }

  /** One reading, sealed again once when the token had expired: the first stream is spent, and its key is gone. */
  async function upload(id: string, pack: Pack, conversationId: string): Promise<NonNullable<SentRecord['commit']>> {
    const facts = await uploadOnce(id, pack, conversationId) ?? await uploadOnce(id, pack, conversationId)
    if (!facts) throw new ExportError('access_lost')
    return facts
  }

  /** Seals and uploads. The Cloud's count of what it holds must be ours. null = the token was not accepted. */
  async function uploadOnce(id: string, pack: Pack, conversationId: string): Promise<SentRecord['commit'] | null> {
    const checkpointId = randomUUID()
    const sealed = await sealCheckpoint({
      manifest: {
        v: 1, checkpointId, sessionId: id, seq: 1, journalSeq: 0, createdAt: new Date(now()).toISOString(),
        source: { kind: 'machine', id: (await paired()).credential.machineId }, harness: 'claude', harnessSessionRef: conversationId, repo: pack.repo,
        excluded: manifestExcluded(pack.excluded), env: { lockfiles: [], toolchains: {} }, credentialRefs: [], artifactManifestSha256: null,
      },
      entries: pack.entries, envelope: { kind: 'kms-l2', kms: kmsOf(id) }, compress: zstdCompress,
    })
    const hash = createHash('sha256')
    let size = 0
    const it = sealed.stream[Symbol.asyncIterator]()
    const body = new ReadableStream<Uint8Array>({
      async pull(c) { const n = await it.next(); if (n.done) c.close(); else { hash.update(n.value); size += n.value.length; c.enqueue(n.value) } },
      // Given up half way: the sealer wipes its key.
      async cancel() { await it.return?.(undefined) },
    })
    const r = await call(pathOf(PATHS.importCheckpoint, id), { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body, duplex: 'half' } as RequestInit, UPLOAD_TIMEOUT_MS)
    if (r.status === 401) return null
    if (r.status !== 201) throw ended(r.status)
    const facts = { sha256: hash.digest('hex'), size, checkpointId }
    if (r.body.sha256 !== facts.sha256 || r.body.size !== facts.size) throw new ExportError('unreachable')
    return facts
  }

  /** Says it again while only the line fails: the same facts get the same answer. */
  async function commit(id: string, facts: NonNullable<SentRecord['commit']>): Promise<void> {
    for (let n = 1; ; n++) {
      try {
        const r = await call(pathOf(PATHS.importCommitted, id), post(facts))
        if (r.status !== 202) throw ended(r.status)
        return
      } catch (e) {
        const no = refusalOf(e)
        // A refusal is an answer; only silence, trouble and a pause are worth asking over.
        if (!passes(no.code) || n >= TRIES) throw e
        await sleep(no.retryAfter ? no.retryAfter * 1000 : POLL_MS * n)
      }
    }
  }

  /** After the 202, and nowhere else. */
  async function leave(conversationId: string, r: SentRecord): Promise<boolean> {
    const { commit: _said, ...sent } = r
    await d.ledger.set(conversationId, sent)
    // An answer that came late (`recover`) may find the person at work here again: that turn is not cut.
    const busy = rowRefusal(await d.session(r.rowId).catch(() => null)) === 'working'
    const closed = !busy && await d.close(r.rowId).catch(() => false)
    if (!closed) await d.ledger.set(conversationId, { ...sent, stillOpen: true })
    return closed
  }

  async function run(job: ExportJob, conversationId: string): Promise<void> {
    const at = (p: Progress) => { for (const k of ['code', 'files', 'stillOpen'] as const) delete (job as unknown as Record<string, unknown>)[k]; Object.assign(job, p) }
    let until = now() + INTENT_MS
    let tries = 0
    for (;;) {
      if (now() > until + 60_000) throw new ExportError('canceled')
      let pause = POLL_MS
      try {
        const s = await stateOf(job.id)
        if (s.expiresAt !== null) until = s.expiresAt
        if (s.state === 'over' || s.state === 'done') throw new ExportError('canceled')
        if (s.state === 'receiving') {
          // The person may have gone on here meanwhile: what goes is the session at rest.
          const src = await source(job.sessionId).catch(e => { if (e instanceof ExportError && e.code === 'working') return null; throw e })
          if (src && src.from.conversationId !== conversationId) throw new ExportError('no_conversation')
          if (!src) at({ state: 'holding' })
          else {
            if (++tries > TRIES) throw new ExportError('keeps_changing')
            at({ state: 'packing' })
            const pack = await read(src.from)
            job.facts = factsOf(pack)
            at({ state: 'sending' })
            const facts = await upload(job.id, pack, conversationId)
            const after = await source(job.sessionId).catch(e => { if (e instanceof ExportError && e.code === 'working') return null; throw e })
            // It went on while it was being sent: what was uploaded is replaced by another reading.
            if (after && stamp(after.from) === pack.stamp) {
              const record: SentRecord = { cloudId: job.id, rowId: job.sessionId, at: new Date(now()).toISOString(), commit: facts }
              await d.ledger.set(conversationId, record)
              try { await commit(job.id, facts) } catch (e) {
                // Silence is not a "no": the record stays, and the next list asks again.
                if (!passes(refusalOf(e).code)) await d.ledger.set(conversationId, null)
                throw e
              }
              at({ state: 'done', ...(await leave(conversationId, record) ? {} : { stillOpen: true as const }) })
              return
            }
          }
        } else at({ state: 'waiting' })
      } catch (e) {
        const no = refusalOf(e)
        const unanswered = (await d.ledger.all())[conversationId]?.commit !== undefined
        if (!passes(no.code) || unanswered || tries >= TRIES) throw e
        if (no.retryAfter) pause = no.retryAfter * 1000
      }
      await sleep(pause)
    }
  }

  /** A `committed` whose answer never came (the service stopped, the line fell): the same words again settle it. */
  async function recover(): Promise<void> {
    for (const [conversationId, r] of Object.entries(await d.ledger.all())) {
      if (!r.commit || [...jobs.values()].some(j => j.id === r.cloudId && isOpen(j))) continue
      try {
        await commit(r.cloudId, r.commit)
        const closed = await leave(conversationId, r)
        for (const j of jobs.values()) if (j.id === r.cloudId) Object.assign(j, { state: 'done', ...(closed ? {} : { stillOpen: true }) })
      } catch (e) { if (!passes(refusalOf(e).code) && refusalOf(e).code !== 'not_connected') await d.ledger.set(conversationId, null) }
    }
  }

  return {
    async check(sessionId) {
      try {
        if (!await loadCredential(d.store)) throw new ExportError('not_connected')
        return { ok: true, facts: factsOf(await read((await source(sessionId)).from)) }
      } catch (e) { return refusalOf(e) }
    },
    async start(sessionId) {
      const open = [...jobs.values()].filter(isOpen)
      const mine = open.find(j => j.sessionId === sessionId)
      if (mine) return { ok: true, id: mine.id, link: mine.link }
      if (starting.has(sessionId) || open.length + starting.size >= MAX_OPEN) return { ok: false, code: 'busy' }
      starting.add(sessionId)
      try {
        const { credential } = await paired()
        const { row, from } = await source(sessionId)
        const facts = factsOf(await read(from))
        // It opens there in `ask`, like one brought here: nobody is at this keyboard to see what a wider mode would do.
        const intent = makeCloudRunIntent(credential.cloudUrl, { harness: 'claude', repo: facts.repo, import: true, ...(facts.branch === 'HEAD' ? {} : { branch: facts.branch }), ...(row.model && MODEL.test(row.model) ? { model: row.model } : {}) })
        const r = await call('/v1/machine/run-intents', post(intent.body))
        if (r.status !== 201) throw new ExportError('refused')
        const job: ExportJob = { state: 'waiting', sessionId, id: intent.body.intentId, link: intent.link, facts }
        jobs.set(sessionId, job)
        const work = run(job, from.conversationId).catch(e => { const { ok: _, retryAfter: _r, ...no } = refusalOf(e); Object.assign(job, { state: 'failed', ...no }) })
        running.add(work)
        void work.finally(() => running.delete(work))
        return { ok: true, id: job.id, link: job.link }
      } catch (e) { return refusalOf(e) } finally { starting.delete(sessionId) }
    },
    async list() {
      recovering ??= recover().catch(() => {}).finally(() => { recovering = null })
      const sent = await d.ledger.all()
      // A `committed` still without its answer is not "sent" yet.
      return { jobs: [...jobs.values()].map(j => ({ ...j })), sent: Object.fromEntries(Object.entries(sent).filter(([, r]) => !r.commit)) }
    },
    async settled() { await Promise.all([...running]); await recovering },
  }
}
