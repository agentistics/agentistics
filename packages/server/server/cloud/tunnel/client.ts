/**
 * cloud/tunnel/client.ts — the machine's end of the Cloud tunnel: one outbound WSS to
 * `/v1/machine/tunnel`, kept alive with backoff, drained make-before-break, with E2E channels
 * (channel.ts) whose content only the machine and an approved viewer can read.
 *
 * What the relay sees (hello, capacity, audit, open/accept/refuse, data/ack/close with ciphertext)
 * is in wire.ts; what is inside a box is box.ts. This file holds no key besides the envelope key it
 * is handed, writes nothing to disk, and never puts a token, key or plaintext in `status()`.
 */
import type { EnvelopeBackend } from '../../../../contract/src/envelope'
import { acceptHandshake, ReplaySet, type HandshakeIdentity, type MachineChannel } from './channel'
import { Box, type BoxPorts } from './box'
import type { ViewerStore } from './viewers'
import { CAPS } from './routes'
import {
  CLOSE, FLOW_WINDOW, MAX_AUDITS_PER_MINUTE, MAX_PLAINTEXT_BYTES, TUNNEL_CONTRACT, TUNNEL_VERSION_HEADER, MACHINE_TUNNEL_PATH,
  accept, ack, auditFrame, backoffMs, capacityFrame, closeChannel, compareSemver, dataFrame, hello, parseIncoming, refuse,
  type Admit, type CapacityInput, type CloseChannelCode, type Welcome,
} from './wire'

export interface SocketLike {
  send(data: string): void
  close(code?: number, reason?: string): void
  onopen: (() => void) | null
  onmessage: ((data: string | Uint8Array) => void) | null
  onclose: ((code: number, reason: string) => void) | null
  onerror: (() => void) | null
}
export type Connect = (url: string, headers: Record<string, string>) => SocketLike

export type TunnelState = 'off' | 'connecting' | 'connected' | 'backoff' | 'blocked'
export interface TunnelStatus {
  state: TunnelState
  /** Open E2E channels right now (viewers connected). */
  viewers: number
  /** A sentence for the person; never a token, key, URL with credentials or content. */
  lastError: string | null
  lastErrorAt: string | null
  connectedSince: string | null
  contract: string
  cloudContract: string | null
  reconnects: number
  /** Stream events too large for one frame, sent as `{truncated}` (never silently lost). */
  truncatedEvents: number
  /** Messages over the frame ceiling that could not be sent at all (e.g. oversized headers). */
  droppedOversize: number
}

export interface TunnelDeps {
  /** https://cloud… (the credential's own URL). The socket goes to the same host over wss. */
  cloudUrl: string
  /** Overrides where the socket connects (tests, a proxy). The DPoP proof still names `cloudUrl`. */
  socketBase?: string
  identity: HandshakeIdentity
  ownerUserId: string
  backend: EnvelopeBackend
  viewers: ViewerStore
  connect: Connect
  /** Authorization + DPoP for `GET <cloudUrl>/v1/machine/tunnel` (a fresh proof per attempt). */
  upgradeHeaders: () => Promise<Record<string, string>>
  /** The same request without an upgrade, to learn why one was refused (401/403/426 come before the 400). */
  probe: (headers: Record<string, string>) => Promise<{ status: number; body: Record<string, unknown> }>
  /** Per-channel ports (local API, streams, session.open); `audit` is bound by the client. */
  ports: Omit<BoxPorts, 'audit'>
  capacity?: () => CapacityInput | Promise<CapacityInput | null>
  /** Called when the credential is no longer accepted: the person has to pair again. */
  onUnauthorized?: () => Promise<boolean>
  /** `board.changed {rev}` (tunnel 1.2.0): the board moved on the Cloud — wake the sync loop. A throwing callback never breaks the tunnel. */
  onBoardChanged?: (rev: number) => void
  agent: string
  /** (tunnel 1.5.0) The per-execution certificate a remote runner's ephemeral machine presents in `hello`. Read at each connection. */
  runnerCert?: () => unknown
  label?: (viewerId: string) => string
  /**
   * Honour `admit` on an `open` (tunnel 1.6.0): ONLY the Cloud's ephemeral machine sets this, and it puts the key in an IN-MEMORY
   * viewer store. Called for the owner's own viewers only, before the handshake is judged; an ordinary machine never sets it and
   * keeps accepting only the keys it approved itself (E12). (The client itself never writes a viewer: see core.test.ts.)
   */
  admitViewer?: (v: { viewerId: string; userId: string; publicKey: string; label: string }) => Promise<{ undo(): Promise<void> }>
  backoff?: (attempt: number) => number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
  idleChannelMs?: number
  capacityEveryMs?: number
  /** Slow retries for a refusal that needs a person (old agent, remote access off). */
  blockedRetryMs?: number
}

interface Chan {
  ch: string
  channel: MachineChannel
  box: Box
  viewerId: string
  sent: number
  acked: number
  waiting: (() => void)[]
  chain: Promise<void>
  /** Receive order: frames are opened one after the other, or two arriving together race on the counter (§4.2). */
  rx: Promise<void>
  idle: unknown
  dead: boolean
  open: Date
}

interface Conn {
  id: number
  socket: SocketLike
  welcomed: boolean
  welcome: Welcome | null
  chans: Map<string, Chan>
  drained: boolean
  closed: boolean
  audits: number[]
  lastCapacity: string
  capTimer: unknown
}

export class TunnelClient {
  private conns = new Set<Conn>()
  private current: Conn | null = null
  private seq = 0
  private attempt = 0
  private retryTimer: unknown = null
  private running = false
  private reconnects = 0
  private truncatedEvents = 0
  private droppedOversize = 0
  private st: TunnelState = 'off'
  private lastError: { text: string; at: string } | null = null
  private since: string | null = null
  private cloudContract: string | null = null
  private readonly replay: ReplaySet
  private readonly now: () => number

  constructor(private readonly d: TunnelDeps) {
    this.now = d.now ?? Date.now
    this.replay = new ReplaySet(undefined, this.now)
  }

  status(): TunnelStatus {
    let viewers = 0
    for (const c of this.conns) viewers += c.chans.size
    return {
      state: this.st, viewers, lastError: this.lastError?.text ?? null, lastErrorAt: this.lastError?.at ?? null,
      connectedSince: this.since, contract: TUNNEL_CONTRACT, cloudContract: this.cloudContract, reconnects: this.reconnects,
      truncatedEvents: this.truncatedEvents, droppedOversize: this.droppedOversize,
    }
  }

  private timer(fn: () => void, ms: number): unknown { return (this.d.setTimer ?? ((f, m) => { const t = setTimeout(f, m); (t as { unref?: () => void }).unref?.(); return t }))(fn, ms) }
  private untimer(t: unknown): void { (this.d.clearTimer ?? ((x) => clearTimeout(x as ReturnType<typeof setTimeout>)))(t) }
  private fail(text: string): void { this.lastError = { text, at: new Date(this.now()).toISOString() } }

  start(): void {
    if (this.running) return
    this.running = true
    this.attempt = 0
    void this.dial(false)
  }

  /** Stops dialling and closes everything; channels end with `bye`. */
  stop(): void {
    this.running = false
    if (this.retryTimer) this.untimer(this.retryTimer)
    this.retryTimer = null
    for (const c of [...this.conns]) this.teardown(c, 1000, 'stopping', true)
    this.current = null
    this.st = 'off'
    this.since = null
  }

  /** The viewer set changed locally (a revocation): its channels end now, whatever the relay says. */
  async revoke(viewerId: string): Promise<void> {
    for (const c of this.conns) for (const x of [...c.chans.values()]) if (x.viewerId === viewerId) this.endChannel(c, x, 'revoked', true)
  }

  private schedule(ms: number, drainedReplacement = false): void {
    if (!this.running) return
    this.st = 'backoff'
    if (this.retryTimer) this.untimer(this.retryTimer)
    this.retryTimer = this.timer(() => { this.retryTimer = null; void this.dial(drainedReplacement) }, ms)
  }

  private wsUrl(): string {
    const base = this.d.socketBase ?? this.d.cloudUrl.replace(/^http/, 'ws')
    return `${base.replace(/\/+$/, '')}${MACHINE_TUNNEL_PATH}`
  }

  private async dial(replacing: boolean): Promise<void> {
    if (!this.running) return
    if (!replacing) this.st = 'connecting'
    let headers: Record<string, string>
    try {
      headers = { ...(await this.d.upgradeHeaders()), [TUNNEL_VERSION_HEADER]: TUNNEL_CONTRACT }
    } catch {
      this.fail('The Cloud credential could not be used. Run `agentop cloud login` to pair again.')
      this.st = 'blocked'
      return this.schedule(this.d.blockedRetryMs ?? 10 * 60_000)
    }
    const conn: Conn = { id: ++this.seq, socket: null as unknown as SocketLike, welcomed: false, welcome: null, chans: new Map(), drained: false, closed: false, audits: [], lastCapacity: '', capTimer: null }
    let opened = false
    let sock: SocketLike
    try { sock = this.d.connect(this.wsUrl(), headers) } catch { return this.afterFailure(headers, replacing, false) }
    conn.socket = sock
    this.conns.add(conn)
    sock.onopen = () => { opened = true; sock.send(JSON.stringify(hello(this.d.agent, CAPS, this.d.runnerCert?.()))) }
    sock.onmessage = (data) => { if (typeof data === 'string') void this.onFrame(conn, data, replacing); else this.teardown(conn, CLOSE.protocolError, 'binary frame', false) }
    sock.onerror = () => {}
    sock.onclose = (code, reason) => { void this.onClosed(conn, opened, code, reason, headers, replacing) }
  }

  private async onClosed(conn: Conn, opened: boolean, code: number, reason: string, headers: Record<string, string>, replacing: boolean): Promise<void> {
    const wasCurrent = this.current === conn
    this.dropConn(conn)
    if (!this.running) return
    if (!wasCurrent && this.st === 'blocked') return
    // A drained socket going away while its replacement is up is the plan, not a loss.
    if (!wasCurrent && this.current) return
    if (!opened) return this.afterFailure(headers, replacing, true)
    if (code === CLOSE.draining && !conn.welcomed) return this.afterFailure(headers, replacing, true)
    if (this.current === conn || wasCurrent) this.current = null
    this.since = null
    switch (code) {
      case CLOSE.draining: this.reconnects++; return void this.dial(false)
      case CLOSE.upgradeRequired: return this.blocked('This version of agentistics is too old for remote access. Update agentistics.')
      case CLOSE.notAllowed: return this.blocked('Remote access is switched off for this computer, or it was not allowed. Switch it on in the Cloud.')
      case CLOSE.unauthorized: return void this.unauthorized()
      default:
        this.fail(`The Cloud connection was closed (${code}${reason ? '' : ''}). Reconnecting.`)
        this.reconnects++
        return this.schedule(this.next())
    }
  }

  private next(): number { return (this.d.backoff ?? backoffMs)(this.attempt++) }

  private blocked(text: string): void {
    this.fail(text)
    this.st = 'blocked'
    this.schedule(this.d.blockedRetryMs ?? 10 * 60_000)
    this.st = 'blocked'
  }

  private async unauthorized(): Promise<void> {
    this.fail('The Cloud no longer accepts this computer\'s credential. Run `agentop cloud login` to pair again.')
    this.st = 'blocked'
    const again = await this.d.onUnauthorized?.().catch(() => false)
    if (again && this.running) { this.schedule(this.next()); this.st = 'blocked' }
  }

  /** The socket never opened: ask the Cloud why (the refusals come before the upgrade). */
  private async afterFailure(headers: Record<string, string>, replacing: boolean, probeIt: boolean): Promise<void> {
    if (!this.running) return
    if (replacing && this.current) { return this.schedule(this.next(), true) }
    if (probeIt) {
      try {
        const fresh = { ...(await this.d.upgradeHeaders()) }
        const r = await this.d.probe(fresh)
        if (r.status === 426) {
          const min = typeof r.body.min === 'string' ? r.body.min : ''
          return this.blocked(`Update agentistics: remote access needs tunnel ${/^\d+\.\d+\.\d+$/.test(min) ? min : 'a newer version'} or newer.`)
        }
        if (r.status === 403 && r.body.error === 'flow_disabled') return this.blocked('Remote access is switched off for this computer. Switch it on in the Cloud.')
        if (r.status === 401) return void this.unauthorized()
      } catch { /* unreachable: plain backoff below */ }
    }
    void headers
    this.fail('The Cloud could not be reached. Trying again.')
    this.reconnects++
    this.schedule(this.next())
  }

  // ── frames ──────────────────────────────────────────────────────────────────────────────────
  private put(conn: Conn, frame: unknown): void {
    if (!conn.closed) { try { conn.socket.send(JSON.stringify(frame)) } catch { /* the close handler follows */ } }
  }

  private async onFrame(conn: Conn, raw: string, replacing: boolean): Promise<void> {
    const p = parseIncoming(raw)
    if (p.ok === 'ignored') return
    if (!p.ok) return this.teardown(conn, CLOSE.protocolError, 'bad frame', false)
    const f = p.frame
    switch (f.t) {
      case 'welcome': return this.onWelcome(conn, f, replacing)
      case 'drain': return this.onDrain(conn)
      case 'error':
        if (f.code === 'upgrade_required') { conn.closed = true; this.blocked(`Update agentistics: ${f.reason || 'remote access needs a newer version.'}`.slice(0, 300)) }
        else this.fail(`The Cloud said: ${f.reason || f.code}`)
        return
      case 'board.changed': { try { this.d.onBoardChanged?.(f.rev) } catch { /* a wake-up never fails the tunnel */ } return }
      case 'open': return this.onOpen(conn, f)
      case 'data': return this.onData(conn, f)
      case 'ack': {
        const x = conn.chans.get(f.ch)
        if (!x) return
        // An ack ahead of what was sent breaks the channel (§3.2); a stale one is harmless.
        if (f.n >= x.sent) return this.endChannel(conn, x, 'integrity', true)
        x.acked = Math.max(x.acked, f.n + 1)
        x.waiting.splice(0).forEach((w) => w())
        return
      }
      case 'close': { const x = conn.chans.get(f.ch); if (x) this.endChannel(conn, x, f.code, false); return }
    }
  }

  private onWelcome(conn: Conn, w: Welcome & { t: 'welcome' }, replacing: boolean): void {
    conn.welcome = w
    // Version gate (§6): the Cloud's floor above what this build speaks → say so and stop.
    if (compareSemver(TUNNEL_CONTRACT, w.min) < 0) {
      this.teardown(conn, 1000, 'upgrade required', false)
      return this.blocked('Update agentistics: the Cloud needs a newer tunnel version than this one.')
    }
    conn.welcomed = true
    const old = this.current
    this.current = conn
    this.cloudContract = w.contract
    this.attempt = 0
    this.st = 'connected'
    this.since = new Date(this.now()).toISOString()
    this.lastError = null
    void replacing
    // Make-before-break: the drained socket's channels live until it closes (the Cloud ends it after `inS`).
    if (old) { old.drained = true; if (old.chans.size === 0) this.teardown(old, 1000, 'replaced', false) }
    void this.sendCapacity(conn, true)
    const every = this.d.capacityEveryMs ?? 10_000
    const loop = () => { if (conn.closed) return; void this.sendCapacity(conn, false); conn.capTimer = this.timer(loop, every) }
    conn.capTimer = this.timer(loop, every)
  }

  private onDrain(conn: Conn): void {
    if (conn !== this.current || conn.drained) return
    conn.drained = true
    // Open the replacement first; the old socket keeps serving its channels meanwhile.
    this.current = conn
    void this.dial(true)
  }

  /** Tell the Cloud the machine's capacity; the 1.1 fields only when its welcome says 1.1.0+. Only on change. */
  async sendCapacity(conn: Conn, force: boolean): Promise<void> {
    if (!this.d.capacity || !conn.welcome) return
    const c = await Promise.resolve().then(() => this.d.capacity!()).catch(() => null)
    if (!c) return
    const frame = capacityFrame(c, conn.welcome.contract)
    const key = JSON.stringify({ ...frame, measuredAt: 0 })
    if (!force && key === conn.lastCapacity) return
    conn.lastCapacity = key
    this.put(conn, frame)
  }

  /** The machine's own state changed (a slot was taken): push capacity now. */
  capacityChanged(): void { if (this.current) void this.sendCapacity(this.current, false) }

  // ── channels ────────────────────────────────────────────────────────────────────────────────
  private async onOpen(conn: Conn, f: { ch: string; from: { viewerId: string; userId: string }; hs: Record<string, unknown>; admit?: Admit }): Promise<void> {
    if (conn.chans.has(f.ch) || conn.drained) return void this.put(conn, refuse(f.ch, 'busy'))
    // Only the owner's own viewers are ever admitted; anybody else's (or a viewer with no `admit`) is judged by the store as it is: refused.
    let undo: (() => Promise<void>) | null = null
    if (this.d.admitViewer && f.admit && f.from.userId === this.d.ownerUserId) {
      // The undo comes back WITH the write (read and written inside the store's own serial): it restores the earlier entry and its
      // tombstone, so a refused admit can neither erase a revocation nor race another admit of the same viewer (L-11).
      try {
        const t = await this.d.admitViewer({ viewerId: f.from.viewerId, userId: f.from.userId, publicKey: f.admit.publicKey, label: f.admit.label })
        undo = () => t.undo().catch(() => {})
      } catch { return void this.put(conn, refuse(f.ch, 'not_approved')) }
    }
    let r: Awaited<ReturnType<typeof acceptHandshake>> | null = null
    try {
      r = await acceptHandshake({ backend: this.d.backend, identity: this.d.identity, viewers: this.d.viewers, ownerUserId: this.d.ownerUserId, replay: this.replay, now: this.now }, f.ch, f.from, f.hs)
    } catch { r = null }
    // A well-formed `admit` whose key does not match the handshake's seal (or a handshake that cannot be read) must not stay in the store once the channel is refused.
    if (!r?.ok) { await undo?.(); return void this.put(conn, refuse(f.ch, r ? r.refuse : 'not_approved')) }
    const label = this.d.label?.(r.viewerId) ?? r.viewerId
    const x: Chan = { ch: f.ch, channel: r.channel, box: null as unknown as Box, viewerId: r.viewerId, sent: 0, acked: 0, waiting: [], chain: Promise.resolve(), rx: Promise.resolve(), idle: null, dead: false, open: new Date(this.now()) }
    const send = (message: Record<string, unknown>) => this.enqueue(conn, x, message)
    x.box = new Box({
      ...this.d.ports,
      truncated: (i) => { this.truncatedEvents++; this.d.ports.truncated?.(i) },
      audit: (outcome, extra) => {
        const t = this.now()
        conn.audits = conn.audits.filter((a) => t - a < 60_000)
        if (conn.audits.length >= MAX_AUDITS_PER_MINUTE) return
        const frame = auditFrame(f.ch, outcome, extra, conn.welcome?.contract ?? '0.0.0')
        if (frame) { conn.audits.push(t); this.put(conn, frame) }
      },
    }, { viewerId: r.viewerId, label, scope: r.scope, userId: r.userId, ownerUserId: this.d.ownerUserId }, send)
    conn.chans.set(f.ch, x)
    this.touch(conn, x)
    this.put(conn, accept(f.ch, r.hs2))
  }

  private touch(conn: Conn, x: Chan): void {
    if (x.idle) this.untimer(x.idle)
    x.idle = this.timer(() => this.endChannel(conn, x, 'idle', true), this.d.idleChannelMs ?? 15 * 60_000)
  }

  private onData(conn: Conn, f: { ch: string; n: number; box: string }): Promise<void> {
    const x = conn.chans.get(f.ch)
    if (!x) return Promise.resolve()
    // One at a time per channel: the counter check and its advance must not interleave with the next frame's,
    // or two frames arriving together break the channel and a frame replayed at once is acted on twice.
    x.rx = x.rx.then(async () => {
      if (x.dead || conn.closed) return
      const plain = await x.channel.receive(f.n, f.box)
      if (x.dead || conn.closed) return
      if (!plain) return this.endChannel(conn, x, 'integrity', true)
      this.touch(conn, x)
      this.put(conn, ack(f.ch, f.n))
      void x.box.handle(plain)
      if (x.channel.needsRekey) this.endChannel(conn, x, 'rekey', true)
    }).catch(() => {})
    return x.rx
  }

  /** Seal and send one message in order, never more than FLOW_WINDOW unacknowledged. */
  private enqueue(conn: Conn, x: Chan, message: Record<string, unknown>): void {
    x.chain = x.chain.then(async () => {
      if (x.dead || conn.closed) return
      const bytes = new TextEncoder().encode(JSON.stringify(message))
      if (bytes.length > MAX_PLAINTEXT_BYTES) { this.droppedOversize++; this.fail('A message too large for one frame was not sent.'); return }
      while (x.sent - x.acked >= FLOW_WINDOW) {
        await new Promise<void>((r) => x.waiting.push(r))
        if (x.dead || conn.closed) return
      }
      const { n, box } = await x.channel.seal(bytes)
      x.sent = n + 1
      this.put(conn, dataFrame(x.ch, n, box))
      this.touch(conn, x)
    }).catch(() => {})
  }

  private endChannel(conn: Conn, x: Chan, code: CloseChannelCode, tell: boolean): void {
    if (x.dead) return
    x.dead = true
    if (x.idle) this.untimer(x.idle)
    x.waiting.splice(0).forEach((w) => w())
    x.box.dispose()
    conn.chans.delete(x.ch)
    if (tell) this.put(conn, closeChannel(x.ch, code))
    if (conn.drained && conn.chans.size === 0 && this.current !== conn) this.teardown(conn, 1000, 'drained', false)
  }

  private dropConn(conn: Conn): void {
    conn.closed = true
    if (conn.capTimer) this.untimer(conn.capTimer)
    for (const x of [...conn.chans.values()]) { x.dead = true; if (x.idle) this.untimer(x.idle); x.waiting.splice(0).forEach((w) => w()); x.box.dispose() }
    conn.chans.clear()
    this.conns.delete(conn)
  }

  private teardown(conn: Conn, code: number, reason: string, bye: boolean): void {
    if (bye) for (const x of [...conn.chans.values()]) this.put(conn, closeChannel(x.ch, 'bye'))
    const wasCurrent = this.current === conn
    this.dropConn(conn)
    if (wasCurrent) { this.current = null; this.st = this.running ? 'connecting' : 'off' }
    try { conn.socket.close(code, reason) } catch { /* already gone */ }
  }
}
