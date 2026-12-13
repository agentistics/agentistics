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
import { PATHS } from '@agentistics/contract'
import { MachineClient, PairingRequiredError, type CloudFetch } from '../client'
import { loadCredential, loadOrCreateIdentity, type SealedStore } from '../identity'
import { TunnelClient, type Connect, type SocketLike, type TunnelStatus } from './client'
import type { LocalApi, SessionOpenOutcome, SessionOpenRequest, StreamSource } from './box'
import { ViewerStore, type ApprovedViewer, type TrustedMachine } from './viewers'
import { PairingBook, type PairingRefusal } from './approval'
import { applyInstruction, sealForTrustedMachines, type ApplyResult, type Instruction } from './instructions'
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
}

/** A platform WebSocket seen as a `SocketLike`. Bun accepts request headers on the handshake; the browser API does not. */
export const platformConnect: Connect = (url, headers) => {
  const ws = new (WebSocket as unknown as new (u: string, o: { headers: Record<string, string> }) => WebSocket)(url, { headers })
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

  constructor(private readonly d: SupervisorDeps) {
    this.viewers = new ViewerStore(d.store)
    this.pairings = new PairingBook(this.backend, async () => {
      const me = await this.me()
      if (!me) throw new ApprovalRefused('not_paired')
      return { id: me.machineId, publicKey: me.envelopePublicKey }
    }, d.now)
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
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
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
          const body: unknown = await res.json().catch(() => ({}))
          return { status: res.status, body: body && typeof body === 'object' ? (body as Record<string, unknown>) : {} }
        },
        ports: {
          local: this.d.local,
          stream: this.d.stream,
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
  async revokeViewer(viewerId: string): Promise<{ removed: boolean; sealed: SealedOut[] }> {
    const at = new Date((this.d.now ?? Date.now)()).toISOString()
    const before = await this.viewers.get(viewerId)
    const removed = await this.viewers.remove(viewerId, at)
    await this.client?.revoke(viewerId)
    const me = await this.me().catch(() => null)
    const userId = before?.userId ?? this.owner
    const sealed = me && userId ? await this.seal({ t: 'viewer.revoke', viewerId, userId, at }, me) : []
    return { removed, sealed }
  }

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
    if (!this.pairings.ready(pairingId)) return { ok: false, refuse: this.pairings.list().some((p) => p.pairingId === pairingId) ? 'not_revealed' : 'no_pairing' }
    const owner = await this.ownerUserId()
    if (!owner) return { ok: false, refuse: 'owner_unknown' }
    const g = await stepUp()
    if (!g.ok) return { ok: false, refuse: 'stepup', gate: g }
    const r = this.pairings.confirm(pairingId, code)
    if (!r.ok) return r
    const c = r.candidate
    if (c.userId !== owner) return { ok: false, refuse: 'wrong_person' }
    const at = new Date((this.d.now ?? Date.now)()).toISOString()
    if (c.kind === 'machine') {
      await this.viewers.trustMachine({ machineId: c.id, userId: c.userId, publicKey: c.publicKey, label: c.label, trustedAt: at })
      return { ok: true, kind: 'machine', id: c.id, sealed: [] }
    }
    const before = await this.viewers.get(c.id)
    await this.viewers.add({ viewerId: c.id, userId: c.userId, publicKey: c.publicKey, scope: 'interact', label: c.label, approvedAt: at, source: 'local', sourceAt: at })
    if (before && before.publicKey !== c.publicKey) await this.client?.revoke(c.id)
    const me = await this.me()
    const sealed = me ? await this.seal({ t: 'viewer.approve', viewerId: c.id, userId: c.userId, envelopeKey: c.publicKey, at, ...(c.label ? { label: c.label } : {}) }, me) : []
    return { ok: true, kind: 'viewer', id: c.id, sealed }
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
export type ConfirmOutcome =
  | { ok: true; kind: 'viewer' | 'machine'; id: string; sealed: SealedOut[] }
  | { ok: false; refuse: PairingRefusal | 'owner_unknown' | 'wrong_person' | 'stepup'; gate?: { code?: string; sentence?: string } }

// ── the device's own API, over loopback ───────────────────────────────────────────────────────

const LOCAL_TIMEOUT_MS = 30_000
const LOCAL_MAX_BYTES = 8 * 1024 * 1024

/** The local app API as a `LocalApi`. `base` is this very server (`http://127.0.0.1:<port>`); redirects are refused. */
export function loopbackApi(base: string, fetchImpl: (req: Request) => Promise<Response> = (r) => fetch(r)): LocalApi {
  return {
    async fetch(method, path, headers, body) {
      const res = await fetchImpl(new Request(`${base}${path}`, { method, headers, ...(body && body.length ? { body: body as unknown as BodyInit } : {}), redirect: 'error', signal: AbortSignal.timeout(LOCAL_TIMEOUT_MS) }))
      const buf = new Uint8Array(await res.arrayBuffer())
      if (buf.length > LOCAL_MAX_BYTES) return { status: 502, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"error":"too_large"}') }
      return { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/octet-stream' }, body: buf }
    },
  }
}

/** A live local stream (SSE) as `data:` payloads. */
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
            const data = evt.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n')
            if (data) onData(data)
          }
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
}
const pairRefuse = (code: string) => ({ ok: false, code, sentence: PAIR_SENTENCES[code] ?? code })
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
      return { ok: true, removed: r.removed, sealedFor: r.sealed.map((x) => x.to), sealed: r.sealed }
    }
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
      if (r.ok) return { ok: true, kind: r.kind, id: r.id, sealedFor: r.sealed.map((x) => x.to), sealed: r.sealed }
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
