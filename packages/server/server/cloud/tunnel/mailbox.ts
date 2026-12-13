/**
 * cloud/tunnel/mailbox.ts — the Cloud side of viewer approval as this machine sees it (tunnel contract 02 §5.1–§5.2,
 * machine HTTP 1.24.0): carrying the six-digit comparison (`GET /v1/machine/viewers`, `…/pairing/offer`, `DELETE
 * …/pairing?attempt=`) and the sealed mailbox (`POST|GET /v1/machine/mailbox`, `…/ack`).
 *
 * The Cloud decides nothing here. What it returns is ADVISORY: T checks the commitment itself (approval.ts), the
 * person types V's digits, and an instruction read from the mailbox is applied only after it opens against a pin
 * (instructions.ts). This module only moves bytes and reads the answers' shapes.
 *
 * The poller drains the mailbox (read → apply each → acknowledge) only while this machine is PAIRED: unpaired, it makes
 * no request and touches no file. It runs with remote access off as well (a revocation must land). One tick at a time,
 * a fixed interval, a bounded exponential backoff on failure — never a busy loop.
 */
import { PATHS, VIEWER_APPROVAL, type MachineViewersResponse, type MailboxItem, type MailboxPostItem, type ViewerPairingWire } from '@agentistics/contract'

/** A request to the Cloud API as this machine (`MachineClient.request`: DPoP-bound, refreshes once). */
export type CloudRequest = (path: string, init?: RequestInit) => Promise<Response>

export class MailboxError extends Error {
  override readonly name = 'MailboxError'
  constructor(readonly code: string, readonly status: number) { super(`${code} (HTTP ${status})`) }
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const DEVICE = new RegExp(VIEWER_APPROVAL.deviceIdPattern)
const ATTEMPT = new RegExp(VIEWER_APPROVAL.attemptPattern)
const NONCE = new RegExp(VIEWER_APPROVAL.noncePattern)
const COMMITMENT = new RegExp(VIEWER_APPROVAL.commitmentPattern)
const ITEM_ID = /^[A-Za-z0-9_-]{1,64}$/
const JSON_HEADERS = { 'content-type': 'application/json' }

/** Most bytes ever read from one small answer (errors, post/ack/offer results). */
export const SMALL_BODY_MAX = 64 * 1024
/** The person's viewers + machines list: a few dozen rows. */
export const VIEWERS_BODY_MAX = 512 * 1024
/** Metadata allowance per mailbox item (id, type, times, JSON framing) beside its envelope. */
const ITEM_OVERHEAD = 512
/** One mailbox page: `pageSize` envelopes at the contract ceiling, plus their metadata and the page's own fields. */
export const MAILBOX_PAGE_MAX = VIEWER_APPROVAL.pageSize * (VIEWER_APPROVAL.maxEnvelopeBytes + ITEM_OVERHEAD) + 8 * 1024

/**
 * Reads at most `max` bytes of a body BEFORE any of it is parsed: a declared length over the cap is refused unread, and
 * a stream is cancelled the moment it passes the cap (the rest is never pulled). The Cloud's answer is untrusted input.
 */
export async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > max) { await res.body?.cancel().catch(() => {}); throw new MailboxError('response_too_large', res.status) }
  if (!res.body) return new Uint8Array()
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > max) { await reader.cancel().catch(() => {}); throw new MailboxError('response_too_large', res.status) }
      chunks.push(value)
    }
  } catch (err) {
    if (err instanceof MailboxError) throw err
    return new Uint8Array() // a broken stream reads as an empty answer, exactly as an unparseable body did
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) { out.set(c, at); at += c.byteLength }
  return out
}

async function body(res: Response, max = SMALL_BODY_MAX): Promise<Record<string, unknown>> {
  const bytes = await readCapped(res, max)
  let v: unknown = {}
  try { v = JSON.parse(new TextDecoder().decode(bytes)) } catch { v = {} }
  return isObj(v) ? v : {}
}

async function fail(res: Response): Promise<never> {
  const b = await body(res)
  throw new MailboxError(typeof b.error === 'string' && /^[a-z_]{1,64}$/.test(b.error) ? b.error : String(res.status), res.status)
}

const path = (template: string, viewerId: string) => template.replace('{viewerId}', encodeURIComponent(viewerId))

function readPairing(v: unknown): ViewerPairingWire | null {
  if (!isObj(v)) return null
  if (typeof v.viewerId !== 'string' || !DEVICE.test(v.viewerId) || typeof v.attempt !== 'string' || !ATTEMPT.test(v.attempt)) return null
  if (typeof v.commitment !== 'string' || !COMMITMENT.test(v.commitment)) return null
  const nonce = (n: unknown) => (n === null || n === undefined ? null : typeof n === 'string' && NONCE.test(n) ? n : undefined)
  const nonceT = nonce(v.nonceT); const nonceV = nonce(v.nonceV)
  if (nonceT === undefined || nonceV === undefined) return null
  const a = v.approver
  const approver = isObj(a) && (a.kind === 'machine' || a.kind === 'viewer') && typeof a.id === 'string' && typeof a.publicKey === 'string'
    ? { kind: a.kind, id: a.id, publicKey: a.publicKey, label: typeof a.label === 'string' ? a.label : null } as const
    : null
  return { viewerId: v.viewerId, attempt: v.attempt, commitment: v.commitment, approver, nonceT, nonceV, startedAt: String(v.startedAt ?? ''), expiresAt: String(v.expiresAt ?? '') }
}

/** `GET /v1/machine/viewers`, its shape checked; a row that does not read is dropped (never guessed). */
export async function listPersonViewers(request: CloudRequest): Promise<MachineViewersResponse> {
  const res = await request(PATHS.machineViewers)
  if (res.status !== 200) await fail(res)
  const b = await body(res, VIEWERS_BODY_MAX)
  if (typeof b.userId !== 'string' || !b.userId || !Array.isArray(b.viewers) || !Array.isArray(b.machines)) throw new MailboxError('invalid_response', res.status)
  const viewers: MachineViewersResponse['viewers'] = []
  for (const v of b.viewers) {
    if (!isObj(v) || typeof v.viewerId !== 'string' || !DEVICE.test(v.viewerId) || typeof v.publicKey !== 'string') continue
    if (v.status !== 'pending' && v.status !== 'approved') continue
    const pairing = v.pairing === null || v.pairing === undefined ? null : readPairing(v.pairing)
    if (pairing && pairing.viewerId !== v.viewerId) continue
    viewers.push({ viewerId: v.viewerId, label: typeof v.label === 'string' ? v.label : '', publicKey: v.publicKey, fingerprint: typeof v.fingerprint === 'string' ? v.fingerprint : '', status: v.status, createdAt: String(v.createdAt ?? ''), pairing })
  }
  const machines: MachineViewersResponse['machines'] = []
  for (const m of b.machines) {
    if (!isObj(m) || typeof m.machineId !== 'string' || !DEVICE.test(m.machineId) || typeof m.envelopeKey !== 'string') continue
    machines.push({ machineId: m.machineId, name: typeof m.name === 'string' ? m.name : '', envelopeKey: m.envelopeKey, envelopeFingerprint: typeof m.envelopeFingerprint === 'string' ? m.envelopeFingerprint : '', remoteAccess: m.remoteAccess === true })
  }
  return { userId: b.userId, viewers, machines }
}

/** `POST /v1/machine/viewers/{viewerId}/pairing/offer {attempt, nonce}` — §5 step 2. */
export async function offerPairing(request: CloudRequest, viewerId: string, offer: { attempt: string; nonce: string }): Promise<ViewerPairingWire> {
  const res = await request(path(PATHS.viewerPairingOffer, viewerId), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ attempt: offer.attempt, nonce: offer.nonce }) })
  if (res.status !== 200) await fail(res)
  const p = readPairing(await body(res))
  if (!p) throw new MailboxError('invalid_response', res.status)
  return p
}

/** `DELETE /v1/machine/viewers/{viewerId}/pairing?attempt=` — the attempt failed on T (audited by the Cloud). */
export async function endPairing(request: CloudRequest, viewerId: string, attempt: string): Promise<void> {
  const res = await request(`${path(PATHS.viewerPairing, viewerId)}?attempt=${encodeURIComponent(attempt)}`, { method: 'DELETE' })
  if (res.status !== 204 && res.status !== 404) await fail(res)
}

/** `POST /v1/machine/mailbox`, at most `maxItemsPerPost` per post. A refused post stops (later items unsent). */
export async function postMailbox(request: CloudRequest, items: MailboxPostItem[]): Promise<{ accepted: number; duplicates: number }> {
  let accepted = 0; let duplicates = 0
  for (let i = 0; i < items.length; i += VIEWER_APPROVAL.maxItemsPerPost) {
    const res = await request(PATHS.mailbox, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ items: items.slice(i, i + VIEWER_APPROVAL.maxItemsPerPost) }) })
    if (res.status !== 202 && res.status !== 200) await fail(res)
    const b = await body(res)
    accepted += Number.isInteger(b.accepted) ? (b.accepted as number) : 0
    duplicates += Number.isInteger(b.duplicates) ? (b.duplicates as number) : 0
  }
  return { accepted, duplicates }
}

/** `GET /v1/machine/mailbox`: the oldest first. An item that does not read is still returned by id so it can be acked. */
export async function readMailbox(request: CloudRequest): Promise<{ items: (MailboxItem | { id: string; unreadable: true })[]; more: boolean }> {
  const res = await request(PATHS.mailbox)
  if (res.status !== 200) await fail(res)
  const b = await body(res, MAILBOX_PAGE_MAX)
  if (!Array.isArray(b.items)) throw new MailboxError('invalid_response', res.status)
  const items: (MailboxItem | { id: string; unreadable: true })[] = []
  for (const it of b.items.slice(0, VIEWER_APPROVAL.pageSize)) {
    if (!isObj(it) || typeof it.id !== 'string' || !ITEM_ID.test(it.id)) continue
    // The per-envelope ceiling is enforced BEFORE the envelope is authenticated or decoded: over it, it is only an id to ack.
    if (!isObj(it.envelope) || JSON.stringify(it.envelope).length > VIEWER_APPROVAL.maxEnvelopeBytes) { items.push({ id: it.id, unreadable: true }); continue }
    items.push(it as unknown as MailboxItem)
  }
  return { items, more: b.more === true }
}

/** `POST /v1/machine/mailbox/ack {ids}` (≤ `maxAckIds` each). Idempotent: an id acked twice is simply gone. */
export async function ackMailbox(request: CloudRequest, ids: string[]): Promise<number> {
  let removed = 0
  for (let i = 0; i < ids.length; i += VIEWER_APPROVAL.maxAckIds) {
    const res = await request(PATHS.mailboxAck, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ids: ids.slice(i, i + VIEWER_APPROVAL.maxAckIds) }) })
    if (res.status !== 200) await fail(res)
    const b = await body(res)
    removed += Number.isInteger(b.removed) ? (b.removed as number) : 0
  }
  return removed
}

/** What one apply answered (instructions.ts `ApplyResult`, reduced to what the drain needs). */
export type ApplyAnswer = { ok: true } | { ok: false; refuse: string }

/** A refusal that is not a verdict on the item (who owns this machine was unknown): kept, tried again next time. */
const RETRY_LATER = new Set(['owner_unknown'])

export interface DrainResult { read: number; applied: number; refused: number; acked: number; held: number; more: boolean }

/**
 * One drain: read a page, apply each item, acknowledge what was decided (applied OR refused alike, §5.2), repeat while
 * the Cloud says `more` (at most `maxPages`). An apply that THROWS (the vault refused) stops the drain unacked, so the
 * item is read again later rather than lost.
 */
export async function drainMailbox(request: CloudRequest, apply: (envelope: unknown) => Promise<ApplyAnswer>, maxPages = 10): Promise<DrainResult> {
  const r: DrainResult = { read: 0, applied: 0, refused: 0, acked: 0, held: 0, more: false }
  for (let page = 0; page < maxPages; page++) {
    const { items, more } = await readMailbox(request)
    const done: string[] = []
    for (const it of items) {
      r.read++
      const a = 'unreadable' in it ? { ok: false as const, refuse: 'malformed' } : await apply(it.envelope)
      if (a.ok) r.applied++
      else if (RETRY_LATER.has(a.refuse)) { r.held++; continue }
      else r.refused++
      done.push(it.id)
    }
    if (done.length) r.acked += (await ackMailbox(request, done), done.length)
    r.more = more
    // Nothing acked on this page: asking again now would read the same items. Wait for the next tick.
    if (!more || done.length === 0) break
  }
  return r
}

export const MAILBOX_INTERVAL_MS = 60_000
export const MAILBOX_MAX_BACKOFF_MS = 15 * 60_000

export interface MailboxStatus { paired: boolean; lastRunAt: string | null; lastError: string | null; failures: number; last: DrainResult | null }

/**
 * The machine's mailbox loop. `paired` is read first on every tick and is the ONLY thing read while unpaired; `drain`
 * runs only when it is true. A failure doubles the wait up to `maxBackoffMs`; success resets it.
 */
export class MailboxPoller {
  private timer: ReturnType<typeof setTimeout> | null = null
  private running: Promise<MailboxStatus> | null = null
  private stopped = true
  private failures = 0
  private st: MailboxStatus = { paired: false, lastRunAt: null, lastError: null, failures: 0, last: null }

  constructor(private readonly d: {
    paired: () => Promise<boolean>
    drain: () => Promise<DrainResult>
    intervalMs?: number
    maxBackoffMs?: number
    now?: () => number
    schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  }) {}

  /** The next wait: the interval, doubled per consecutive failure, capped. */
  delay(): number {
    const base = this.d.intervalMs ?? MAILBOX_INTERVAL_MS
    return Math.min(base * 2 ** Math.min(this.failures, 16), this.d.maxBackoffMs ?? MAILBOX_MAX_BACKOFF_MS)
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    this.arm(0)
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private arm(ms: number): void {
    if (this.stopped) return
    const t = (this.d.schedule ?? ((fn, wait) => setTimeout(fn, wait)))(() => { void this.tick().finally(() => this.arm(this.delay())) }, ms)
    ;(t as { unref?: () => void }).unref?.()
    this.timer = t
  }

  status(): MailboxStatus { return { ...this.st, failures: this.failures } }

  /** One tick (also `agentop cloud viewers sync`). Concurrent callers share the tick in flight. */
  tick(): Promise<MailboxStatus> {
    this.running ??= this.once().finally(() => { this.running = null })
    return this.running
  }

  private async once(): Promise<MailboxStatus> {
    let paired = false
    try { paired = await this.d.paired() } catch { paired = false }
    this.st = { ...this.st, paired }
    if (!paired) { this.failures = 0; return this.status() }
    const at = new Date((this.d.now ?? Date.now)()).toISOString()
    try {
      const last = await this.d.drain()
      this.failures = 0
      this.st = { ...this.st, lastRunAt: at, lastError: null, last }
    } catch (err) {
      this.failures++
      const code = err instanceof MailboxError ? err.code : err instanceof Error ? err.name : 'error'
      this.st = { ...this.st, lastRunAt: at, lastError: code }
    }
    return this.status()
  }
}
