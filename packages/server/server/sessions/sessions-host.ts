/**
 * sessions-host.ts — the poller. The only impure module of the monitor: it reads the registry, asks
 * the backend what exists, captures a frame per live session, reads the host's processes, and hands
 * the pure functions everything they need.
 *
 * Bound to its dependencies at construction (the `createSessionRegistry(file)` pattern), so a test
 * exercises the real logic with no tmux server and no `/proc`.
 *
 * Two states it must never confuse, and the reason this file has an `unavailable` field at all:
 * "nothing is running" and "this machine cannot tell". An empty list rendered as a confident zero is
 * the same defect `liveEmptyNotice` exists to prevent on the dashboard.
 */
import { presentChatTurns } from '../engine/present-turns'
import { initialRegistry, isInitialSnapshot, markInitialSnapshot } from './boot-fleet'

import { dedupeRepeatedPrompt } from './prompt-dedupe'
import { opencodeDbPath, readOpencodeActivity } from './opencode-store'
import { anyGrant, scrubDeep, scrubTerminalLine } from '../vault/grants'
import { redactPackStrings, redactPackTurns } from '../pack-redact'
import { canonicalOfTuiMode, outputMovedSince, withoutClocks, type ConversationLinkReason, type OutputReading, type HarnessId, type SessionMode } from '@agentistics/core'
import { createLimiter } from '../utils'
import { retainKeys } from '../prune-keys'
import { statSync } from 'node:fs'
import type { HarnessProcess } from '../live-sessions'
import { rulesFor } from './attention-rules'
import { approvalTail, attentionOf, digestFrame, frameTail } from './attention'
import { modeOf, modeSpecFor } from './mode-spec'
import { EMPTY_CONFIRM_MEMORY, confirmActivities, type ConfirmMemory } from './attention-confirm'
import type { ChatTurn } from '@agentistics/core'
import { transcriptReaderFor } from './harness-transcript'
import { markFleetPhase } from './fleet-profile'
import { readDialog, type DialogForm, type DialogOption, type DialogUnreadable } from './dialog-choice'
import { markerReadOptions } from './approval-spec'
// Taking a running session back when its registry record is gone. See `session-adopt.ts`.
import { planAdoptions } from './session-adopt'
// The claim for harnesses that cannot be handed a conversation id. See `task-attribution.ts`.
import { planFirstSightingClaims } from './task-attribution'
import { HARNESS_PROCESS_TRANSCRIPTS } from './harness-session-file'
import { holderCollisions } from './process-transcript'
import { collisionKey, type ProcessTranscriptFile } from './process-conversation'
import { loadConversations, type Conversation } from './conversations'
import { HEARTBEAT_MS, planCrashGroup, type CrashGroup } from './crash-group'
import { emptyHarnessSessionIndex, resolveManagedIds, scopeToRowHarness, type HarnessSessionIndex } from './harness-sessions'
import { chosenName } from './harness-session-file'
import { reconcileSessions } from './session-ref'
import type { AccountRegistryView } from './session-account'
import {
  attentionCount, bellTransitions, buildSessionViews, asksNoOne, type SessionView,
} from './session-view'
import type { ManagedSession, SessionActivity, SessionBackend } from './types'
import { calculateProcCpu, type ProcStatSample } from '../hardware-pure'
import { readProcRss, readProcStat } from '../hardware-probe'
import { procAvailable } from './proc-liveness'
import { backgroundWork } from './attention'
import { adapterActivity, planScreen, type AdapterStateFeed } from './adapter-state'
import { tailActivity, tailSkipsScreen, tailStateOf, type TailReading, type TailStateMemo } from './tail-state'
import { linkDecision, liveLinks, moveAllowed } from './relink-policy'
import { foreignConversations } from './row-conversation'

/** The engine's pack check, imported lazily so this module does not pull the engine slot into every process that
 *  polls the fleet. */
const packChecker = async () => (await import('../engine/load')).engine()?.packs
const withoutPackText = async (turns: ChatTurn[]): Promise<ChatTurn[]> => redactPackTurns(turns, await packChecker())

/** Harnesses whose managed row is linked from the `sessionId` `scanProcesses` reports for its pane process
 *  (opencode — see the block in the poll that reads it). */
const SCAN_LINKED: ReadonlySet<HarnessId> = new Set<HarnessId>(['opencode'])

function statQuiet(path: string): { size: number; mtimeMs: number } | null {
  try { const st = statSync(path); return { size: st.size, mtimeMs: st.mtimeMs } } catch { return null }
}

/** How often the cockpit refreshes. Five seconds is the interval the feature was specified at. */
export const SESSION_POLL_MS = Number(process.env.AGENTISTICS_SESSION_POLL_MS) > 0
  ? Number(process.env.AGENTISTICS_SESSION_POLL_MS)
  : 5_000

/** How much of the pane to read. Enough to hold a dialog and a footer, not the whole scrollback. */
const CAPTURE_LINES = 60

/** Frames are captured one per live session; four at a time keeps a large fleet from forking a
 *  process per session all at once. */
const CAPTURE_CONCURRENCY = 4

/** How much of what a session is saying to carry. Enough that a tall pane has something to fill it
 *  with; the pane cuts from the bottom to whatever it can actually draw. */
const TAIL_LINES = 8

/** How many role-tagged chat turns to carry for a readable session — see `harness-transcript.ts`. */
const TAIL_CHAT_TURNS = 6

/**
 * How much of a blocked session's screen to carry as the dialog.
 *
 * Ten lines holds a permission prompt with three options, its question and its footer — measured
 * against the frames `attention-rules.ts` was probed from. More would start carrying the
 * conversation above the dialog into a pane whose whole job is to show only what is being answered.
 */
const APPROVAL_LINES = 10

export interface SessionSnapshot {
  sessions: SessionView[]
  /** How many are waiting on a person. Drives the header counter. */
  attention: number
  /** Ids that JUST started waiting — the caller rings the bell for these. */
  rang: string[]
  polledAtMs: number
  /**
   * The sessions the machine took all at once, when there are any — see `crash-group.ts`.
   *
   * On the snapshot rather than derived from `sessions`, because it is a statement about a SET: a row
   * is in it because of when every other row was last alive, which no per-row rule can answer.
   */
  fell?: CrashGroup
  /**
   * Why this list may not be the whole truth, already a sentence.
   *
   * Set when the backend cannot run here at all, or when a poll failed and the sessions above are
   * the PREVIOUS snapshot rather than a fresh one.
   */
  unavailable?: string
}

export interface SessionsPoller {
  poll(): Promise<SessionSnapshot>
}

/**
 * One attempt at the OTHER exact link — the conversation named by a file a harness's own process
 * holds open (`HARNESS_PROCESS_TRANSCRIPTS`: agy's log by content, codex's rollout/lock and kimi's
 * session directory by name — see `agy-conversation.ts` and `process-transcript.ts`).
 *
 * Extracted from the poll loop below so a caller with exactly ONE freshly spawned row can retry it
 * on its own schedule — see `linkProcessConversationSoon` in `cli-start.ts`'s spawn wiring, and the
 * header there for why the poll loop alone is not enough. `pid` is a parameter rather than resolved
 * here so a caller walking many rows (the poll loop) still pays for `listPanePids()` once, not once
 * per row. `knownLog`, when given, skips re-resolving the pid's `/proc/<pid>/fd` — the caller has
 * already paid for it to run `holderCollisions` (see the poll loop and `linkProcessConversationSoon`
 * below), and it must never be asked twice: a pid whose pane exits between the two reads would
 * resolve differently the second time, on a check whose whole point is the answer being the SAME
 * fact both times.
 *
 * Returns `true` only once the link is actually RECORDED. A write that throws — `patchSession`
 * runs inside the registry's own cross-process file lock and can genuinely fail — must read as "not
 * linked, try again", not as success: `linkProcessConversationSoon`'s retry loop treats `true` as
 * terminal (`if (linked) return`), so reporting success on a failed write would spend this
 * session's one dedicated retry window on nothing and fall back entirely to the ordinary poll.
 */
export async function linkProcessConversation(o: {
  id: string
  harness: HarnessId
  pid: number
  knownLog?: ProcessTranscriptFile | null
  readProcessConversation: (harness: HarnessId, pid: number, knownLog?: ProcessTranscriptFile | null) => Promise<string | null>
  recordConversation: (id: string, conversationId: string, link: 'assigned', via?: ConversationLinkReason) => Promise<unknown>
  rekeyRole?: (managedId: string, conversationId: string) => Promise<unknown>
}): Promise<boolean> {
  if (!HARNESS_PROCESS_TRANSCRIPTS[o.harness]) return false
  const found = await o.readProcessConversation(o.harness, o.pid, o.knownLog).catch(() => null)
  if (!found) return false
  try {
    await o.recordConversation(o.id, found, 'assigned', 'process-log')
    await o.rekeyRole?.(o.id, found)
    return true
  } catch {
    return false
  }
}

/**
 * The process-transcript link, SAMPLED densely for a while — for a harness that holds its file open
 * only while it writes (`holds: 'while-writing'`, kimi: 10–300 ms per write, measured; see
 * `process-transcript.ts`). One read per five-second poll sees such a file by luck; reading every
 * `intervalMs` for as long as the harness is writing sees it on its first burst, which is what makes
 * the link land within a second of the conversation existing, parallel rows in one folder included —
 * each row is resolved through its OWN pane's process, so no folder or time window is involved.
 *
 * Bounded three ways, because it is a tight loop: it asks only rows of `harness` with NO link yet
 * (re-read after every write it makes), it stops at `deadline()` (a getter, so a caller that sees
 * more activity can extend it without starting a second loop), and it stops the moment no such row
 * is left. The registry and the pane pids are read once per `refreshMs`, not once per tick.
 *
 * The collision guard is the poll's, narrowed to what a burst can afford: every candidate pid is
 * resolved on every tick and two HOLDERS naming one conversation link neither. `otherPids` — live
 * processes of this harness that agentop did not start, taken from the caller's last process scan —
 * join it, so a kimi resumed by hand in a terminal on our row's session still refuses.
 */
/** How often a follow-only sampling burst re-reads the registry and the panes — see the loop. */
export const FOLLOW_REFRESH_MS = 5_000

export async function sampleProcessLinks(o: {
  harness: HarnessId
  readRegistry: () => Promise<ManagedSession[]>
  listPanePids: () => Promise<Map<string, number> | undefined>
  resolveProcessLog: (harness: HarnessId, pid: number) => Promise<ProcessTranscriptFile | null>
  readProcessConversation: (harness: HarnessId, pid: number, knownLog?: ProcessTranscriptFile | null) => Promise<string | null>
  recordConversation: (id: string, conversationId: string, link: 'assigned', via?: ConversationLinkReason) => Promise<unknown>
  rekeyRole?: (managedId: string, conversationId: string) => Promise<unknown>
  deadline: () => number
  intervalMs: number
  refreshMs?: number
  /** Ask only these rows (a freshly spawned one); every unlinked row of `harness` when absent. */
  onlyIds?: ReadonlySet<string>
  /**
   * Also ask the LINKED rows whose link follows their process (`relink-policy.ts`), so a kimi that
   * moved to a new session (`/new`) is caught while it writes — a once-a-poll read mostly misses a
   * file held only while writing. Set by the watcher-driven burst; a spawn's own run leaves it off,
   * or a resumed row would keep the loop busy for its whole spawn window to learn nothing.
   */
  follow?: boolean
  otherPids?: readonly number[]
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}): Promise<number> {
  const now = o.now ?? Date.now
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  const refreshMs = o.refreshMs ?? 1_000
  let writes = 0
  let open: { id: string; pid: number; current?: string }[] = []
  let live: ReadonlyMap<string, readonly string[]> = new Map()
  let refreshedAt = -Infinity
  const refresh = async (): Promise<void> => {
    refreshedAt = now()
    const [registry, pids] = await Promise.all([
      o.readRegistry().catch(() => [] as ManagedSession[]),
      o.listPanePids().catch(() => undefined),
    ])
    open = []
    live = liveLinks(registry, id => pids?.has(id) ?? false)
    for (const m of registry) {
      if (m.harness !== o.harness) continue
      const decision = linkDecision(m, 'process-file')
      if (decision === 'keep' || (decision === 'follow' && !o.follow)) continue
      if (o.onlyIds && !o.onlyIds.has(m.id)) continue
      const pid = pids?.get(m.id)
      if (pid !== undefined) open.push({ id: m.id, pid, ...(decision === 'follow' ? { current: m.conversationId! } : {}) })
    }
  }
  while (now() < o.deadline()) {
    // PERF.SLOW: re-reading the registry and the panes (a tmux process) every second is for finding a
    // row that still needs its FIRST link. A burst that only FOLLOWS linked rows (a kimi turn, which
    // keeps the burst alive for its whole length) refreshes at `FOLLOW_REFRESH_MS`; a write still
    // forces a refresh at once (below).
    const due = open.length === 0 || open.some(r => r.current === undefined) ? refreshMs : Math.max(refreshMs, FOLLOW_REFRESH_MS)
    if (now() - refreshedAt >= due) await refresh()
    if (open.length === 0) break
    const resolved = new Map<number, ProcessTranscriptFile | null>()
    const pids = new Set<number>([...open.map(r => r.pid), ...(o.otherPids ?? [])])
    await Promise.all([...pids].map(async pid => {
      resolved.set(pid, await o.resolveProcessLog(o.harness, pid).catch(() => null))
    }))
    const keyByHolder = new Map<number, string | null>()
    for (const r of resolved.values()) if (r) keyByHolder.set(r.holder, collisionKey(o.harness, r))
    const collided = holderCollisions(keyByHolder)
    let linkedAny = false
    for (const row of open) {
      const known = resolved.get(row.pid) ?? null
      if (!known || collided.has(known.holder)) continue
      const linked = await linkProcessConversation({
        id: row.id, harness: o.harness, pid: row.pid, knownLog: known,
        readProcessConversation: row.current === undefined
          ? o.readProcessConversation
          : async (h, p, k) => {
            const f = await o.readProcessConversation(h, p, k)
            return f && f !== row.current && moveAllowed(row.id, f, live) ? f : null
          },
        recordConversation: o.recordConversation,
        rekeyRole: o.rekeyRole,
      })
      if (linked) { writes++; linkedAny = true }
    }
    // A write changed what is left to ask: re-read rather than ask a linked row again.
    if (linkedAny) refreshedAt = -Infinity
    await sleep(o.intervalMs)
  }
  return writes
}

/** Rows the after-the-fact read may try per poll: each one lists a log directory. */
const AFTER_THE_FACT_PER_POLL = 5
/** A live row is left to the ordinary read this long before the after-the-fact one steps in. */
const AFTER_THE_FACT_LIVE_AFTER_MS = 30_000
const AFTER_THE_FACT_RETRY_MS = 60_000

export function createSessionsPoller(o: {
  backend: SessionBackend
  readRegistry: () => Promise<ManagedSession[]>
  scanProcesses: () => Promise<{ procs: HarnessProcess[] }>
  /** Server opt-in: resolve a recent window first; one-shot CLI readers keep the full first poll. */
  initialSessionLimit?: number
  /**
   * Every conversation this machine knows about — what names an external session and what fills the
   * "closed, reopenable" rows. Injected and OPTIONAL: it is a filesystem read, and the tests that
   * exercise the poller's real logic must not need one.
   */
  loadConversations?: () => Promise<Conversation[]>
  /**
   * What each harness records about its OWN live sessions — the name typed inside a session, and
   * the conversation it is driving, both keyed EXACTLY. Injected and optional, like
   * `loadConversations`: it is a filesystem read, and a harness with no such file simply has none.
   */
  loadHarnessSessions?: () => Promise<HarnessSessionIndex>
  /**
   * CONTA.IDENTIDADE — the account registry, so each managed row names the account it runs on.
   * Injected and optional like `loadConversations`; without it a row carries only its own `accountId`.
   */
  readAccountRegistry?: () => Promise<AccountRegistryView>
  /**
   * Which recorded conversation ids, absent from the store, the harness's own transcript reader can
   * find on disk — `reopen-link.ts`'s `exactLinksOnDisk`. Injected and optional for the same reason
   * as the two above; without it a row whose conversation the store lacks offers no reopen.
   */
  findExactLinks?: (
    entries: readonly { harness?: HarnessId; cwd?: string; conversationId?: string }[],
    pool: readonly Conversation[],
  ) => Promise<Set<string>>
  /**
   * Stamp `lastSeenMs` on the sessions that are alive right now — the HEARTBEAT.
   *
   * Injected and optional for the same reason `loadConversations` is: it writes to disk, and the
   * tests that exercise the poller's real logic must not need a filesystem. It is what makes "these
   * fell together" answerable at all — see `crash-group.ts`.
   */
  touchSessions?: (ids: readonly string[], atMs: number) => Promise<unknown>
  /** Persist observed command exits before a reboot can erase the backend's dead panes. */
  endSessions?: (ids: readonly string[], endedAt: string) => Promise<unknown>
  /**
   * Record the conversation a managed row is EXACTLY known to be driving.
   *
   * Called only when the harness's own record says so and the registry does not already agree, so it
   * writes once per session rather than once per poll. It is what carries the exact id past the
   * session's own lifetime: the harness deletes its file when the process goes, and a `lost` row
   * with nothing recorded falls back to the harness-and-directory guess that cannot tell two
   * sessions of one repository apart — the guess that once reopened three rows onto one
   * conversation.
   */
  recordConversation?: (
    id: string,
    conversationId: string,
    /**
     * HOW the link was established — see `ManagedSession.conversationLink`. `assigned` for the
     * harness's own exact record; `observed` for a first-sighting claim. One writer, told which
     * kind: a second path to this field is a second place for the two to disagree.
     */
    link: 'assigned' | 'observed',
    /** WHERE the link came from (LIVE.1) — one of the three recording sites says so. */
    via?: ConversationLinkReason,
  ) => Promise<unknown>
  /** Carry role state from a managed-id key to the conversation key after linking. */
  rekeyRole?: (managedId: string, conversationId: string) => Promise<unknown>
  /**
   * The conversation the process behind one of our panes is writing, from the log that process
   * holds open. `null` whenever nothing can say — see `process-conversation.ts`.
   *
   * Injected like every other read here, so the poller stays testable without a `/proc`.
   */
  /** Exclusive managed log; also works without a live pid. */
  readManagedConversation?: (harness: HarnessId, id: string) => Promise<string | null>
  readProcessConversation?: (harness: HarnessId, pid: number, knownLog?: ProcessTranscriptFile | null) => Promise<string | null>
  /**
   * Which log a pid holds open, WITHOUT reading its content — see `process-conversation.ts`'s
   * `resolveProcessLog`. Used to build the collision guard (`holderCollisions`) BEFORE any content
   * is trusted: a fleet with two live agy processes sharing one log (they name it by SECOND) must
   * never have either one linked from it, and that can only be known by resolving every candidate
   * pid's log FIRST. Optional like every other `/proc` read here.
   */
  resolveProcessLog?: (harness: HarnessId, pid: number) => Promise<ProcessTranscriptFile | null>
  /**
   * The conversation a row's process created, recovered from the log it LEFT BEHIND — for the row
   * whose process ended (or whose live read never landed) before anything linked it. See
   * `readSpawnWindowConversation`. Optional like every other read here.
   */
  readSpawnWindowConversation?: (o: {
    harness: HarnessId
    cwd: string
    spawnedMs: number
    rivalSpawnsMs?: readonly number[]
    taken?: ReadonlySet<string>
  }) => Promise<string | null>
  /**
   * Persist the name a managed row was given INSIDE the harness (`/rename`), so the title survives
   * the process.
   *
   * Mirror of `recordConversation`, and for the same reason: the harness deletes its own session
   * file when the process ends, so a name that lived only there is lost the instant the session
   * finishes — the displayed title then flips to a different source and `CTRL+F` can no longer find
   * the row by the name it wore a moment ago. Called ONLY when the live, non-derived name disagrees
   * with what the registry already holds, so it writes once per rename and not once per poll.
   */
  recordHarnessName?: (id: string, name: string, since?: number) => Promise<unknown>
  /**
   * Write registry records for sessions the backend is running and the registry has lost.
   *
   * Injected and optional for the same reason the two above are: it writes to disk. Called only with
   * a non-empty list, so a fleet with nothing to adopt — the ordinary case — never touches the file.
   * What may be adopted at all is the pure `planAdoptions`.
   */
  adoptSessions?: (records: readonly ManagedSession[]) => Promise<unknown>
  /**
   * ENGINE.MAP F1.2: what each row's HARNESS says about its own state, through the engine's chat
   * channel (`adapter-state.ts`) — only with the `adapter-chat` flag on, so `null` (the default) keeps
   * this poller exactly as it was. Read on every poll: the flag and the engine are runtime facts.
   */
  adapterState?: () => AdapterStateFeed | null
  /** Which managed sessions wait in / hold the heavy-job lock — read once per tick, shared (`heavy-lock-scan.ts`). Absent = no heavy signal. */
  heavyLocks?: () => Promise<ReadonlyMap<string, 'waiting' | 'holding'>>
  /**
   * ELSEWHERE: the memory for rows read off their own transcript tail (`tail-state.ts`) — only with the
   * `adapter-chat` flag on, so `null` (the default) keeps this poller exactly as it was.
   */
  tailState?: () => TailStateMemo | null
  /** The transcript reader per harness — the real one (`harness-transcript.ts`) unless a test injects one. */
  transcriptReader?: typeof transcriptReaderFor
  now?: () => number
  captureLines?: number
  /** Overridable so a test can drive several heartbeats without waiting a minute for each. */
  heartbeatMs?: number
}): SessionsPoller {
  const now = o.now ?? (() => Date.now())
  const lines = o.captureLines ?? CAPTURE_LINES
  const heartbeatMs = o.heartbeatMs ?? HEARTBEAT_MS
  const limit = createLimiter(CAPTURE_CONCURRENCY)

  // Carried between polls: what each session's screen looked like, and what state it was in. The
  // first is how movement is detected; the second is what makes the bell a transition.
  let prevDigest = new Map<string, string>()
  // What each screen last read as, and WHEN (`outputMovedSince`): changed content is output; a change in
  // nothing but a time of day is output only against a recent read (a heartbeat log, not a repainted clock).
  let prevOutput = new Map<string, OutputReading>()
  let prevActivity = new Map<string, SessionActivity>()
  // What only a SCREEN read carries, kept for the polls that skip the screen of an adapter-stated row
  // (`adapter-state.ts`): the mode chip and the raw tail stay what the last read said.
  const lastFrameFacts = new Map<string, { mode?: SessionMode; tail: string[] }>()
  // The raw per-poll reading is noisy: a session that just finished, or a pane a plugin repainted,
  // reads `working` then `waiting` across two polls with nothing changed. `confirmActivities` turns
  // that into a CONFIRMED reading — a needs-you state must be seen twice before the counter believes
  // it, while a return to work is believed at once — so the "waiting on you" count stops lying.
  let confirmMemory: ConfirmMemory = EMPTY_CONFIRM_MEMORY
  const prevProcStats = new Map<number, ProcStatSample>()
  /** The last chat tail read per row, with the transcript stamp it was read at — see `readChatTail`. */
  const chatTailMemo = new Map<string, { path: string; size: number; mtimeMs: number; ended: boolean; turns: ChatTurn[] }>()
  // When the after-the-fact read last ran for a row. A DEAD row's answer cannot change (its log is
  // final), so it runs once; a LIVE row the live read has not linked gets another go every minute.
  const afterTheFactTried = new Map<string, number>()
  let last: SessionSnapshot | null = null
  let bootComplete = false
  let loggedFull = false
  /**
   * When the heartbeat last wrote. `-Infinity` so the FIRST poll always stamps.
   *
   * Stamping immediately matters: a machine that comes up, has three sessions reopened into it and
   * then falls again inside the first minute would otherwise have three rows carrying only their
   * creation stamps — which is fine — but a fleet that was already running when this process started
   * would carry nothing at all, and would sit out the next crash entirely.
   */
  let lastHeartbeatMs = -Infinity

  async function poll(): Promise<SessionSnapshot> {
    const nowMs = now()
    const started = performance.now()
    const initial = !bootComplete && o.initialSessionLimit !== undefined
    const markPhase = (label: string, at: number) => {
      markFleetPhase(label, at)
      if (o.initialSessionLimit !== undefined && (initial || !loggedFull)) console.log(`[boot-fleet] ${initial ? 'recent' : 'history'} ${label}: ${Math.round(performance.now() - at)} ms`)
    }

    const blocked = await o.backend.unavailable().catch(() => undefined)
    if (blocked) {
      // The backend cannot run here. That is a sentence, not an empty fleet.
      const snap: SessionSnapshot = {
        sessions: [], attention: 0, rang: [], polledAtMs: nowMs, unavailable: blocked,
      }
      last = snap
      return snap
    }

    try {
      const gatherStart = performance.now()
      // Each of the five is timed SEPARATELY as well as together, because the two numbers disagreed
      // and the disagreement is the whole question. Measured individually in a bare process, none
      // of them exceeded 415ms; measured here inside this `Promise.all`, the group took 2961ms. A
      // group total cannot say which member carries that, and five concurrent readers of the same
      // disk are exactly the shape that makes a per-member number differ from a solo one — so the
      // per-member marks are taken IN PLACE, under the concurrency they actually run under, rather
      // than inferred from a solo timing that has already proved not to transfer.
      const timed = <T>(label: string, p: Promise<T>): Promise<T> => {
        const started = performance.now()
        return p.then(v => {
          markPhase(`poll: gather · ${label}`, started)
          return v
        })
      }
      const [registry, backendSessions, processes, conversations, harnessSessionsRaw, panePidsRead] = await Promise.all([
        timed('readRegistry', o.readRegistry()),
        timed('backend.list', o.backend.list()),
        timed('scanProcesses', o.scanProcesses().then(r => r.procs).catch(() => [] as HarnessProcess[])),
        // History is an enrichment, never a prerequisite: a store that cannot be read costs the
        // closed rows, not the running ones.
        timed('loadConversations',
          !initial && o.loadConversations ? o.loadConversations().catch(() => [] as Conversation[]) : Promise.resolve([])),
        // Same rule: unreadable costs the harness's own names and its exact conversation ids, and
        // every row falls back to behaving exactly as it did before this existed.
        timed('loadHarnessSessions',
          o.loadHarnessSessions
            ? o.loadHarnessSessions().catch(() => emptyHarnessSessionIndex())
            : Promise.resolve(emptyHarnessSessionIndex())),
        // Read here (not after the conversation links) because they decide WHICH harness record is
        // a pane's own: the record's `tmux` field is an inherited env var (LINK.CROSSTALK).
        timed('listPanePids', o.backend.listPanePids?.().catch(() => undefined) ?? Promise.resolve(undefined)),
      ])
      // A claude record names a row by an INHERITED tmux variable, so it is only that row's own record
      // when the row runs claude too (`scopeToRowHarness`). Scoped before resolving, so the pick among a
      // row's candidates never weighs a record some other harness's row could not have written.
      const rowHarness = new Map(registry.map(r => [r.id, r.harness]))
      const harnessSessions = resolveManagedIds(scopeToRowHarness(harnessSessionsRaw, id => rowHarness.get(id)), panePidsRead)
      const accountRegistry = o.readAccountRegistry ? await o.readAccountRegistry().catch(() => undefined) : undefined
      markPhase('poll: gather (registry/backend.list/scanProcesses/conversations/harnessSessions)', gatherStart)

      const exited = new Set(backendSessions.filter(b => !b.alive).map(b => b.id))
      const newlyEnded = registry.filter(m => !m.endedAt && exited.has(m.id))
      if (newlyEnded.length > 0) {
        const endedAt = new Date(nowMs).toISOString()
        if (!initial) await o.endSessions?.(newlyEnded.map(m => m.id), endedAt).catch(() => undefined)
        for (const m of newlyEnded) m.endedAt = endedAt
      }

      const selected = initial ? new Set(initialRegistry(registry, backendSessions, o.initialSessionLimit).map(r => r.id)) : null
      const reconciled = reconcileSessions(registry, backendSessions)
        .filter(r => !selected || selected.has(r.id) || r.backend?.alive)
      const harnessOf = new Map(registry.map(r => [r.id, r.harness]))

      // Take back any session the backend is running that the registry has lost. It is not a
      // theoretical case: the registry's write queue is per PROCESS, several agentop processes write
      // the same file, and a record added by a short-lived one has been observed erased by a
      // longer-lived one — leaving the user sitting in a session the cockpit could no longer name,
      // attach to, rename or kill. Adoption never invents anything: see `session-adopt.ts`. It is
      // idempotent by construction (an adopted row stops being `unregistered`), so it writes once.
      if (!initial && o.adoptSessions) {
        const adoptStart = performance.now()
        const adopt = planAdoptions({
          rows: reconciled,
          byManagedId: harnessSessions.byManagedId,
          registry,
          harness: 'claude',
          nowIso: new Date(nowMs).toISOString(),
        })
        // Best effort, exactly like the heartbeat: a registry that cannot be written costs the
        // adoption, never the fleet on screen.
        if (adopt.length > 0) await o.adoptSessions(adopt).catch(() => undefined)
        markPhase(`poll: adoptSessions x${adopt.length}`, adoptStart)
      }

      const nextDigest = new Map<string, string>()
      const nextOutput = new Map<string, OutputReading>()
      const activity = new Map<string, SessionActivity>()
      /** Rows whose reading is backed by more than movement — see `confirmActivities`. */
      const corroborated = new Set<string>()
      /** Rows with work running that is not their own turn — see `backgroundWork`. */
      const background = new Set<string>()
      const tails = new Map<string, string[]>()
      const approvals = new Map<string, string[]>()
      /** The harness mode each running session is in — see `mode-spec.ts`. */
      const modes = new Map<string, SessionMode>()
      const modeChoices = new Map<string, SessionMode[]>()
      /** 1.20 — a structured session's model as its protocol states it, and the ones it can switch to. */
      const modelChoices = new Map<string, { current: string | null; options: Array<{ id: string; label: string }> }>()
      const dialogOptions = new Map<string, DialogOption[]>()
      const dialogForm = new Map<string, DialogForm>()
      const dialogSelect = new Map<string, 'numbered' | 'marker' | 'inline'>()
      const dialogStated = new Set<string>()
      /*
       * WHY THE REFUSAL IS CARRIED AND NOT JUST THE OPTIONS.
       *
       * An empty option list means two opposite things — "there is no menu" and "there IS a menu
       * and it could not be read" — and the second one must never reach a confirm button. Carrying
       * only the options threw that distinction away at the source. See `readDialog`.
       */
      const dialogUnreadable = new Map<string, DialogUnreadable>()
      const chatTails = new Map<string, ChatTurn[]>()
      /** Rows whose frame moved since the previous poll — one input of the shared activity reading. */
      const outputMoved = new Set<string>()

      // The rows the HARNESS states (flag on): follow the new ones, release the gone ones.
      const adapter = o.adapterState?.() ?? null
      /** Rows whose activity is the harness's own statement — believed at once, both ways. */
      const exact = new Set<string>()
      if (adapter) {
        adapter.sync(reconciled.filter(r => r.backend?.alive).map(r => {
          const conversationId = harnessSessions.byManagedId.get(r.id)?.sessionId ?? r.managed?.conversationId
          const harness = harnessOf.get(r.id)
          const cwd = r.managed?.cwd
          return { id: r.id, ...(harness ? { harness } : {}), ...(conversationId ? { conversationId } : {}), ...(cwd ? { cwd } : {}) }
        }))
      }

      // The conversation's last turns instead of the screen. F4.A: wherever the engine's channel
      // follows the row (an EXACT link and an integration that serves its chat — `adapter-state.ts`)
      // the tail comes from the one cursor the feed holds, and the transcript is not read here.
      //
      // A row the channel does not serve (no exact link yet, no chat feed, a no-driver row read
      // ELSEWHERE) falls back to the harness's own transcript, wherever BOTH halves hold: the
      // conversation id is EXACT and somebody has written a reader for that harness's format
      // (`harness-transcript.ts`). Either missing and the raw screen tail stays the row's only
      // detail content — never a conversation guessed from harness-and-directory.
      //
      // TWO exact sources, and they are not interchangeable. Claude's own
      // `~/.claude/sessions/<pid>.json` names our tmux session, which is the link for a session
      // we did not start; `ManagedSession.conversationId` is the id agentop handed the CLI
      // itself, which is the only one the other harnesses can ever have. Claude's own record is
      // preferred where both exist — it is the LIVE one, while the registry's was recorded once.
      const readChatTail = async (r: (typeof reconciled)[number]): Promise<readonly ChatTurn[]> => {
        const fed = adapter?.tail(r.id)
        if (fed && fed.length > 0) {
          chatTails.set(r.id, await withoutPackText(anyGrant() ? await scrubDeep(r.id, fed) : fed))
          return fed
        }
        const cwd = r.managed?.cwd
        const conversationId = harnessSessions.byManagedId.get(r.id)?.sessionId
          ?? r.managed?.conversationId
        const transcript = (o.transcriptReader ?? transcriptReaderFor)(harnessOf.get(r.id))
        if (transcript && conversationId) {
          const path = await transcript
            // Never followed into another row's transcript (CROSSBIND, `transcript-fork.ts`).
            .resolve({ conversationId, ...(cwd ? { cwd } : {}), foreign: async () => foreignConversations(registry, r.id, conversationId) })
            .catch(() => null)
          if (path) {
            // PERF.IDLE: an unchanged transcript yields the same six turns, so a poll does not re-read
            // and re-parse its tail every five seconds — only a size or mtime that moved does. Gemini
            // is read on every poll as before: its reader concatenates a FAMILY of files, and the
            // newest member alone does not say whether an older one changed.
            const st = harnessOf.get(r.id) === 'gemini' ? null : statQuiet(path)
            const kept = chatTailMemo.get(r.id)
            // A row that is over reads its tail with background tasks settled (`session-ended`).
            const ended = r.status === 'lost' || r.status === 'exited' || !!r.managed?.endedAt
            const turns = st && kept && kept.path === path && kept.size === st.size && kept.mtimeMs === st.mtimeMs && kept.ended === ended
              ? kept.turns
              : presentChatTurns(await transcript.readRecent(path, TAIL_CHAT_TURNS, { sessionEnded: ended }).catch(() => [] as ChatTurn[]))
            if (st && turns !== kept?.turns) chatTailMemo.set(r.id, { path, size: st.size, mtimeMs: st.mtimeMs, ended, turns })
            if (turns.length > 0) chatTails.set(r.id, await withoutPackText(anyGrant() ? await scrubDeep(r.id, turns) : turns))
            return turns
          }
        }
        return []
      }
      // ELSEWHERE (flag on): a row no driver and no engine reading states is read off the tail the poll
      // fetches anyway (`tail-state.ts`) — its screen is skipped while it is idle and agreed.
      const tailFeed = o.tailState?.() ?? null

      const captureStart = performance.now()
      // PERF.SLOW: every live pane in ONE backend call where the backend can (tmux: one process for
      // the whole fleet instead of one per pane). Only with the adapter flag off — there the screen is
      // read for every live row; with it on most rows skip the screen and are read one by one below.
      // A failed batch is no batch: each row then captures on its own, as it always did.
      const prefetched = !adapter && !tailFeed && o.backend.captureMany
        ? await o.backend.captureMany(reconciled.filter(r => r.backend?.alive).map(r => r.id), lines).catch(() => null)
        : null
      await Promise.all(reconciled.map(r => limit(async () => {
        const b = r.backend
        if (!b) return // `lost`: the backend has nothing to capture and nothing to report.
        if (!b.alive) { activity.set(r.id, 'exited'); return }

        // F4.D — a STRUCTURED session states its mode (and the ones it can be set to) itself: it has no
        // footer to read, and what the protocol said outranks anything a screen could.
        const statedMode = o.backend.modeOf?.(r.id)
        {
          const choices = o.backend.modesOf?.(r.id)
          if (statedMode) modes.set(r.id, statedMode)
          if (choices && choices.length > 0) modeChoices.set(r.id, choices)
          const models = o.backend.modelsOf?.(r.id)
          if (models && models.options.length > 0) modelChoices.set(r.id, models)
        }

        const reading = adapter?.reading(r.id)
        // A backend that KNOWS the state (a structured session: the protocol's open turn) outranks the
        // transcript file's reading — the file only learns a turn's progress when a message is FINISHED,
        // so a 634 s Bash beating `tool_progress` read `waiting` for ten minutes (ADAPTER.ESSENTIALS-B).
        const statedNow = o.backend.activityOf?.(r.id)
        const readScreen = !adapter || !!statedNow || planScreen({
          reading,
          lastScreenMs: adapter.lastScreen(r.id),
          nowMs,
          forced: adapter.takeForced(r.id),
          screenApproval: adapter.screenApproval(r.id),
        })
        // The tail is read FIRST for a row only it can state, so the screen can be skipped when idle.
        let tailReading: TailReading | undefined
        let tailRead = false
        if (tailFeed && !reading && !statedNow) {
          tailReading = tailStateOf(harnessOf.get(r.id), await readChatTail(r))
          tailRead = true
          if (tailSkipsScreen({
            reading: tailReading,
            agreedSig: tailFeed.agreed(r.id),
            lastScreenMs: tailFeed.lastScreen(r.id),
            nowMs,
            forced: tailFeed.takeForced(r.id),
          })) {
            const kept = lastFrameFacts.get(r.id)
            if (kept?.mode && !statedMode) modes.set(r.id, kept.mode)
            if (kept) tails.set(r.id, kept.tail)
            const before = prevDigest.get(r.id)
            if (before !== undefined) nextDigest.set(r.id, before)
            activity.set(r.id, 'waiting')
            exact.add(r.id)
            corroborated.add(r.id)
            return
          }
        }
        if (!readScreen && reading) {
          // The harness said what the row is doing, and nothing on the screen can add to it now.
          const kept = lastFrameFacts.get(r.id)
          if (kept?.mode && !statedMode) modes.set(r.id, kept.mode)
          if (kept) tails.set(r.id, kept.tail)
          const before = prevDigest.get(r.id)
          if (before !== undefined) nextDigest.set(r.id, before)
          await readChatTail(r)
          activity.set(r.id, adapterActivity(reading, undefined))
          exact.add(r.id)
          corroborated.add(r.id)
          return
        }

        const frame = prefetched?.get(r.id) ?? await o.backend.capture(r.id, lines).catch(() => [] as string[])
        adapter?.screenRead(r.id, nowMs)
        if (tailRead) tailFeed?.screenRead(r.id, nowMs)
        // WHICH MODE the harness is in, read off the same frame the state came from — see
        // `mode-spec.ts`. `null` for a harness nobody has probed and for a frame with no footer yet,
        // and the row then simply carries none.
        // A structured session's rendered screen has no footer; what its protocol stated stands.
        if (statedMode === undefined) {
          const m = modeOf(frame, modeSpecFor(r.managed?.harness))
          const canonical = m ? canonicalOfTuiMode(m.id) : undefined
          if (m) modes.set(r.id, { id: m.id, label: m.label, ...(canonical ? { canonical } : {}) })
        }
        const frameDigest = digestFrame(frame)
        nextDigest.set(r.id, frameDigest)
        const output: OutputReading = { key: frameDigest, clockFree: digestFrame(withoutClocks(frame)), atMs: nowMs }
        nextOutput.set(r.id, output)
        if (outputMovedSince(prevOutput.get(r.id), output)) outputMoved.add(r.id)
        tails.set(r.id, anyGrant() ? frameTail(frame, TAIL_LINES).map(l => scrubTerminalLine(r.id, l)) : frameTail(frame, TAIL_LINES))
        if (adapter || tailFeed) {
          const mode = modes.get(r.id)
          lastFrameFacts.set(r.id, { ...(mode ? { mode } : {}), tail: tails.get(r.id) ?? [] })
        }

        const harness = harnessOf.get(r.id)
        if (!tailRead) await readChatTail(r)

        const rules = harness ? rulesFor(harness) : undefined
        // CORROBORATED: the harness said so itself. A `working` read from MOVEMENT ALONE, on a
        // harness that does print a working marker, is most likely a repaint — and that is what
        // made a row alternate between `working` and `needs you` continuously, with a notification
        // each time. A harness with NO marker has nothing better than movement, so its reading
        // stands. See `confirmActivities`.
        if (!rules?.working?.length || rules.working.some(re => re.test(frame.join('\n')))) {
          corroborated.add(r.id)
        }
        const before = prevDigest.get(r.id)
        if (backgroundWork({ frame, ...(rules ? { rules } : {}) })) background.add(r.id)
        // A5.4: a backend that KNOWS the state (an ACP agent states it) is believed over the frame.
        const stated = statedNow
        // The protocol's statement is EXACT: believed at once, both ways (no two-poll confirmation).
        if (stated) { corroborated.add(r.id); exact.add(r.id) }
        const screenState = stated ?? attentionOf({
          alive: true,
          lastActivityMs: b.lastActivityMs,
          nowMs,
          frame,
          frameDigest,
          ...(before !== undefined ? { prevDigest: before } : {}),
          ...(rules ? { rules } : {}),
        })
        // The harness's own statement, where there is one (flag on); a dialog only the screen can see
        // still wins over it, and is confirmed like any screen reading.
        let state = reading && !stated ? adapterActivity(reading, screenState) : screenState
        // A dialog only the screen shows keeps the screen being read until it is gone (see `planScreen`).
        if (reading && !stated) adapter?.setScreenApproval(r.id, screenState === 'waiting-approval' && !reading.attention)
        if (reading && !stated && !(screenState === 'waiting-approval' && !reading.attention)) {
          exact.add(r.id)
          corroborated.add(r.id)
        }
        if (tailRead && tailFeed) {
          if (tailReading) {
            const told = tailActivity(tailReading, screenState)
            state = told.state
            if (told.exact) { exact.add(r.id); corroborated.add(r.id) }
            // An idle tail the screen agreed with: the next polls may believe it without a capture.
            tailFeed.setAgreed(r.id, told.exact && told.state === 'waiting' ? tailReading.sig : undefined)
          } else {
            tailFeed.setAgreed(r.id, undefined)
          }
        }
        activity.set(r.id, state)
        // The dialog is kept from the frame that DECIDED the state, so the two can never describe
        // different moments — and it costs nothing extra, the frame is already here.
        const statedDialog = state === 'waiting-approval' ? o.backend.dialogOf?.(r.id) : undefined
        const tail = (): string[] => {
          const lines = approvalTail(frame, APPROVAL_LINES, markerReadOptions(harness))
          return anyGrant() ? lines.map(l => scrubTerminalLine(r.id, l)) : lines
        }
        if (statedDialog) {
          // The protocol STATES the question: show that, not the screen tail — a structured screen is
          // a log, and its tail still carried the previous question above the new options (live QA).
          const statedPromptRaw = o.backend.attentionOf?.(r.id)?.prompt
          const statedPrompt = statedPromptRaw ? dedupeRepeatedPrompt(statedPromptRaw) : statedPromptRaw
          // Drawn in the screen's own shape (the prompt, a blank, the numbered options), so the card
          // reads the prompt as the QUESTION — a lone line was folded away as "the session screen".
          const promptLines = statedPrompt ? [statedPrompt, '', ...statedDialog.map((l, i) => `${i + 1}. ${l}`)] : null
          approvals.set(r.id, promptLines ? (anyGrant() ? promptLines.map(l => scrubTerminalLine(r.id, l)) : promptLines) : tail())
          // F3.3 — which option is a FIELD is the protocol's statement too, never re-derived from a label.
          const statedOptions = o.backend.attentionOf?.(r.id)?.options
          const statedMulti = o.backend.attentionOf?.(r.id)?.multiSelect === true
          dialogOptions.set(r.id, statedDialog.map((label, i) => ({ number: i + 1, label: anyGrant() ? scrubTerminalLine(r.id, label) : label, selected: i === 0, ...(statedOptions?.[i]?.freeText ? { freeText: true } : {}), ...(statedMulti ? { checked: false } : {}) })))
          dialogSelect.set(r.id, 'numbered')
          dialogStated.add(r.id)
          // engine-api 1.13: the protocol says the question takes several options — the card keeps
          // the ticks itself and sends them as ONE answer (`choices`), nothing is pressed per tick.
          const statedAttention = o.backend.attentionOf?.(r.id)
          const statedStep = statedAttention?.step
          if (statedAttention?.multiSelect || statedStep) {
            dialogForm.set(r.id, {
              ...(statedAttention?.multiSelect ? { multi: true as const, together: true as const } : {}),
              ...(statedStep ? { position: { at: statedStep.at, of: statedStep.of } } : {}),
            })
          }
        } else if (state === 'waiting-approval') {
          approvals.set(r.id, tail())
          // Read from the SAME frame that decided the state, so what is offered and what the state
          // says can never describe different moments. Empty when the screen cannot be parsed with
          // confidence, which the UI reports rather than papering over.
          const dialog = readDialog(frame, markerReadOptions(harness))
          if (dialog.options.length > 0) dialogOptions.set(r.id, dialog.options)
          if (dialog.options.length > 0 && dialog.form) dialogForm.set(r.id, dialog.form)
          // From the SAME read as the options: how they are picked is a fact about this frame, and
          // deriving it again downstream is how a numberless dialog gets offered a digit.
          if (dialog.select) dialogSelect.set(r.id, dialog.select)
          if (dialog.kind === 'unreadable') dialogUnreadable.set(r.id, dialog.reason!)
        }
      })))
      markPhase(`poll: capture+chatTail x${reconciled.length} (concurrency ${CAPTURE_CONCURRENCY})`, captureStart)
      retainKeys(chatTailMemo, new Set(reconciled.filter(r => r.backend?.alive).map(r => r.id)))

      // The heartbeat: one write, one timestamp, every session the backend reports as ALIVE. See
      // `crash-group.ts` for why one shared timestamp is what makes the grouping exact.
      const aliveIds = backendSessions.filter(b => b.alive).map(b => b.id)
      if (!initial && o.touchSessions && nowMs - lastHeartbeatMs >= heartbeatMs) {
        lastHeartbeatMs = nowMs
        // Best effort, and never awaited into the poll's own failure path: a registry that cannot be
        // written costs the crash group, not the fleet on screen.
        await o.touchSessions(aliveIds, nowMs).catch(() => undefined)
      }

      // The exact conversation, written down while there is still a harness to ask. Only where it
      // would CHANGE the registry, so this is one write per session and not one per poll.
      const recordConvStart = performance.now()
      let recordConvWrites = 0
      if (!initial && o.recordConversation) {
        const isLiveRow = (id: string): boolean => panePidsRead ? panePidsRead.has(id) : backendSessions.some(b => b.id === id && b.alive)
        const owners = liveLinks(registry, isLiveRow)
        for (const m of registry) {
          const exact = harnessSessions.byManagedId.get(m.id)?.sessionId
          if (!exact || m.conversationId === exact) continue
          // Never take a conversation another LIVE row already drives: that is the other row's chat,
          // and moving it here is the cross-talk this guards. Keep the current link instead.
          if (!moveAllowed(m.id, exact, owners)) continue
          recordConvWrites++
          await o.recordConversation(m.id, exact, 'assigned', 'harness-session-file').catch(() => undefined)
        }
      }
      markPhase(`poll: recordConversation x${recordConvWrites}`, recordConvStart)

      // The pane pids, read ONCE for the two things below that need them: the per-process
      // conversation link, and the hardware sample further down. Two `tmux list-panes` calls a poll
      // for one answer is a second place for them to disagree about which pid is which row.
      const panePids = panePidsRead ?? new Map<string, number>()

      // The OTHER exact link: the conversation named by a file the harness's own process holds
      // OPEN (`HARNESS_PROCESS_TRANSCRIPTS` — agy's log, codex's rollout and thread lock, kimi's
      // session directory; see `agy-conversation.ts` and `process-transcript.ts` for why none of the
      // three has an assign flag or a session record to link by instead).
      //
      // Recorded as `assigned` rather than `observed`: this is the harness's own statement about
      // the conversation it created, read out of the process WE spawned into WE own's pane — not
      // the first-sighting claim below, which infers from time and directory and refuses on any
      // ambiguity. The content read is asked only of a row with NO link yet; the COLLISION check
      // below additionally sweeps `/proc/<pid>/fd` for every LIVE process of such a harness this
      // poll already knows about (not only our own unlinked rows — see its own comment), which costs
      // one extra sweep per already-linked live session of those harnesses too. Nothing at all on a
      // fleet without agy, codex or kimi: this whole block is a no-op there. kimi holds its files
      // only while writing, so this once-a-poll read mostly misses it; `sampleProcessLinks` below is
      // what catches it, run in bursts while kimi's transcript tree is being written.
      // Exclusive managed logs cannot collide even when three rows start in the same second/cwd.
      // Being exclusive, the log also MOVES a reopened/assigned link when the process goes on to
      // another conversation (`/new`) — see `relink-policy.ts`. A move that would put two live rows
      // on one conversation, or that two logs name at once, is refused.
      const managedLogLinked = new Set<string>()
      const isLive = (id: string): boolean => panePids?.has(id) ?? false
      let live = liveLinks(registry, isLive)
      if (!initial && o.recordConversation && o.readManagedConversation) {
        const managedFound: Array<[ManagedSession, string]> = []
        for (const m of registry) {
          if (linkDecision(m, 'managed-log') === 'keep') continue
          const found = await o.readManagedConversation(m.harness, m.id).catch(() => null)
          if (!found) continue
          managedLogLinked.add(m.id)
          if (found !== m.conversationId) managedFound.push([m, found])
        }
        const movesTo = new Map<string, number>()
        for (const [m, found] of managedFound) if (m.conversationId) movesTo.set(found, (movesTo.get(found) ?? 0) + 1)
        for (const [m, found] of managedFound) {
          if (m.conversationId && !moveAllowed(m.id, found, live, movesTo.get(found))) continue
          try {
            await o.recordConversation(m.id, found, 'assigned', 'process-log')
            await o.rekeyRole?.(m.id, found)
            // The fallback below must not overwrite the newer managed log with an old open DB.
            m.conversationId = found
            m.conversationLinkVia = 'process-log'
          } catch { /* retry next poll */ }
        }
        // The moves above changed which live row drives what; the route below guards against that.
        live = liveLinks(registry, isLive)
      }
      const procLinkStart = performance.now()
      let procLinkWrites = 0
      if (!initial && o.recordConversation && o.readProcessConversation) {
        // THE COLLISION GUARD, resolved BEFORE any content is trusted — see `agyLogCollisions`'s and
        // `holderCollisions`' own headers for what was actually measured. agy names its log by
        // SECOND, so two live processes of such a harness — anywhere on this machine, not only
        // among our own unlinked rows, because the process that collides with ours need not be one
        // agentop started — can hold the identical file open, and the file's content then cannot be
        // attributed to either of them. Every candidate pid's log is resolved once, up front, so the
        // read below never has to guess which pid a line belongs to. For codex and kimi the
        // identity compared is the CONVERSATION the path names: two panes running `codex resume` on
        // one thread both hold its rollout, and neither may be linked from it.
        const logByPid = new Map<string, ProcessTranscriptFile | null>()
        const harnessOfPid = new Map<string, HarnessId>()
        if (o.resolveProcessLog) {
          const candidates = new Map<string, HarnessId>()
          for (const p of processes) {
            if (p.pid !== undefined && HARNESS_PROCESS_TRANSCRIPTS[p.harness]) {
              candidates.set(String(p.pid), p.harness)
            }
          }
          // Belt and braces: a row's own pane pid, in case `scanProcesses` (a `/proc` scan matched
          // by command line) missed one that tmux's own bookkeeping still knows about.
          for (const m of registry) {
            if (!HARNESS_PROCESS_TRANSCRIPTS[m.harness]) continue
            const pid = panePids?.get(m.id)
            if (pid !== undefined) candidates.set(String(pid), m.harness)
          }
          await Promise.all([...candidates].map(async ([pidKey, harness]) => {
            harnessOfPid.set(pidKey, harness)
            logByPid.set(pidKey, await o.resolveProcessLog!(harness, Number(pidKey)).catch(() => null))
          }))
        }
        // Keyed by the HOLDER, never by the pid asked about: `scanProcesses` reports a codex's node
        // shim and its native binary as two processes, and both resolve to the one rollout the binary
        // holds — keyed by the asked pid, every codex would collide with itself. See
        // `holderCollisions`.
        const keyByHolder = new Map<number, string | null>()
        for (const [pidKey, resolved] of logByPid) {
          if (resolved) keyByHolder.set(resolved.holder, collisionKey(harnessOfPid.get(pidKey)!, resolved))
        }
        const collidedHolders = holderCollisions(keyByHolder)

        for (const m of registry) {
          if (!HARNESS_PROCESS_TRANSCRIPTS[m.harness] || managedLogLinked.has(m.id)) continue
          // A link is not final: the SAME process can go on to create another conversation (agy
          // after a model switch, a /clear, a resume; codex/kimi after /new), and the pane then shows
          // answers the old link never will — the web chat sat on "delivered, not read" while the
          // terminal answered. So a linked row keeps being asked and a DIFFERENT id re-links it —
          // a row linked by an id we handed the CLI (a reopen) only when this file is exclusive to
          // its process (`relink-policy.ts`), and never onto a conversation another live row drives.
          const decision = linkDecision(m, 'process-file')
          if (decision === 'keep') continue
          const relink = decision === 'follow'
          const pid = panePids?.get(m.id)
          if (!pid) continue
          // REFUSE rather than read a log another live process also has open — see the header
          // above. Left unlinked exactly as a pid with no log at all is: the next poll re-resolves,
          // so a collision that clears (one process ends) is retried, never permanently refused.
          const known = logByPid.get(String(pid))
          if (known && collidedHolders.has(known.holder)) continue
          const linked = await linkProcessConversation({
            id: m.id, harness: m.harness, pid,
            ...(logByPid.has(String(pid)) ? { knownLog: known ?? null } : {}),
            readProcessConversation: relink
              ? async (h, p, k) => {
                const f = await o.readProcessConversation!(h, p, k)
                return f && f !== m.conversationId && moveAllowed(m.id, f, live) ? f : null
              }
              : o.readProcessConversation,
            recordConversation: o.recordConversation,
          })
          if (linked) procLinkWrites++
        }
      }
      // opencode's link: one `opencode.db` for every session leaves no open file that names one, so
      // `scanProcesses` reads opencode's own log instead (`opencode-run-link.ts`: the run that started in
      // this pane's cwd at this process's start time, refusing every ambiguity) and stamps the process's
      // `sessionId`. A managed row takes the id its PANE process reports. It is the harness's own
      // statement about the session it is driving, so it is recorded like the process-log route
      // (`assigned`, `process-log`), follows `/new` the same way, and never moves a row onto a
      // conversation another live row drives.
      if (!initial && o.recordConversation) {
        const scanned = new Map<number, string>()
        // A 2.x TUI with several tabs reports one record per tab under ONE pid (`expandOpencodeTabs`): that pane
        // drives no single conversation, so it links to none — never to whichever tab happened to be listed last.
        const several = new Set<number>()
        // MAC.OPENCODE-MUDO: a tabs-derived id (`HarnessProcess.sessionFrom`) is keyed by DIRECTORY — a sibling TUI's
        // tab, or a dead TUI's leftover, reads exactly like this pane's own. It may FILL a row that has no
        // conversation yet; it never MOVES one, or a leader in a shared workspace is re-pointed at another session
        // (its chat, composer and reopen then act on the wrong conversation, or on none).
        const fromTabs = new Set<number>()
        for (const p of processes) {
          if (!SCAN_LINKED.has(p.harness) || !p.sessionId || p.pid === undefined) continue
          const held = scanned.get(p.pid)
          if (held !== undefined && held !== p.sessionId) several.add(p.pid)
          scanned.set(p.pid, p.sessionId)
          if (p.sessionFrom === 'tabs') fromTabs.add(p.pid)
        }
        for (const pid of several) scanned.delete(pid)
        for (const m of registry) {
          if (!SCAN_LINKED.has(m.harness)) continue
          const pid = panePids?.get(m.id)
          const found = pid === undefined ? undefined : scanned.get(pid)
          if (!found || found === m.conversationId) continue
          if (m.conversationId && fromTabs.has(pid!)) continue
          if (m.conversationId && !moveAllowed(m.id, found, live)) continue
          try {
            await o.recordConversation(m.id, found, 'assigned', 'process-log')
            await o.rekeyRole?.(m.id, found)
            procLinkWrites++
          } catch { /* retry next poll */ }
        }
      }
      markPhase(`poll: processConversation x${procLinkWrites}`, procLinkStart)

      // THE POST-MORTEM LINK. The block above can only name a conversation while the process is
      // ALIVE (it reads `/proc/<pid>/fd`), so a session that ended before that read landed kept
      // `conversationId: null` forever — no chat, and "cannot be reopened" — although the log it
      // left behind says which conversation it made. See `conversationFromSpawnWindow`.
      const afterStart = performance.now()
      let afterWrites = 0
      if (!initial && o.recordConversation && o.readSpawnWindowConversation) {
        let budget = AFTER_THE_FACT_PER_POLL
        const taken = new Set(registry.map(m => m.conversationId).filter((v): v is string => Boolean(v)))
        for (const m of registry) {
          if (budget <= 0) break
          if (m.conversationId || !HARNESS_PROCESS_TRANSCRIPTS[m.harness]?.afterTheFact) continue
          const spawnedMs = Date.parse(m.createdAt)
          if (!Number.isFinite(spawnedMs)) continue
          const alive = panePids?.get(m.id) !== undefined
          // A live row gets the ordinary read (and its collision guard) first.
          if (alive && nowMs - spawnedMs < AFTER_THE_FACT_LIVE_AFTER_MS) continue
          const last = afterTheFactTried.get(m.id)
          if (last !== undefined && (!alive || nowMs - last < AFTER_THE_FACT_RETRY_MS)) continue
          afterTheFactTried.set(m.id, nowMs)
          budget--
          const found = await o.readSpawnWindowConversation({
            harness: m.harness,
            cwd: m.cwd,
            spawnedMs,
            rivalSpawnsMs: registry
              .filter(r => r.id !== m.id && r.harness === m.harness && r.cwd === m.cwd)
              .map(r => Date.parse(r.createdAt))
              .filter(Number.isFinite),
            taken,
          }).catch(() => null)
          if (!found) continue
          try {
            await o.recordConversation(m.id, found, 'assigned', 'first-sighting')
            await o.rekeyRole?.(m.id, found)
            taken.add(found)
            afterWrites++
          } catch {
            afterTheFactTried.delete(m.id) // the write failed, not the read: try again next poll
          }
        }
      }
      markPhase(`poll: afterTheFactConversation x${afterWrites}`, afterStart)

      // The conversation link for the harnesses no `assignId` can be given (codex, kimi,
      // antigravity, gemini): claimed ONCE, at first sighting, and refused on any ambiguity. Written
      // through the same `recordConversation` as the exact link above, because a second path to one
      // field is a second place for the two to disagree. See `task-attribution.ts` — rows already
      // carrying a link are skipped there, so this too writes once per session, not once per poll.
      const claimStart = performance.now()
      let claimWrites = 0
      if (!initial && o.recordConversation) {
        const plan = planFirstSightingClaims({
          rows: registry.map(m => ({
            id: m.id,
            harness: m.harness,
            cwd: m.cwd,
            spawnedMs: Date.parse(m.createdAt) || 0,
            ...(m.conversationId ? { conversationId: m.conversationId } : {}),
          })),
          candidates: conversations.map(c => ({
            sessionId: c.sessionId,
            harness: c.harness,
            cwd: c.cwd,
            startedMs: c.startedMs,
          })),
          claimed: new Set(
            registry.map(m => m.conversationId).filter((v): v is string => Boolean(v)),
          ),
        })
        for (const claim of plan.claims) {
          claimWrites++
          await o.recordConversation(claim.rowId, claim.sessionId, 'observed', 'first-sighting').catch(() => undefined)
        }
      }
      markPhase(`poll: firstSightingClaims x${claimWrites}`, claimStart)

      // The `/rename` name, captured WHILE there is still a harness file to read it from, so the
      // title outlives the process. Only a name a PERSON typed (`chosenName` drops the harness's own
      // invented `agentistics-77`), and only when it CHANGED — one write per rename, never per poll.
      const recordNameStart = performance.now()
      let recordNameWrites = 0
      if (!initial && o.recordHarnessName) {
        for (const m of registry) {
          const file = harnessSessions.byManagedId.get(m.id)
          const name = chosenName(file)
          if (!name || (m.harnessName === name && m.harnessNameSince === file?.nameSince)) continue
          recordNameWrites++
          await o.recordHarnessName(m.id, name, file?.nameSince).catch(() => undefined)
        }
      }
      markPhase(`poll: recordHarnessName x${recordNameWrites}`, recordNameStart)

      // Decided against the BACKEND's own list rather than the reconciled statuses, because that is
      // the question: a row the backend has never heard of is one the machine took.
      const backendIds = new Set(backendSessions.map(b => b.id))
      const fell = planCrashGroup({ entries: registry, backendIds, now: nowMs })

      const canReadProc = await procAvailable()
      const sessionHardware = new Map<string, { pid?: number; cpuPercent?: number | null; rssBytes?: number | null }>()
      const procStatStart = performance.now()
      if (canReadProc) {
        const seenPids = new Set<number>()
        for (const r of reconciled) {
          // Only a row with a LIVING command has a process to measure. An exited or lost row used to
          // fall through to the `processes` lookup below, whose directory match then handed it the pid
          // of whichever assistant was running in or around that folder — measured on a real machine:
          // 236 exited rows wearing one live claude's pid, re-attributed every poll as processes came
          // and went, so every fleet push re-sent hundreds of rows whose only "change" was a stranger's
          // memory figure (F1.2b).
          if (!r.backend?.alive) continue
          const own = harnessSessions.byManagedId.get(r.id)
          const harness = r.managed?.harness
          const cwd = r.managed?.cwd
          // A harness record whose process is KNOWN dead (`alive === false`) names no pid worth
          // sampling: hundreds of them pile up (the harness never removes a dead process's file), and
          // each cost two failed /proc reads on every poll.
          const ownPid = own && own.alive !== false ? own.pid : undefined
          const paneOwn = panePids?.get(r.id)
          const liveProc = ownPid !== undefined || paneOwn !== undefined ? undefined : processes.find(
            p =>
              p.sessionId === r.id ||
              (Boolean(harness) &&
                Boolean(cwd) &&
                p.harness === harness &&
                (p.cwd === cwd || p.cwd.startsWith(cwd! + '/') || cwd!.startsWith(p.cwd + '/'))),
          )
          const pid = ownPid ?? paneOwn ?? liveProc?.pid
          if (pid && Number.isFinite(pid) && pid > 0) {
            const currStat = await readProcStat(pid, nowMs)
            const rssBytes = await readProcRss(pid)
            let cpuPercent: number | null = null
            if (currStat) {
              const prevStat = prevProcStats.get(pid)
              cpuPercent = calculateProcCpu(prevStat, currStat)
              prevProcStats.set(pid, currStat)
              seenPids.add(pid)
            }
            sessionHardware.set(r.id, { pid, cpuPercent, rssBytes })
          }
        }
        // A pid not sampled this poll is a process that is gone (or a session no longer listed);
        // without this every pid the fleet ever had stayed in the map for the life of the server.
        retainKeys(prevProcStats, seenPids)
      }
      if (canReadProc) markPhase(`poll: procStat+procRss x${reconciled.length} (sequential)`, procStatStart)

      // Confirm the raw readings before anything downstream sees them: the count, the sort, the bell
      // and the TUI all read `activity`, so confirming here is the one place that makes every surface
      // honest at once. A needs-you state must hold for two polls to be believed; a return to work is
      // believed immediately (see `attention-confirm.ts`). The dialog/approval frames captured above
      // are keyed to the RAW `waiting-approval` reading and only reach a row once its CONFIRMED state
      // is `waiting-approval` too — `buildSessionViews` gates them on `activity`.
      const confirm = confirmActivities(confirmMemory, activity, corroborated, exact)
      confirmMemory = confirm.memory
      const confirmedActivity = confirm.activities

      // Rows that could be offered a reopen from their EXACT link — not running, holding a recorded
      // id. `findExactLinks` asks only about ids the store does not carry, and memoizes.
      const exactLinksOnDisk = o.findExactLinks
        ? await o.findExactLinks(
          reconciled
            .filter(r => r.managed && (r.managed.endedAt || r.status === 'lost' || r.status === 'exited'))
            .map(r => ({
              ...(r.managed!.harness ? { harness: r.managed!.harness } : {}),
              ...(r.managed!.cwd ? { cwd: r.managed!.cwd } : {}),
              ...(r.managed!.conversationId ? { conversationId: r.managed!.conversationId } : {}),
            })),
          conversations,
        ).catch(() => new Set<string>())
        : undefined

      // F2.0b — which of them run over their harness's protocol right now (cheap, in-memory).
      const structured = new Set<string>()
      if (o.backend.isStructured) for (const r of reconciled) if (o.backend.isStructured(r.id)) structured.add(r.id)
      const structuredUsage = new Map<string, { contextTokens?: number; contextWindow?: number }>()
      const structuredTitles = new Map<string, string>()
      for (const r of reconciled) {
        const usage = o.backend.usageOf?.(r.id)
        if (usage && (usage.contextTokens !== undefined || usage.contextWindow !== undefined)) structuredUsage.set(r.id, usage)
        const title = o.backend.titleOf?.(r.id)
        // A protocol's title is generated from the conversation.
        if (title) structuredTitles.set(r.id, redactPackStrings(title, await packChecker()))
      }

      // OPENCODE.RESTO — an EXTERNAL opencode (a TUI opened by hand) states its activity from opencode.db: exact, so
      // its row reads working / waiting before anyone takes it over. Harnesses with no such store reading stay unknown.
      const externalActivity = new Map<string, SessionActivity>()
      const v2 = processes.some(p => p.harness === 'opencode' && p.sessionId) ? await import('./opencode-v2-io').then(m => m.isOpencodeV2Now() ? m : null).catch(() => null) : null
      for (const p of processes) {
        if (p.harness !== 'opencode' || !p.sessionId || externalActivity.has(p.sessionId)) continue
        // 2.x: the service says whether a turn runs; the 1.x tables are frozen there and are never read.
        const a = v2 ? await (await import('./opencode-v2-api')).opencodeV2Activity(p.sessionId, v2.opencodeV2Io()).catch(() => null) : readOpencodeActivity(opencodeDbPath(), p.sessionId)
        if (a) externalActivity.set(p.sessionId, a)
      }

      // ONE process listing per tick for the whole fleet (shared with the stalled-worker alert).
      const heavyLocks = new Map<string, 'waiting' | 'holding'>()
      for (const [id, st] of (await o.heavyLocks?.().catch(() => null)) ?? []) heavyLocks.set(id, st)

      const sessions = buildSessionViews({
        reconciled,
        ...(externalActivity.size > 0 ? { externalActivity } : {}),
        ...(exactLinksOnDisk ? { exactLinksOnDisk } : {}),
        activity: confirmedActivity,
        background,
        tails,
        chatTails,
        ...(heavyLocks.size > 0 ? { heavyLocks } : {}),
        ...(outputMoved.size > 0 ? { outputMoved } : {}),
        approvals,
        modes,
        modeChoices,
        modelChoices,
        ...(structured.size > 0 ? { structured } : {}),
        dialogOptions,
        dialogForm,
        dialogSelect,
        dialogStated,
        dialogUnreadable,
        processes,
        conversations,
        harnessSessions,
        sessionHardware,
        ...(structuredUsage.size > 0 ? { structuredUsage } : {}),
        ...(structuredTitles.size > 0 ? { structuredTitles } : {}),
        ...(fell ? { fell: new Set(fell.entries.map(e => e.id)) } : {}),
        ...(accountRegistry ? { accounts: accountRegistry } : {}),
      })
      const rang = bellTransitions(prevActivity, sessions)

      prevDigest = nextDigest
      prevOutput = nextOutput
      tailFeed?.retain(new Set(nextDigest.keys()))
      for (const id of [...lastFrameFacts.keys()]) if (!nextDigest.has(id)) lastFrameFacts.delete(id)
      prevActivity = new Map(
        sessions
          // A turn waiting on its workers is not remembered as `waiting`, so the bell rings when the
          // last worker stops and the same turn becomes the owner's.
          .filter((s): s is SessionView & { activity: SessionActivity } => s.activity !== undefined && !asksNoOne(s))
          .map(s => [s.id, s.activity]),
      )

      const snap: SessionSnapshot = {
        sessions, attention: attentionCount(sessions), rang, polledAtMs: nowMs,
        ...(fell ? { fell } : {}),
      }
      last = snap
      bootComplete = true
      if (initial) markInitialSnapshot(snap)
      if (o.initialSessionLimit !== undefined && (initial || !loggedFull)) {
        console.log(`[boot-fleet] ${initial ? 'recent' : 'history'}: ${sessions.length} rows in ${Math.round(performance.now() - started)} ms`)
        if (!initial) loggedFull = true
      }
      return snap
    } catch (e) {
      // A failed poll keeps the previous answer and SAYS the refresh failed. Returning an empty
      // list would report every running session as gone the moment tmux hiccups.
      const message = e instanceof Error ? e.message : String(e)
      const failed: SessionSnapshot = {
        sessions: last?.sessions ?? [],
        attention: last?.attention ?? 0,
        rang: [],
        polledAtMs: nowMs,
        // Carried with the rest of the previous answer: the crash group is a fact about the same
        // sessions this snapshot is still showing, and dropping it would make the offer to reopen
        // them blink out on exactly the tick that already told the user something went wrong.
        ...(last?.fell ? { fell: last.fell } : {}),
        unavailable: `could not refresh sessions: ${message}`,
      }
      if (last && isInitialSnapshot(last)) markInitialSnapshot(failed)
      return failed
    }
  }

  return { poll }
}
