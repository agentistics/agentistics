/**
 * cloud/tunnel/service.ts — keeps the tunnel up exactly when it should be, inside the agentop service
 * (the only process that opens the sealed keys). The tunnel runs only while ALL of these hold:
 *
 *   1. this machine is paired with a Cloud (a sealed credential exists),
 *   2. the person turned remote access on HERE (`preferences.cloud.remoteAccess`, default OFF), and
 *   3. the Cloud's own record of this machine has `flows.remoteAccess` on.
 *
 * `reconcile()` re-reads all three on a timer and on every `on`/`off`, so switching it off — here or
 * in the Cloud — closes the socket at once and every channel with it. `status()` is what
 * `agentop cloud tunnel status` prints: states and counts, never a key, a token or content.
 */
import { createNodeBackend } from '../../../../contract/src/envelope/backend-node'
import { PATHS, VIEWER_APPROVAL } from '@agentistics/contract'
import { MachineClient, PairingRequiredError, type CloudFetch } from '../client'
import { loadCredential, loadOrCreateIdentity, type SealedStore } from '../identity'
import { readCappedBytes, readCappedObjectOrEmpty, SMALL_BODY_MAX } from '../capped-body'
import { TunnelClient, type Connect, type SocketLike, type TunnelStatus } from './client'
import type { LocalApi, SessionOpenOutcome, SessionOpenRequest, StreamEvent, StreamSource } from './box'
import { ViewerStore, type ApprovedViewer, type OutboxItem, type TrustedMachine } from './viewers'
import { PairingBook, type PairingRefusal } from './approval'
import { applyInstruction, sealForTrustedMachines, type ApplyResult, type Instruction } from './instructions'
import { buildPins, sealPins } from './pins'
import {
  drainMailbox, endPairing, listPersonViewers, MailboxError, MailboxPoller, offerPairing, postMailbox,
  type CloudRequest, type MailboxStatus,
} from './mailbox'
import type { MailboxPostItem } from '@agentistics/contract'
import { fingerprintOf } from '../../../../contract/src/envelope'
import { TUNNEL_CONTRACT, TUNNEL_VERSION_HEADER, type CapacityInput } from './wire'

export type OffReason = 'not_paired' | 'disabled' | 'flow_off' | 'pairing_required' | 'vault'

export interface TunnelSummary {
  enabled: boolean
  paired: boolean
  /** The Cloud's own switch for this machine; null when it could not be read. */
  cloudFlow: boolean | null
  running: boolean
  why: OffReason | null
  approvedViewers: number
  tunnel: TunnelStatus | null
}

export interface TunnelPrefs {
  enabled(): Promise<boolean>
  set(on: boolean): Promise<void>
}

export interface SupervisorDeps {
  store: SealedStore
  prefs: TunnelPrefs
  fetch?: CloudFetch
  now?: () => number
  /** The device's own app API (loopback). */
  local: LocalApi
  stream: StreamSource
  agent: string
  /** Where D3's `session.open` is carried out. Absent = this build cannot open sessions from afar (reported honestly). */
  /** The board sync's wake-up (`board.changed {rev}`, 05-board-sync §3.3). */
  onBoardChanged?: (rev: number) => void
  openSession?: (req: SessionOpenRequest, viewer: { viewerId: string; label: string }) => Promise<SessionOpenOutcome>
  remoteSessions?: () => boolean | Promise<boolean>
  capacity?: () => CapacityInput | Promise<CapacityInput | null>
  connect?: Connect
  reconcileMs?: number
  socketBase?: string
  backoff?: (n: number) => number
  /** The sealed mailbox's poll interval (§5.2); 0 = no loop (tests drive `mailbox.tick()`). Default 60 s. */
  mailboxMs?: number
}

/** A platform WebSocket seen as a `SocketLike`. Bun accepts request headers on the handshake; the browser API does not. */
export const platformConnectWith = (extra: { proxy?: string; tls?: { cert?: string; key?: string } }): Connect => (url, headers) => {
  const ws = new (WebSocket as unknown as new (u: string, o: { headers: Record<string, string> }) => WebSocket)(url, { ...extra, headers })
  const s: SocketLike = {
    send: (d) => ws.send(d), close: (c, r) => ws.close(c, r),
    onopen: null, onmessage: null, onclose: null, onerror: null,
  }
  ws.onopen = () => s.onopen?.()
  ws.onmessage = (e) => s.onmessage?.(typeof e.data === 'string' ? e.data : new Uint8Array(e.data as ArrayBuffer))
  ws.onclose = (e) => s.onclose?.(e.code, e.reason)
  ws.onerror = () => s.onerror?.()
  return s
}

export const platformConnect: Connect = platformConnectWith({})

export class TunnelSupervisor {
  private client: TunnelClient | null = null
  private key = ''
  private timer: ReturnType<typeof setInterval> | null = null
  private last: Omit<TunnelSummary, 'tunnel' | 'approvedViewers' | 'enabled'> = { paired: false, cloudFlow: null, running: false, why: null }
  private busy: Promise<void> | null = null
  /** The machine's owner as the Cloud's own record of it says (last read); null until one read succeeded. */
  private owner: string | null = null
  private readonly backend = createNodeBackend()
  readonly viewers: ViewerStore
  readonly pairings: PairingBook
  readonly mailbox: MailboxPoller
  /** Pairings begun from the Cloud's carriage (§5.1): local pairing id → the Cloud's viewer and attempt. Memory only. */
  private readonly remote = new Map<string, { viewerId: string; attempt: string }>()
  private flushing: Promise<Delivery> | null = null

  constructor(private readonly d: SupervisorDeps) {
    this.viewers = new ViewerStore(d.store)
    this.pairings = new PairingBook(this.backend, async () => {
      const me = await this.me()
      if (!me) throw new ApprovalRefused('not_paired')
      return { id: me.machineId, publicKey: me.envelopePublicKey }
    }, d.now)
    this.mailbox = new MailboxPoller({
      // Reading whether a credential exists is the only thing done while unpaired: no request, no file written.
      paired: async () => (await loadCredential(d.store)) !== null,
      drain: async () => {
        const request = await this.cloud()
        if (!request) throw new MailboxError('not_paired', 0)
        // Deliveries the mailbox refused earlier go first (already authorised: no presence is asked again).
        await this.flushOutbox().catch(() => null)
        return drainMailbox(request, (envelope) => this.applySealed(envelope))
      },
      ...(d.mailboxMs ? { intervalMs: d.mailboxMs } : {}),
      ...(d.now ? { now: d.now } : {}),
    })
  }

  /** The Cloud API as this machine, or null when not paired. Never creates the identity on its own. */
  private async cloud(): Promise<CloudRequest | null> {
    const credential = await loadCredential(this.d.store)
    if (!credential) return null
    const mc = new MachineClient({ cloudUrl: credential.cloudUrl, store: this.d.store, ...(this.d.fetch ? { fetch: this.d.fetch } : {}), ...(this.d.now ? { now: this.d.now } : {}) })
    return (path, init) => mc.request(path, init)
  }

  /** This machine as the sealing side: null when not paired. */
  private async me(): Promise<{ machineId: string; workspaceId: string; envelopePublicKey: string; envelopePrivateKey: string } | null> {
    const credential = await loadCredential(this.d.store)
    if (!credential) return null
    const identity = await loadOrCreateIdentity(this.d.store)
    return { machineId: credential.machineId, workspaceId: credential.workspaceId, envelopePublicKey: identity.envelope.publicKey, envelopePrivateKey: identity.envelope.privateKey }
  }

  /** The owner, reading the Cloud's record once more when none is known yet (advisory: it only narrows). */
  private async ownerUserId(): Promise<string | null> {
    if (this.owner) return this.owner
    const credential = await loadCredential(this.d.store)
    if (!credential) return null
    try {
      const mc = new MachineClient({ cloudUrl: credential.cloudUrl, store: this.d.store, ...(this.d.fetch ? { fetch: this.d.fetch } : {}), ...(this.d.now ? { now: this.d.now } : {}) })
      this.owner = (await mc.getMachine()).ownerUserId
    } catch { /* unknown stays unknown: the caller refuses */ }
    return this.owner
  }

  start(): void {
    if (this.timer) return
    void this.reconcile()
    this.timer = setInterval(() => void this.reconcile(), this.d.reconcileMs ?? 60_000)
    ;(this.timer as { unref?: () => void }).unref?.()
    // The mailbox runs whatever the remote-access switch says (a revocation must land); it calls nothing unpaired.
    if (this.d.mailboxMs !== 0) this.mailbox.start()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.mailbox.stop()
    this.halt()
  }

  private halt(): void { this.client?.stop(); this.client = null; this.key = '' }

  reconcile(): Promise<void> {
    this.busy ??= this.once().finally(() => { this.busy = null })
    return this.busy
  }

  private async once(): Promise<void> {
    try {
      const credential = await loadCredential(this.d.store)
      if (!credential) { this.halt(); this.last = { paired: false, cloudFlow: null, running: false, why: 'not_paired' }; return }
      if (!(await this.d.prefs.enabled())) { this.halt(); this.last = { paired: true, cloudFlow: null, running: false, why: 'disabled' }; return }
      const mc = new MachineClient({ cloudUrl: credential.cloudUrl, store: this.d.store, ...(this.d.fetch ? { fetch: this.d.fetch } : {}), ...(this.d.now ? { now: this.d.now } : {}) })
      let me
      try { me = await mc.getMachine() } catch (err) {
        if (err instanceof PairingRequiredError) { this.halt(); this.last = { paired: true, cloudFlow: null, running: false, why: 'pairing_required' } }
        // The Cloud being unreachable keeps what is running; the next tick asks again. It is still paired.
        this.last = { ...this.last, paired: true, running: this.client !== null }
        return
      }
      this.owner = me.ownerUserId
      if (!me.flows.remoteAccess) { this.halt(); this.last = { paired: true, cloudFlow: false, running: false, why: 'flow_off' }; return }
      const key = `${credential.cloudUrl}|${credential.machineId}`
      this.last = { paired: true, cloudFlow: true, running: true, why: null }
      if (this.client && this.key === key) return
      this.halt()
      const identity = await loadOrCreateIdentity(this.d.store)
      const client = new TunnelClient({
        cloudUrl: credential.cloudUrl,
        ...(this.d.socketBase ? { socketBase: this.d.socketBase } : {}),
        identity: { machineId: credential.machineId, workspaceId: credential.workspaceId, envelopePublicKey: identity.envelope.publicKey, envelopePrivateKey: identity.envelope.privateKey },
        ownerUserId: me.ownerUserId,
        backend: createNodeBackend(),
        viewers: this.viewers,
        connect: this.d.connect ?? platformConnect,
        upgradeHeaders: () => mc.signedHeaders(PATHS.tunnel),
        probe: async (_h) => {
          const res = await mc.request(PATHS.tunnel, { headers: { [TUNNEL_VERSION_HEADER]: TUNNEL_CONTRACT } })
          return { status: res.status, body: await readCappedObjectOrEmpty(res, SMALL_BODY_MAX) }
        },
        ports: {
          local: this.d.local,
          stream: this.d.stream,
          truncated: (i) => console.warn(`[tunnel] a stream event of ${i.bytes} bytes (${i.topic}) was too large for one frame and was sent as {truncated}`),
          log: (line) => console.warn(line),
          remoteSessions: async () => Boolean(this.d.openSession) && (await (this.d.remoteSessions?.() ?? true)),
          openSession: this.d.openSession ?? (async () => ({ ok: false, code: 'not_allowed', reason: 'Opening sessions from afar is not available in this version of agentistics.' })),
        },
        ...(this.d.capacity ? { capacity: this.d.capacity } : {}),
        agent: this.d.agent,
        ...(this.d.now ? { now: this.d.now } : {}),
        ...(this.d.backoff ? { backoff: this.d.backoff } : {}),
        ...(this.d.onBoardChanged ? { onBoardChanged: this.d.onBoardChanged } : {}),
        onUnauthorized: async () => false,
      })
      this.client = client
      this.key = key
      client.start()
    } catch (err) {
      // A vault that refuses (locked, damaged file) must not look like "all fine": say it, keep the tunnel down.
      if (err instanceof Error && (err.name === 'VaultRefusalError' || err.name === 'CloudStoreError' || err.name === 'ViewerStoreError')) { this.halt(); this.last = { paired: true, cloudFlow: null, running: false, why: 'vault' } }
    }
  }

  async summary(): Promise<TunnelSummary> {
    const enabled = await this.d.prefs.enabled().catch(() => false)
    const approved = await this.viewers.list().then((v) => v.length).catch(() => 0)
    return { enabled, ...this.last, approvedViewers: approved, tunnel: this.client?.status() ?? null }
  }

  async setEnabled(on: boolean): Promise<TunnelSummary> {
    await this.d.prefs.set(on)
    await this.reconcile()
    return this.summary()
  }

  /**
   * A viewer was removed locally: its open channels end at once, a tombstone keeps an older approval from
   * bringing it back, and `viewer.revoke` is sealed to each trusted machine of the person (§5 Revocation).
   */
  async revokeViewer(viewerId: string): Promise<{ removed: boolean; sealed: SealedOut[]; delivery: Delivery }> {
    const at = new Date((this.d.now ?? Date.now)()).toISOString()
    const before = await this.viewers.get(viewerId)
    const removed = await this.viewers.remove(viewerId, at)
    await this.client?.revoke(viewerId)
    const me = await this.me().catch(() => null)
    const userId = before?.userId ?? this.owner
    const sealed = me && userId ? await this.seal({ t: 'viewer.revoke', viewerId, userId, at }, me) : []
    const delivery = await this.post(sealed.map((x) => ({ to: { kind: 'machine', id: x.to }, t: 'viewer.revoke', subject: viewerId, envelope: x.envelope as MailboxPostItem['envelope'] })))
    return { removed, sealed, delivery }
  }

  /** Sends the sealed items kept in the outbox, `maxItemsPerPost` at a time; what the mailbox took leaves it. One flush at a time. */
  flushOutbox(): Promise<Delivery> {
    this.flushing ??= this.flushOnce().finally(() => { this.flushing = null })
    return this.flushing
  }

  private async flushOnce(): Promise<Delivery> {
    const nowMs = (this.d.now ?? Date.now)()
    await this.viewers.outboxSettle([], [], nowMs) // drops the expired and the exhausted first
    const queue = await this.viewers.outboxList()
    if (!queue.length) return { posted: 0 }
    const request = await this.cloud()
    if (!request) return { posted: 0, queued: queue.length, error: 'not_paired' }
    let posted = 0
    for (let i = 0; i < queue.length; i += VIEWER_APPROVAL.maxItemsPerPost) {
      const chunk = queue.slice(i, i + VIEWER_APPROVAL.maxItemsPerPost)
      try {
        posted += await this.postChunk(request, chunk, nowMs)
      } catch (err) {
        const code = err instanceof MailboxError ? err.code : 'unreachable'
        if (chunk.length > 1 && err instanceof MailboxError && itemRefusal(err)) {
          // The mailbox refused THIS chunk for what it holds, not for being unreachable or full: send the items one by
          // one so a single bad item costs only its own tries and never keeps the others from going.
          for (const one of chunk) {
            try { posted += await this.postChunk(request, [one], nowMs) } catch (e) {
              await this.viewers.outboxSettle([], [one], nowMs)
              if (!(e instanceof MailboxError && itemRefusal(e))) return { posted, queued: queue.length - i, error: e instanceof MailboxError ? e.code : 'unreachable' }
            }
          }
          continue
        }
        // Only what was actually POSTed in this chunk counts a failed try; the chunks never sent keep their count.
        await this.viewers.outboxSettle([], chunk, nowMs)
        return { posted, queued: queue.length - i, error: code }
      }
    }
    return { posted }
  }

  /** POSTs the chunk and, once the mailbox took all of it, removes it from the outbox (by key AND ciphertext: a newer copy queued meanwhile stays). */
  private async postChunk(request: CloudRequest, chunk: OutboxItem[], nowMs: number): Promise<number> {
    const r = await postMailbox(request, chunk.map((o): MailboxPostItem => ({ to: o.to, t: o.t, subject: o.subject, envelope: o.envelope } as unknown as MailboxPostItem)))
    await this.viewers.outboxSettle(chunk, [], nowMs)
    return r.accepted + r.duplicates
  }

  /**
   * Posts sealed items to the Cloud's mailbox (§5.2). They are written to the outbox FIRST and leave it only when the
   * mailbox takes them, so a full mailbox or a dropped connection loses nothing: the poller (or `viewers sync`) sends
   * them again. Unpaired or nothing to post: no request at all.
   */
  private async post(items: MailboxPostItem[]): Promise<Delivery> {
    if (!items.length) return { posted: 0 }
    if (!(await loadCredential(this.d.store))) return { posted: 0, error: 'not_paired' }
    const at = new Date((this.d.now ?? Date.now)()).toISOString()
    await this.viewers.outboxAdd(items.map((i) => ({
      key: `${i.to.kind}:${i.to.id}:${i.t}:${i.subject}`, to: i.to as OutboxItem['to'], t: i.t, subject: i.subject, envelope: i.envelope as unknown as Record<string, unknown>, queuedAt: at,
    })))
    return this.flushOutbox()
  }

  /** The remote index lives only as long as the live pairing it names: an expired, evicted or cancelled one goes. */
  private pruneRemote(): void {
    const live = new Set(this.pairings.list().map((p) => p.pairingId))
    for (const id of [...this.remote.keys()]) if (!live.has(id)) this.remote.delete(id)
  }

  /**
   * §5.1 step 1 read by T: the owner's pending viewers with their live attempt, as the Cloud carries them (advisory).
   * Fingerprints and states only — never a key, a nonce or a commitment is handed out.
   */
  async remotePending(): Promise<RemoteOutcome<{ viewers: RemoteViewerView[] }>> {
    const request = await this.cloud()
    if (!request) return { ok: false, refuse: 'not_paired' }
    const owner = await this.ownerUserId()
    if (!owner) return { ok: false, refuse: 'owner_unknown' }
    const list = await listPersonViewers(request).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))))
    if (list instanceof Error) return { ok: false, refuse: list instanceof MailboxError ? list.code : 'unreachable' }
    if (list.userId !== owner) return { ok: false, refuse: 'wrong_person' }
    this.pruneRemote()
    const mine = new Map([...this.remote].map(([pid, r]) => [r.viewerId, pid]))
    return {
      ok: true, viewers: list.viewers.filter((v) => v.status === 'pending').map((v) => ({
        viewerId: v.viewerId, label: v.label, fingerprint: v.fingerprint, createdAt: v.createdAt,
        attempt: v.pairing ? { expiresAt: v.pairing.expiresAt, answered: v.pairing.approver !== null, revealed: v.pairing.nonceV !== null } : null,
        pairingId: mine.get(v.viewerId) ?? null,
      })),
    }
  }

  /**
   * §5 step 2 over the Cloud: begin the comparison for the pending viewer `viewerId` with ITS key and commitment as
   * the Cloud carries them (a swapped key fails the six digits), then offer this machine's nonce on its attempt.
   * The candidate's person is the owner the Cloud's own record of this machine names (the SAS context binds it).
   */
  async remoteOffer(viewerId: string): Promise<RemoteOutcome<{ pairingId: string; viewerId: string; expiresAt: string }>> {
    const request = await this.cloud()
    if (!request) return { ok: false, refuse: 'not_paired' }
    const owner = await this.ownerUserId()
    if (!owner) return { ok: false, refuse: 'owner_unknown' }
    const list = await listPersonViewers(request).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))))
    if (list instanceof Error) return { ok: false, refuse: list instanceof MailboxError ? list.code : 'unreachable' }
    if (list.userId !== owner) return { ok: false, refuse: 'wrong_person' }
    const v = list.viewers.find((x) => x.viewerId === viewerId)
    if (!v || v.status !== 'pending') return { ok: false, refuse: 'viewer_not_found' }
    if (!v.pairing) return { ok: false, refuse: 'no_pairing' }
    if (v.pairing.approver !== null) return { ok: false, refuse: 'pairing_taken' }
    const begun = await this.pairings.begin({ kind: 'viewer', id: v.viewerId, userId: owner, publicKey: v.publicKey, commitment: v.pairing.commitment, label: v.label.slice(0, 80) })
    if (!begun.ok) return { ok: false, refuse: begun.refuse }
    try {
      await offerPairing(request, viewerId, { attempt: v.pairing.attempt, nonce: begun.answer.nonce })
    } catch (err) {
      this.pairings.cancel(begun.answer.pairingId)
      return { ok: false, refuse: err instanceof MailboxError ? err.code : 'unreachable' }
    }
    this.pruneRemote()
    this.remote.set(begun.answer.pairingId, { viewerId, attempt: v.pairing.attempt })
    return { ok: true, pairingId: begun.answer.pairingId, viewerId, expiresAt: v.pairing.expiresAt || begun.answer.expiresAt }
  }

  /**
   * §5 step 3 over the Cloud: re-read the attempt; once it carries `nonceV`, check it against the commitment HERE.
   * A mismatch ends the attempt on both sides (`DELETE …/pairing?attempt=`, audited by the Cloud).
   */
  async remoteReveal(pairingId: string): Promise<RemoteOutcome<{ revealed: boolean }>> {
    const r = this.remote.get(pairingId)
    if (!r || !this.pairings.list().some((p) => p.pairingId === pairingId)) { this.remote.delete(pairingId); return { ok: false, refuse: 'no_pairing' } }
    if (this.pairings.ready(pairingId)) return { ok: true, revealed: true }
    const request = await this.cloud()
    if (!request) return { ok: false, refuse: 'not_paired' }
    const list = await listPersonViewers(request).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))))
    if (list instanceof Error) return { ok: false, refuse: list instanceof MailboxError ? list.code : 'unreachable' }
    const v = list.viewers.find((x) => x.viewerId === r.viewerId)
    const p = v?.pairing ?? null
    if (!p || p.attempt !== r.attempt) { this.pairings.cancel(pairingId); this.remote.delete(pairingId); return { ok: false, refuse: 'attempt_changed' } }
    // Tunnel 1.4 §5 step 2: the key read at the offer is pinned; any other one now ends the attempt (audited by the Cloud).
    if (!this.pairings.sameCandidateKey(pairingId, v?.publicKey)) { this.remote.delete(pairingId); await endPairing(request, r.viewerId, r.attempt).catch(() => {}); return { ok: false, refuse: 'key_changed' } }
    if (p.nonceV === null) return { ok: true, revealed: false }
    const rv = await this.pairings.reveal(pairingId, p.nonceV)
    if (!rv.ok) {
      if (rv.refuse === 'commitment_mismatch') { this.remote.delete(pairingId); await endPairing(request, r.viewerId, r.attempt).catch(() => {}) }
      return { ok: false, refuse: rv.refuse }
    }
    return { ok: true, revealed: true }
  }

  /** `agentop cloud viewers sync`: drain the mailbox now (the loop does the same every minute). */
  syncMailbox(): Promise<MailboxStatus> { return this.mailbox.tick() }

  private async seal(instr: Instruction, me: NonNullable<Awaited<ReturnType<TunnelSupervisor['me']>>>): Promise<SealedOut[]> {
    return (await sealForTrustedMachines(this.backend, me, this.viewers, instr)).map((x) => ({ to: x.to, envelope: x.envelope }))
  }

  /** What `agentop cloud viewers list` prints: ids, labels, fingerprints, times. Never a key itself. */
  async approvals(): Promise<ApprovalsView> {
    const fp = (k: string) => fingerprintOf(this.backend, k)
    const viewers = await Promise.all((await this.viewers.list()).map(async (v: ApprovedViewer) => ({
      viewerId: v.viewerId, label: v.label, scope: v.scope, approvedAt: v.approvedAt, source: v.source ?? 'local', fingerprint: await fp(v.publicKey),
    })))
    const machines = await Promise.all((await this.viewers.trustedMachines()).map(async (m: TrustedMachine) => ({
      machineId: m.machineId, label: m.label, trustedAt: m.trustedAt, fingerprint: await fp(m.publicKey),
    })))
    return { viewers, machines, pairings: this.pairings.list(), failedAttempts: this.pairings.failed }
  }

  /**
   * §5 step 4 done on THIS machine: the code matched (approval.ts) AND the person passed the vault's step-up
   * (`stepUp`, asked BEFORE the code is spent, so a refused gesture does not burn the attempt). Viewer →
   * approved-viewer set; machine → trusted approvers (T4). The candidate must be this machine owner's.
   */
  async confirmPairing(pairingId: string, code: unknown, stepUp: () => Promise<{ ok: true } | { ok: false; code?: string; sentence?: string }>): Promise<ConfirmOutcome> {
    this.pruneRemote()
    // A pairing offered through the Cloud may have been revealed since the last read: read it once more first.
    if (!this.pairings.ready(pairingId) && this.remote.has(pairingId)) await this.remoteReveal(pairingId).catch(() => null)
    if (!this.pairings.ready(pairingId)) return { ok: false, refuse: this.pairings.list().some((p) => p.pairingId === pairingId) ? 'not_revealed' : 'no_pairing' }
    const owner = await this.ownerUserId()
    if (!owner) return { ok: false, refuse: 'owner_unknown' }
    const g = await stepUp()
    if (!g.ok) return { ok: false, refuse: 'stepup', gate: g }
    const remote = this.remote.get(pairingId) ?? null
    if (remote) {
      // Tunnel 1.4 §5 step 2: one more read of the candidate's key before anything is spent or sealed. An unreadable
      // directory refuses WITHOUT spending the attempt; a different key ends it (here and, audited, on the Cloud).
      const request = await this.cloud()
      const list = request ? await listPersonViewers(request).catch(() => null) : null
      if (!list) return { ok: false, refuse: 'unreachable' }
      const v = list.viewers.find((x) => x.viewerId === remote.viewerId)
      if (!v?.pairing || v.pairing.attempt !== remote.attempt) { this.pairings.cancel(pairingId); this.remote.delete(pairingId); return { ok: false, refuse: 'attempt_changed' } }
      if (!this.pairings.sameCandidateKey(pairingId, v.publicKey)) { this.remote.delete(pairingId); await this.endRemote(remote); return { ok: false, refuse: 'key_changed' } }
    }
    this.remote.delete(pairingId)
    const r = this.pairings.confirm(pairingId, code)
    if (!r.ok) {
      // A wrong code ends the attempt on the Cloud too, so the failure is audited and V can start again (§5.1 step 4).
      if (remote && r.refuse === 'code_mismatch') await this.endRemote(remote)
      return r
    }
    const c = r.candidate
    if (c.userId !== owner) { if (remote) await this.endRemote(remote); return { ok: false, refuse: 'wrong_person' } }
    const at = new Date((this.d.now ?? Date.now)()).toISOString()
    if (c.kind === 'machine') {
      await this.viewers.trustMachine({ machineId: c.id, userId: c.userId, publicKey: c.publicKey, label: c.label, trustedAt: at })
      return { ok: true, kind: 'machine', id: c.id, sealed: [], confirmCode: r.confirmCode }
    }
    const before = await this.viewers.get(c.id)
    await this.viewers.add({ viewerId: c.id, userId: c.userId, publicKey: c.publicKey, scope: 'interact', label: c.label, approvedAt: at, source: 'local', sourceAt: at })
    if (before && before.publicKey !== c.publicKey) await this.client?.revoke(c.id)
    const me = await this.me()
    const sealed = me ? await this.seal({ t: 'viewer.approve', viewerId: c.id, userId: c.userId, envelopeKey: c.publicKey, at, ...(c.label ? { label: c.label } : {}) }, me) : []
    if (!remote || !me) return { ok: true, kind: 'viewer', id: c.id, sealed, confirmCode: r.confirmCode }
    // §5 step 5 over the Cloud: the approve to each pinned machine, and `viewer.pins` to V (the key the digits confirmed).
    const pins = await sealPins(this.backend, me, { viewerId: c.id, publicKey: c.publicKey }, await buildPins(me, this.viewers, { viewerId: c.id, userId: c.userId }, at))
    const delivery = await this.post([
      ...sealed.map((x): MailboxPostItem => ({ to: { kind: 'machine', id: x.to }, t: 'viewer.approve', subject: c.id, envelope: x.envelope as MailboxPostItem['envelope'] })),
      { to: { kind: 'viewer', id: c.id }, t: 'viewer.pins', subject: c.id, envelope: pins as MailboxPostItem['envelope'] },
    ])
    return { ok: true, kind: 'viewer', id: c.id, sealed, delivery, confirmCode: r.confirmCode }
  }

  private async endRemote(remote: { viewerId: string; attempt: string }): Promise<void> {
    const request = await this.cloud().catch(() => null)
    if (request) await endPairing(request, remote.viewerId, remote.attempt).catch(() => {})
  }

  /** A sealed `viewer.approve` / `viewer.revoke` from a trusted device (the Cloud's mailbox delivers it). */
  async applySealed(envelope: unknown): Promise<ApplyResult> {
    const me = await this.me()
    if (!me) return { ok: false, refuse: 'owner_unknown' }
    return applyInstruction({
      backend: this.backend, identity: me, viewers: this.viewers, ownerUserId: await this.ownerUserId(),
      ...(this.d.now ? { now: this.d.now } : {}),
      onRemoved: (viewerId) => this.client?.revoke(viewerId),
    }, envelope)
  }
}

class ApprovalRefused extends Error {
  constructor(readonly code: 'not_paired') { super(code) }
}

export interface SealedOut { to: string; envelope: unknown }
export interface ApprovalsView {
  viewers: { viewerId: string; label: string; scope: string; approvedAt: string; source: string; fingerprint: string }[]
  machines: { machineId: string; label: string; trustedAt: string; fingerprint: string }[]
  pairings: ReturnType<PairingBook['list']>
  failedAttempts: number
}
/** What reached the Cloud's mailbox: `error` = nothing was posted (the sealed copies are still returned). */
export interface Delivery { posted: number; error?: string; /** Sealed items still kept for a later send. */ queued?: number }
export type RemoteOutcome<T> = ({ ok: true } & T) | { ok: false; refuse: string }
export interface RemoteViewerView {
  viewerId: string; label: string; fingerprint: string; createdAt: string
  attempt: { expiresAt: string; answered: boolean; revealed: boolean } | null
  /** This machine's own pairing for it, once it offered. */
  pairingId: string | null
}
export type ConfirmOutcome =
  /** `confirmCode`: the code back (tunnel 1.4 §5.5) the person types on the candidate. Shown here, never sent anywhere. */
  | { ok: true; kind: 'viewer' | 'machine'; id: string; sealed: SealedOut[]; delivery?: Delivery; confirmCode: string }
  | { ok: false; refuse: PairingRefusal | 'owner_unknown' | 'wrong_person' | 'stepup' | 'unreachable' | 'attempt_changed'; gate?: { code?: string; sentence?: string } }

// ── the device's own API, over loopback ───────────────────────────────────────────────────────

/**
 * A mailbox answer that is about the CONTENT of what was sent (a bad request, a payload too large or unsupported, items
 * it did not all take) rather than about the mailbox itself (full, unreachable, rate-limited, unauthorised).
 */
const itemRefusal = (e: MailboxError): boolean => e.code === 'not_accepted' || e.status === 400 || e.status === 413 || e.status === 415 || e.status === 422

const LOCAL_TIMEOUT_MS = 30_000
export const LOCAL_MAX_BYTES = 8 * 1024 * 1024

/** The local app API as a `LocalApi`. `base` is this very server (`http://127.0.0.1:<port>`); redirects are refused. */
export function loopbackApi(base: string, fetchImpl: (req: Request) => Promise<Response> = (r) => fetch(r)): LocalApi {
  return {
    async fetch(method, path, headers, body) {
      const localHeaders = new Headers(headers)
      localHeaders.set('accept-encoding', 'identity')
      const res = await fetchImpl(new Request(`${base}${path}`, { method, headers: localHeaders, ...(body && body.length ? { body: body as unknown as BodyInit } : {}), redirect: 'error', signal: AbortSignal.timeout(LOCAL_TIMEOUT_MS) }))
      let buf: Uint8Array
      try { buf = await readCappedBytes(res, LOCAL_MAX_BYTES) } catch { return { status: 502, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"error":"too_large"}') } }
      return { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/octet-stream' }, body: buf }
    },
  }
}

/** One SSE block (no blank line inside) → `{d, e?, lid?}`, or null when it carries no `data:` (a comment, a bare `event:`). */
export function parseSseBlock(block: string): StreamEvent | null {
  const data: string[] = []
  let e: string | undefined
  let lid: string | undefined
  for (const raw of block.split(/\r?\n/)) {
    if (raw.startsWith(':')) continue
    const i = raw.indexOf(':')
    const field = i < 0 ? raw : raw.slice(0, i)
    let value = i < 0 ? '' : raw.slice(i + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') data.push(value)
    else if (field === 'event') e = value
    else if (field === 'id' && !value.includes('\u0000')) lid = value
  }
  if (data.length === 0) return null
  return { d: data.join('\n'), ...(e ? { e } : {}), ...(lid !== undefined ? { lid } : {}) }
}

/** The most a local stream may hold as one unfinished event (characters ≈ bytes for the JSON it carries). */
export const MAX_SSE_PENDING = 4 * 1024 * 1024

/** A live local stream (SSE) as events (`{d, e?, lid?}`). */
export function loopbackStream(base: string, fetchImpl: (req: Request) => Promise<Response> = (r) => fetch(r)): StreamSource {
  return (path, onData, onEnd) => {
    const ac = new AbortController()
    void (async () => {
      try {
        const res = await fetchImpl(new Request(`${base}${path}`, { redirect: 'error', signal: ac.signal, headers: { accept: 'text/event-stream' } }))
        if (!res.ok || !res.body) return
        const dec = new TextDecoder()
        let buf = ''
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          buf += dec.decode(chunk, { stream: true })
          let i
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const evt = buf.slice(0, i)
            buf = buf.slice(i + 2)
            const ev = parseSseBlock(evt)
            if (ev) onData(ev)
          }
          // A byte ceiling on what is held unparsed: an event that never ends ends the stream, never the memory.
          if (buf.length > MAX_SSE_PENDING) { ac.abort(); break }
        }
      } catch { /* ended or aborted */ } finally { onEnd() }
    })()
    return () => ac.abort()
  }
}

// ── the process-wide instance and its op ─────────────────────────────────────────────────────────

let instance: TunnelSupervisor | null = null

export function tunnelSupervisor(): TunnelSupervisor | null { return instance }
export function installTunnelSupervisor(s: TunnelSupervisor | null): void { instance?.stop(); instance = s }

export type StepUp = (header: Record<string, unknown>) => Promise<{ ok: true } | { ok: false; code?: string; sentence?: string }>

const PAIR_SENTENCES: Record<string, string> = {
  invalid: 'That pairing request is not valid.',
  self: 'This computer cannot approve itself.',
  no_pairing: 'That pairing is not open any more (they last 10 minutes). Start it again.',
  commitment_mismatch: 'The other device did not reveal what it committed to. Nothing was approved; start again.',
  not_revealed: 'The other device has not revealed its nonce yet.',
  code_mismatch: 'The six digits do not match. Nothing was approved; start again on both devices.',
  owner_unknown: 'Whose computer this is could not be read from the Cloud yet. Try again when it answers.',
  wrong_person: 'That device belongs to another person. Approving another person\'s device is not available in this version.',
  not_paired: 'This computer is not connected to Agentistics Cloud. Run `agentop cloud login`.',
  viewer_not_found: 'The Cloud has no pending device with that id for you.',
  pairing_taken: 'Another of your devices already answered that device\'s request. Ask it to start again if that was not you.',
  attempt_changed: 'That device started a new request. Offer again.',
  flow_disabled: 'Remote access is off for this computer in the Cloud. Switch it on there to approve devices from here.',
  self_pairing: 'This computer cannot approve itself.',
  unreachable: 'The Cloud did not answer. Try again in a moment.',
  key_changed: 'The other device\'s key changed after this computer answered it. Nothing was approved; the attempt was ended. Start again on both devices.',
}
const pairRefuse = (code: string) => ({ ok: false, code, sentence: PAIR_SENTENCES[code] ?? code })
/** The code back grouped `123 456`, as the person reads it off this computer (tunnel 1.4 §5.5). */
export const groupCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`
export const confirmSentence = (code: string) => `Type this code on the browser: ${groupCode(code)} / Digite este código no navegador: ${groupCode(code)}`
const str = (v: unknown, max = 512) => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null)

/**
 * The one op behind `agentop cloud tunnel status|on|off` and `agentop cloud viewers …` (and the same verbs over
 * HTTP and the MCP). `stepUp` is the vault's own confirmation for `pair-confirm`; absent = refused (fail closed).
 */
export async function handleTunnelOp(header: Record<string, unknown>, stepUp?: StepUp): Promise<Record<string, unknown>> {
  const s = instance
  if (!s) return { ok: false, code: 'tunnel_unavailable', sentence: 'The remote-access tunnel is not running in this service.' }
  const verb = header.verb
  try {
    if (verb === 'on' || verb === 'off') return { ok: true, ...(await s.setEnabled(verb === 'on')) }
    if (verb === 'status') { await s.reconcile(); return { ok: true, ...(await s.summary()) } }
    if (verb === 'viewers') return { ok: true, ...(await s.approvals()) }
    if (verb === 'revoke') {
      const id = str(header.viewerId, 64)
      if (!id) return { ok: false, code: 'bad-request', sentence: 'bad request' }
      const r = await s.revokeViewer(id)
      return { ok: true, removed: r.removed, sealedFor: r.sealed.map((x) => x.to), sealed: r.sealed, delivery: r.delivery }
    }
    if (verb === 'remote-pending') {
      const r = await s.remotePending()
      return r.ok ? r : pairRefuse(r.refuse)
    }
    if (verb === 'remote-offer') {
      const id = str(header.viewerId, 64)
      if (!id) return { ok: false, code: 'bad-request', sentence: 'bad request' }
      const r = await s.remoteOffer(id)
      return r.ok ? r : pairRefuse(r.refuse)
    }
    if (verb === 'remote-reveal') {
      const r = await s.remoteReveal(String(header.pairingId ?? ''))
      return r.ok ? r : pairRefuse(r.refuse)
    }
    if (verb === 'mailbox-sync') return { ok: true, ...(await s.syncMailbox()) }
    if (verb === 'untrust') {
      const id = str(header.machineId, 64)
      if (!id) return { ok: false, code: 'bad-request', sentence: 'bad request' }
      return { ok: true, removed: await s.viewers.untrustMachine(id) }
    }
    if (verb === 'pair-begin') {
      const r = await s.pairings.begin(header.request)
      return r.ok ? { ok: true, ...r.answer } : pairRefuse(r.refuse)
    }
    if (verb === 'pair-reveal') {
      const r = await s.pairings.reveal(String(header.pairingId ?? ''), header.nonce)
      return r.ok ? { ok: true, revealed: true } : pairRefuse(r.refuse)
    }
    if (verb === 'pair-cancel') return { ok: true, cancelled: s.pairings.cancel(String(header.pairingId ?? '')) }
    if (verb === 'pair-confirm') {
      const r = await s.confirmPairing(String(header.pairingId ?? ''), header.digits, () => (stepUp ? stepUp(header) : Promise.resolve({ ok: false as const, code: 'refused', sentence: 'The vault service cannot ask for your confirmation here.' })))
      if (r.ok) return { ok: true, kind: r.kind, id: r.id, sealedFor: r.sealed.map((x) => x.to), sealed: r.sealed, ...(r.delivery ? { delivery: r.delivery } : {}), confirmCode: r.confirmCode, confirmSentence: confirmSentence(r.confirmCode) }
      if (r.refuse === 'stepup') return { ok: false, code: r.gate?.code ?? 'refused', sentence: r.gate?.sentence ?? 'The vault did not confirm.' }
      return pairRefuse(r.refuse)
    }
    if (verb === 'apply') {
      const r = await s.applySealed(header.envelope)
      return r.ok ? { ...r } : { ok: false, code: r.refuse, sentence: `The sealed instruction was refused (${r.refuse}).` }
    }
  } catch (err) {
    if (err instanceof ApprovalRefused) return pairRefuse(err.code)
    if (err instanceof Error && (err.name === 'VaultRefusalError' || err.name === 'CloudStoreError' || err.name === 'ViewerStoreError')) return { ok: false, code: 'vault', sentence: err.message }
    throw err
  }
  return { ok: false, code: 'bad-request', sentence: 'bad request' }
}
