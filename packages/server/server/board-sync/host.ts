/**
 * The composition root of the board sync (05-board-sync §3, §6): decides whether a loop runs for this pairing and builds it.
 *
 * It imports no store and no writer (the delivery guard admits no new importer of one): the book, the sidecar, the registry and
 * the "which book is active" switch all arrive through {@link BoardHostDeps}, built by `sessions/task-source.ts`. What it adds is
 * policy: no pairing or `flows.boardSync` off → no loop and nothing changes; on → one loop per (Cloud, machine, workspace),
 * woken by the tunnel's `board.changed`, by a local write and by the 60 s timer.
 */
import type { PairingFlows } from '@agentistics/contract'
import { redactSecrets } from '@agentistics/core'
import { MachineClient, PairingRequiredError, type CloudFetch } from '../cloud/client'
import { loadCredential, type SealedStore } from '../cloud/identity'
import { localHhmm, type ClientContext, type KnownSession } from './context'
import type { Sidecar } from './local'
import { createBoardSyncLoop, type AdoptionPort, type BoardSyncLoop, type BookPort, type LoopEvent, type LoopState, type SidecarPort } from './loop'
import { createCloudTransport } from './transport'

/** What the host needs of one workspace's two files (built where the stores are admitted). */
export interface WorkspacePorts {
  book: BookPort
  side: SidecarPort
  adoption: AdoptionPort
  /** The stored sidecar (read only): the "not sent" list and the denied mark live there. */
  peek(): Promise<Sidecar | null>
}

export interface BoardHostDeps {
  store: SealedStore
  workspace: (workspaceId: string) => WorkspacePorts
  /**
   * Switch the active book (§6.2): `workspaceId` = this pairing's workspace book, `null` = the personal book (unpaired, never
   * adopted, denied). Adoption itself is what makes a workspace book active; this only restores/withdraws it.
   */
  activate: (workspaceId: string | null, why: 'adopted' | 'denied' | 'reattached' | 'unpaired') => Promise<void>
  activeWorkspace?: () => string | null
  sessions: () => readonly KnownSession[] | Promise<readonly KnownSession[]>
  /** Ids the engine links to a pedido (§2.2 N1); read once per cycle, so a card filed later is marked too. */
  engineLinked?: () => ReadonlySet<string> | Promise<ReadonlySet<string>>
  fetch?: CloudFetch
  now?: () => number
  reconcileMs?: number
  /** The loop's own events, for the "not sent" indication and logs. */
  onEvent?: (e: LoopEvent) => void
  log?: (line: string) => void
}

export interface BoardSyncSummary {
  /** `off`: not paired, or the Cloud's `boardSync` flow is off for this machine. */
  state: LoopState | 'off'
  why: 'not_paired' | 'flow_off' | 'pairing_required' | 'unreachable' | 'pull_stuck' | null
  workspaceId: string | null
  /** Local changes the Cloud refused or could not take (the "not sent" count). */
}

const keepVaultRefs = (scrub: (s: string) => string) => (text: string): string => {
  const kept: string[] = []
  const masked = text.replace(/vault:\/\/[A-Za-z0-9_.-]+/g, m => { kept.push(m); return `\u0000${kept.length - 1}\u0000` })
  // eslint-disable-next-line no-control-regex
  return scrub(masked).replace(/\u0000(\d+)\u0000/g, (_m, i: string) => kept[Number(i)] ?? '')
}

/** §2.4: credentials never leave; a `vault://name` reference passes. */
export const boardScrub = keepVaultRefs(redactSecrets)

export class BoardSyncHost {
  private loop: BoardSyncLoop | null = null
  private ports: WorkspacePorts | null = null
  private key = ''
  private timer: ReturnType<typeof setInterval> | null = null
  private busy: Promise<void> | null = null
  private wakeTimer: ReturnType<typeof setTimeout> | null = null
  private last: Pick<BoardSyncSummary, 'why' | 'workspaceId'> = { why: 'not_paired', workspaceId: null }
  private denied = false
  /** A lone entity on /board/changes the client cannot read: the pull is stuck until one completes (surfaced as `why: 'pull_stuck'`). */
  private pullStuck = false
  /** The `retry` the loop emits right after a `stuck` event belongs to that same pull; a LATER failing pull (5xx…) clears `pull_stuck`. */
  private stuckRetryPending = false

  constructor(private readonly d: BoardHostDeps) {}

  start(): void {
    if (this.timer) return
    void this.reconcile()
    this.timer = setInterval(() => void this.reconcile(), this.d.reconcileMs ?? 60_000)
    ;(this.timer as { unref?: () => void }).unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.wakeTimer) clearTimeout(this.wakeTimer)
    this.wakeTimer = null
    this.halt()
  }

  private halt(): void { this.loop?.stop(); this.loop = null; this.key = ''; this.pullStuck = false; this.stuckRetryPending = false }

  /** `board.changed`, or a local write: run a cycle soon (debounced, so a burst of writes is one cycle). */
  wake(delayMs = 400): void {
    if (!this.loop) return
    if (this.wakeTimer) clearTimeout(this.wakeTimer)
    this.wakeTimer = setTimeout(() => { this.wakeTimer = null; this.loop?.wake() }, delayMs)
    ;(this.wakeTimer as { unref?: () => void }).unref?.()
  }

  reconcile(): Promise<void> {
    this.busy ??= this.once().finally(() => { this.busy = null })
    return this.busy
  }

  summary(): BoardSyncSummary {
    return { state: this.loop?.state() ?? 'off', ...this.last }
  }

  /** The "not sent" list: what the Cloud refused or could not take, still waiting for a person (§5.3). */
  async notSent(): Promise<number> {
    return (await this.ports?.peek().catch(() => null))?.notSent.length ?? 0
  }

  private async once(): Promise<void> {
    try {
      const credential = await loadCredential(this.d.store)
      if (!credential) {
        this.halt()
        this.last = { why: 'not_paired', workspaceId: null }
        await this.d.activate(null, 'unpaired')
        return
      }
      const key = `${credential.cloudUrl}|${credential.machineId}|${credential.workspaceId}`
      if (this.key && this.key !== key) this.halt()
      if (this.d.activeWorkspace?.() && this.d.activeWorkspace() !== credential.workspaceId) {
        this.halt()
        await this.d.activate(null, 'denied')
      }
      const mc = new MachineClient({ cloudUrl: credential.cloudUrl, store: this.d.store, ...(this.d.fetch ? { fetch: this.d.fetch } : {}), ...(this.d.now ? { now: this.d.now } : {}) })
      let flows: PairingFlows
      let ownerUserId: string
      try {
        const me = await mc.getMachine()
        flows = me.flows
        ownerUserId = me.ownerUserId
      } catch (err) {
        if (err instanceof PairingRequiredError) {
          this.halt()
          this.last = { why: 'pairing_required', workspaceId: credential.workspaceId }
          const ports = this.d.workspace(credential.workspaceId)
          if (await ports.peek()) await ports.side.update(() => { throw new Error('missing sidecar') }, s => { s.detached = true })
          await this.d.activate(null, 'denied')
          return
        }
        // unreachable: whatever is running keeps running; the next tick asks again
        this.last = { ...this.last, why: this.loop ? this.stuckWhy() : 'unreachable', workspaceId: credential.workspaceId }
        return
      }
      if (!flows.boardSync) {
        // §6.3 Off: the loop pauses; local edits keep landing in the workspace book (adopted) and the outbox
        this.halt()
        this.last = { why: 'flow_off', workspaceId: credential.workspaceId }
        return
      }
      this.last = { why: this.stuckWhy(), workspaceId: credential.workspaceId }
      if (this.loop && this.key === key) return
      this.halt()
      const ports = this.d.workspace(credential.workspaceId)
      this.ports = ports
      const scrub = boardScrub
      const context = async (): Promise<ClientContext> => {
        const linked: ReadonlySet<string> = await Promise.resolve(this.d.engineLinked?.()).catch(() => undefined) ?? new Set<string>()
        return {
          machineId: credential.machineId,
          userId: ownerUserId,
          personal: false,
          people: [],
          sessions: [...(await this.d.sessions())],
          scrub,
          randomHex: () => crypto.randomUUID().replaceAll('-', '').slice(0, 10),
          newBatchId: () => crypto.randomUUID().replaceAll('-', ''),
          clock: localHhmm,
          engineLinked: () => linked,
        }
      }
      this.denied = (await ports.peek().catch(() => null))?.detached === true
      if (this.denied) await this.d.activate(null, 'denied')
      const loop = createBoardSyncLoop({
        book: ports.book,
        side: ports.side,
        context,
        transport: createCloudTransport((path, init) => mc.request(path, init)),
        adoption: ports.adoption,
        capture: true,
        clock: {
          now: this.d.now ?? Date.now,
          after: (ms, fn) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return () => clearTimeout(t) },
        },
        onEvent: e => this.onLoopEvent(credential.workspaceId, e),
      })
      this.loop = loop
      this.key = key
      loop.start()
    } catch (err) {
      // a vault that refuses (locked, damaged file) must not look like "all fine"; nothing else may take the service down
      this.d.log?.(`[board-sync] ${err instanceof Error ? err.name : 'error'}`)
    }
  }

  private stuckWhy(): 'pull_stuck' | null { return this.loop && this.pullStuck ? 'pull_stuck' : null }

  private onLoopEvent(workspaceId: string, e: LoopEvent): void {
    if (e.type === 'adoption' && e.phase === 'prepared') void this.d.activate(workspaceId, 'adopted')
    if (e.type === 'state') {
      if (e.state === 'unauthorized') {
        void this.d.activate(null, 'denied')
        void this.ports?.side.update(() => { throw new Error('missing sidecar') }, s => { s.detached = true }).catch(() => {})
      }
      // §3.1 `board_denied`: back to the personal book while detached; re-attached when the board answers again
      if (e.state === 'detached' && !this.denied) { this.denied = true; void this.d.activate(null, 'denied') }
      else if (this.denied && (e.state === 'idle' || e.state === 'read_only')) { this.denied = false; void this.d.activate(workspaceId, 'reattached') }
    }
    if (e.type === 'reply_too_large' && e.what === 'pull' && e.outcome === 'stuck') { this.pullStuck = true; this.stuckRetryPending = true; this.last = { ...this.last, why: 'pull_stuck' } }
    else if (e.type === 'retry' && e.what === 'pull' && this.pullStuck) {
      if (this.stuckRetryPending) this.stuckRetryPending = false
      else { this.pullStuck = false; if (this.last.why === 'pull_stuck') this.last = { ...this.last, why: null } }
    }
    else if (e.type === 'pulled' && this.pullStuck) { this.pullStuck = false; if (this.last.why === 'pull_stuck') this.last = { ...this.last, why: null } }
    try { this.d.onEvent?.(e) } catch { /* an observer never fails the loop */ }
  }
}

let installed: BoardSyncHost | null = null
export const boardSyncHost = (): BoardSyncHost | null => installed
export function installBoardSyncHost(h: BoardSyncHost | null): void { installed?.stop(); installed = h }
