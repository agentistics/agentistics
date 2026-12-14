/**
 * cloud/audit-outbox.ts — CLOUD.U13b: the refusals THIS machine made for an organization/workspace key reach
 * the Cloud's Audit (`POST /v1/machine/audit`, contract 06-machine-audit 0.1.0,
 * packages/contract/drafts/machine-audit-0.1.yaml). The Cloud never sees these requests, so only the machine can
 * tell it. Nothing else is sent: sessions opened and keys used are already the Cloud's.
 *
 * What travels is a closed shape: an event id, the type, when, the session id the grant used, the key id and one
 * of three reasons. Never a value, never a name or reference, never a command or path. A reference of the
 * PERSONAL vault is never even queued, and a reference that resolves to no key id is dropped.
 *
 * The backlog (and the last `ref → keyId` answer of `GET /v1/vault/names`, kept for offline) lives in ONE sealed
 * file through the cloud `SealedStore` — this module touches no file itself. It is bound to the pairing: a
 * different machine id, or signing out, discards it. At most 500 events and 7 days; past either the oldest go
 * and are counted in `dropped`.
 */
import { randomBytes } from 'node:crypto'
import { version } from '../../../../package.json'
import { cloudPurpose, cloudSealedName } from '../data-dir'
import type { SealedStore } from './identity'
import { readCappedObject, SMALL_BODY_MAX } from './capped-body'

/** The contract's `x-agentistics-constants.audit`. */
export const MACHINE_AUDIT = {
  path: '/v1/machine/audit',
  maxBatch: 100,
  maxBodyBytes: 65536,
  minIntervalS: 60,
  coalesceS: 3600,
  backlogMaxEvents: 500,
  backlogMaxAgeDays: 7,
} as const

export type DenyReason = 'not_granted' | 'confirm_refused' | 'offline'
export interface AuditEvent {
  eventId: string
  type: 'vault.use_denied'
  at: string
  sessionId: string
  keyId: string
  reason: DenyReason
}
/** One refusal as the broker saw it. `keyId` is given when the grant knows it; otherwise `ref` is looked up. */
export interface Refusal { sessionId: string; ref: string; reason: DenyReason; keyId?: string }

/** The paired machine as the sender needs it: who it is, and a DPoP-signed request. */
export interface AuditPeer { machineId: string; request(path: string, init: RequestInit): Promise<Response> }
export interface AuditSeam {
  store: SealedStore
  /** null = not paired. A throw = the pairing could not be read right now. */
  peer(): Promise<AuditPeer | null>
}

export interface AuditOutboxDeps {
  seam(): Promise<AuditSeam | null>
  /** `GET /v1/vault/names`, or null when it gave no answer. */
  names(): Promise<readonly { id: string; ref: string }[] | null>
  now(): number
  setTimer?(ms: number, run: () => void): () => void
}

interface Doc {
  v: 1
  machineId: string
  events: AuditEvent[]
  dropped: number
  /** `sessionId\0keyId\0reason` → when its last event was queued (coalescing, one per hour). */
  seen: Record<string, number>
  names: Record<string, string>
  /** The batch on the wire: a resend (after a restart too) keeps its id. */
  batch: { id: string; ids: string[] } | null
  /** No batch before this (cadence, backoff, Retry-After). */
  notBefore: number
  failures: number
  limit: number
}

const FILE = cloudSealedName('audit')
const PURPOSE = cloudPurpose('audit')
const REMOTE_REF = /^vault:\/\/(org|ws)\./
/** `vault://org.x/value` and `vault://org.x` name the same key. */
export const bareRef = (ref: string): string => ref.replace(/\/(login|password|value)$/, '')
/** Sealed bytes that will never open (not a locked or unavailable vault, which a later try can answer). */
const isDamaged = (e: unknown): boolean => {
  const r = e as { name?: unknown; code?: unknown } | null
  // By shape: importing the vault package here would give this module its writers (doors.lint).
  return r?.name === 'VaultRefusalError' && (r.code === 'tampered' || r.code === 'wrong-machine')
}
const SESSION_ID = /^[A-Za-z0-9_.:-]{1,128}$/
const KEY_ID = /^vk_[A-Za-z0-9_-]{1,64}$/
const HOUR_MS = 3600_000
const DAY_MS = 24 * HOUR_MS
/** A refusal waits this long for others before the first batch (the contract: within 60 s). */
const SETTLE_MS = 5_000
const NAMES_RETRY_MS = 60_000

const osName = () => process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux'
export const AUDIT_USER_AGENT = `agentop/${version} (${osName()})`

/** `Retry-After`: seconds, or an HTTP date; 0 when neither (the caller applies the floor and ceiling). */
function retryAfterSeconds(header: string | null, now: number): number {
  const n = Number(header)
  if (!Number.isNaN(n)) return n
  const at = Date.parse(header ?? '')
  return Number.isNaN(at) ? 0 : Math.ceil((at - now) / 1000)
}

const emptyDoc =(machineId: string): Doc => ({ v: 1, machineId, events: [], dropped: 0, seen: {}, names: {}, batch: null, notBefore: 0, failures: 0, limit: MACHINE_AUDIT.maxBatch })
const token = (prefix: string) => `${prefix}_${randomBytes(18).toString('base64url')}`

function parseDoc(raw: unknown): Doc | null {
  const d = raw as Partial<Doc> | null
  if (!d || d.v !== 1 || typeof d.machineId !== 'string' || !Array.isArray(d.events)) return null
  return { ...emptyDoc(d.machineId), ...d } as Doc
}

const defaultTimer = (ms: number, run: () => void): (() => void) => {
  const t = setTimeout(run, ms)
  ;(t as { unref?: () => void }).unref?.()
  return () => clearTimeout(t)
}

export class AuditOutbox {
  private doc: Doc | null = null
  private tail: Promise<unknown> = Promise.resolve()
  private cancelTimer: (() => void) | null = null
  private sending: Promise<void> | null = null
  private namesJob: Promise<readonly { id: string; ref: string }[] | null> | null = null
  private namesAskedAt = Number.NEGATIVE_INFINITY
  /** Bumped by a wipe: work that started before it never writes. */
  private gen = 0

  constructor(private readonly deps: AuditOutboxDeps) {}

  /** Queue one refusal; resolves once it is stored (or found not to be reportable). Never throws. */
  async record(r: Refusal): Promise<void> {
    // The personal vault is never told to the Cloud.
    if (!REMOTE_REF.test(r.ref) || !SESSION_ID.test(r.sessionId)) return
    const at = this.deps.now(), gen = this.gen
    try {
      const seam = await this.deps.seam()
      if (!seam) return
      const machineId = await this.machineId(seam)
      if (!machineId) return
      const keyId = r.keyId ?? await this.keyIdOf(seam, machineId, bareRef(r.ref))
      if (!keyId || !KEY_ID.test(keyId)) return
      await this.lock(async () => {
        if (gen !== this.gen) return
        const doc = await this.load(seam, machineId)
        if (!doc) return
        const key = `${r.sessionId}\0${keyId}\0${r.reason}`
        // Expired by distance: a clock that went back an hour or more expires too, while a refusal in flight that
        // was read a few milliseconds before the one already stored does not.
        for (const [k, t] of Object.entries(doc.seen)) if (Math.abs(at - t) >= HOUR_MS) delete doc.seen[k]
        if (doc.seen[key] !== undefined) return
        doc.seen[key] = at
        doc.events.push({ eventId: token('e'), type: 'vault.use_denied', at: new Date(at).toISOString(), sessionId: r.sessionId, keyId, reason: r.reason })
        this.trim(doc)
        await this.save(seam, doc)
      })
      this.arm()
    } catch {
      // Never the refusal's problem: the process was refused either way.
      console.error('[vault] could not queue a refusal for the Cloud audit')
    }
  }

  /** Keeps the last `GET /v1/vault/names` answer, so an offline refusal still finds its key id. */
  async noteNames(keys: readonly { id: string; ref: string }[]): Promise<void> {
    const gen = this.gen
    try {
      const seam = await this.deps.seam()
      const machineId = seam ? await this.machineId(seam) : null
      if (!seam || !machineId) return
      await this.lock(async () => {
        if (gen !== this.gen) return
        const doc = await this.load(seam, machineId)
        if (!doc) return
        const names = Object.fromEntries(keys.map(k => [k.ref, k.id]))
        if (JSON.stringify(names) === JSON.stringify(doc.names)) return
        doc.names = names
        await this.save(seam, doc)
      })
    } catch { /* a cache */ }
  }

  /** One sender pass: at most one batch, and none before the cadence or backoff allows. */
  flush(): Promise<void> {
    this.sending ??= this.flushOnce().catch(() => { console.error('[vault] the Cloud audit sender failed; it will try again'); this.schedule(NAMES_RETRY_MS) }).finally(() => { this.sending = null })
    return this.sending
  }

  /** Signed out or paired again: the backlog goes, and nothing of this pairing is sent under another. */
  async wipe(): Promise<void> {
    this.gen++
    this.stop()
    this.doc = null
    this.namesAskedAt = Number.NEGATIVE_INFINITY
    try {
      const seam = await this.deps.seam()
      if (seam) await this.lock(() => seam.store.remove(FILE))
    } catch {
      console.error('[vault] could not delete the Cloud audit backlog')
    }
  }

  /** Test seam: forget what is in memory, as a restart would. */
  reset(): void {
    this.gen++
    this.stop()
    this.doc = null
    this.namesJob = null
    this.namesAskedAt = Number.NEGATIVE_INFINITY
  }

  /** Test seam / diagnostics: what is queued (ids only). */
  state(): { events: AuditEvent[]; dropped: number } {
    return { events: [...(this.doc?.events ?? [])], dropped: this.doc?.dropped ?? 0 }
  }

  private lock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn)
    this.tail = run.catch(() => {})
    return run
  }

  /** The paired machine's id; when the pairing cannot be read right now, the id the backlog already has. */
  private async machineId(seam: AuditSeam): Promise<string | null> {
    try { return (await seam.peer())?.machineId ?? null } catch { return this.doc?.machineId ?? null }
  }

  /**
   * Reads the sealed backlog once. null = it cannot be read right now (and must not be overwritten).
   * A DAMAGED or tampered file is discarded: the backlog is losable by contract (7-day expiry), while keeping
   * the file would switch the audit off for good.
   */
  private async load(seam: AuditSeam, machineId: string): Promise<Doc | null> {
    if (!this.doc) {
      let bytes: Uint8Array | null
      let damaged = false
      try { bytes = await seam.store.read(FILE, PURPOSE) }
      catch (e) {
        if (!isDamaged(e)) return null
        bytes = null
        damaged = true
      }
      let parsed: Doc | null = null
      if (bytes !== null) {
        try { parsed = parseDoc(JSON.parse(new TextDecoder().decode(bytes))) } catch { /* not JSON: damaged */ }
        damaged = !parsed
      }
      if (damaged) {
        console.error('[vault] the Cloud audit backlog is damaged; it is discarded and starts again')
        await seam.store.remove(FILE).catch(() => {})
      }
      this.doc = parsed ?? emptyDoc(machineId)
    }
    // Another pairing: its events are never sent under this one.
    if (this.doc.machineId !== machineId) this.doc = emptyDoc(machineId)
    return this.doc
  }

  private async save(seam: AuditSeam, doc: Doc): Promise<void> {
    try { await seam.store.write(FILE, PURPOSE, new TextEncoder().encode(JSON.stringify(doc))) }
    // Kept in memory and written with the next change.
    catch { console.error('[vault] could not store the Cloud audit backlog') }
  }

  private async keyIdOf(seam: AuditSeam, machineId: string, ref: string): Promise<string | undefined> {
    const cached = await this.lock(async () => (await this.load(seam, machineId))?.names[ref])
    if (cached) return cached
    // One question at a time, and not again at once: an agent looping on a made-up reference asks once a minute.
    if (!this.namesJob) {
      if (this.deps.now() - this.namesAskedAt < NAMES_RETRY_MS) return undefined
      this.namesAskedAt = this.deps.now()
      const gen = this.gen
      this.namesJob = this.deps.names().catch(() => null).then(async keys => {
        // The whole answer is kept: the next refusal, throttled or offline, reads it from there.
        if (keys) await this.lock(async () => {
          if (gen !== this.gen) return
          const doc = await this.load(seam, machineId)
          if (doc) doc.names = Object.fromEntries(keys.map(k => [k.ref, k.id]))
        })
        return keys
      }).finally(() => { this.namesJob = null })
    }
    return (await this.namesJob)?.find(k => k.ref === ref)?.id
  }

  /** The 7 days and the 500 events: the oldest go first, counted. */
  private trim(doc: Doc): boolean {
    const horizon = this.deps.now() - MACHINE_AUDIT.backlogMaxAgeDays * DAY_MS
    const before = doc.events.length
    let kept = doc.events.filter(e => Date.parse(e.at) >= horizon)
    if (kept.length > MACHINE_AUDIT.backlogMaxEvents) kept = kept.slice(kept.length - MACHINE_AUDIT.backlogMaxEvents)
    doc.events = kept
    doc.dropped += before - kept.length
    return before !== kept.length
  }

  private stop(): void {
    this.cancelTimer?.()
    this.cancelTimer = null
  }
  private schedule(ms: number): void {
    this.stop()
    this.cancelTimer = (this.deps.setTimer ?? defaultTimer)(ms, () => { this.cancelTimer = null; void this.flush() })
  }
  /** Plans the next send. A new refusal keeps a send already planned (or refusals in a loop would push it back for ever). */
  private arm(replace = false): void {
    if (!this.doc?.events.length || (!replace && this.cancelTimer)) return
    this.schedule(Math.max(SETTLE_MS, this.doc.notBefore - this.deps.now()))
  }

  private async flushOnce(): Promise<void> {
    const gen = this.gen
    const seam = await this.deps.seam()
    if (!seam) return
    // A pairing that cannot be read (the vault) throws: `flush` tries again later.
    const peer = await seam.peer()
    if (!peer) return
    const taken = await this.lock(async () => {
      if (gen !== this.gen) return null
      const doc = await this.load(seam, peer.machineId)
      if (!doc) { this.schedule(NAMES_RETRY_MS); return null }
      const trimmed = this.trim(doc)
      if (!doc.events.length || this.deps.now() < doc.notBefore) {
        if (trimmed) await this.save(seam, doc)
        return null
      }
      const ids = new Set(doc.events.map(e => e.eventId))
      if (!doc.batch || !doc.batch.ids.every(id => ids.has(id))) {
        doc.batch = { id: token('b'), ids: doc.events.slice(0, doc.limit).map(e => e.eventId) }
      }
      const wanted = new Set(doc.batch.ids)
      const events = doc.events.filter(e => wanted.has(e.eventId))
      await this.save(seam, doc) // before the wire: a restart resends under the same ids
      return { batchId: doc.batch.id, events, dropped: doc.dropped }
    })
    if (!taken) { this.arm(true); return }
    let res: Response | null = null
    try {
      res = await peer.request(MACHINE_AUDIT.path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': AUDIT_USER_AGENT },
        body: JSON.stringify({ v: 1, batchId: taken.batchId, sentAt: new Date(this.deps.now()).toISOString(), dropped: taken.dropped, events: taken.events }),
      })
    } catch { /* network, timeout or a pairing the Cloud no longer accepts: kept, retried */ }
    const body: unknown = res?.status === 200 ? await readCappedObject(res, SMALL_BODY_MAX).catch(() => null) : null
    await this.lock(async () => {
      const doc = this.doc
      if (gen !== this.gen || !doc) return
      this.apply(doc, taken, res, body)
      await this.save(seam, doc)
    })
    this.arm(true)
  }

  /** Contract §3.2, one answer. */
  private apply(doc: Doc, taken: { events: AuditEvent[]; dropped: number }, res: Response | null, body: unknown): void {
    const now = this.deps.now()
    const sent = new Set(taken.events.map(e => e.eventId))
    const wait = (ms: number) => { doc.notBefore = now + ms }
    const backoff = () => { doc.failures++; wait(Math.min(60_000 * 2 ** Math.min(doc.failures - 1, 10), HOUR_MS)) }
    const discard = () => { doc.events = doc.events.filter(e => !sent.has(e.eventId)); doc.batch = null; wait(MACHINE_AUDIT.minIntervalS * 1000) }
    const results = (body as { results?: unknown; cadence?: { minIntervalS?: unknown; maxBatch?: unknown } } | null)?.results
    if (res?.status === 200 && Array.isArray(results)) {
      // Any answer for an event is final: recorded, duplicate or refused.
      const done = new Set(results.map(r => (r as { eventId?: unknown } | null)?.eventId))
      doc.events = doc.events.filter(e => !done.has(e.eventId))
      doc.dropped = Math.max(0, doc.dropped - taken.dropped)
      doc.batch = null
      doc.failures = 0
      const c = (body as { cadence?: { minIntervalS?: unknown; maxBatch?: unknown } }).cadence
      const max = Number(c?.maxBatch), min = Number(c?.minIntervalS)
      doc.limit = max >= 1 ? Math.min(Math.floor(max), MACHINE_AUDIT.maxBatch) : MACHINE_AUDIT.maxBatch
      wait(1000 * (min > MACHINE_AUDIT.minIntervalS ? Math.min(min, 3600) : MACHINE_AUDIT.minIntervalS))
      return
    }
    switch (res?.status) {
      case 400:
      case 415:
        console.error(`[vault] the Cloud refused an audit batch (${res.status}); it is dropped`)
        return discard()
      case 413:
        if (taken.events.length <= 1) return discard()
        doc.limit = Math.ceil(taken.events.length / 2)
        doc.batch = null
        return wait(MACHINE_AUDIT.minIntervalS * 1000)
      case 403: return wait(HOUR_MS)
      case 404: return wait(DAY_MS)
      case 429: {
        const after = retryAfterSeconds(res.headers.get('retry-after'), now)
        return wait(1000 * (after > MACHINE_AUDIT.minIntervalS ? Math.min(after, 86_400) : MACHINE_AUDIT.minIntervalS))
      }
      default: return backoff()
    }
  }
}
