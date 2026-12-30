/**
 * cloud/tunnel/viewers.ts — the approved-viewer set: the machine's own gate (E12).
 *
 * A browser or phone is accepted through the tunnel only if its key is in THIS file, which only two acts
 * write: a pairing confirmed on this computer (approval.ts: six-digit comparison + the vault's step-up), and
 * a `viewer.approve` sealed by a device this machine ALREADY trusts (instructions.ts). There is no other
 * path: nothing the Cloud sends can add or change an entry on its own word, and its directory is advisory.
 *
 * v2 adds, in the same sealed file (vault purpose `cloud-viewers`, unchanged):
 *  - `trusted`: the person's other machines this machine accepts instructions from (T4 — a machine becomes
 *    a trusted approver only after the same six-digit comparison);
 *  - `revoked`: tombstones, so a replayed old `viewer.approve` cannot bring a revoked viewer back.
 * A v1 file reads as v2 with both empty. A file that exists and cannot be opened is a refusal, never an
 * empty set.
 */
import { cloudPurpose, cloudSealedName } from '../../data-dir'
import type { SealedStore } from '../identity'

export const VIEWERS_FILE = cloudSealedName('viewers')
const PURPOSE = cloudPurpose('viewers')
export const MAX_APPROVED_VIEWERS = 32
export const MAX_TRUSTED_MACHINES = 32
export const MAX_TOMBSTONES = 256
export const MAX_OUTBOX = 64
/** A sealed delivery older than the mailbox's own retention (7 days) is no longer worth sending. */
export const OUTBOX_TTL_MS = 7 * 86_400_000
/** Attempts after which a delivery is dropped (a Cloud that never takes it). */
export const OUTBOX_MAX_TRIES = 50

/** `read`: look only. `interact`: also write a composer, answer, stop, open a session. */
export type ViewerScope = 'read' | 'interact'

export interface ApprovedViewer {
  viewerId: string
  /** The Cloud person the viewer belongs to; a viewer of anyone but the machine's owner is refused. */
  userId: string
  /** X25519 SPKI base64: the PIN the handshake is opened against. */
  publicKey: string
  scope: ViewerScope
  label: string
  approvedAt: string
  /** v2: `local` = paired on this computer; `sealed` = a trusted device's `viewer.approve`. Absent on v1 rows. */
  source?: 'local' | 'sealed'
  /** v2: the instruction's own `at` (sealed) or the confirmation time (local): orders competing instructions. */
  sourceAt?: string
}

/** One of the person's other machines, trusted to send sealed approvals and revocations (T4). */
export interface TrustedMachine {
  machineId: string
  userId: string
  /** Its X25519 envelope key, SPKI base64: the PIN its instructions are opened against. */
  publicKey: string
  label: string
  trustedAt: string
}

export interface Tombstone { viewerId: string; at: string }

/**
 * A sealed delivery the Cloud's mailbox has not taken yet. It holds ONLY ciphertext already sealed to its recipient
 * (the approval was authorised when it was sealed; sending it again asks for nothing and grants nothing).
 */
/** What `outboxSettle` names: a key, or a key plus the exact ciphertext that was in flight. */
export type OutboxRef = string | { key: string; envelope: Record<string, unknown> }

export interface OutboxItem {
  /** Replaces an earlier copy of the same message. */
  key: string
  to: { kind: 'machine' | 'viewer'; id: string }
  t: string
  subject: string
  envelope: Record<string, unknown>
  queuedAt: string
  tries: number
}

interface StoredV1 { version: 1; viewers: ApprovedViewer[] }
interface StoredV2 { version: 2; viewers: ApprovedViewer[]; trusted: TrustedMachine[]; revoked: Tombstone[]; revokedBefore?: string; outbox?: OutboxItem[] }
interface State { viewers: ApprovedViewer[]; trusted: TrustedMachine[]; revoked: Tombstone[]; revokedBefore?: string; outbox: OutboxItem[] }

export const ID = /^[A-Za-z0-9_-]{1,64}$/
const key = (v: unknown) => typeof v === 'string' && v.length > 20 && v.length < 200
const iso = (v: unknown) => typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v))
const label = (v: unknown) => typeof v === 'string' && v.length <= 80

const validViewer = (v: unknown): v is ApprovedViewer => {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return typeof o.viewerId === 'string' && ID.test(o.viewerId) && typeof o.userId === 'string' && ID.test(o.userId)
    && key(o.publicKey) && (o.scope === 'read' || o.scope === 'interact') && label(o.label) && typeof o.approvedAt === 'string'
    && (o.source === undefined || o.source === 'local' || o.source === 'sealed') && (o.sourceAt === undefined || iso(o.sourceAt))
}
const validMachine = (v: unknown): v is TrustedMachine => {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return typeof o.machineId === 'string' && ID.test(o.machineId) && typeof o.userId === 'string' && ID.test(o.userId)
    && key(o.publicKey) && label(o.label) && iso(o.trustedAt)
}
const validOutbox = (v: unknown): v is OutboxItem => {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  const to = o.to as Record<string, unknown> | null
  return typeof o.key === 'string' && o.key.length <= 300 && !!to && (to.kind === 'machine' || to.kind === 'viewer') && typeof to.id === 'string' && ID.test(to.id)
    && typeof o.t === 'string' && o.t.length <= 40 && typeof o.subject === 'string' && ID.test(o.subject)
    && !!o.envelope && typeof o.envelope === 'object' && !Array.isArray(o.envelope) && iso(o.queuedAt) && Number.isInteger(o.tries)
}
const validTomb = (v: unknown): v is Tombstone => {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return typeof o.viewerId === 'string' && ID.test(o.viewerId) && iso(o.at)
}

export class ViewerStoreError extends Error {
  override readonly name = 'ViewerStoreError'
}

export class ViewerStore {
  private cache: State | null = null
  private chain: Promise<unknown> = Promise.resolve()
  /** Tentative admits whose undo ran: a later undo never puts one of those keys back, it reaches for what was there before it. */
  private readonly undone = new WeakMap<ApprovedViewer, { prior: ApprovedViewer | null; tomb: Tombstone | null }>()
  constructor(private readonly store: SealedStore) {}

  private async load(): Promise<State> {
    if (this.cache) return this.cache
    const bytes = await this.store.read(VIEWERS_FILE, PURPOSE)
    if (bytes === null) return (this.cache = { viewers: [], trusted: [], revoked: [], outbox: [] })
    try {
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) as StoredV1 | StoredV2
      if (!Array.isArray(parsed?.viewers) || !parsed.viewers.every(validViewer)) throw new Error('shape')
      if (parsed.version === 1) return (this.cache = { viewers: parsed.viewers, trusted: [], revoked: [], outbox: [] })
      if (parsed.version !== 2 || !Array.isArray(parsed.trusted) || !parsed.trusted.every(validMachine)
        || !Array.isArray(parsed.revoked) || !parsed.revoked.every(validTomb)
        || (parsed.revokedBefore !== undefined && !iso(parsed.revokedBefore))
        || (parsed.outbox !== undefined && (!Array.isArray(parsed.outbox) || !parsed.outbox.every(validOutbox)))) throw new Error('shape')
      return (this.cache = { viewers: parsed.viewers, trusted: parsed.trusted, revoked: parsed.revoked, revokedBefore: parsed.revokedBefore, outbox: parsed.outbox ?? [] })
    } catch {
      throw new ViewerStoreError(`${VIEWERS_FILE} is damaged and was left as it is. Remote access stays closed until it is removed and viewers are approved again.`)
    } finally { bytes.fill(0) }
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn)
    this.chain = run.catch(() => {})
    return run
  }

  async list(): Promise<ApprovedViewer[]> { return [...(await this.load()).viewers] }
  async get(viewerId: string): Promise<ApprovedViewer | null> { return (await this.load()).viewers.find((v) => v.viewerId === viewerId) ?? null }
  async trustedMachines(): Promise<TrustedMachine[]> { return [...(await this.load()).trusted] }
  async trustedMachine(machineId: string): Promise<TrustedMachine | null> { return (await this.load()).trusted.find((m) => m.machineId === machineId) ?? null }
  async tombstone(viewerId: string): Promise<Tombstone | null> {
    const s = await this.load()
    const tomb = s.revoked.find((t) => t.viewerId === viewerId)
    // Compaction cannot forget revocation: refuse all approvals at/below the persisted floor.
    const at = Math.max(tomb ? Date.parse(tomb.at) : -Infinity, s.revokedBefore ? Date.parse(s.revokedBefore) : -Infinity)
    return Number.isFinite(at) ? { viewerId, at: new Date(at).toISOString() } : null
  }

  private async save(next: State): Promise<void> {
    await this.store.write(VIEWERS_FILE, PURPOSE, new TextEncoder().encode(JSON.stringify({ version: 2, ...next } satisfies StoredV2)))
    this.cache = next
  }

  /**
   * NEVER CALLED ON THE CLOUD'S WORD. Callers: a confirmed local pairing, or a sealed instruction already
   * opened against a trusted device's pin. Replaces an entry with the same viewer id (a changed key is a
   * new approval) and clears that viewer's tombstone (the newer instruction won — the caller checked).
   */
  add(viewer: ApprovedViewer): Promise<void> {
    if (!validViewer(viewer)) throw new ViewerStoreError('invalid viewer')
    return this.serial(async () => {
      const s = await this.load()
      const rest = s.viewers.filter((v) => v.viewerId !== viewer.viewerId)
      if (rest.length >= MAX_APPROVED_VIEWERS) throw new ViewerStoreError('too many approved viewers')
      await this.save({ ...s, viewers: [...rest, viewer], revoked: s.revoked.filter((t) => t.viewerId !== viewer.viewerId) })
    })
  }

  /**
   * A TENTATIVE approval (an `admit` on an `open`, tunnel 1.6.0, the Cloud's ephemeral machine only): written like `add`, because
   * the handshake reads the store, and handed back with its UNDO. Everything is read and written inside `serial`, so two admits of
   * one viewer cannot undo each other. The undo puts back the entry AND the tombstone that were there before — a refused admit must
   * not erase a revocation (L-11) — and touches nothing if somebody else wrote that viewer since (the newer write stands).
   */
  admit(viewer: ApprovedViewer): Promise<{ undo(): Promise<void> }> {
    if (!validViewer(viewer)) throw new ViewerStoreError('invalid viewer')
    return this.serial(async () => {
      const s = await this.load()
      const priorViewer = s.viewers.find((v) => v.viewerId === viewer.viewerId) ?? null
      const priorTomb = s.revoked.find((t) => t.viewerId === viewer.viewerId) ?? null
      const rest = s.viewers.filter((v) => v.viewerId !== viewer.viewerId)
      if (rest.length >= MAX_APPROVED_VIEWERS) throw new ViewerStoreError('too many approved viewers')
      await this.save({ ...s, viewers: [...rest, viewer], revoked: s.revoked.filter((t) => t.viewerId !== viewer.viewerId) })
      let done = false
      return {
        undo: () => this.serial(async () => {
          if (done) return
          done = true
          this.undone.set(viewer, { prior: priorViewer, tomb: priorTomb })
          const n = await this.load()
          const cur = n.viewers.find((v) => v.viewerId === viewer.viewerId)
          if (!cur || cur.publicKey !== viewer.publicKey || cur.approvedAt !== viewer.approvedAt) return
          // What was there before may itself be a refused admit (two admits raced): skip back over every one of those.
          let back = priorViewer, tomb = priorTomb
          for (let r = back ? this.undone.get(back) : undefined; r; r = back ? this.undone.get(back) : undefined) { back = r.prior; tomb = r.tomb ?? tomb }
          const others = n.viewers.filter((v) => v.viewerId !== viewer.viewerId)
          const viewers = back && validViewer(back) ? [...others, back] : others
          const revoked = tomb && !n.revoked.some((t) => t.viewerId === viewer.viewerId) ? [...n.revoked, tomb] : n.revoked
          await this.save({ ...n, viewers, revoked })
        }),
      }
    })
  }

  /** Drops the pin and remembers WHEN, so an older approval replayed later is refused. `at` defaults to now. */
  async remove(viewerId: string, at: string = new Date().toISOString()): Promise<boolean> {
    return (await this.revoke(viewerId, at)) === 'removed'
  }

  /**
   * `remove` with its reason: `superseded` = the viewer was approved AFTER `at` (an older revoke replayed after a
   * re-approval), so nothing changed and no tombstone was written; `absent` = it was not approved here (the tombstone
   * is kept anyway); `invalid` = an id or time that cannot be one.
   */
  revoke(viewerId: string, at: string = new Date().toISOString()): Promise<'removed' | 'absent' | 'superseded' | 'invalid'> {
    if (!ID.test(viewerId) || !iso(at)) return Promise.resolve('invalid')
    return this.serial(async () => {
      const s = await this.load()
      const existing = s.viewers.find(v => v.viewerId === viewerId)
      if (existing && Date.parse(existing.sourceAt ?? existing.approvedAt) > Date.parse(at)) return 'superseded'
      const rest = s.viewers.filter((v) => v.viewerId !== viewerId)
      const had = rest.length !== s.viewers.length
      const prev = s.revoked.find((t) => t.viewerId === viewerId)
      const later = prev && Date.parse(prev.at) >= Date.parse(at) ? prev.at : at
      const ordered = [...s.revoked.filter((t) => t.viewerId !== viewerId), { viewerId, at: later }]
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
      const evicted = ordered.slice(0, Math.max(0, ordered.length - MAX_TOMBSTONES))
      const floor = Math.max(s.revokedBefore ? Date.parse(s.revokedBefore) : -Infinity, ...evicted.map(t => Date.parse(t.at)))
      const revoked = ordered.slice(-MAX_TOMBSTONES)
      // A viewer that is revoked here (by the person, or by a sealed revoke that applied) can never receive what was
      // queued for it: its approvals and pins leave the outbox whether or not a revoke is going out.
      const outbox = s.outbox.filter((o) => !(o.subject === viewerId && o.t !== 'viewer.revoke'))
      await this.save({ ...s, viewers: rest, outbox, revoked, ...(Number.isFinite(floor) ? { revokedBefore: new Date(floor).toISOString() } : {}) })
      return had ? 'removed' : 'absent'
    })
  }

  async outboxList(): Promise<OutboxItem[]> { return [...(await this.load()).outbox] }

  /**
   * Keeps sealed deliveries until the mailbox takes them. A message with the same key replaces its older copy; a
   * `viewer.revoke` for a viewer drops that viewer's queued approvals and pins (a revocation always wins). Bounded:
   * past `MAX_OUTBOX` the OLDEST are dropped.
   */
  outboxAdd(items: Omit<OutboxItem, 'tries'>[]): Promise<void> {
    return this.serial(async () => {
      const s = await this.load()
      const revoked = new Set(items.filter((i) => i.t === 'viewer.revoke').map((i) => i.subject))
      // An approve or pins sealed BEFORE a revoke of the same viewer but queued AFTER it must not be sent: a tombstone
      // (which a newer approval clears) means that viewer is revoked here.
      const gone = new Set(s.revoked.map((t) => t.viewerId))
      const fresh = items.filter((i) => i.t === 'viewer.revoke' || !gone.has(i.subject))
      const incoming = new Set(fresh.map((i) => i.key))
      const kept = s.outbox.filter((o) => !incoming.has(o.key) && !(revoked.has(o.subject) && o.t !== 'viewer.revoke'))
      const next = [...kept, ...fresh.map((i) => ({ ...i, tries: 0 }))].slice(-MAX_OUTBOX)
      await this.save({ ...s, outbox: next })
    })
  }

  /**
   * Removes what the mailbox took, counts a failed try on `failed`, and drops the expired or exhausted. An entry is a
   * bare key (matches whatever holds it) or a `{ key, envelope }` reference, which matches only the SAME ciphertext: a
   * newer approval queued under the same key while the old one was in flight is a different delivery and survives.
   */
  outboxSettle(sent: OutboxRef[], failed: OutboxRef[], nowMs: number): Promise<void> {
    return this.serial(async () => {
      const s = await this.load()
      const matches = (refs: OutboxRef[], o: OutboxItem) => refs.some((r) => typeof r === 'string' ? r === o.key : r.key === o.key && JSON.stringify(r.envelope) === JSON.stringify(o.envelope))
      const next = s.outbox
        .filter((o) => !matches(sent, o))
        .map((o) => (matches(failed, o) ? { ...o, tries: o.tries + 1 } : o))
        .filter((o) => o.tries < OUTBOX_MAX_TRIES && nowMs - Date.parse(o.queuedAt) < OUTBOX_TTL_MS)
      if (next.length === s.outbox.length && !failed.length && !sent.length) return
      await this.save({ ...s, outbox: next })
    })
  }

  /** T4: LOCAL ACT ONLY (a confirmed six-digit pairing of a machine). */
  trustMachine(m: TrustedMachine): Promise<void> {
    if (!validMachine(m)) throw new ViewerStoreError('invalid machine')
    return this.serial(async () => {
      const s = await this.load()
      const rest = s.trusted.filter((x) => x.machineId !== m.machineId)
      if (rest.length >= MAX_TRUSTED_MACHINES) throw new ViewerStoreError('too many trusted machines')
      await this.save({ ...s, trusted: [...rest, m] })
    })
  }

  untrustMachine(machineId: string): Promise<boolean> {
    return this.serial(async () => {
      const s = await this.load()
      const rest = s.trusted.filter((x) => x.machineId !== machineId)
      if (rest.length === s.trusted.length) return false
      await this.save({ ...s, trusted: rest })
      return true
    })
  }
}
