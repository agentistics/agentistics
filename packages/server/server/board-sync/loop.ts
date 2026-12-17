/**
 * M5 · the sync loop (05-board-sync §3.1, §3.3, §5.2, §5.4): push first, then pull; the Cloud's `board.changed` frame or a 60 s
 * timer wakes it; a 410 takes a full snapshot and prunes; every failure retries by its class (01 §1).
 *
 * PURE in the sense that matters here: nothing in this file touches a disk, a socket, a clock or a random source. The book, the
 * sidecar, the transport, the clock and the scrubber are all INJECTED (the guard inventory admits no new importer of a writer,
 * so this module may not import `task-store`; the two ports below are the shapes it needs and the real stores satisfy them).
 *
 * One cycle never holds a lock across the network: each step is its own transaction (`withState`), so a crash between two steps
 * leaves a state the next cycle continues from — an unanswered batch is resent byte for byte under its `batchId`, a half-applied
 * pull page is applied again (idempotent), a full snapshot simply starts over.
 */
import type { TaskBook } from '../sessions/task-model'
import { CappedBodyError } from '../cloud/capped-body'
import type { ClientContext } from './context'
import { captureLocal, refreshShadow } from './capture'
import { prepareMerge, queueAdoption, resetSidecar, type AdoptionMode } from './adopt'
import type { RegistryRow, Sidecar, SyncState } from './local'
import { newSidecar } from './local'
import {
  ensureMarks, nextRequest, onBadRequest, onBoardState, onPostFailure, onReplyTooLarge, onResults, rebuildStaleBatch, type FailureAction, type Report,
} from './outbox'
import { applyPage, autoAdvance, onCursorExpired, onInvalidCursor, pullQuery, renumberCriteria, startPull, type PullRound } from './pull'
import { LIMITS, type BoardChanges, type BoardOpsRequest, type BoardOpsResult, type BoardState, type Entity, type Limits } from './wire'

// ── ports (injected) ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the loop needs of the book: ONE transaction door (`TaskStore.transactBook`). */
export interface BookPort {
  transactBook<T>(fn: (book: TaskBook) => T | Promise<T>): Promise<T>
}

/** What the loop needs of the sidecar (`SyncSidecarStore`). */
export interface SidecarPort {
  update<T>(init: () => Sidecar, fn: (side: Sidecar) => T | Promise<T>): Promise<T>
}

/** One HTTP answer. A network failure is a REJECTED promise (or `status: 0`): both are retried. */
export interface HttpReply<T = unknown> {
  status: number
  body?: T
  /** `Retry-After`, in seconds, when the Cloud sent one. */
  retryAfterS?: number
  /** The answer was LEGAL-looking but past the byte ceiling (`response_too_large`): the call is cut smaller, never retried as it was. */
  tooLarge?: true
}

type ErrorBody = { error?: string; reason?: string; forgottenThrough?: number; maxOps?: number; maxBodyBytes?: number }

/** The three machine calls (DPoP, token refresh, the base URL all live behind it). */
export interface BoardTransport {
  getBoard(): Promise<HttpReply<BoardState | ErrorBody>>
  getChanges(query: { cursor: number; limit: number; full?: 1 }): Promise<HttpReply<BoardChanges | ErrorBody>>
  postOps(request: BoardOpsRequest): Promise<HttpReply<BoardOpsResult | ErrorBody>>
}

export interface LoopClock {
  now(): number
  /** Run `fn` after `ms`; the returned function cancels it. */
  after(ms: number, fn: () => void): () => void
}

export type LoopState =
  | 'idle' | 'syncing' | 'paused' | 'waiting_adoption' | 'detached' | 'read_only' | 'unauthorized' | 'stopped'

/** What the adoption of the workspace's board (§6.2) needs of the host: the fleet registry and the FILE half (book copy / set-aside). */
export interface AdoptionPort {
  workspaceId: string
  registry(): readonly RegistryRow[] | Promise<readonly RegistryRow[]>
  /**
   * `merge`: the workspace book starts as a copy of the personal one when it does not exist yet (a resumed adoption finds it and
   * leaves it). `fresh`: a workspace book that has content is set aside as `tasks.<wsId>.local-<date>.json` and starts empty.
   * Idempotent: a crash after this call and before the sidecar remembers it repeats it harmlessly.
   */
  prepareBook(mode: AdoptionMode): Promise<void>
}

export type LoopEvent =
  | { type: 'adoption'; phase: 'prepared' | 'pulled' | 'done'; mode: AdoptionMode; queued?: number }
  | { type: 'state'; state: LoopState }
  | { type: 'results'; report: Report }
  | { type: 'pulled'; entities: number; pruned: string[]; advanced: string[]; renumbered: { id: string; key: string }[] }
  | { type: 'snapshot' }
  | { type: 'retry'; what: 'state' | 'push' | 'pull'; status: number; delayMs: number }
  | { type: 'not_sent'; reason: string; count: number }
  /** A Cloud answer passed its byte ceiling: `halved` = the call is being cut smaller; `parked` = a lone op (push) was set aside as not sent; `stuck` = a lone entity (pull) cannot be read. */
  | { type: 'reply_too_large'; what: 'push' | 'pull'; outcome: 'halved' | 'parked' | 'stuck'; size: number }

export interface LoopDeps {
  book: BookPort
  side: SidecarPort
  /** Read at the start of every cycle: the machine's identity, the people, the sessions, the scrubber (the vault is injected here). */
  context: () => ClientContext | Promise<ClientContext>
  transport: BoardTransport
  /** Absent: the loop never adopts (the pre-M7 behaviour, which the tests of the other steps rely on). */
  adoption?: AdoptionPort
  /** Diff the book against the shadow (see `capture.ts`) so writes by any local door reach the outbox. Off: only the queue* calls do. */
  capture?: boolean
  clock: LoopClock
  /** 0..1, for the retry jitter. Default: a constant (no jitter), which keeps tests exact. */
  random?: () => number
  pullIntervalMs?: number
  pageSize?: number
  onEvent?: (e: LoopEvent) => void
}

export const PULL_INTERVAL_MS = 60_000
const BACKOFF_BASE_MS = 1_000
const BACKOFF_MAX_MS = 300_000
/** A cycle that keeps producing work (auto-advance, renumbering, refused deletes) stops here and comes back on the timer. */
const MAX_ROUNDS = 4
/** Clean replies in a row before a cap shrunk by `response_too_large` doubles back (ops per batch, entities per page). */
const GROW_AFTER = 2

export interface BoardSyncLoop {
  /** One full cycle: state check (when needed) → push until idle → pull to the end → follow-ups. Resolves with the ms until the next. */
  cycle(): Promise<number>
  /** Start the timer-driven loop (first cycle now). */
  start(): void
  stop(): void
  /** The tunnel's `board.changed {rev}` frame, or a local write: run a cycle as soon as the running one ends. */
  wake(): void
  /** The app started, or the machine's flows changed (§3.1): ask `GET /v1/machine/board` again before anything else. */
  recheck(): void
  state(): LoopState
}

type StepOutcome = { ok: true } | { ok: false; delayMs: number } | { ok: 'stop' }

export function createBoardSyncLoop(deps: LoopDeps): BoardSyncLoop {
  const { transport, clock } = deps
  const pullIntervalMs = deps.pullIntervalMs ?? PULL_INTERVAL_MS
  const pageSize = deps.pageSize ?? 200
  const rand = deps.random ?? (() => 0.5)
  const emit = (e: LoopEvent): void => { try { deps.onEvent?.(e) } catch { /* an observer never fails the loop */ } }

  const limits: Limits = { maxOps: LIMITS.maxOps, maxBodyBytes: LIMITS.maxBodyBytes, maxOpBytes: LIMITS.maxOpBytes }
  let current: LoopState = 'idle'
  let cancel: (() => void) | null = null
  let running: Promise<number> | null = null
  let again = false
  let stopped = true
  let needState = true
  let wantFull = false
  let failures = 0
  let people: ClientContext['people'] | undefined
  /** `BoardState.personal` (§6.2: `legacy-` ids travel unchanged in the person's own workspace). */
  let isPersonal: boolean | undefined
  /** The Cloud's own `forgottenThrough` from the last `GET /v1/machine/board` (0 = none), for §14.2. */
  let serverForgotten = 0
  /** The Cloud's `BoardState.adoption` from the last check. */
  let adoptionMode: AdoptionMode | null = null
  /** `detached` / `paused`: the loop only re-checks the board (§14.3), never faster than `pullIntervalMs`, and keeps saying so. */
  let parked: 'detached' | 'paused' | null = null
  /** Clock ms before which a parked loop does not ask `GET /v1/machine/board` again (60 s and any `Retry-After`). */
  let notBefore = 0
  /** `recheck()` (app start, flows changed) is the minimum of §3.1 and is never held back. */
  let forced = true

  const setState = (s: LoopState): void => {
    if (s === current) return
    if (s === 'detached' || s === 'paused') parked = s
    current = s
    emit({ type: 'state', state: s })
  }
  const nowIso = (): string => new Date(clock.now()).toISOString()

  /** `min(max, base·2^n)` with ±25 % jitter, never under a `Retry-After` the Cloud stated. */
  function backoff(reply?: { retryAfterS?: number }): number {
    const exp = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(failures, 16))
    failures++
    const jittered = Math.round(exp * (0.75 + rand() * 0.5))
    return Math.max(jittered, (reply?.retryAfterS ?? 0) * 1000)
  }

  /** One transaction over book + sidecar. The sidecar lock is taken first, always: no other door takes them in the other order. */
  async function withState<T>(ctx: ClientContext, fn: (state: SyncState) => T): Promise<T> {
    return deps.side.update(() => newSidecar(ctx.machineId), side =>
      deps.book.transactBook(book => {
        if (!side.machineIds.includes(ctx.machineId)) side.machineIds.push(ctx.machineId) // S7: re-paired, same workspace
        return fn({ book, side })
      }))
  }

  /** Preparation establishes the baseline; edits made while the adoption pulls must be captured too. */
  const capturing = (st: SyncState): boolean => !!deps.capture && (!deps.adoption || st.side.shadow !== undefined)

  function capture(ctx: ClientContext, st: SyncState): void {
    if (!capturing(st)) return
    const r = captureLocal(ctx, st, nowIso())
    if (r.held > 0) emit({ type: 'not_sent', reason: 'bulk_delete_held', count: r.held })
  }

  /**
   * A transaction in which the SYNC writes the book (a pull, a result, a follow-up). What other doors wrote before it is captured
   * first and what the sync leaves becomes the shadow, in the same lock: a person's edit can neither be lost nor echoed back.
   */
  function withSync<T>(ctx: ClientContext, fn: (state: SyncState) => T): Promise<T> {
    return withState(ctx, st => {
      capture(ctx, st)
      const out = fn(st)
      if (capturing(st)) refreshShadow(ctx, st)
      return out
    })
  }

  async function call<T>(f: () => Promise<HttpReply<T>>): Promise<HttpReply<T>> {
    try { return await f() } catch (err) {
      if (!(err instanceof CappedBodyError) || err.code !== 'response_too_large') return { status: 0 }
      // the HTTP status the oversized answer carried, read off the error itself: 0 when it is unknown
      return { status: Number.isInteger(err.status) && err.status > 0 ? err.status : 0, tooLarge: true }
    }
  }
  const isRetryable = (status: number): boolean => status === 0 || status === 429 || status >= 500

  /** The verdict of a failed call the loop does not handle by name: wait and try again (5xx, 429, network) or park (everything else). */
  function failure(what: 'state' | 'push' | 'pull', reply: HttpReply<unknown>): StepOutcome {
    if (reply.status === 401) {
      setState('unauthorized')
      emit({ type: 'retry', what, status: 401, delayMs: pullIntervalMs })
      return { ok: false, delayMs: pullIntervalMs }
    }
    const delayMs = backoff(reply)
    emit({ type: 'retry', what, status: reply.status, delayMs })
    return { ok: false, delayMs }
  }

  // ── GET /v1/machine/board ──────────────────────────────────────────────────────────────────────────────────────────────────

  async function checkBoard(ctx: ClientContext): Promise<StepOutcome> {
    const reply = await call(() => transport.getBoard())
    const body = reply.body as (BoardState & ErrorBody) | undefined
    if (reply.status === 200 && body) {
      failures = 0
      parked = null
      people = body.people ?? people
      if (typeof body.personal === 'boolean') isPersonal = body.personal
      serverForgotten = body.forgottenThrough ?? 0
      const l = body.limits
      if (l?.maxOps) limits.maxOps = Math.min(LIMITS.maxOps, l.maxOps)
      if (l?.maxBodyBytes) limits.maxBodyBytes = Math.min(LIMITS.maxBodyBytes, l.maxBodyBytes)
      if (l?.maxOpBytes) limits.maxOpBytes = Math.min(LIMITS.maxOpBytes, l.maxOpBytes)
      const added = await withState(ctx, st => {
        const before = st.side.notSent.length
        onBoardState(st, body.permissions, nowIso())
        if (body.forgottenThrough !== undefined) st.side.forgottenThrough = Math.max(st.side.forgottenThrough ?? 0, body.forgottenThrough)
        return st.side.notSent.length - before
      })
      if (added > 0) emit({ type: 'not_sent', reason: 'read_only', count: added })
      needState = false
      adoptionMode = body.adoption === 'merge' || body.adoption === 'fresh' ? body.adoption : null
      if (body.adoption === null) { setState('waiting_adoption'); return { ok: 'stop' } }
      setState(body.permissions.includes('board.write') ? 'idle' : 'read_only')
      return { ok: true }
    }
    if (reply.status === 403 && body?.error === 'board_denied') return denied(ctx)
    if (reply.status === 403 && body?.error === 'flow_disabled') { setState('paused'); return { ok: 'stop' } }
    if (reply.status === 409) { setState('waiting_adoption'); return { ok: 'stop' } }
    const out = failure('state', reply)
    // §14.3: a detached/paused loop honours 429/Retry-After and never re-checks faster than 60 s
    if (parked && out.ok === false) out.delayMs = Math.max(out.delayMs, pullIntervalMs)
    return out
  }

  /** §3.1: stop, everything waiting goes to "not sent", the workspace book stays on disk, read-only and detached. */
  async function denied(ctx: ClientContext): Promise<StepOutcome> {
    const count = await withState(ctx, st => {
      const before = st.side.notSent.length
      onPostFailure(st, { status: 403, error: 'board_denied' }, limits, nowIso())
      return st.side.notSent.length - before
    })
    setState('detached')
    if (count > 0) emit({ type: 'not_sent', reason: 'board_denied', count })
    needState = true // `recheck()` (app start, flows change) is what re-attaches
    return { ok: 'stop' }
  }

  // ── adoption (§6.2) ────────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * The first sync of this pairing into the workspace, in the contract's order, each step persisted before the next so an
   * interrupted adoption is resumed (it is just a non-empty outbox): [book copy] → marks + idMap → full pull → one `create` per
   * local entity the board lacks. `fresh` sends nothing: the book was set aside and the pull fills it.
   */
  async function adopt(ctx: ClientContext): Promise<StepOutcome> {
    const port = deps.adoption
    const mode = adoptionMode
    if (!port || !mode) return { ok: true }
    const phaseOf = (st: SyncState) => {
      const a = st.side.adoption
      return a && a.workspaceId === port.workspaceId && a.mode === mode && a.machineId === ctx.machineId ? a.phase : undefined
    }
    let phase = await withState(ctx, phaseOf)
    if (phase === 'done') return { ok: true }
    if (phase === undefined) {
      await port.prepareBook(mode)
      await withState(ctx, st => {
        if (mode === 'merge') capture(ctx, st)
        if (mode === 'fresh' && st.side.adoption) resetSidecar(st.side, ctx.machineId)
        else if (mode === 'merge') prepareMerge(ctx, st)
        st.side.adoption = { mode, workspaceId: port.workspaceId, machineId: ctx.machineId, phase: 'prepared', at: nowIso() }
        if (deps.capture) refreshShadow(ctx, st)
      })
      emit({ type: 'adoption', phase: 'prepared', mode })
      phase = 'prepared'
    }
    if (phase === 'prepared') {
      wantFull = true
      const pulled = await pullAll(ctx)
      if (pulled.outcome.ok !== true) return pulled.outcome
      await withState(ctx, st => {
        if (!st.side.adoption) return
        st.side.adoption.phase = mode === 'fresh' ? 'done' : 'pulled'
        if (mode === 'fresh' && deps.capture) refreshShadow(ctx, st)
      })
      emit({ type: 'adoption', phase: mode === 'fresh' ? 'done' : 'pulled', mode, queued: 0 })
      if (mode === 'fresh') return { ok: true }
    }
    const rows = await port.registry()
    const queued = await withState(ctx, st => {
      capture(ctx, st)
      const n = queueAdoption(ctx, st, rows, nowIso())
      if (st.side.adoption) st.side.adoption.phase = 'done'
      if (deps.capture) refreshShadow(ctx, st)
      return n
    })
    emit({ type: 'adoption', phase: 'done', mode, queued })
    return { ok: true }
  }

  // ── push ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Returns `ok: true` when the outbox is drained, `stop` when the loop parked itself, `ok: false` when it must wait. */
  async function push(ctx: ClientContext): Promise<StepOutcome> {
    /** Ops per batch while a reply was too large to read: halves on every refusal and resets with the next push. */
    let opsCap = Infinity
    /** Clean rounds since the cap last shrank: after `GROW_AFTER` of them the cap doubles back (up to unlimited). */
    let cleanRounds = 0
    for (let batches = 0; batches < 1000; batches++) {
      const next = await withState(ctx, st => {
        capture(ctx, st)
        ensureMarks(ctx, st)
        return nextRequest(ctx, st, nowIso(), opsCap < limits.maxOps ? { ...limits, maxOps: opsCap } : limits)
      })
      if (next.kind === 'idle') return { ok: true }
      if (next.kind === 'rebuild') {
        const pulled = await pullAll(ctx, { collect: true })
        if (pulled.outcome.ok !== true) return pulled.outcome
        await withSync(ctx, st => rebuildStaleBatch(st, pulled.entities))
        continue
      }
      const reply = await call(() => transport.postOps(next.request))
      const body = reply.body as (BoardOpsResult & ErrorBody) | undefined
      if (reply.status === 200 && body && Array.isArray(body.results)) {
        failures = 0
        if (opsCap !== Infinity && ++cleanRounds >= GROW_AFTER) { cleanRounds = 0; opsCap = opsCap * 2 >= limits.maxOps ? Infinity : opsCap * 2 }
        const report = await withSync(ctx, st => onResults(ctx, st, body, nowIso()))
        if (report.needsFullPull) wantFull = true
        emit({ type: 'results', report })
        continue
      }
      // B6: only a 2xx answer means the batch was applied (its entities are just too many bytes to read); a too-large 4xx/5xx (a proxy's
      // HTML 502) applied nothing, so it is an ordinary failure below and the batch is retried as it was.
      if (reply.tooLarge && (reply.status === 0 || (reply.status >= 200 && reply.status < 300))) {
        // the batch may well have been applied: its entities are just too many bytes to read. Cut it in half and send the halves as
        // fresh batches (stale bases come back as ordinary `stale`/`merged` results); a lone op is parked, the rest of the sync goes on.
        cleanRounds = 0
        // B5: the halves go out under NEW batchIds, and an `add` of a set has no guard (add wins), so a label another machine removed
        // in the meantime would come back. Pull and rebuild the batch (drop the adds the Cloud no longer holds) BEFORE resending.
        const flyingOps = await withState(ctx, st => st.side.inflight?.ops.length ?? 0)
        if (flyingOps > 1) {
          const pulled = await pullAll(ctx, { collect: true })
          if (pulled.outcome.ok === 'stop') return pulled.outcome // the loop parked itself (denied, paused, adoption)
          // M1: a pull that did not complete (stuck, 5xx) must not leave the cut batch in flight forever — that freezes the whole outbox. Fall
          // back to the plain halving below (no rebuild): the good ops go out, only the lone bad one is parked.
          if (pulled.outcome.ok === true) {
            await withSync(ctx, st => rebuildStaleBatch(st, pulled.entities))
            opsCap = Math.ceil(flyingOps / 2)
            emit({ type: 'reply_too_large', what: 'push', outcome: 'halved', size: opsCap })
            continue
          }
        }
        // Known limitation (accepted): when the pull above did not complete, the halves go out WITHOUT a rebuild, so a label another
        // machine removed in the meantime can still come back through an `add` (B9); the alternative is freezing the whole outbox.
        const verdict = await withState(ctx, st => onReplyTooLarge(st, nowIso()))
        if (verdict.action === 'split') { opsCap = verdict.half; emit({ type: 'reply_too_large', what: 'push', outcome: 'halved', size: verdict.half }); continue }
        emit({ type: 'reply_too_large', what: 'push', outcome: 'parked', size: verdict.count })
        if (verdict.count > 0) emit({ type: 'not_sent', reason: 'response_too_large', count: verdict.count })
        continue
      }
      const action = await withState(ctx, st => classifyPostFailure(st, reply, body))
      switch (action) {
        case 'split': continue
        case 'detached': setState('detached'); needState = true; return { ok: 'stop' }
        case 'read_only': setState('read_only'); return { ok: 'stop' }
        case 'paused': setState('paused'); needState = true; return { ok: 'stop' }
        case 'wait_adoption': setState('waiting_adoption'); needState = true; return { ok: 'stop' }
        case 'bad_request': continue
        case 'retry': return failure('push', reply)
      }
    }
    return { ok: false, delayMs: 0 }
  }

  /** `onPostFailure` knows 403/409/413; the rest of the 4xx class is a request that will never be accepted as sent. */
  function classifyPostFailure(st: SyncState, reply: HttpReply<unknown>, body: ErrorBody | undefined): FailureAction | 'bad_request' {
    const status = reply.status
    if (status === 401 || isRetryable(status)) return 'retry'
    const action = onPostFailure(st, { status, ...(body?.error ? { error: body.error } : {}), ...(body?.maxOps ? { maxOps: body.maxOps } : {}), ...(body?.maxBodyBytes ? { maxBodyBytes: body.maxBodyBytes } : {}) }, limits, nowIso())
    if (action !== 'retry') {
      if (action === 'detached' || action === 'read_only') emit({ type: 'not_sent', reason: action === 'detached' ? 'board_denied' : 'read_only', count: st.side.notSent.length })
      return action
    }
    const count = onBadRequest(st, body?.error ?? `http_${status}`, nowIso())
    if (count > 0) emit({ type: 'not_sent', reason: body?.error ?? `http_${status}`, count })
    return 'bad_request'
  }

  // ── pull ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  interface PullResult { outcome: StepOutcome; entities: Entity[]; touched: string[] }

  async function pullAll(ctx: ClientContext, o: { collect?: boolean } = {}): Promise<PullResult> {
    const full = wantFull
    const round: PullRound = await withState(ctx, st => startPull(st, full))
    const entities: Entity[] = []
    const touched = new Set<string>()
    const pruned: string[] = []
    let count = 0
    /** Page size for the rest of THIS pull: halved whenever a page is too large to read (grown back (doubled, up to `pageSize`) after `GROW_AFTER` clean pages). */
    let limit = pageSize
    let cleanPages = 0
    for (let pages = 0; pages < 100_000; pages++) {
      const query = pullQuery(round)
      const reply = await call(() => transport.getChanges({ ...query, limit }))
      if (reply.tooLarge) {
        cleanPages = 0
        if (limit > 1) { limit = Math.max(1, Math.floor(limit / 2)); emit({ type: 'reply_too_large', what: 'pull', outcome: 'halved', size: limit }); continue }
        // one entity the client cannot read: the cursor cannot move past what it has not applied, so the pull waits (backoff) and says why
        emit({ type: 'reply_too_large', what: 'pull', outcome: 'stuck', size: 1 })
        return { outcome: failure('pull', reply), entities, touched: [...touched] }
      }
      const body = reply.body as (BoardChanges & ErrorBody) | undefined
      if (reply.status === 200 && body && Array.isArray(body.entities)) {
        failures = 0
        if (limit < pageSize && ++cleanPages >= GROW_AFTER) { cleanPages = 0; limit = Math.min(pageSize, limit * 2) }
        const page = await withSync(ctx, st => applyPage(ctx, st, round, body, nowIso()))
        count += body.entities.length
        if (o.collect) entities.push(...body.entities)
        for (const id of page.touchedTasks) touched.add(id)
        pruned.push(...page.pruned)
        if (!page.more) { wantFull = false; break }
        continue
      }
      if (reply.status === 410) {
        const verdict = await withState(ctx, st => onCursorExpired(st, round, body?.forgottenThrough ?? 0))
        if (verdict === 'snapshot') { emit({ type: 'snapshot' }); continue }
        return { outcome: failure('pull', { status: 410 }), entities, touched: [...touched] }
      }
      if (reply.status === 400 && body?.error === 'invalid_cursor') {
        // a cursor the Cloud does not know (a restored board, a wrong workspace): the full snapshot is the only safe answer
        const verdict = await withState(ctx, st => onInvalidCursor(st, round, serverForgotten))
        if (verdict === 'stop') return { outcome: failure('pull', reply), entities, touched: [...touched] }
        emit({ type: 'snapshot' })
        continue
      }
      if (reply.status === 403 && body?.error === 'board_denied') return { outcome: await denied(ctx), entities, touched: [...touched] }
      if (reply.status === 403 && body?.error === 'flow_disabled') { setState('paused'); needState = true; return { outcome: { ok: 'stop' }, entities, touched: [...touched] } }
      if (reply.status === 409) { setState('waiting_adoption'); needState = true; return { outcome: { ok: 'stop' }, entities, touched: [...touched] } }
      return { outcome: failure('pull', reply), entities, touched: [...touched] }
    }
    emit({ type: 'pulled', entities: count, pruned, advanced: [], renumbered: [] })
    return { outcome: { ok: true }, entities, touched: [...touched] }
  }

  /** A failed step parks the state a failure already chose (`unauthorized`) or the one the loop is parked in; otherwise it is `idle`. */
  function settle(): void {
    setState(current === 'unauthorized' ? 'unauthorized' : (parked ?? 'idle'))
  }

  // ── one cycle ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

  async function cycleOnce(): Promise<number> {
    const base = await deps.context()
    const build = (): ClientContext => ({ ...base, ...(people ? { people } : {}), ...(isPersonal !== undefined ? { personal: isPersonal } : {}) })
    let ctx = build()
    setState('syncing')
    if (needState) {
      if (parked && !forced && clock.now() < notBefore) { setState(parked); return notBefore - clock.now() }
      forced = false
      const out = await checkBoard(ctx)
      ctx = build()
      notBefore = clock.now() + (out.ok === false ? out.delayMs : pullIntervalMs)
      if (out.ok === false) { settle(); return out.delayMs }
      if (out.ok === 'stop') return pullIntervalMs // paused / waiting adoption / detached: look again on the timer (detached waits for recheck())
    }
    const adopted = await adopt(ctx)
    if (adopted.ok === 'stop') return pullIntervalMs
    if (adopted.ok === false) { settle(); return adopted.delayMs }
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const sent = await push(ctx)
      if (sent.ok === 'stop') return pullIntervalMs
      if (sent.ok === false) { settle(); return sent.delayMs }
      const pulled = await pullAll(ctx)
      if (pulled.outcome.ok === 'stop') return pullIntervalMs
      if (pulled.outcome.ok === false) { settle(); return pulled.outcome.delayMs }
      // §11.4 / §4.2 follow-ups of a pull: ordinary local writes, so they queue ops of their own
      const follow = await withSync(ctx, st => {
        const advanced = autoAdvance(ctx, st, pulled.touched, nowIso())
        const renumbered = renumberCriteria(ctx, st, pulled.touched, nowIso())
        return { advanced, renumbered, pending: st.side.outbox.length > 0 }
      })
      if (follow.advanced.length || follow.renumbered.length) emit({ type: 'pulled', entities: 0, pruned: [], advanced: follow.advanced, renumbered: follow.renumbered })
      if (!follow.pending && !wantFull) break
    }
    setState(current === 'read_only' ? 'read_only' : 'idle')
    return pullIntervalMs
  }

  function schedule(ms: number): void {
    cancel?.()
    cancel = stopped ? null : clock.after(ms, () => { cancel = null; void run() })
  }

  function cycle(): Promise<number> {
    if (running) { again = true; return running }
    running = (async () => {
      let delay = pullIntervalMs
      try {
        do {
          again = false
          delay = await cycleOnce()
        } while (again && !stopped)
      } catch {
        delay = backoff()
        setState('idle')
      } finally {
        running = null
      }
      return delay
    })()
    return running
  }

  async function run(): Promise<void> {
    const delay = await cycle()
    if (!stopped) schedule(delay)
  }

  function wake(): void {
    if (stopped) return
    if (running) { again = true; return }
    cancel?.(); cancel = null
    void run()
  }

  return {
    cycle,
    start() { stopped = false; needState = true; forced = true; void run() },
    stop() { stopped = true; cancel?.(); cancel = null; setState('stopped') },
    wake,
    recheck() { needState = true; forced = true; wake() },
    state: () => current,
  }
}
