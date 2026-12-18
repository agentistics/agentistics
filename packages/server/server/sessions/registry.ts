/**
 * registry.ts — the product's own record of the sessions it started.
 *
 * The BACKEND is authoritative about what exists; this file is authoritative about what those
 * sessions MEAN (which harness, which model, the user's label and note). `reconcileSessions` puts
 * the two together, and neither is allowed to delete the other's facts.
 *
 * Reads never throw: a corrupt or absent file yields an empty registry, because a control center
 * that cannot start because of a bad JSON file is worse than one that has forgotten some labels.
 *
 * The store is bound to a path by `createSessionRegistry`, the same shape `createLocalTagStore`
 * uses — so a test points it at a temp directory and exercises the real filesystem. It follows the
 * same durability rules that file established (`tags-local-store.ts`):
 *  - writes go to `<file>.tmp` and are then renamed over the target, so a crash mid-write leaves
 *    either the old file or the new one — never a truncated one, which `read()` would otherwise
 *    parse-fail on. That matters more here than it sounds: `read()` is deliberately NOT serialized
 *    against writes (see `enqueue` below), so a concurrent reader can observe a file mid-write —
 *    a truncated read that falls back to `[]` is exactly how a corrupt-looking registry made every
 *    running session `unregistered` at once (session-ref.ts's docstring);
 *  - a corrupt file is never overwritten in place: its bytes are moved aside to `<file>.corrupt-*`
 *    before the next write, so a parse failure degrades to "no sessions" instead of erasing them;
 *  - a mutation that changes nothing (`remove` of an id that was never there) does not write at all.
 */

import { appendNotice, QUEUE_MAX_PER_SESSION, sanitizeQueuedNotices } from './notice-queue'
import { mkdir, readFile, rename, stat } from 'node:fs/promises'
import { alertQuarantined, durableWrite, emptiesExistingLedger, readLastGood, recoverVanished, refreshLastGood, sweepStaleDurableTmps } from '../durable-file'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { MANAGED_SESSIONS_FILE } from '../config'
import { CONVERSATION_LINK_REASONS as LINK_REASONS, KILL_END_REASONS, sanitizePromptOrigin, type ConversationLinkReason, type KillEndReason } from '@agentistics/core'
import type { ManagedSession, RetireRequest } from './types'
import { orphanEntryOf } from './orphan-worker-notice'
import { withFileLock } from './file-lock'
import { RefusalLog } from './refusal-log'
import { withIdentityPreferences } from './session-identity-prefs'
import { isServerProcess } from './shared-snapshot'
import { HoldError, observeHoldNow } from './hold-guard'
import type { HoldObservation } from './retire-plan'

export { HoldError }

/**
 * A short, lowercase id that is safe as a tmux session name.
 *
 * tmux parses `.` and `:` as target separators (`session:window.pane`), so an id containing either
 * would make `-t agentop-<id>` address something else — hex from a UUID contains neither.
 */
export function newSessionId(): string {
  return randomUUID().replace(/-/g, '').slice(0, 10)
}

/**
 * The fields a session's registry entry can be amended with after it exists.
 *
 * Named rather than inlined because it was written out at every call site and they had already
 * drifted: adding a field to the store meant finding each copy, and the one that was missed failed
 * as a type error at best and a silently dropped write at worst.
 */
/**
 * What `linkConversation` did: linked; refused because another row owns the conversation (`heldBy`);
 * refused because the cross-process lock was not really held (`contended` — the caller retries on the
 * next poll); or no such row.
 */
export type LinkOutcome = { ok: true } | { ok: false; heldBy?: string; contended?: true }

/**
 * The links that say EXACTLY which conversation a row drives (CROSSBIND): the id agentop handed the
 * CLI (`assigned-id`, `resumed-id`), the id the protocol stated (`protocol-stated`), and the harness's
 * own statement read out of the process we spawned (`process-log`, `harness-session-file`). A
 * first-sighting claim (time + directory) is an inference and owns nothing. A row with no recorded
 * reason reads by the legacy field, as `conversationLinkOf` does: `observed` is a first sighting,
 * anything else an assigned id.
 */
const EXACT_LINKS: ReadonlySet<ConversationLinkReason> = new Set<ConversationLinkReason>([
  'assigned-id', 'resumed-id', 'protocol-stated', 'process-log', 'harness-session-file',
])
function exactLink(s: ManagedSession): boolean {
  if (s.conversationLinkVia) return EXACT_LINKS.has(s.conversationLinkVia)
  return s.conversationLink !== 'observed'
}

/**
 * PURE (CROSSBIND). The OTHER row that owns `conversationId`, so that `id` may not be linked to it.
 *
 * An owner is any row carrying the conversation through an EXACT link (`EXACT_LINKS`) that is not
 * known to be over. Over means one of exactly three things: it has an `endedAt` (finished, or a
 * reopen's retired predecessor — that pair is one chat, not two); the caller VERIFIED its backend is
 * gone (`notRunning`, from tmux/the process list); or it is the row the caller is retiring. A
 * heartbeat's age is NEVER one of them: `lastSeenMs` is a poller's timestamp, and a stalled or stopped
 * poller would otherwise hand a live session's conversation to a second row. Measured 2026-10-17: two
 * sessions in one folder each showed the other's conversation.
 */
export function conversationOwnedElsewhere(
  list: readonly ManagedSession[],
  id: string,
  conversationId: string,
  opts: { notRunning?: ReadonlySet<string> } = {},
): ManagedSession | null {
  return list.find(s => s.id !== id && s.conversationId === conversationId && !s.endedAt
    && !opts.notRunning?.has(s.id) && exactLink(s)) ?? null
}

/** Refusals already logged for this process — the poller retries every 5 s. */
const warnedRefusals = new RefusalLog()

export interface SessionPatch {
  provisionFallback?: import('./types').ProvisionFallback
  spawnConfiguration?: import('./spawn-configuration').SpawnConfiguration
  leader?: boolean
  /** Last confirmed handoff prompt delivery (manual or automatic). */
  handoffRequestedAt?: string
  handoffHintLevel?: number
  handoffHintTokens?: number
  handoffTo?: string
  supersedes?: string | null
  handoffFrom?: string
  handoffSeq?: number
  handoffRelayClosing?: string
  handoffRelayedAt?: string
  /** `null` clears it (registry patch rule). */
  handoffRelayAwaiting?: boolean | null
  handoffBaseTokens?: number
  /** The permission mode the chip last SET (`chip-mode-record.ts`): a reopen restores it, not the start mode. */
  mode?: import('@agentistics/core').CanonicalMode
  /** The model a live switch was ACCEPTED for (`model-record.ts`): a reopen or relaunch asks for it, not the start model. */
  model?: string
  /** Written alongside `model` by a live switch — see `ManagedSession.modelAt`. */
  modelAt?: string
  label?: string
  /** Written alongside `label`, never on its own — see `ManagedSession.labelSince`. */
  labelSince?: number
  /** See `ManagedSession.renameSent`. `null` clears it (the harness half did not land). */
  renameSent?: string | null
  note?: string
  task?: string | null
  /** See `ManagedSession.taskId`. `null` clears a filing refused by the board after spawn. */
  taskId?: string | null
  /**
   * See `ManagedSession.subtaskId`. `null` CLEARS it, which is what moving a session from a subtask
   * back to its task is: leaving the old value behind would keep drawing the row under a subtask it
   * was explicitly moved out of.
   */
  subtaskId?: string | null
  /** See `ManagedSession.pendingContext`. `null` clears it once the first real prompt carried it. */
  pendingContext?: string | null
  attemptId?: string
  /** The team link (`team-links.ts`). `null` clears it: the row moves to the root (no leader). */
  parentSessionId?: string | null
  parentConversationId?: string | null
  endedAt?: string | null
  /** See `ManagedSession.endReason`. `null` clears it. */
  endReason?: KillEndReason | null
  conversationId?: string
  /** See `ManagedSession.conversationLink`. Written beside `conversationId`, never on its own. */
  conversationLink?: 'assigned' | 'observed'
  /** See `ManagedSession.conversationLinkVia`. Written beside `conversationLink`. */
  conversationLinkVia?: ConversationLinkReason
  /** The harness's own `/rename` name, persisted so the title survives the process — see
   *  `ManagedSession.harnessName`. Written by the poller only when it CHANGES, one write per rename. */
  harnessName?: string
  /** Written alongside `harnessName`, never on its own — see `ManagedSession.harnessNameSince`. */
  harnessNameSince?: number
  /** See `ManagedSession.lastMessage`. `null` clears it. */
  lastMessage?: { at: string; from?: string; kind?: string } | null
  /** See `ManagedSession.structuredDriver`. */
  structuredDriver?: string
  /** See `ManagedSession.away`. `null` clears it (a session switched back off). */
  away?: true | null
  /** See `ManagedSession.retire`. `null` clears it (carried out or cancelled). */
  retire?: RetireRequest | null
  /** See `ManagedSession.orphanNotice`. `null` clears it (the worker ended or was adopted). */
  orphanNotice?: import('./orphan-worker-notice').OrphanEntry | null
}

export interface SessionRegistry {
  read(): Promise<ManagedSession[]>
  add(session: ManagedSession): Promise<void>
  /**
   * Take back records the caller found unregistered. Unlike `add` it RE-READS inside the lock and
   * never replaces: an id already present keeps every field it has (label, task, createdAt, …) and
   * only gains fields it lacks. The caller's snapshot may be seconds stale — a row registered since
   * must not be overwritten by an unlabelled reconstruction of itself.
   */
  adopt(records: readonly ManagedSession[]): Promise<void>
  remove(id: string): Promise<void>
  /** False when no session carries that id — never a silent success. */
  patch(id: string, patch: SessionPatch): Promise<boolean>
  /** Append a held notice (`notice-queue.ts`). False when the row is unknown. */
  queueNotice(id: string, notice: { header: string; body: string }): Promise<boolean>
  dropNotices(qids: ReadonlySet<string>): Promise<void>
  /** The same patch on every id given, in ONE read-modify-write. Returns how many rows matched. */
  patchMany(ids: readonly string[], patch: SessionPatch): Promise<number>
  /**
   * Link a row to a conversation — REFUSED (`{ ok: false, heldBy }`) when another row already owns it
   * (`conversationOwnedElsewhere`), decided inside the lock so two writers cannot both win — and
   * REFUSED (`contended`) when that lock could not really be taken, because a check run without it is
   * not one. `notRunning` = rows the caller verified have no backend (they own nothing).
   */
  link(id: string, patch: SessionPatch & { conversationId: string }, opts?: { notRunning?: ReadonlySet<string> }): Promise<LinkOutcome>
  /**
   * Stamp `lastSeenMs` on every id given, in ONE write — the poller's heartbeat.
   *
   * One write is not an optimization, it is what makes `crash-group.ts` exact: every session alive at
   * this moment gets the SAME timestamp, so sessions that later fall together are identifiable by
   * equality rather than by a tolerance. `patch` in a loop would rewrite the file once per session
   * and stamp each with a slightly different clock.
   *
   * Returns the number stamped. Nothing is written when no id matches — a heartbeat on an empty
   * fleet must not touch the file every minute forever.
   */
  touch(ids: readonly string[], atMs: number): Promise<number>
}

/**
 * Keep only entries shaped enough to be used safely downstream. `resolveSessionRef` calls
 * `s.id.startsWith(...)` and reads `s.label` on every candidate — a hand-edited file holding, say,
 * `[{"foo":1}]` would otherwise throw a `TypeError` deep in a pure function and take the whole CLI
 * down with it, defeating the "reads never throw" guarantee above. The optional fields are trusted
 * once the three load-bearing ones check out; a malformed one of THOSE drops the whole entry rather
 * than inventing a fake id, cwd or harness for it.
 */
function sanitize(raw: unknown): ManagedSession | null {
  if (!raw || typeof raw !== 'object') return null
  const s = raw as Record<string, unknown>
  if (typeof s.id !== 'string' || !s.id) return null
  if (typeof s.harness !== 'string' || !s.harness) return null
  if (typeof s.cwd !== 'string' || !s.cwd) return null
  return {
    id: s.id,
    harness: s.harness as ManagedSession['harness'],
    cwd: s.cwd,
    createdAt: typeof s.createdAt === 'string' ? s.createdAt : new Date().toISOString(),
    ...(s.spawnConfiguration && typeof s.spawnConfiguration === 'object' && typeof (s.spawnConfiguration as Record<string, unknown>).ready === 'boolean' && Array.isArray((s.spawnConfiguration as Record<string, unknown>).applied) && Array.isArray((s.spawnConfiguration as Record<string, unknown>).pending) ? { spawnConfiguration: s.spawnConfiguration as ManagedSession['spawnConfiguration'] } : {}),
    ...(typeof s.mode === 'string' && ['default', 'accept-edits', 'plan', 'no-questions'].includes(s.mode) ? { mode: s.mode as ManagedSession['mode'] } : {}),
    ...(typeof s.model === 'string' ? { model: s.model } : {}),
    ...(typeof s.modelAt === 'string' ? { modelAt: s.modelAt } : {}),
    ...(typeof s.effort === 'string' ? { effort: s.effort } : {}),
    ...(s.leader === true ? { leader: true } : {}),
    ...(typeof s.handoffHintLevel === 'number' && Number.isInteger(s.handoffHintLevel) && s.handoffHintLevel >= 0
      ? { handoffHintLevel: s.handoffHintLevel } : {}),
    ...(typeof s.handoffHintTokens === 'number' && Number.isFinite(s.handoffHintTokens) && s.handoffHintTokens >= 0
      ? { handoffHintTokens: s.handoffHintTokens } : {}),
    ...(typeof s.handoffRequestedAt === 'string' && Number.isFinite(Date.parse(s.handoffRequestedAt)) ? { handoffRequestedAt: s.handoffRequestedAt } : {}),
    ...(typeof s.handoffTo === 'string' && s.handoffTo ? { handoffTo: s.handoffTo } : {}),
    ...(typeof s.handoffFrom === 'string' && s.handoffFrom ? { handoffFrom: s.handoffFrom } : {}),
    ...(typeof s.handoffSeq === 'number' && Number.isInteger(s.handoffSeq) && s.handoffSeq >= 2 ? { handoffSeq: s.handoffSeq } : {}),
    ...(typeof s.handoffRelayedAt === 'string' && s.handoffRelayedAt ? { handoffRelayedAt: s.handoffRelayedAt } : {}),
    ...(typeof s.handoffRelayClosing === 'string' && s.handoffRelayClosing ? { handoffRelayClosing: s.handoffRelayClosing } : {}),
    ...(s.handoffRelayAwaiting === true ? { handoffRelayAwaiting: true } : {}),
    ...(typeof s.handoffBaseTokens === 'number' && Number.isFinite(s.handoffBaseTokens) && s.handoffBaseTokens > 0
      ? { handoffBaseTokens: s.handoffBaseTokens } : {}),
    ...(typeof s.label === 'string' ? { label: s.label } : {}),
    ...(typeof s.labelSince === 'number' && Number.isFinite(s.labelSince)
      ? { labelSince: s.labelSince }
      : {}),
    ...(typeof s.renameSent === 'string' && s.renameSent ? { renameSent: s.renameSent } : {}),
    ...(typeof s.note === 'string' ? { note: s.note } : {}),
    ...(typeof s.task === 'string' ? { task: s.task } : {}),
    ...(typeof s.taskId === 'string' ? { taskId: s.taskId } : {}),
    // A field missing HERE is read back as absent however correctly it was written — the same
    // silent drop `conversationId` suffered above, and `TaskPatch` suffered for `shared`.
    ...(typeof s.subtaskId === 'string' ? { subtaskId: s.subtaskId } : {}),
    ...(typeof s.pendingContext === 'string' ? { pendingContext: s.pendingContext } : {}),
    ...(sanitizePromptOrigin(s.promptOrigin) ? { promptOrigin: sanitizePromptOrigin(s.promptOrigin)! } : {}),
    // The parent link (SESSION.LINK). Missing here, it was written at spawn and wiped by the first
    // heartbeat rewrite ~20 s later, so "started by" never showed.
    ...(typeof s.parentSessionId === 'string' ? { parentSessionId: s.parentSessionId } : {}),
    ...(typeof s.parentConversationId === 'string' ? { parentConversationId: s.parentConversationId } : {}),
    ...(typeof s.attemptId === 'string' ? { attemptId: s.attemptId } : {}),
    ...(typeof s.endedAt === 'string' ? { endedAt: s.endedAt } : {}),
    ...(KILL_END_REASONS.includes(s.endReason as KillEndReason) ? { endReason: s.endReason as KillEndReason } : {}),
    // Written by `resumeSession` and `openTask` and, until this line existed, dropped on the way back
    // in — so the exact conversation a reopened session drives was recorded and then never read, and
    // the next reopen fell back to the harness+directory guess that cannot tell two sessions of one
    // repository apart. `SessionPatch` has carried the field all along.
    ...(typeof s.conversationId === 'string' ? { conversationId: s.conversationId } : {}),
    // Only the two words this field can hold. An unknown one would flow into the rollup's sentence
    // about whether a cost came from an assigned id or a claimed one, as though it meant something.
    ...(s.conversationLink === 'assigned' || s.conversationLink === 'observed'
      ? { conversationLink: s.conversationLink }
      : {}),
    // Only the words the vocabulary holds: an unknown one would read as a provenance nobody decided.
    ...(typeof s.conversationLinkVia === 'string' && (LINK_REASONS as readonly string[]).includes(s.conversationLinkVia)
      ? { conversationLinkVia: s.conversationLinkVia as ConversationLinkReason }
      : {}),
    // A number, and finite: this is a hand-editable file, and `lastSeenMs: "yesterday"` reaching
    // `crash-group.ts` would put a NaN comparison in charge of which sessions get reopened.
    // THE NAME A SESSION WAS RENAMED TO. Missing here, it was written by `recordHarnessName` and read
    // back as absent, so the poller saw "name changed" on EVERY poll and rewrote the registry again —
    // a locked read-modify-write of the whole file per renamed session (101 of them x ~11 ms = 1.1 s on
    // a real machine), which is most of why `/api/fleet` took ~2 s, and the persisted title never
    // outlived its process either. The same silent drop `conversationId` and `subtaskId` suffered.
    ...(typeof s.harnessName === 'string' && s.harnessName ? { harnessName: s.harnessName } : {}),
    ...(typeof s.harnessNameSince === 'number' && Number.isFinite(s.harnessNameSince)
      ? { harnessNameSince: s.harnessNameSince }
      : {}),
    // The notice mark (SESSAO.AVISO-NA-THREAD). Missing here, the first heartbeat rewrite would drop it.
    ...sanitizeLastMessage(s.lastMessage),
    ...sanitizeProvisionFallback(s.provisionFallback),
    ...(sanitizeQueuedNotices(s.queuedNotices).length > 0 ? { queuedNotices: sanitizeQueuedNotices(s.queuedNotices) } : {}),
    ...(typeof s.structuredDriver === 'string' && s.structuredDriver ? { structuredDriver: s.structuredDriver } : {}),
    // Per-session autonomous mode. Missing here, a flag set at spawn or by the switch was wiped by the
    // first heartbeat rewrite — the session went on being told the owner was out, and the row said not.
    ...(s.away === true ? { away: true } : {}),
    // PLAN.ACCOUNTS D3: the account this session runs on. Missing here, it was written at spawn and
    // read back as absent, so a reopen fell back to the DEFAULT root — another account's login, where
    // the conversation does not exist. Deliberately absent from `SessionPatch`: it is immutable.
    ...(typeof s.accountId === 'string' && s.accountId ? { accountId: s.accountId } : {}),
    ...(typeof s.lastSeenMs === 'number' && Number.isFinite(s.lastSeenMs)
      ? { lastSeenMs: s.lastSeenMs }
      : {}),
    ...sanitizeRepo(s.repo),
    ...sanitizeRetire(s.retire),
    ...(orphanEntryOf(s.orphanNotice) ? { orphanNotice: orphanEntryOf(s.orphanNotice)! } : {}),
  }
}

/** The notice mark, only with a parseable `at` and string extras: this is a hand-editable file. */
function sanitizeProvisionFallback(raw: unknown): { provisionFallback?: import('./types').ProvisionFallback } {
  if (!raw || typeof raw !== 'object') return {}
  const f = raw as Record<string, unknown>
  if ((f.reason !== 'refused' && f.reason !== 'no-engine') || typeof f.firstRefusal !== 'string' || typeof f.at !== 'string' || typeof f.en !== 'string' || typeof f.pt !== 'string') return {}
  return { provisionFallback: { reason: f.reason, firstRefusal: f.firstRefusal, ...(typeof f.secondRefusal === 'string' ? { secondRefusal: f.secondRefusal } : {}), at: f.at, en: f.en, pt: f.pt } }
}

function sanitizeLastMessage(raw: unknown): { lastMessage?: { at: string; from?: string; kind?: string } } {
  const m = raw as { at?: unknown; from?: unknown; kind?: unknown } | null | undefined
  if (!m || typeof m !== 'object' || typeof m.at !== 'string' || !Number.isFinite(Date.parse(m.at))) return {}
  return { lastMessage: { at: m.at, ...(typeof m.from === 'string' && m.from ? { from: m.from } : {}), ...(typeof m.kind === 'string' && m.kind ? { kind: m.kind } : {}) } }
}

/**
 * A retire request, only if it is SHAPED like one (`ManagedSession.retire`). A hand-edited request
 * with an unparseable deadline would otherwise reach `retire-plan.ts` as `NaN` and be compared
 * against the clock — a malformed one drops the FIELD and keeps the session.
 */
function sanitizeRetire(raw: unknown): { retire?: RetireRequest } {
  if (!raw || typeof raw !== 'object') return {}
  const r = raw as Record<string, unknown>
  const iso = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v))
  if (!iso(r.requestedAt) || !iso(r.deadlineAt) || typeof r.by !== 'string' || !r.by) return {}
  if (typeof r.quietForMs !== 'number' || !Number.isFinite(r.quietForMs) || r.quietForMs < 0) return {}
  return {
    retire: {
      requestedAt: r.requestedAt,
      by: r.by,
      ...(typeof r.successorId === 'string' && r.successorId ? { successorId: r.successorId } : {}),
      ...(typeof r.folderId === 'string' && r.folderId ? { folderId: r.folderId } : {}),
      quietForMs: r.quietForMs,
      deadlineAt: r.deadlineAt,
      ...(iso(r.expiredAt) ? { expiredAt: r.expiredAt } : {}),
      ...(typeof r.expiredReason === 'string' && r.expiredReason ? { expiredReason: r.expiredReason } : {}),
    },
  }
}

/**
 * The recorded repository, kept only if it is SHAPED like one.
 *
 * The one nested object in this file, so it is the one field where "the three load-bearing ones
 * check out, trust the rest" does not hold: a hand-edited `"repo": "agentistics"` would reach
 * `resolveRepoFacts` as a string, `facts.repo` would be `undefined` on it, and the row would
 * silently behave as though nothing had been recorded — the exact failure this field exists to
 * prevent, arriving invisibly. A malformed entry drops the FIELD and keeps the session, because
 * everything else about that row is still usable.
 */
function sanitizeRepo(raw: unknown): { repo?: ManagedSession['repo'] } {
  if (!raw || typeof raw !== 'object') return {}
  const r = raw as Record<string, unknown>
  // `repo` is what every reader keys on; without it the record says nothing worth keeping.
  if (typeof r.repo !== 'string' || !r.repo) return {}
  return {
    repo: {
      repo: r.repo,
      ...(typeof r.root === 'string' && r.root ? { root: r.root } : {}),
      // The directory the cascade measures a session's branches from. Kept independently of `root`
      // — a file written by an older build carries the name and not the path, and the tree simply
      // hangs that session at its project's root rather than refusing the whole record.
      ...(typeof r.rootPath === 'string' && r.rootPath ? { rootPath: r.rootPath } : {}),
      worktree: r.worktree === true,
    },
  }
}

export function createSessionRegistry(file: string, deps: { lock?: typeof withFileLock } = {}): SessionRegistry {
  // Temp files a killed writer left in the data dir (other pid, older than 10 min) are removed once per registry.
  void sweepStaleDurableTmps(dirname(file)).catch(() => {})
  const lock = deps.lock ?? withFileLock
  // One in-process writer. Each write appends to this chain, so read-modify-write sequences run
  // strictly one after another even when several requests land at once.
  let queue: Promise<unknown> = Promise.resolve()
  // Set when a read failed to parse. The bad bytes are still on disk at that point; the NEXT write
  // moves them aside instead of walking straight over them — see `quarantineCorrupt`.
  let corrupt = false

  // PERF.IDLE: the registry is read by every fleet poll, many routes and the hint pass, and the file
  // changes only when somebody writes it — so the PARSE is kept per file version (inode + size + mtime
  // in ns: every write here is a rename, i.e. a new inode; a hand edit moves the mtime — the one
  // change it cannot see is an in-place rewrite of the same size within one kernel tick). `sanitize`
  // still runs on every read and builds fresh objects, so a caller that edits what it was given (the
  // poller does) can never reach the kept copy.
  let parsedMemo: { key: string; parsed: unknown[]; sanitized?: ManagedSession[] } | null = null
  // APP.LENTO: `sanitize` builds each entry out of ~40 conditional spreads, and the fleet poll alone
  // reads the registry several times every five seconds — 3.000 rows on a real machine, ~5 % of the
  // server's CPU in the profile. The SANITIZED list is now kept with the parse, and every read gets
  // fresh objects copied from it (the entry and its two nested records; `spawnConfiguration` was
  // already passed through by reference), so a caller that edits what it was given still cannot reach
  // the kept copy.
  const fresh = (list: readonly ManagedSession[]): ManagedSession[] => list.map(e => {
    const c = { ...e }
    if (e.repo) c.repo = { ...e.repo }
    if (e.retire) c.retire = { ...e.retire }
    if (e.orphanNotice) c.orphanNotice = { ...e.orphanNotice }
    return c
  })

  async function read(): Promise<ManagedSession[]> {
    let key: string | null = null
    try {
      const st = await stat(file, { bigint: true })
      key = `${st.ino}:${st.size}:${st.mtimeNs}`
    } catch { /* absent, or unreadable: the read below says which */ }
    if (key !== null && parsedMemo?.key === key) {
      corrupt = false
      parsedMemo.sanitized ??= parsedMemo.parsed.map(sanitize).filter((s): s is ManagedSession => s !== null)
      return fresh(parsedMemo.sanitized)
    }
    parsedMemo = null
    let text: string | null
    try {
      text = await readFile(file, 'utf-8')
    } catch {
      text = null
    }
    if (text === null || !text.trim()) {
      // Missing or 0 bytes: a fresh install has no `.bak` either; one that does lost its file.
      const lost = await recoverVanished(file, text, t => { try { return Array.isArray(JSON.parse(t)) } catch { return false } })
      if (!lost) { corrupt = false; return [] }
      corrupt = lost.empty // an empty file is moved aside by the next write; a missing one has nothing to move
      void alertQuarantined(file, true)
      return (JSON.parse(lost.good) as unknown[]).map(sanitize).filter((x): x is ManagedSession => x !== null)
    }
    try {
      const parsed = JSON.parse(text)
      if (!Array.isArray(parsed)) throw new Error('managed-sessions.json is not an array')
      corrupt = false
      // Kept only when the version read is the one stat saw — a write landing between the two leaves
      // nothing behind to be served stale.
      if (key !== null) {
        const after = await stat(file, { bigint: true }).catch(() => null)
        if (after && `${after.ino}:${after.size}:${after.mtimeNs}` === key) parsedMemo = { key, parsed }
      }
      return parsed.map(sanitize).filter((s): s is ManagedSession => s !== null)
    } catch {
      // Corrupt or hand-mangled JSON. Reading it empty keeps every caller working; the flag makes
      // sure the write that follows quarantines these bytes instead of erasing them.
      corrupt = true
      console.error('[session] ignoring unreadable session registry at', file)
      const good = await readLastGood(file, t => { try { return Array.isArray(JSON.parse(t)) } catch { return false } })
      void alertQuarantined(file, good !== null)
      return good !== null ? (JSON.parse(good) as unknown[]).map(sanitize).filter((x): x is ManagedSession => x !== null) : []
    }
  }

  /** Move a file that failed to parse out of the way before the write that follows would otherwise
   *  overwrite it. If the rename itself fails, ABORT the write and throw — the bytes we could not
   *  back up are the only record of whatever labels/notes were in there, so failing the request is
   *  strictly better than silently erasing them. `corrupt` stays set, so the next write retries the
   *  quarantine rather than walking over the file. */
  async function quarantineCorrupt(): Promise<void> {
    if (!corrupt) return
    const backup = `${file}.corrupt-${Date.now()}`
    try {
      await rename(file, backup)
    } catch (err) {
      console.error('[session] unreadable registry at', file, 'could not be backed up — write aborted')
      throw new Error(`refusing to overwrite an unreadable session registry at ${file}: ${String(err)}`)
    }
    corrupt = false
    console.error('[session] unreadable registry moved aside; previous contents kept at', backup)
  }

  async function write(list: ManagedSession[]): Promise<void> {
    await quarantineCorrupt()
    await mkdir(dirname(file), { recursive: true })
    // tmp-then-rename: a crash or a concurrent reader mid-write sees either the old file or the
    // complete new one, never a truncated one `read()` would parse-fail on.
    //
    // THE TEMP PATH IS UNIQUE PER WRITE, and that is the whole point of it. It used to be the
    // constant `${file}.tmp`, shared by every writer — and `file-lock.ts` deliberately does not
    // exclude them all: a blocked acquirer proceeds after `WAIT_MS` and a lock older than
    // `STALE_MS` is stolen, both so that a lock can never wedge the product. Two writers therefore
    // reach here at once by design, and with one temp path they interleave INSIDE it: the rename
    // then publishes a document that is half one list and half the other, `read()` cannot parse
    // it, and the whole registry is quarantined — every managed session losing its record at once,
    // which is what "the sessions stopped by themselves" looks like from outside.
    //
    // Measured on one machine: 19 `managed-sessions.json.corrupt-*` files between 29 Aug and
    // 6 Sep. With a unique path each writer publishes a COMPLETE list by an atomic rename, so the
    // worst case degrades from a destroyed registry to one lost update — which the lock already
    // makes rare, and which the next poll repairs.
    const text = `${JSON.stringify(list, null, 2)}\n`
    const removedAll = await emptiesExistingLedger(file, text, list.length === 0)
    await durableWrite(file, text)
    await refreshLastGood(file, text, Date.now(), undefined, list.length === 0 && !removedAll, removedAll)
  }

  // Chains `fn` behind whatever is already queued, so its read and write run as one atomic step
  // relative to every other call made through this same function. Kept alive across a rejection —
  // otherwise one failed mutation would wedge every mutation queued after it.
  //
  // AND ACROSS PROCESSES. The chain is per process, and agentop runs as several: the systemd
  // server, the cockpit, and every one-shot `agentop session …`. Two of them read the same list,
  // each adds its own record, each writes the whole thing back — and one record is gone. Measured:
  // two sessions started minutes apart came back with an identical `createdAt` and no label,
  // because both records had been erased and re-created by adoption, which cannot know a name.
  // That is the one bug behind "the title I typed was ignored" and "rename does not rename".
  // See `file-lock.ts` for why the lock can never wedge the product.
  function enqueue<T>(fn: (held: { contended: boolean }) => Promise<T>): Promise<T> {
    const next = queue.then(() => lock(file, fn))
    queue = next.catch(() => undefined)
    return next
  }

  return {
    read,
    add(session) {
      return enqueue(async () => {
        const list = await read()
        await write([...list.filter(s => s.id !== session.id), session])
      })
    },
    adopt(records) {
      return enqueue(async () => {
        const list = await read()
        let changed = false
        for (const rec of records) {
          const idx = list.findIndex(s => s.id === rec.id)
          if (idx === -1) { list.push(rec); changed = true; continue }
          const have = list[idx]! as unknown as Record<string, unknown>
          const fill: Record<string, unknown> = {}
          for (const [k, v] of Object.entries(rec)) if (have[k] === undefined && v !== undefined) fill[k] = v
          if (Object.keys(fill).length === 0) continue
          list[idx] = { ...list[idx]!, ...fill } as ManagedSession
          changed = true
        }
        if (changed) await write(list)
      })
    },
    remove(id) {
      return enqueue(async () => {
        const list = await read()
        // Nothing to remove: writing anyway would touch the file (and pointlessly clear a pending
        // corrupt-quarantine) for a no-op.
        if (!list.some(s => s.id === id)) return
        await write(list.filter(s => s.id !== id))
      })
    },
    queueNotice(id, notice) {
      return enqueue(async () => {
        const list = await read()
        const row = list.find(s => s.id === id)
        if (!row) return false
        row.queuedNotices = appendNotice(row.queuedNotices ?? [], { qid: crypto.randomUUID(), at: Date.now(), header: notice.header, body: notice.body }).slice(-QUEUE_MAX_PER_SESSION)
        await write(list)
        return true
      })
    },
    dropNotices(qids) {
      return enqueue(async () => {
        const list = await read()
        for (const row of list) {
          if (!row.queuedNotices) continue
          row.queuedNotices = row.queuedNotices.filter(n => !qids.has(n.qid))
          if (row.queuedNotices.length === 0) delete row.queuedNotices
        }
        await write(list)
      })
    },
    patch(id, patch) {
      return enqueue(async () => {
        const list = await read()
        const idx = list.findIndex(s => s.id === id)
        if (idx === -1) return false
        // `null` CLEARS the key rather than storing a null. A patch that could only ever ADD cannot
        // express "this session is no longer filed under a subtask", and a stored `null` would then
        // be dropped by the sanitizer on the next read anyway — leaving the in-memory row and the
        // file disagreeing for exactly as long as the process lives.
        const next = { ...list[idx]!, ...patch } as Record<string, unknown>
        for (const [k, v] of Object.entries(patch)) if (v === null) delete next[k]
        list[idx] = next as unknown as ManagedSession
        await write(list)
        return true
      })
    },
    link(id, patch, opts = {}) {
      return enqueue(async (held): Promise<LinkOutcome> => {
        // The ownership check is only a check while no other process can write between it and the
        // write below. `withFileLock` proceeds WITHOUT the lock after a contended wait (by design, so
        // the product never wedges) — fine for a label, not for "one conversation, one row".
        if (held.contended) return { ok: false, contended: true }
        const list = await read()
        const idx = list.findIndex(s => s.id === id)
        if (idx === -1) return { ok: false }
        const owner = conversationOwnedElsewhere(list, id, patch.conversationId, opts)
        if (owner) {
          warnedRefusals.warn(`${id}\0${patch.conversationId}`,
            `[sessions] refused to link ${id} to conversation ${patch.conversationId}: session ${owner.id} owns it`)
          return { ok: false, heldBy: owner.id }
        }
        const next = { ...list[idx]!, ...patch } as Record<string, unknown>
        for (const [k, v] of Object.entries(patch)) if (v === null) delete next[k]
        list[idx] = next as unknown as ManagedSession
        // A child started before this row had a conversation (codex, gemini, kimi, antigravity claim it
        // on the first message) holds only the managed id, which a reopen replaces: give it the
        // conversation link that survives one, in the same locked write (`backfillParentConversation`).
        backfillParentConversation(list, id, patch.conversationId)
        await write(list)
        return { ok: true }
      })
    },
    patchMany(ids, patch) {
      return enqueue(async () => {
        const wanted = new Set(ids)
        const list = await read()
        let matched = 0
        const next = list.map(s => {
          if (!wanted.has(s.id)) return s
          matched++
          const merged = { ...s, ...patch } as Record<string, unknown>
          for (const [k, v] of Object.entries(patch)) if (v === null) delete merged[k]
          return merged as unknown as ManagedSession
        })
        if (matched === 0) return 0
        await write(next)
        return matched
      })
    },
    touch(ids, atMs) {
      return enqueue(async () => {
        const wanted = new Set(ids)
        const list = await read()
        let stamped = 0
        const next = list.map(s => {
          if (!wanted.has(s.id)) return s
          stamped++
          return { ...s, lastSeenMs: atMs }
        })
        // No id matched — a heartbeat on a fleet whose rows this registry does not hold. Writing
        // anyway would touch the file every minute forever to change nothing.
        if (stamped === 0) return 0
        await write(next)
        return stamped
      })
    },
  }
}

/** The registry this machine actually uses. */
const defaultRegistry = withIdentityPreferences(createSessionRegistry(MANAGED_SESSIONS_FILE), undefined, {
  readRepair: isServerProcess,
  backgroundReadRepair: true,
  onReadRepair: async () => {
    const { broadcastSessionGroupsChanged } = await import('../sse')
    broadcastSessionGroupsChanged()
    const { processSessionHub } = await import('./session-hub')
    void processSessionHub()?.refresh().catch(() => {})
  },
})

// Keep a fallback visible to this process when its disk write failed. It remains volatile and is
// discarded when the row is removed or a subsequent persistence succeeds.
const volatileProvisionFallbacks = new Map<string, NonNullable<ManagedSession['provisionFallback']>>()
export function rememberProvisionFallback(id: string, value: NonNullable<ManagedSession['provisionFallback']> | null): void {
  if (value) volatileProvisionFallbacks.set(id, value)
  else volatileProvisionFallbacks.delete(id)
}
export function overlayProvisionFallbacks(rows: ManagedSession[]): ManagedSession[] {
  return rows.map(row => {
    const fallback = volatileProvisionFallbacks.get(row.id)
    return fallback ? { ...row, provisionFallback: fallback } : row
  })
}
export const readRegistry = async (): Promise<ManagedSession[]> => overlayProvisionFallbacks(await defaultRegistry.read())
/** True when the persisted fleet document exists but cannot be parsed safely. */
export async function registryUnreadable(file = MANAGED_SESSIONS_FILE): Promise<boolean> {
  try {
    const raw = await readFile(file, 'utf8')
    if (!raw.trim()) return false
    return !Array.isArray(JSON.parse(raw))
  } catch {
    try { await stat(file); return true } catch { return false }
  }
}
export const adoptSessionRecords = (rs: readonly ManagedSession[]): Promise<void> => defaultRegistry.adopt(rs)
export const addSession = (s: ManagedSession): Promise<void> => defaultRegistry.add(s)
export const removeSession = async (id: string): Promise<void> => { await defaultRegistry.remove(id); rememberProvisionFallback(id, null) }
export const queueSessionNotice = (id: string, notice: { header: string; body: string }): Promise<boolean> => defaultRegistry.queueNotice(id, notice)
export const dropSessionNotices = (qids: ReadonlySet<string>): Promise<void> => defaultRegistry.dropNotices(qids)
export const patchSession = (
  id: string,
  patch: SessionPatch,
): Promise<boolean> => defaultRegistry.patch(id, patch)
/** PURE (mutates `list`). Children naming `parentId` by managed id only get `parentConversationId`. */
export function backfillParentConversation(list: ManagedSession[], parentId: string, conversationId: string): number {
  let n = 0
  for (let i = 0; i < list.length; i++) {
    const row = list[i]!
    if (row.id !== parentId && row.parentSessionId === parentId && !row.parentConversationId) {
      list[i] = { ...row, parentConversationId: conversationId }
      n++
    }
  }
  return n
}
/** Link a row to a conversation, refused when another row owns it — see `conversationOwnedElsewhere`. */
export const linkConversation = (
  id: string,
  patch: SessionPatch & { conversationId: string },
  opts?: { notRunning?: ReadonlySet<string> },
): Promise<LinkOutcome> => defaultRegistry.link(id, patch, opts)
/**
 * `linkConversation`, plus the one legitimate way past an owner: the caller's backend VERIFIES the
 * holder is not running (absent from `alive()`, or listed dead) — a `lost` row after a reboot, whose
 * conversation a new session really did take over. Only asked on a refusal, so the common link costs
 * no listing; a listing that fails keeps the refusal.
 */
export async function linkConversationVerified(
  id: string,
  patch: SessionPatch & { conversationId: string },
  alive: () => Promise<ReadonlyArray<{ id: string; alive: boolean }>>,
  reg: Pick<SessionRegistry, 'link'> = defaultRegistry,
): Promise<LinkOutcome> {
  const first = await reg.link(id, patch)
  if (first.ok || !first.heldBy) return first
  const listed = await alive().catch(() => null)
  if (!listed || listed.some(b => b.id === first.heldBy && b.alive)) return first
  return reg.link(id, patch, { notRunning: new Set([first.heldBy]) })
}
export const patchSessions = (
  ids: readonly string[],
  patch: SessionPatch,
): Promise<number> => defaultRegistry.patchMany(ids, patch)
export const touchSessions = (
  ids: readonly string[],
  atMs: number,
): Promise<number> => defaultRegistry.touch(ids, atMs)

/**
 * The ONE way a kill ends a session's registry row. It marks the row ended rather than deleting
 * it: `task-source.ts`'s `loadTaskWorld` reads task/subtask links only from registry rows, so
 * `removeSession` on a filed session silently erased it — and its cost — from its task, and a
 * reopen had to recreate it from scratch. Same rule reopen already follows (a retired predecessor
 * stays listed, never removed) — a session you end is still a thing that happened, and the row
 * must go on resolving in the task board and reconciling to `exited` with Reopen offered.
 *
 * `removeSession` is only the FALLBACK, for the rare case the patch itself cannot be written (a
 * store that could not be read or locked) — a stray row is recoverable, a silently vanished one
 * is not.
 */
export async function retireSession(
  id: string,
  registry: SessionRegistry = defaultRegistry,
): Promise<void> {
  if (!(await registry.patch(id, { endedAt: new Date().toISOString() }))) await registry.remove(id)
}

export interface KillOptions {
  /** Cut off whatever holds the session (the person confirmed). */
  force?: boolean
  /** Where the hold is read from (tests); default `observeHoldNow`. */
  observe?: (row: { id: string; conversationId?: string }) => Promise<HoldObservation>
  /**
   * WHY the session is ended, said by every caller, never inferred (see `KillEndReason`). Only `final`
   * may clean its worktree. Recorded on the row.
   */
  endReason: KillEndReason
  /** The cleanup a final end asks for (tests); default: the server's, on the real registry only. */
  scheduleCleanup?: (session: { id: string; cwd: string; taskId?: string }) => void
}

/** Record the decision BEFORE removing the pane; undo it if the backend refuses the kill. Throws `HoldError` on a held session. */
export async function killAndRetireSession(
  id: string,
  kill: () => Promise<boolean>,
  registry: SessionRegistry | undefined,
  opts: KillOptions,
): Promise<boolean> {
  registry ??= defaultRegistry
  const row = (await registry.read()).find(m => m.id === id)
  // THE ONE HOLD GUARD: asked here, as late as it can be, so every door — CLI, web/cockpit, account switch,
  // mode migration, retire — is covered and a hold that starts during a caller's own awaits is still seen. `force` cuts it off.
  if (opts.force !== true) {
    const hold = await (opts.observe ?? observeHoldNow)(row ?? { id })
    if (hold.state !== 'none') throw new HoldError(id, hold)
  }
  // LIVE.COLUNAS-PRESAS (flow side): the piece learns where its work lives (repo, branch, commits) BEFORE its worker can leave
  // the registry — fechar-entregue, a leader's retire and `session kill` all pass here. Bounded and best effort: never blocks the kill.
  if (row?.subtaskId && !row.endedAt && registry === defaultRegistry) await import('../delivery/host').then(m => m.stampProvenanceOfSession(id)).catch(() => undefined)
  const previous = row?.endedAt
  const previousReason = row?.endReason
  const restore = { endedAt: previous ?? null, endReason: previousReason ?? null }
  await registry.patch(id, { endedAt: previous ?? new Date().toISOString(), endReason: opts.endReason })
  try {
    if (await kill()) {
      // A worker stopped on purpose frees a slot: the delivery queue looks at its next piece now (server process only).
      void import('./shared-snapshot').then(async s => { if (s.isServerProcess()) (await import('../delivery/queue-kick')).kickQueueNext('sessão encerrada') }).catch(() => undefined)
      // DISCO.WORKTREES: a handed-back worker's merged, clean worktree goes with its FINAL end (server only, real registry only).
      if (opts.endReason === 'final' && row?.cwd) {
        const target = { id: row.id, cwd: row.cwd, ...(row.taskId ? { taskId: row.taskId } : {}) }
        if (opts.scheduleCleanup) opts.scheduleCleanup(target)
        else if (registry === defaultRegistry) {
          void import('./shared-snapshot').then(async s => { if (s.isServerProcess()) (await import('../clean/clean-io')).scheduleHandoffCleanup(target) }).catch(() => undefined)
        }
      }
      return true
    }
  } catch (e) {
    await registry.patch(id, restore)
    throw e
  }
  await registry.patch(id, restore)
  return false
}

/** How long a row without a heartbeat is presumed to still be getting its pane. */
const BORN_GRACE_MS = 30_000

export async function retireFallenSessions(
  o: {
    newSessionId?: string
    conversationId?: string
    cwd: string
    harness: string
    /** What the backend is hosting right now, or `null` when it could not be listed. `null`
     *  retires nothing: an unreachable tmux proves nothing has fallen, and reading it as "nothing
     *  is running" retired every live sibling in the directory (2026-10-03). */
    backendIds: ReadonlySet<string> | null
  },
  registry: SessionRegistry = defaultRegistry,
): Promise<number> {
  if (o.backendIds === null) return 0
  const backendIds = o.backendIds
  const list = await registry.read()
  const nowIso = new Date().toISOString()
  let retired = 0
  for (const m of list) {
    if (m.endedAt) continue
    if (o.newSessionId && m.id === o.newSessionId) continue
    if (backendIds.has(m.id)) continue
    // A row written BEFORE its pane exists (`start` registers first) has no heartbeat and no pane yet; a
    // concurrent start in the same directory must not read that as a fallen session.
    if (m.lastSeenMs === undefined && Date.parse(m.createdAt) > Date.now() - BORN_GRACE_MS) continue
    const sameConv = Boolean(o.conversationId && m.conversationId === o.conversationId)
    const sameCwd = m.cwd === o.cwd && m.harness === o.harness
    if (sameConv || sameCwd) {
      if (await registry.patch(m.id, { endedAt: nowIso })) {
        retired++
      }
    }
  }
  return retired
}
