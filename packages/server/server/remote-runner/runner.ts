/**
 * remote-runner/runner.ts — the life of one remote execution, with every effect behind a port.
 *
 *   start → (resume? restore the checkpoint) → tunnel up with the certificate → capacity of exactly one project →
 *   the harness session (new, or `--resume`) → loop { heartbeat · turn edge → checkpoint · idle sample → suspend } → exit
 *
 * It decides; the ports do. That is what lets the fake harness, the fake clock and the fake hub drive the whole thing in tests.
 * Exit kinds: `suspended` (idle, checkpointed, `committed` told), `lease_over` (the hub says the execution is over: nothing is
 * written, nothing retried), `refused` (a request this mode never serves, like bypass), `stopped` (asked to stop).
 */
import type { IdleSample, IdleVerdict } from './idle'
import { createIdleDetector, type IdleOptions } from './idle'
import { checkRemoteMode, type RemoteMode } from './mode'
import { RestoreError, type TakeResult } from './checkpoint-io'
import { CloudError, type OpenTurnGet, type OpenTurnPut } from './cloud-http'
import { LeaseEndedError } from './lease'
import type { TurnPrompt } from './turn-prompt'

/** How long a harness gets to reach `waiting` after being interrupted, before the last committed checkpoint is what stands. */
export const INTERRUPT_WAIT_MS = 10_000
const INTERRUPT_POLL_MS = 500
/** Without a snapshot stamp: two readings this far apart are not the same answer (the host keeps a fleet body for 5 s). */
export const PROMPT_CONFIRM_MS = 5_100
/** Added ONCE to the stop's wait when the prompt is first seen: the second snapshot comes one host poll (5 s) later. */
export const CONFIRM_EXTRA_MS = 5_600
/** The one deadline of the whole stop path: by then the checkpoint has STARTED, and the rest of the hub's 30 s is the upload's. */
export const STOP_COMMIT_BY_MS = 20_000
/** 429 `too_many_pending_uploads`: the hub holds two uploads not committed yet. Wait, and send the SAME number again. */
const PENDING_WAITS_MS = [2_000, 4_000]
/** The hub answers the final `committed` only after it stopped this container: how long the answer is still awaited after the signal. */
export const ACK_AFTER_STOP_MS = 2_000
/** A `open-turn` that fails for a passing reason is tried again on the following ticks, up to this many times. */
const OPEN_TURN_ATTEMPTS = 3
/** The only states that mean the harness is at its prompt. `lost` and `unknown` are a read that failed, never a stop. */
const AT_PROMPT: ReadonlySet<string> = new Set(['waiting', 'idle'])
/** How long the reopened harness gets to be ready for the one resend of the lost request. */
export const READY_WAIT_MS = 60_000

export type RunnerExit =
  /** `owner`: the hub's heartbeat said `suspending` (the person asked); `quiet`/`hard`: the runner decided (idle). Either way the commit was `final`. */
  | { kind: 'suspended'; reason: 'quiet' | 'hard' | 'owner'; seq: number; lost: string[] }
  | { kind: 'lease_over' }
  | { kind: 'refused'; reason: string }
  /** Asked to stop (SIGTERM): `seq` is the checkpoint taken on the way out, absent when none could be. */
  | { kind: 'stopped'; seq?: number }
  /** The final suspension could not be committed (a permanent refusal, or the retries ran out): heartbeats stopped, the lease is left to expire. */
  | { kind: 'suspend_failed'; reason: string }
  /** The harness was killed for memory and the container is still up: the hub promotes on this exit (no checkpoint is taken). */
  | { kind: 'oom' }

export interface InitialSession { harness: string; mode?: string; model?: string; prompt?: string; title?: string }

export interface RunnerConfig {
  sessionId: string
  executionId: string
  workspaceId: string
  /** The one project this execution serves, as `/api/projects-list` names it. */
  projectId: string
  harness: string
  /** A new session to open by itself; absent = wait for the viewer's `session.open`. Ignored on a resume. */
  initial?: InitialSession
  /** Resume from the last checkpoint instead of starting. */
  resume: boolean
  /** The permission mode to put back on a resumed session (a resume re-opens the conversation, not the mode it ran in). Default `ask`. */
  resumeMode?: string
  tickMs?: number
  heartbeatMs?: number
  idle?: IdleOptions
  /** How long an interrupted harness gets to stop. Default `INTERRUPT_WAIT_MS`. */
  interruptWaitMs?: number
  /** Default `ACK_AFTER_STOP_MS`. */
  ackAfterStopMs?: number
  /** After a failed suspension: wait this long before trying again. */
  retryAfterFailMs?: number
  /** The final suspension (the owner asked, or the runner judged it idle) is tried this many times, with a growing wait, before giving up. Default 8. */
  finalAttempts?: number
}

export interface FleetView { sessionId: string; state: 'working' | 'waiting' | 'waiting-approval' | string; conversationId: string | null; /** The permission mode in use, when the footer shows one. */ mode?: RemoteMode; /** When the host took the snapshot this was read from. */ polledAtMs?: number }

export interface RunnerPorts {
  now(): number
  sleep(ms: number): Promise<void>
  /** `true` while the process should go on; a signal flips it. */
  alive(): boolean
  /** A stop signal (SIGTERM/SIGINT) was received: the run leaves with a checkpoint instead of losing what came after the last turn. */
  signalled?(): boolean
  /** Resolves at the first stop signal. REQUIRED, `null` for none: unwired, the final commit waits on a hub that waits on us. */
  untilSignal: (() => Promise<void>) | null
  /** The clone (new) or the clone + restore (resume). Returns the base commit and, for a resume, the harness conversation to reopen. */
  prepareWorkspace(resume: boolean): Promise<{ baseCommit: string; resumeRef: string | null; nextSeq: number }>
  startTunnel(): Promise<{ stop(): void; viewers(): number }>
  /** Starts a new harness session through the host's own door. */
  openSession(i: InitialSession & { mode: string }): Promise<{ ok: boolean; sessionId?: string }>
  /** `--resume` of the harness conversation through the host's own door, with the permission mode put back. */
  resumeSession(ref: string, mode: string): Promise<{ ok: boolean; sessionId?: string }>
  fleet(): Promise<FleetView | null>
  /** ms epoch of the last token-spending model call the relay forwarded with a 2xx answer (idle.ts, DESIGN); null = none yet / no relay. */
  lastModelCallAt?(): number | null
  /** One measurement of the machine; the runner adds the clock, the harness events and the viewer. */
  measure(): Promise<{ treeCpu: number; totalCpu: number; children: string[]; active?: string[] }>
  /** `suspending`: the person asked to suspend (RN.4c): take the last checkpoint and commit it `final`. */
  heartbeat(): Promise<'ok' | 'lease_over' | 'suspending'>
  /** Sends the turns not yet in the session's history (history.ts). Never fails the run, and goes BEFORE a final commit: that one releases the lease. */
  history(o?: { /** Never longer than this. */ withinMs?: number; /** Dropped when this resolves. */ cut?: Promise<void> }): Promise<void>
  /** `lost`: the background processes that will not survive this checkpoint (kept with it, so a resume can list them). */
  checkpoint(seq: number, lost?: readonly string[]): Promise<TakeResult>
  /** `final`: the suspension's own commit, the only one that releases the lease on the hub. */
  committed(r: TakeResult, o?: { final?: boolean; mode?: string; /** The lost request was typed and `open-turn` has not said so yet. */ resent?: boolean }): Promise<void>
  /** Stops what the harness is doing (Escape), without ending the session. */
  interrupt?(sessionId: string): Promise<boolean>
  /** Types `text` as the person's next request. Called at most once per run (the lost turn, redone). */
  sendPrompt?(sessionId: string, text: string): Promise<boolean>
  /** The hub's copy of the request of the turn in progress (RN.9 §3.1); absent in tests that do not care. */
  openTurn?: { put(t: OpenTurnPut): Promise<void>; get(): Promise<OpenTurnGet | null> }
  /** The newest request in the harness's transcript. */
  turnPrompt?(): Promise<TurnPrompt | null>
  /** The harness was killed for memory (oom.ts). REQUIRED, `null` for none: an optional port left unwired was exit 86 gone silently. */
  oomKilled: (() => boolean) | null
  log(line: string): void
}

/** `working → waiting` seen on two consecutive polls counts once (a repaint is not a turn). */
export function createTurnWatcher() {
  let last: string | null = null
  let candidate = false
  return {
    observe(state: string | null): boolean {
      let ended = false
      if (candidate && state === 'waiting') { ended = true; candidate = false }
      else if (candidate && state !== 'waiting') candidate = false
      if (last === 'working' && state === 'waiting' && !ended) candidate = true
      last = state
      return ended
    },
  }
}

/**
 * The lease ends CLEANLY only for these: the hub said the execution is over, its session key is gone, the execution moved on, or the
 * credential was shredded. A renewal that could not reach the hub (`unreachable`) or got a 5xx is a network wobble: retried, never an end.
 */
export const CLEAN_END = new Set(['lease_over', 'session_key_gone', 'not_this_execution', 'credential_gone'])
/** After this many 413 at turn end in a row, the turn-end checkpoint is stopped for the run (the workspace is past the hub's cap). */
export const TURN_END_413_LIMIT = 2

export async function runRemote(cfg: RunnerConfig, p: RunnerPorts): Promise<RunnerExit> {
  /** When the stop signal arrived: the stop's deadline runs from it, whatever the tick was doing then. */
  let toldAt: number | undefined
  void p.untilSignal?.().then(() => { toldAt = p.now() })
  const initialMode = cfg.initial ? checkRemoteMode(cfg.initial.mode) : null
  if (initialMode && !initialMode.ok) return { kind: 'refused', reason: initialMode.reason }
  const resumeMode = cfg.resume ? checkRemoteMode(cfg.resumeMode) : null
  if (resumeMode && !resumeMode.ok) return { kind: 'refused', reason: resumeMode.reason }

  const hb = cfg.heartbeatMs ?? 60_000
  // Before the restore, and on through it: a `starting` execution is probed after 2 min, and a long restore would outlast the lease.
  let lastHeartbeat = p.now()
  const first = await p.heartbeat()
  if (first === 'lease_over') return { kind: 'lease_over' }
  let suspendAsked = first === 'suspending'
  let gone = false
  const beating = setInterval(() => {
    lastHeartbeat = p.now()
    void p.heartbeat().then(h => { if (h === 'lease_over') gone = true; else if (h === 'suspending') suspendAsked = true }, () => {})
  }, hb)

  let ws: Awaited<ReturnType<RunnerPorts['prepareWorkspace']>>
  try { ws = await p.prepareWorkspace(cfg.resume) } catch (e) {
    if (!(e instanceof RestoreError)) throw e
    p.log(`the checkpoint cannot be restored: ${e.code}`)
    return { kind: 'refused', reason: e.code }
  } finally { clearInterval(beating) }
  if (gone) return { kind: 'lease_over' }
  // Told to stop during the restore: nothing was done yet, so there is nothing to keep.
  if (!p.alive()) return { kind: 'stopped' }
  let seq = ws.nextSeq
  /** The last checkpoint the hub holds: `open-turn` names it. */
  let committedSeq = ws.nextSeq - 1
  let mode: RemoteMode = (cfg.resume ? resumeMode?.ok && resumeMode.mode : initialMode?.ok && initialMode.mode) || 'ask'
  // Read BEFORE the session opens: the restored transcript's last request is not a new turn, the first one after it is.
  let toldPrompt = (await p.turnPrompt?.())?.id ?? null
  const tunnel = await p.startTunnel()
  let exit: RunnerExit | null = null
  try {
    /**
     * The read CLAIMED the lost request: until a commit moves the `afterSeq` on, the hub takes ANY `open-turn` of this execution at it
     * as that request typed. Held while nothing was typed (or the read's answer never arrived): no request is told until then.
     */
    let claimedAt: number | null = null
    // The request of a turn the previous execution lost. Reading it does not use it up: the hub keeps it until this execution says it
    // TYPED it (`open-turn`, or `resent` on a commit). Only the turn that followed the last committed checkpoint.
    const claim = async (): Promise<{ text: string; afterSeq: number } | null> => {
      // A run that is leaving types nothing.
      if (!p.openTurn || suspendAsked || !p.alive()) return null
      try {
        const o = await p.openTurn.get()
        return o?.redo === true && o.prompt && o.afterSeq === committedSeq ? { text: o.prompt, afterSeq: o.afterSeq } : null
      } catch (e) {
        // The hub may have claimed it and the answer been lost.
        claimedAt = committedSeq
        p.log(`open-turn could not be read: ${(e as Error).message}`)
        return null
      }
    }
    let redo: { text: string; afterSeq: number } | null = null
    let sessionId: string | null = null
    if (cfg.resume) {
      if (!ws.resumeRef) return { kind: 'refused', reason: 'nothing_to_resume' }
      const r = await p.resumeSession(ws.resumeRef, mode)
      if (!r.ok) return { kind: 'refused', reason: 'resume_failed' }
      sessionId = r.sessionId ?? null
      // Read only once the conversation reopened: this is where it can be typed.
      redo = await claim()
    } else {
      redo = await claim()
      if ((cfg.initial && initialMode?.ok) || redo) {
        // A lost turn with no checkpoint: the session is opened here even with nothing to open by itself, and the request replaces the launcher's own.
        const { prompt, ...initial } = cfg.initial ?? { harness: cfg.harness }
        const r = await p.openSession({ ...initial, ...(prompt && !redo ? { prompt } : {}), mode })
        if (!r.ok) return { kind: 'refused', reason: 'open_failed' }
        sessionId = r.sessionId ?? null
      }
    }
    // Told to stop while the conversation was being reopened: nothing to keep yet.
    if (!p.alive()) return { kind: 'stopped' }
    // The history never ends or holds up a run: whatever it throws is a log line.
    // `by`: the stop's deadline. Without one the report is dropped at the stop signal: the stop path sends the same turns itself.
    const history = async (by?: number) => {
      const withinMs = by === undefined ? undefined : by - p.now()
      if (withinMs !== undefined && withinMs <= 0) { p.log('history not sent: no time left before the checkpoint'); return }
      // Told to stop already: the stop's own path sends these turns, inside its deadline.
      if (by === undefined && p.signalled?.()) return
      const cut = by === undefined ? p.untilSignal?.() : undefined
      try { await p.history({ ...(withinMs === undefined ? {} : { withinMs }), ...(cut ? { cut } : {}) }) } catch (e) { p.log(`history not sent: ${(e as Error).message}`) }
    }
    const stopBy = (): number => (toldAt ?? p.now()) + STOP_COMMIT_BY_MS
    // A resume squares the restored conversation with the hub's history BEFORE anything new is said (history.ts).
    if (cfg.resume) { await p.fleet(); await history() }
    // Sent from the main loop, so heartbeats, a suspension and SIGTERM keep being served while the harness gets ready.
    // While it is not typed, NOTHING is committed (RN.9-REENVIO): a commit would leave the `afterSeq` the typing confirms behind.
    let resend = redo && sessionId && p.sendPrompt ? { ...redo, until: p.now() + READY_WAIT_MS } : null
    /** Typed, and the hub not told yet: every commit says `resent` meanwhile. `refused`: this `open-turn` cannot pass any more. */
    let unconfirmed: { body: OpenTurnPut; refused: boolean } | null = null
    /** The next new request in the transcript is the one just typed: it is told already. */
    let adopt = false
    if (redo && !resend) claimedAt = redo.afterSeq
    let claimTries = 0

    const detector = createIdleDetector(cfg.idle)
    const turns = createTurnWatcher()
    let lastEventAt = p.now()
    let lastState: string | null = null
    let holdOffUntil = 0
    const tick = cfg.tickMs ?? 5_000
    let lastChildren: string[] = []
    // EVERY commit takes a fresh checkpoint, a retry included: one kept from a failed `committed` is older than the disk (an edit in the
    // viewer's terminal, a dev server writing: no turn end says so), and confirming it would lose what came after. The hub takes a second
    // upload at a number it has not committed; one it has committed answers `out_of_order`, and the next number is used.
    // A wait that the stop signal cuts short. One started after the signal is part of the stop's own work and runs whole.
    const nap = (ms: number): Promise<void> => p.untilSignal && !p.signalled?.() ? Promise.race([p.sleep(ms), p.untilSignal()]) : p.sleep(ms)
    // The hub stops this container BEFORE it answers a final commit: once told to stop, the answer is not waited for.
    const confirm = async (r: TakeResult, final: boolean): Promise<void> => {
      const resent = unconfirmed !== null
      const sent = p.committed(r, { ...(final ? { final: true } : {}), mode, ...(resent ? { resent: true } : {}) }).then(() => { if (resent) unconfirmed = null })
      if (!final || !p.untilSignal) return sent
      if (await Promise.race([sent.then(() => 'answered'), p.untilSignal().then(() => 'stop')]) === 'answered') return
      if (await withDeadline(sent, cfg.ackAfterStopMs ?? ACK_AFTER_STOP_MS) === LATE) {
        sent.catch(() => {})
        p.log('told to stop before the final commit was answered')
      }
    }
    const commit = async (at: number, lost: readonly string[], final = false): Promise<TakeResult> => {
      for (let n = 0; ; n++) {
        try {
          const r = await p.checkpoint(at, lost)
          await confirm(r, final)
          committedSeq = r.seq
          openUncommitted = false
          if (adopt) {
            const t = await p.turnPrompt?.().catch(() => null)
            if (t && t.id !== toldPrompt) { toldPrompt = t.id; adopt = false }
          }
          return r
        } catch (e) {
          const wait = e instanceof CloudError && e.code === 'too_many_pending_uploads' ? PENDING_WAITS_MS[n] : undefined
          if (wait !== undefined) { p.log('the hub holds two uploads not committed; sending the same checkpoint number again'); const before = p.signalled?.(); await nap(wait); if (!before && p.signalled?.()) throw e; continue }
          // A number the hub is already past (`out_of_order`) or holds with other bytes (`conflict`) is skipped, never pinned.
          if (e instanceof CloudError && (e.outOfOrder || e.code === 'conflict')) seq++
          throw e
        }
      }
    }
    const over = (e: unknown): e is LeaseEndedError => {
      if (!(e instanceof LeaseEndedError)) return false
      if (!CLEAN_END.has(e.why)) { p.log(`identity renewal failed (${e.why}); not an end, trying again`); return false }
      p.log(`lease ended: ${e.why}${e.detail ? ` (${e.detail})` : ''}`)
      return true
    }
    const PERMANENT = new Set([400, 403, 413, 415])
    /** 409 `not_suspending`: the hub does not hold this execution in a state that takes a final commit; asking again cannot change that. */
    const permanent = (e: CloudError) => PERMANENT.has(e.status) || e.code === 'not_suspending'
    let finalTries = 0
    /** Failed idle suspensions of the current episode: a commit that lands, a viewer or a model call since the last one starts over. */
    let idleTries = 0
    let idleFailedAt = 0
    let turnEnd413 = 0
    let turnEndOff = false
    /** The model call the last turn-end checkpoint followed: a turn end with no model call since is a repaint (or a forge), not a turn. */
    let modelAtLastTurn: number | null = null
    let wasViewer = false
    /** When the turn in progress started, and whether one of its requests was told already. */
    let turnStartedAt = 0
    let toldThisTurn = false
    /** The model call already looked at for a new request. */
    let checkedModel: number | null = null
    /** A request was told since the last commit: the hub holds ONE, so a further one cannot be redone alone. */
    let openUncommitted = false
    /** A passing failure to tell it: tried again on the next ticks. */
    let retry: { id: string; n: number } | null = null

    // Never fatal: a turn whose request could not be told is only one that cannot be redone.
    const tellTurn = async (at: number) => {
      // See `claimedAt`: telling it now would audit a redo that never happened, and this request would not be redone.
      if (claimedAt === committedSeq) return
      const t = await p.turnPrompt!()
      if (!t || t.id === toldPrompt) { retry = null; return }
      if (adopt) { adopt = false; toldPrompt = t.id; retry = null; return }
      const attempt = retry?.id === t.id ? retry.n + 1 : 1
      // A request queued behind one that is not committed: redoing it alone would redo half, so the person is told to send it again.
      const body: OpenTurnPut = { afterSeq: committedSeq, at: new Date(toldThisTurn ? at : turnStartedAt).toISOString(), prompt: openUncommitted ? null : t.prompt, mode }
      const done = () => { toldPrompt = t.id; toldThisTurn = true; openUncommitted = true; retry = null }
      try { await p.openTurn!.put(body); unconfirmed = null; done() } catch (e) {
        p.log(`open-turn failed: ${(e as Error).message}`)
        if (e instanceof CloudError && e.outOfOrder) {
          // A later checkpoint landed during the call. Read what the hub holds and try that number once — no loop.
          try {
            const afterSeq: number = (await p.openTurn!.get())?.afterSeq ?? seq
            if (afterSeq !== body.afterSeq) {
              committedSeq = afterSeq
              seq = Math.max(seq, afterSeq + 1)
              await p.openTurn!.put({ ...body, afterSeq, prompt: t.prompt })
            }
          } catch (again) { p.log(`open-turn failed: ${(again as Error).message}`) }
          done()
        } else if (e instanceof LeaseEndedError || (e instanceof CloudError && permanent(e)) || attempt >= OPEN_TURN_ATTEMPTS) done()
        else retry = { id: t.id, n: attempt }
      }
    }

    // Told right after the typing, without waiting for a model call. Failing, it is sent again on each tick.
    const confirmResend = async () => {
      const u = unconfirmed!
      try { await p.openTurn!.put(u.body); unconfirmed = null } catch (e) {
        p.log(`open-turn failed: ${(e as Error).message}`)
        if (e instanceof CloudError && (e.outOfOrder || permanent(e))) u.refused = true
      }
    }

    // F5: a checkpoint mid-turn pairs code and conversation that do not match. Interrupt, and take it only once the harness is seen at
    // its prompt in two different snapshots of the host (the screen repaints, and two reads can be one snapshot), or is gone. The 10 s
    // are CLOCK time, every call included: the hub's stop grace is 30 s and the upload needs the rest.
    const settled = async (by: number): Promise<boolean> => {
      const until = Math.min(by, p.now() + (cfg.interruptWaitMs ?? INTERRUPT_WAIT_MS))
      const within = <T,>(work: Promise<T>) => withDeadline(work, Math.max(0, limit - p.now()))
      let seen: { stamp: number | undefined; at: number } | null = null
      let interrupted = false
      let extended = false
      let limit = until
      for (;;) {
        const v = await within(p.fleet())
        if (v === LATE) return false
        if (!v || v.state === 'exited') return true
        if (AT_PROMPT.has(v.state)) {
          if (!seen) {
            seen = { stamp: v.polledAtMs, at: p.now() }
            // The 10 s are for STOPPING; confirming the stop takes one host poll more.
            if (!extended) { extended = true; limit = Math.min(by, Math.max(limit, p.now() + CONFIRM_EXTRA_MS)) }
          }
          else if (v.polledAtMs !== undefined && seen.stamp !== undefined ? v.polledAtMs !== seen.stamp : p.now() - seen.at >= PROMPT_CONFIRM_MS) return true
        } else {
          seen = null
          if (!interrupted && p.interrupt) { interrupted = true; await within(p.interrupt(v.sessionId)) }
        }
        if (p.now() >= limit) return false
        await p.sleep(INTERRUPT_POLL_MS)
      }
    }

    /** After a history: a turn may have started meanwhile, and a checkpoint of it would not pair. `was`: a state that is no news. */
    const stillAtPrompt = async (by: number, was?: string | null): Promise<boolean> => {
      const v = await withDeadline(p.fleet(), Math.max(1_000, by - p.now()))
      return v === LATE || !v || v.state === 'exited' || AT_PROMPT.has(v.state) || v.state === was
    }

    while (p.alive()) {
      await nap(tick)
      // Told to stop during the sleep: nothing else of the tick runs, the stop's own checkpoint is the one.
      if (!p.alive()) break
      const at = p.now()
      if (p.oomKilled?.()) { p.log('the harness was killed for memory'); return { kind: 'oom' } }
      if (at - lastHeartbeat >= hb) {
        lastHeartbeat = at
        const h = await p.heartbeat()
        if (h === 'lease_over') return { kind: 'lease_over' }
        if (h === 'suspending') suspendAsked = true
      }
      if (suspendAsked) {
        // Two-phase suspension (RN.4c §4): the hub keeps the lease until THIS commit says `final`. A failure is retried on the next tick.
        // A request not typed yet is never typed now (this branch returns or continues), and the hub keeps it for the next execution.
        try {
          const by = stopBy()
          if (!await settled(by)) {
            p.log('the turn did not stop: leaving without a checkpoint, the last committed one stands')
            return { kind: 'suspend_failed', reason: 'turn_not_stopped' }
          }
          await history(by)
          finalTries++
          if (!await stillAtPrompt(by)) {
            if (finalTries < (cfg.finalAttempts ?? 8)) continue
            p.log('the turn did not stop: leaving without a checkpoint, the last committed one stands')
            return { kind: 'suspend_failed', reason: 'turn_not_stopped' }
          }
          const r = await commit(seq, lastChildren, true)
          return { kind: 'suspended', reason: 'owner', seq: r.seq, lost: [...lastChildren] }
        } catch (e) {
          if (over(e)) return { kind: 'lease_over' }
          const max = cfg.finalAttempts ?? 8
          if (e instanceof CloudError && permanent(e)) { p.log(`final checkpoint refused for good (${e.status} ${e.code}); leaving without it, the last committed one stands`); return { kind: 'suspend_failed', reason: `${e.status} ${e.code}` } }
          if (finalTries >= max) { p.log(`final checkpoint failed ${finalTries} times; leaving without it, the last committed one stands: ${(e as Error).message}`); return { kind: 'suspend_failed', reason: 'retries_exhausted' } }
          p.log(`final checkpoint failed (${finalTries}/${max}), trying again: ${(e as Error).message}`)
          // Told to stop: no backoff, the stop's own checkpoint is next.
          if (!p.signalled?.()) await nap(Math.min(60_000, tick * 2 ** finalTries))
          continue
        }
      }
      const view = await p.fleet()
      const state = view?.state ?? null
      if (view?.mode) mode = view.mode
      // A frame that merely moved is not an event: a process in the sandbox can write a byte to the pty and make `working` forever.
      // Only a confirmed turn end, the viewer's presence and the harness's own hook (none here) restart the 60 minutes.
      // The frame resets only the 5-minute quiet streak; the 60 minutes run from what the sandbox cannot forge (idle.ts, DESIGN).
      if (state === 'working' && lastState !== 'working' && lastState !== 'waiting-approval') { turnStartedAt = at; toldThisTurn = false }
      if (state !== lastState) { lastState = state; detector.reset() }
      const viewerNow = tunnel.viewers() > 0
      if (viewerNow || wasViewer) lastEventAt = at
      wasViewer = viewerNow
      const model = p.lastModelCallAt?.() ?? null
      if (model !== null && model > lastEventAt) lastEventAt = Math.min(model, at)
      // A request comes with a model call (a repaint is not a turn) and is in the transcript by then. Looked at on EVERY new call while
      // working, not only at the turn's start: a queued request begins with no `waiting` between the two.
      if (state !== 'working' && state !== 'waiting-approval') { checkedModel = model; retry = null }
      // Before the typing, an `open-turn` would be read by the hub as the lost request typed.
      else if (!resend && state === 'working' && p.openTurn && p.turnPrompt && (retry || !p.lastModelCallAt || (model !== null && model !== checkedModel))) {
        checkedModel = model
        await tellTurn(at)
      }
      if (unconfirmed && !unconfirmed.refused) await confirmResend()
      if (resend) {
        if (view && AT_PROMPT.has(view.state)) {
          // Checked right before typing: an execution told to stop does not start a turn.
          if (!p.alive()) break
          const { text, afterSeq } = resend
          resend = null
          // Given up before typing: committed without `resent` and without a PUT; the request stays pending.
          if (!await p.sendPrompt!(view.sessionId, text)) { claimedAt = afterSeq; p.log('the lost request could not be sent again') }
          else {
            unconfirmed = { body: { afterSeq, at: new Date(p.now()).toISOString(), prompt: text, mode }, refused: false }
            openUncommitted = true
            adopt = true
            await confirmResend()
          }
        } else if (at >= resend.until) {
          // Given up before typing: committed without `resent` and without a PUT; the request stays pending.
          p.log('the harness was never ready: the lost request was not sent again')
          claimedAt = resend.afterSeq
          resend = null
        }
      }
      // Given up on the typing: commit at the first prompt, so the next request is told over a new `afterSeq`.
      if (claimedAt !== null && claimedAt === committedSeq && view && AT_PROMPT.has(view.state) && claimTries < OPEN_TURN_ATTEMPTS) {
        await history()
        if (p.signalled?.()) break
        if (await stillAtPrompt(p.now() + INTERRUPT_WAIT_MS)) {
          claimTries++
          try { await commit(seq, lastChildren); seq++ } catch (e) {
            if (over(e)) return { kind: 'lease_over' }
            p.log(`checkpoint after the request not sent again failed: ${(e as Error).message}`)
          }
        }
      }
      // A turn ended: checkpoint now. A failed one is logged and the run goes on (the next turn tries again). A turn end counts only
      // if the model was called since the last one: a byte written to the pty is not a turn, and must not buy an upload.
      // (Never while the request waits to be typed: the first `waiting` types it, and a turn end takes two.)
      if (turns.observe(state) && (!p.lastModelCallAt || (model !== null && model !== modelAtLastTurn))) {
        modelAtLastTurn = model
        await history()
        if (p.signalled?.()) break
        if (!turnEndOff) try { await commit(seq, lastChildren); seq++; turnEnd413 = 0; idleTries = 0 } catch (e) {
          if (over(e)) return { kind: 'lease_over' }
          p.log(`checkpoint at turn end failed: ${(e as Error).message}`)
          if (e instanceof CloudError && e.status === 413 && ++turnEnd413 >= TURN_END_413_LIMIT) {
            turnEndOff = true
            p.log(`the workspace is past the hub's checkpoint size (413 ${turnEnd413} times in a row): no more turn-end checkpoints in this run`)
          } else if (!(e instanceof CloudError && e.status === 413)) turnEnd413 = 0
        }
      }
      if (idleTries && lastEventAt > idleFailedAt) idleTries = 0
      if (at < holdOffUntil) continue
      const m = await p.measure()
      lastChildren = [...m.children]
      const sample: IdleSample = {
        at, waitingForPerson: state === 'waiting' || state === 'waiting-approval', treeCpu: m.treeCpu, totalCpu: m.totalCpu,
        children: m.children, ...(m.active ? { active: m.active } : {}), lastOutsideEventAt: lastEventAt, viewerConnected: viewerNow,
      }
      const v: IdleVerdict = detector.observe(sample)
      if (v.idle && !resend) {
        await history()
        if (p.signalled?.()) break
        // A turn may have started during the history: this commit is final, and the run goes on instead.
        // `state`: an idle machine is also judged from an approval left pending, or a pane scribbled `working` forever.
        if (!await stillAtPrompt(p.now() + INTERRUPT_WAIT_MS, state)) continue
        try {
          await commit(seq, v.lost, true)
          exit = { kind: 'suspended', reason: v.reason, seq, lost: v.lost }
          break
        } catch (e) {
          // M-4: the same rule as the owner's suspension — a permanent refusal or the attempts running out ends the run (heartbeats
          // stop, the lease is left to expire), instead of an idle slot re-packing a refused checkpoint forever.
          if (over(e)) return { kind: 'lease_over' }
          idleTries++
          idleFailedAt = at
          const max = cfg.finalAttempts ?? 8
          if (e instanceof CloudError && permanent(e)) { p.log(`idle suspension refused for good (${e.status} ${e.code}); leaving without it, the last committed one stands`); return { kind: 'suspend_failed', reason: `${e.status} ${e.code}` } }
          if (idleTries >= max) { p.log(`idle suspension failed ${idleTries} times; leaving without it, the last committed one stands: ${(e as Error).message}`); return { kind: 'suspend_failed', reason: 'retries_exhausted' } }
          // The quiet streak is kept: activity in the meantime breaks it as always, and a still machine is tried again after the wait.
          p.log(`suspension failed (${idleTries}/${max}), staying up: ${(e as Error).message}`)
          holdOffUntil = at + Math.min(10 * 60_000, (cfg.retryAfterFailMs ?? 60_000) * 2 ** (idleTries - 1))
        }
      }
    }
    if (exit) return exit
    // SIGTERM/SIGINT: take what was done since the last turn with us, then go. A failure is logged; the signal is not argued with.
    if (p.signalled?.()) {
      const by = stopBy()
      if (!await settled(by)) { p.log('the turn did not stop: leaving without a checkpoint, the last committed one stands'); return { kind: 'stopped' } }
      await history(by)
      if (!await stillAtPrompt(by) && !await settled(by)) { p.log('the turn did not stop: leaving without a checkpoint, the last committed one stands'); return { kind: 'stopped' } }
      try { await commit(seq, lastChildren); return { kind: 'stopped', seq } } catch (e) { if (over(e)) return { kind: 'lease_over' }; p.log(`checkpoint on stop failed: ${(e as Error).message}`) }
    }
    return { kind: 'stopped' }
  } finally {
    tunnel.stop()
  }
}

const LATE = Symbol('late')

/** `work`, or `LATE` after `ms` of real time. */
async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T | typeof LATE> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try { return await Promise.race([work, new Promise<typeof LATE>(r => { timer = setTimeout(() => r(LATE), ms) })]) }
  finally { clearTimeout(timer) }
}
