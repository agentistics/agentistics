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
import { ViewerStore } from './viewers'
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
  readonly viewers: ViewerStore

  constructor(private readonly d: SupervisorDeps) {
    this.viewers = new ViewerStore(d.store)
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

  /** A viewer was removed locally: its open channels end at once. */
  async revokeViewer(viewerId: string): Promise<boolean> {
    const had = await this.viewers.remove(viewerId)
    await this.client?.revoke(viewerId)
    return had
  }
}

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

/** The one op behind `agentop cloud tunnel status|on|off`. */
export async function handleTunnelOp(header: Record<string, unknown>): Promise<Record<string, unknown>> {
  const s = instance
  if (!s) return { ok: false, code: 'tunnel_unavailable', sentence: 'The remote-access tunnel is not running in this service.' }
  const verb = header.verb
  if (verb === 'on' || verb === 'off') return { ok: true, ...(await s.setEnabled(verb === 'on')) }
  if (verb === 'status') { await s.reconcile(); return { ok: true, ...(await s.summary()) } }
  return { ok: false, code: 'bad-request', sentence: 'bad request' }
}

