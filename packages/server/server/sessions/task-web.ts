/**
 * task-web.ts — `/api/tasks`, the one door the web, the VS Code extension and the MCP come through.
 *
 * It holds NO arithmetic: `task-source.ts` reads and `task-report.ts` decides, exactly as the CLI
 * does. A surface that computed a rollup of its own would be a second answer to "what did this
 * delivery cost", and the two would drift.
 */

import { join } from 'node:path'
import { estimateDueDay, estimatedDueNotice, isClosedStatus, needsEstimate } from './task-estimated-due'
import { estimateUnstartedAtMs, buildLive, legacyReviewShaPieces, type ShaPiece, prepareForecastHistory, FORECAST_BUCKET_MS, FORECAST_METHOD_VERSION, type ForecastHistory } from './task-live'
import { readForecastAnchors, saveForecastAnchors } from './task-forecast-cache'
import { dirsForShas } from './release-repos'
import { firstTagContaining, publishedAmong, tagDateIn } from './release-tags'
import { describeLive, liveRowOf, type FleetRowLite, type LiveFilters, type LiveView } from './task-live-view'
import { stat } from 'node:fs/promises'
import type { StagedSessionDraft, StatusStage, TaskStatusDef, TaskTypeDef } from '@agentistics/core'
import {
  canChangeStatusStage, classifyStatusStage, canDeleteStatus, canDeleteType, isKnownStatusId, isKnownTypeId, isValidTypeColor, nextTypeId, sortTaskTypes, isValidStatusColor, nextStatusId, sortTaskStatuses,
} from '@agentistics/core'
import { bookFile, loadTaskWorld, openTaskStore, type TaskWorld } from './task-source'
import { deliveriesOf, type Delivery } from './task-deliveries'
import { planLiveReplyRead } from './live-fleet-plan'
import { writeStatusStageMirror } from './status-stage-sync'
import { conversationOwners } from './task-conversations'
import { historicalLinkId, nativeLinkId, type HistoricalSession, type NativeSessionLink, type NativeSessionUsage } from './task-model'
import { anonClaimHolder, hiddenNativeNames, sanitizeNativeUsage, scrubHiddenNativeClaim, scrubHiddenNativeEvents, scrubNativeDeep, hiddenNativeNamesEver } from './task-native'
import { nativeExperimentalOn } from '../native-gate'
import { planConversationFiling } from './task-historical'
import { normalizeTaskRepo } from './task-repo'
import { buildTaskDetail, buildTaskList, findTask, rowsOfTask, subtaskHasSession } from './task-report'
import { planDeliveryEvidence, type DeliveryEvidence } from './task-evidence'
import { buildBoardOverview, type BoardOverview } from './task-overview'
import { clipDetails, recentRows } from './task-list-window'
import { scopeMetas, type TaskFilter } from './task-filter'
import { getCommitsInWindow } from '../git'
import { readPreferences, writePreferences } from '../preferences'
import {
  isGroupMember, legacyTaskId, marksStart, migratePriority, newCommentId, newEventId, newFileId,
  newLinkId, newSubtaskId, newTaskId, statusAfterAllSubtasksDone, statusAfterAttach, statusAfterHandback,
  repoInheritancePatch, settleTriage, statusAfterSubtaskProgress, subtaskDone,
  type DueReason, type Subtask, type Task, type TaskEvent, type TaskPriority, type TaskStatus,
} from './task-model'
import { boardProgress, DEFAULT_LEASE_MS, planNext } from './task-next'
import { LEADER_ONLY_MESSAGE, checkParentGroup, directFilingAllowed, planAttach, sanitizeSubtaskBlockedBy } from './task-attach'
import { planMove } from './task-rank'
import { resolveAttachmentRead } from './attachment-web'
import { commentTargetPhrase, planCommentTarget, type CommentTargetRefusal } from './task-comment'
import { noteThreadComment, openThread } from './task-threads'
import type { CommentKind, ThreadKind } from '@agentistics/core'
import { OVERDUE_EXEMPT_STATUSES, OVERDUE_NEEDS_REASON, chatAttachmentRef, compareBy, dueChangeNeedsReason, isOverdue, repoShortName, sanitizeCommentAttachments, sessionLabel, type ChatAttachmentRef } from '@agentistics/core'
import { criteriaScope, needsHead, openCriteria, unverifiedKeys, type CriteriaPiece, type CriteriaSubtask, type OpenCriterion, type ScopedCriterion } from '@agentistics/core'
import { deleteTaskFile, deleteTaskFiles, readTaskFile, writeTaskFile } from './task-files'
import { withEvidenceDeletion } from '../delivery/evidence-delete'
import type { TaskDetail, TaskListRow } from './task-report'
import { onBookWrite, type TaskPatch } from './task-store'
import { GuardRefused, unattributedContext, type GuardContext } from '../delivery/guard'
import { GuardBusy } from '../delivery/guard-locks'
import { JOURNAL_STAMPS_PATH, MANAGED_SESSIONS_FILE } from '../config'

export interface TaskListReply {
  tasks: TaskListRow[]
  /** The board as a whole — what the page shows FIRST, before any kanban. */
  overview: BoardOverview
  /**
   * How many sessions the page's filters kept out of these numbers.
   *
   * Reported rather than swallowed: a rollup that silently shrank is the same defect as a confident
   * zero — the figure is smaller and nothing on screen says why.
   */
  excludedByFilter: number
  /** Every task the filter keeps — the same figure in both steps of a split load. */
  total?: number
  /** True when `tasks` is only the recent/open step; the rest follows from the same route. */
  partial?: boolean
}

export interface TaskDetailReply {
  task: TaskDetail
  /** See `TaskListReply.excludedByFilter`. */
  excludedByFilter?: number
  /** Present only once the task has been delivered. */
  evidence?: DeliveryEvidence
}

type LiveBuildCache = { key: string; builtAtMs: number; reply: Awaited<ReturnType<typeof buildLive>> }
let liveBuildCache: LiveBuildCache | null = null
let liveBuildInFlight: { key: string; promise: Promise<LiveBuildCache> } | null = null
let forecastHistoryCache: { key: string; history: ForecastHistory } | null = null
/** The cohorts the last Live build prepared (none before the first build): the estimate for a piece filed without a due day reads them. */
const estimatedDue = (): string => estimateDueDay(Date.now(), ms => estimateUnstartedAtMs(ms, forecastHistoryCache?.history.cohorts))
/** The same estimate, for a composer request whose message named no due day (`flows/composer-task.ts`). */
export const estimatedDueDay = (): string => estimatedDue()
const LIVE_REPLY_MAX_AGE_MS = 5_000

/** Background ownership of persistence: GET only fills the in-memory projection. */
export async function persistLiveForecastAnchors(): Promise<void> {
  if (!liveBuildCache) return
  const r = liveBuildCache.reply
  await saveForecastAnchors([...r.deliveries, ...(r.oldReviews ?? [])])
}

/** The atomic rename gives the book a stable mtime/size version without reading its JSON twice. */
async function fileVersion(file: string): Promise<string> {
  try {
    const s = await stat(file)
    return `${s.mtimeMs}:${s.size}`
  } catch {
    return 'missing'
  }
}

/** Both the book and registry feed the live line: sessions can change without a book write. */
async function liveSourceVersion(): Promise<string> {
  const { defaultDeliveriesPath } = await import('../delivery/store')
  // The reconcile's proof cache decides which pieces are old / proven / unchecked, so a run that rewrites it must not be served a stale split.
  const proofFile = join(process.env.AGENTISTICS_DIR ?? join(process.env.HOME ?? '', '.agentistics'), 'delivery-proof-cache.json')
  const [tasks, sessions, deliveries, proofs, activity] = await Promise.all([
    fileVersion(bookFile()), fileVersion(MANAGED_SESSIONS_FILE), fileVersion(defaultDeliveriesPath()), fileVersion(proofFile), fileVersion(JOURNAL_STAMPS_PATH),
  ])
  return `${tasks}|${sessions}|${deliveries}|${proofs}|${activity}|${FORECAST_METHOD_VERSION}`
}

// A write is the fast invalidation path; the stat key also catches writes made by another process.
onBookWrite(() => { liveBuildCache = null })

async function liveReplyForBook(): Promise<LiveBuildCache['reply']> {
  // Capture the source version BEFORE loading the world. A write during the build must not be
  // stored under the newer version and then served as though it contained that write.
  const key = await liveSourceVersion()
  // LIVE.12S r2: a reply that only EXPIRED BY AGE (same source files, no book write) answers at once while one
  // rebuild runs behind it — the rebuild is ~0.55 s on a 3.6k-session store and every 5 s someone paid it.
  const plan = planLiveReplyRead({
    keyMatches: liveBuildCache?.key === key, hasCache: liveBuildCache !== null,
    ageMs: liveBuildCache ? Date.now() - liveBuildCache.builtAtMs : 0, freshMs: LIVE_REPLY_MAX_AGE_MS,
    inFlightSameKey: liveBuildInFlight?.key === key, inFlightAny: liveBuildInFlight !== null,
  })
  if (plan.kind === 'fresh') return liveBuildCache!.reply
  if (plan.kind === 'stale') {
    if (plan.refresh) void buildLiveReply(key).catch(() => { /* the next read retries */ })
    return liveBuildCache!.reply
  }
  if (plan.kind === 'join') return (await liveBuildInFlight!.promise).reply
  return buildLiveReply(key)
}

async function buildLiveReply(key: string): Promise<LiveBuildCache['reply']> {
  const promise = (async () => {
    const w = await loadTaskWorld()
    const nowMs = Date.now()
    const owners = conversationOwners(w.rollupRows)
    // Comments are only the SOURCE of a legacy piece's delivered commit (its handback): the subtask-level ones, grouped once.
    const commentsOfTask = new Map<string, typeof w.book.comments>()
    for (const c of w.book.comments) { const l = commentsOfTask.get(c.taskId); if (l) l.push(c); else commentsOfTask.set(c.taskId, [c]) }
    const details = w.book.tasks.map(task => buildTaskDetail({
      owners,
      nativeShown: nativeExperimentalOn(),
      task,
      attempts: w.book.attempts,
      rows: w.rollupRows,
      metas: w.metas,
      costOf: w.costOf,
      comments: commentsOfTask.get(task.id) ?? [],
      threads: [],
      subtasks: w.book.subtasks.filter(t => t.taskId === task.id),
      files: [],
    }))
    const labels = new Map(w.book.statuses.map(s => [s.id, s.label]))
    // S0c: the Live reads the STORED stage of each status; a label never classifies a card.
    const stageById = new Map(w.book.statuses.flatMap(s => (s.stage !== undefined ? [[s.id, s.stage] as const] : [])))
    // FLUXO.ENTREGA-DSL: the delivery records are the state machine; the Live is their projection.
    const deliveries = await (async () => {
      try {
        const { createDeliveryStore } = await import('../delivery/store')
        return new Map(Object.entries((await createDeliveryStore().read()).deliveries))
      } catch { return new Map() }
    })()
    // Which clones to ask is per commit: the server does not run inside a checkout, so the repositories come from the
    // sessions' own directories, the task's repository and the repositories agentistics knows (`release-repos.ts`).
    const pieces = legacyReviewShaPieces(details, w.book.events, deliveries, id => stageById.get(id))
    const taskById = new Map(w.book.tasks.map(t => [t.id, t]))
    const dirsFor = dirsForShas({
      pieces,
      rowsOf: id => { const t = taskById.get(id); return t ? rowsOfTask(t, w.rollupRows, owners) : [] },
      metas: w.metas.values(),
    })
    const publishedShas = publishedAmong([...pieces.keys()], nowMs, undefined, dirsFor)
    const proof = await (async () => {
      try {
        const { outcomes } = await (await import('../delivery/host')).deliveryService().proofOutcomes()
        return {
          suggestions: new Map([...outcomes].flatMap(([id, o]) => (o.suggestion ? [[id, o.suggestion] as const] : []))),
          proven: new Set([...outcomes].flatMap(([id, o]) => (o.proven ? [id] : []))),
          unchecked: new Set([...outcomes].flatMap(([id, o]) => (o.unchecked ? [id] : []))),
          uncheckedWhy: new Map([...outcomes].flatMap(([id, o]) => (o.unchecked ? [[id, o.unchecked] as const] : []))),
        }
      } catch { return {} }
    })()
    // The stored session roles (a small file): a leader/worker whose folder or label says "qa" is not the QA's.
    const roleOf = await (async () => {
      try {
        const [{ readRolesDoc, roleOfRow }, { AGENTISTICS_DATA_DIR }] = await Promise.all([import('./session-roles'), import('../config')])
        const doc = await readRolesDoc(AGENTISTICS_DATA_DIR)
        return (s: { id: string; conversationId?: string }) => roleOfRow(doc.roles, s)
      } catch { return undefined }
    })()
    const forecastKey = `${key}|${Math.floor(nowMs / FORECAST_BUCKET_MS)}`
    if (forecastHistoryCache?.key !== forecastKey) {
      forecastHistoryCache = { key: forecastKey, history: prepareForecastHistory({
        details, events: w.book.events, nowMs, deliveries, statusLabel: id => labels.get(id), statusStage: id => stageById.get(id),
      }) }
    }
    const overrunAnchors = await readForecastAnchors()
    const reply = buildLive({ details, events: w.book.events, nowMs, statusLabel: id => labels.get(id), statusStage: id => stageById.get(id), deliveries, publishedShas,
      forecastHistory: forecastHistoryCache.history, overrunAnchors, ...(roleOf ? { roleOf } : {}), ...proof })
    const result = { key, builtAtMs: Date.now(), reply }
    liveBuildCache = result
    return result
  })()
  liveBuildInFlight = { key, promise }
  try { return (await promise).reply } finally {
    if (liveBuildInFlight?.promise === promise) liveBuildInFlight = null
  }
}

/**
 * The version each piece with NO delivery-record version shipped in, PROVEN by the repository: the first release tag
 * that contains a commit the piece delivered (its handback/`legacyReviewShas`). Key = the Live piece key. The Delivery
 * calendar links these to versions; a piece nothing proves anything about is simply absent. Never waits for git (40 commits per
 * background pass, each git call has its own timeout), so a calendar read never waits on a whole history.
 */
const SHA_BATCH = 40
const SHA_MISS_TTL_MS = 10 * 60_000
/** sha → the version a release tag (or the squash that carried it) proved. A positive answer is permanent. */
const shaVersion = new Map<string, { version: string; publishedAt: number | null }>()
const shaMissAt = new Map<string, number>()
let shaRefill: Promise<void> | null = null
/** Test seam: wait for the background pass, or forget everything. */
export const pieceVersionsIdle = (): Promise<void> => shaRefill ?? Promise.resolve()
export function resetPieceVersionsForTest(): void { shaVersion.clear(); shaMissAt.clear(); shaPiecesMemo = null }

/** See the block above the memo: answers from the memo, resolves the rest in the background (40 commits per pass). */
/**
 * Which commits each piece delivered, and the clones to ask about each — a whole task-detail build, so it is kept per
 * SOURCE VERSION (the same stat key the Live build uses): a calendar read with nothing changed reuses it instead of
 * rebuilding every task's detail (that rebuild made a warm calendar read ~10x slower in QA r2).
 */
let shaPiecesMemo: { key: string; pieces: ReturnType<typeof legacyReviewShaPieces>; dirsFor: (sha: string) => readonly string[] } | null = null
onBookWrite(() => { shaPiecesMemo = null })

async function shaPiecesOfBook(): Promise<NonNullable<typeof shaPiecesMemo>> {
  const key = await liveSourceVersion()
  if (shaPiecesMemo?.key === key) return shaPiecesMemo
  const w = await loadTaskWorld()
  const owners = conversationOwners(w.rollupRows)
  const commentsOfTask = new Map<string, typeof w.book.comments>()
  for (const c of w.book.comments) { const l = commentsOfTask.get(c.taskId); if (l) l.push(c); else commentsOfTask.set(c.taskId, [c]) }
  const details = w.book.tasks.map(task => buildTaskDetail({
    owners, nativeShown: nativeExperimentalOn(), task, attempts: w.book.attempts, rows: w.rollupRows, metas: w.metas, costOf: w.costOf,
    comments: commentsOfTask.get(task.id) ?? [], threads: [], subtasks: w.book.subtasks.filter(t => t.taskId === task.id), files: [],
  }))
  const pieces = legacyReviewShaPieces(details, w.book.events)
  const taskById = new Map(w.book.tasks.map(t => [t.id, t]))
  const dirsFor = dirsForShas({
    pieces, rowsOf: id => { const t = taskById.get(id); return t ? rowsOfTask(t, w.rollupRows, owners) : [] }, metas: w.metas.values(),
  })
  shaPiecesMemo = { key, pieces, dirsFor }
  return shaPiecesMemo
}

export async function pieceVersionsFromTags(): Promise<Record<string, string>> {
  return Object.fromEntries(Object.entries(await pieceReleasesFromTags()).map(([k, r]) => [k, r.version]))
}

/** Same proof as `pieceVersionsFromTags`, plus WHEN the tag was made (git's own date in the piece's repo; null when not read yet). */
export async function pieceReleasesFromTags(): Promise<Record<string, { version: string; publishedAt: number | null }>> {
  const { pieces, dirsFor } = await shaPiecesOfBook()
  // Never wait for git: what is known NOW is answered, the rest (newest commits first, a bounded batch per pass, one
  // pass at a time) is resolved in the background and the next read — the calendar is rebuilt every few seconds — has it.
  const now = Date.now()
  const todo = [...pieces.keys()].reverse().filter(sha => !shaVersion.has(sha) && (shaMissAt.get(sha) ?? 0) < now - SHA_MISS_TTL_MS)
  if (todo.length > 0 && !shaRefill) {
    shaRefill = (async () => {
      for (const sha of todo.slice(0, SHA_BATCH)) {
        const version = await firstTagContaining(sha, dirsFor(sha)).catch(() => null)
        if (version) shaVersion.set(sha, { version, publishedAt: await tagDateIn(version, dirsFor(sha)).catch(() => null) }); else shaMissAt.set(sha, Date.now())
      }
    })().finally(() => { shaRefill = null })
  }
  return joinPieceReleases(pieces, shaVersion)
}

/** PURE: each piece's release = the newest version among the commits IT named (a commit's version never leaks to another piece). */
export function joinPieceReleases(
  pieces: ReadonlyMap<string, readonly ShaPiece[]>,
  versions: ReadonlyMap<string, { version: string; publishedAt: number | null }>,
): Record<string, { version: string; publishedAt: number | null }> {
  const out: Record<string, { version: string; publishedAt: number | null }> = {}
  for (const [sha, found] of versions) {
    if (!pieces.has(sha)) continue
    const version = found.version
    for (const p of pieces.get(sha) ?? []) {
      const key = p.subtaskId ? `${p.taskId}/${p.subtaskId}` : p.taskId
      // A piece naming several commits ships with the LAST of them.
      const cur = out[key]
      if (!cur || version.localeCompare(cur.version, undefined, { numeric: true }) > 0) out[key] = found
    }
  }
  return out
}

/** The pieces the Live lists as "antigas" (same cached build the screen reads): the ONE set every antigas surface acts on. */
export async function liveAntigaPieces(): Promise<Array<{ id: string; taskId: string }>> {
  const reply = await liveReplyForBook()
  return (reply.oldReviews ?? []).map(d => ({ id: d.subtaskId ?? d.taskId, taskId: d.taskId }))
}

export interface ListTasksOptions {
  /** Step one of the split load: open tasks + anything touched in the last two days. */
  recent?: boolean
  /** The HTTP list cuts each description to a card's worth; callers that want the text omit this. */
  clip?: boolean
}

type ListCacheEntry = { key: string; builtAtMs: number; reply: TaskListReply }
const listCache = new Map<string, ListCacheEntry>()
const listInFlight = new Map<string, { key: string; promise: Promise<ListCacheEntry> }>()
const LIST_CACHE_KEYS = 8

// A build already in flight must not be joined by a read that follows the write (same key, same
// mtime and size would otherwise hand it the pre-write reply).
let listGeneration = 0
onBookWrite(() => { listGeneration++; listCache.clear(); listInFlight.clear() })

async function buildListReply(filter?: TaskFilter): Promise<TaskListReply> {
  const w = await loadTaskWorld()
  const scoped = scopeMetas(w.metas, filter)
  const tasks = buildTaskList({
    tasks: w.book.tasks,
    attempts: w.book.attempts,
    rows: w.rollupRows,
    metas: scoped.metas,
    costOf: w.costOf,
    comments: w.book.comments,
    threads: w.book.threads,
    subtasks: w.book.subtasks,
    files: w.book.files,
    nativeShown: nativeExperimentalOn(),
  })
  const reply: TaskListReply = {
    tasks,
    overview: buildBoardOverview({
      tasks: w.book.tasks, rows: w.rollupRows, metas: scoped.metas, costOf: w.costOf,
      statusIds: w.book.statuses.map(s => s.id),
    }),
    excludedByFilter: scoped.excluded,
    total: tasks.length,
  }
  return nativeExperimentalOn() ? reply : scrubNativeDeep(reply, hiddenNativeNamesEver(w.rollupRows, w.book.nativeSessions, w.book.events))
}

/**
 * The list, cached the way the live line is (`liveReplyForBook`): keyed by the book + registry
 * versions and the filter, the key taken BEFORE the world is read, at most `LIVE_REPLY_MAX_AGE_MS`
 * old (sessions move the cost figures without a book write), and one build shared by concurrent
 * callers. A book write drops every entry at once.
 */
async function cachedListReply(filter?: TaskFilter): Promise<TaskListReply> {
  const filterKey = JSON.stringify(filter ?? {})
  const key = `${await liveSourceVersion()}|${filterKey}`
  const hit = listCache.get(filterKey)
  if (hit?.key === key && Date.now() - hit.builtAtMs < LIVE_REPLY_MAX_AGE_MS) return hit.reply
  const flying = listInFlight.get(filterKey)
  if (flying?.key === key) return (await flying.promise).reply
  const generation = listGeneration
  const promise = (async () => {
    const entry: ListCacheEntry = { key, builtAtMs: Date.now(), reply: await buildListReply(filter) }
    // A write that landed while this was building made it stale whatever its key says.
    if (generation !== listGeneration) return entry
    listCache.set(filterKey, entry)
    while (listCache.size > LIST_CACHE_KEYS) listCache.delete(listCache.keys().next().value as string)
    return entry
  })()
  listInFlight.set(filterKey, { key, promise })
  try { return (await promise).reply } finally {
    if (listInFlight.get(filterKey)?.promise === promise) listInFlight.delete(filterKey)
  }
}

export async function listTasks(filter?: TaskFilter, opts: ListTasksOptions = {}): Promise<TaskListReply> {
  const full = await cachedListReply(filter)
  if (!opts.recent && !opts.clip) return full
  const base = opts.recent ? recentRows(full.tasks, Date.now()) : full.tasks
  return {
    ...full,
    tasks: opts.clip ? clipDetails(base) : base,
    ...(opts.recent ? { partial: true } : {}),
  }
}

/**
 * Attachments as an assistant reads them: the stored `{name, path}` plus the `url` that serves it
 * (the chat's own attachment door). Applied to the detail reply only — the book keeps the bare
 * reference, so the store never holds a URL that a changed port would make wrong.
 */
export function withAttachmentRefs<C extends { attachments?: ChatAttachmentRef[] }>(c: C): C {
  if (!c.attachments || c.attachments.length === 0) return c
  return { ...c, attachments: c.attachments.map(chatAttachmentRef) }
}

export async function showTask(
  ref: string,
  filter?: TaskFilter,
): Promise<TaskDetailReply | null> {
  const w = await loadTaskWorld()
  const task = findTask(ref, w.book.tasks)
  if (!task) return null
  const scoped = scopeMetas(w.metas, filter)
  const reply: TaskDetailReply = {
    excludedByFilter: scoped.excluded,
    task: buildTaskDetail({
      task,
      nativeShown: nativeExperimentalOn(),
      attempts: w.book.attempts,
      rows: w.rollupRows,
      metas: scoped.metas,
      costOf: w.costOf,
      comments: w.book.comments.filter(c => c.taskId === task.id).map(withAttachmentRefs),
      threads: w.book.threads.filter(t => t.taskId === task.id),
      subtasks: w.book.subtasks.filter(t => t.taskId === task.id),
      files: w.book.files.filter(f => f.taskId === task.id),
    }),
  }
  return nativeExperimentalOn() ? reply : scrubNativeDeep(reply, hiddenNativeNamesEver(w.rollupRows, w.book.nativeSessions, w.book.events))
}

/**
 * Test seam for `liveDeliveries`: the fleet rows the route maps. Only the FLEET is injected, so a test drives the real
 * route (row mapping, roles, describeLive) and a regression in the mapping itself — not in `liveRowOf` — fails it.
 */
export interface LiveDeliveriesIo {
  readFleet?: (lang: 'en') => Promise<Awaited<ReturnType<typeof import('./fleet-web')['readLiveFleet']>>>
}

/**
 * The LIVE DELIVERY line: active pieces, their stage and an ETA with its source (`task-live.ts`).
 * Built from the same detail the task page reads, so the line can never disagree with a task's own
 * page about which sessions it holds. Tasks that are `done` with no history to give are skipped
 * outright — only a done task can feed the ETA's samples, and one with no subtask or session
 * contributes nothing.
 */
export async function liveDeliveries(filters: LiveFilters = {}, io: LiveDeliveriesIo = {}): Promise<LiveView> {
  const nowMs = Date.now()
  const replyPromise = liveReplyForBook()
  // The fleet and the stored roles are read WHERE the view is built, so the page and the MCP tool
  // answer from one source. A fleet that cannot be read costs the agent state, never the line.
  let rows: FleetRowLite[] = []
  let leaderIds = new Set<string>()
  let leadsOf = new Map<string, readonly string[]>()
  let fleetRead: 'ok' | 'unknown' = 'ok'
  try {
    const { readLiveFleet } = await import('./fleet-web')
    const { loadRoles, defaultRoleDeps, roleOfRow, rolesDocUnreadable, leadsOfRows } = await import('./session-roles')
    const { registryUnreadable } = await import('./registry')
    const fleet = await (io.readFleet ?? readLiveFleet)('en')
    rows = fleet.map(r => liveRowOf(r))
    // Checked BEFORE listRoles: loading a corrupt document rewrites it as an empty one, after which
    // the check would see a healthy file and a lost leader would read as "no leader".
    const rolesUnreadable = await rolesDocUnreadable((await import('../config')).AGENTISTICS_DATA_DIR)
    const rolesDoc = await loadRoles(await defaultRoleDeps())
    const roles = rolesDoc.roles
    leaderIds = new Set(fleet.filter(r => roleOfRow(roles, r) === 'leader').map(r => r.id))
    leadsOf = new Map(leadsOfRows(rolesDoc, fleet))
    // LIVE.COLUNAS-PRESAS C3: a live leader also leads what its predecessors (handoff chain) and the workers it started
    // (parentSessionId, through the chain) were filed on. Read from the registry, ended rows included; nothing is written.
    const [{ readRegistry }, { inheritedLeads, mergeLeads }, { isLiveState }] = await Promise.all([import('./registry'), import('./leader-succession'), import('@agentistics/core')])
    const liveLeaders = new Set(fleet.filter(r => leaderIds.has(r.id) && isLiveState(r.state)).map(r => r.id))
    leadsOf = mergeLeads(leadsOf, inheritedLeads(await readRegistry().catch(() => []), liveLeaders))
    if (rolesUnreadable || await registryUnreadable()) fleetRead = 'unknown'
  } catch { fleetRead = 'unknown' /* no fleet: preserve uncertainty; never claim a leader is absent */ }
  const reply = await replyPromise
  const { liveRuntimeFacts } = await import('./live-runtime')
  const runtime = await liveRuntimeFacts(nowMs).catch(() => ({}))
  const view = describeLive({ reply, rows, leaderIds, leadsOf, nowMs, filters, runtime, fleetRead })
  // A card with no live leader for over N hours is told ONCE (bell). At most every 10 min, over the UNFILTERED line, and only
  // when the fleet was read (an unreadable fleet must never read as "no leader"). Fire and forget: never slows or fails the read.
  if (fleetRead === 'ok' && nowMs - lastOrphanSweepMs > ORPHAN_SWEEP_EVERY_MS) {
    lastOrphanSweepMs = nowMs
    void (async () => {
      const [{ sweepOrphanReviews, orphanHours, leaderLiveOf }, { AGENTISTICS_DATA_DIR }] = await Promise.all([import('./orphan-review-notice'), import('../config')])
      const all = describeLive({ reply, rows, leaderIds, leadsOf, nowMs, filters: { tab: 'all', period: 'all' }, runtime, fleetRead })
      await sweepOrphanReviews({
        cards: all.deliveries.map(d => ({ key: d.key, title: d.title, stage: d.stage, stageSinceMs: d.stageSinceMs, old: d.old === true, ...(d.leaderAvailability ? { leaderAvailability: d.leaderAvailability } : {}) })),
        nowMs, dataDir: AGENTISTICS_DATA_DIR, leaderLive: leaderLiveOf(all.leaders), hours: orphanHours(process.env.AGENTISTICS_ORPHAN_REVIEW_HOURS),
      })
    })().catch(() => {})
  }
  return view
}

const ORPHAN_SWEEP_EVERY_MS = 10 * 60_000
let lastOrphanSweepMs = 0

/** Create a task. Title is required; a description is not — a task nobody described is a task. */
export async function createTask(o: { title: string; detail?: string; type?: string; /** urgent | high | medium | low; absent = low. FLUXO.AVISOS 9. */ priority?: string; dueDate?: string; /** The write came from a verified SESSION: a missing due day is estimated and flagged. */ bySession?: boolean }): Promise<Task | null> {
  const title = o.title.trim()
  if (!title) return null
  const w = await loadTaskWorld()
  // Same title = same work. Creating a second one silently would split a delivery's metrics in two
  // with nothing on screen saying why.
  const existing = w.book.tasks.find(t => t.title === title)
  if (existing) return existing
  // Creating a name again lifts its tombstone: the delete was about that record, not a ban on the
  // words.
  await w.store.clearTombstone(legacyTaskId(title))
  const now = new Date().toISOString()
  const task: Task = {
    id: newTaskId(),
    title,
    status: 'todo',
    // Said at creation (`agentistics_task_create`), else `low`: a board of defaults nobody chose means priority means nothing.
    priority: o.priority !== undefined ? migratePriority(o.priority) : 'low',
    createdAt: now,
    updatedAt: now,
    ...(o.detail?.trim() ? { detail: o.detail.trim() } : {}),
    // Only a KNOWN type sticks — an unknown one is dropped, like a task nobody classified.
    ...(o.type && isKnownTypeId(o.type, w.book.types) ? { type: o.type } : {}),
    // A typed day wins; a session's write with none gets an ESTIMATED one (flagged), a person's is never forced.
    ...(o.dueDate?.trim() ? { dueDate: o.dueDate.trim() }
      : needsEstimate({ bySession: o.bySession === true, dueDate: undefined }) ? { dueDate: estimatedDue(), dueEstimated: true } : {}),
  }
  await w.store.upsertTask(task, unattributedContext())
  return task
}

export async function editTask(
  ref: string,
  patch: {
    title?: string
    detail?: string
    priority?: string
    /** A type id from the vocabulary; `''` clears it. */
    type?: string
    dueDate?: string
    /** OVERDUE.REACAO: why the due day moves. REQUIRED to change the due day of an item that is overdue now. */
    reason?: string
    startDate?: string
    labels?: string[]
    /** The task's repository (`owner/name` or a git URL); `''` clears it. An unusable one refuses the whole edit. */
    repo?: string
    actor?: string
    /** The write came from a verified SESSION: a task left with no due day gets an ESTIMATED one. */
    bySession?: boolean
  },
  /** Filled with the estimated due day when the server estimated one, so the door can tell the session. */
  report?: { estimatedDue?: string; refused?: typeof OVERDUE_NEEDS_REASON },
): Promise<boolean> {
  const w = await loadTaskWorld()
  const task = findTask(ref, w.book.tasks)
  if (!task) return false
  const repoEdit = patch.repo !== undefined ? normalizeTaskRepo(patch.repo) : undefined
  if (repoEdit && !repoEdit.ok) return false
  const nextRepo = repoEdit?.ok ? repoEdit.repo : undefined
  const now = new Date().toISOString()
  // An UNKNOWN priority word is refused rather than coerced: `migratePriority` would read it as
  // `none`, which is a real answer ("nobody has said") and would silently overwrite a real one.
  const priority = patch.priority !== undefined ? migratePriority(patch.priority) : undefined
  // An unknown type is refused (nothing written) — a type is a vocabulary entry, not free text.
  const nextType = patch.type !== undefined ? patch.type.trim() : undefined
  if (nextType && !isKnownTypeId(nextType, w.book.types)) return false
  // A typed day wins and clears the estimate flag; a session's edit that leaves the task with NO day gets an estimated one.
  const typedDue = patch.dueDate !== undefined ? patch.dueDate.trim() : undefined
  const standing = typedDue !== undefined ? typedDue : task.dueDate
  const estimate = needsEstimate({ bySession: patch.bySession === true, dueDate: standing || undefined, closed: isClosedStatus(task.status) })
  if (estimate && report) report.estimatedDue = estimatedDue()
  const dueColumns = estimate ? { dueDate: report?.estimatedDue ?? estimatedDue(), dueEstimated: true }
    : typedDue !== undefined ? { dueDate: typedDue, dueEstimated: false } : {}
  // OVERDUE.REACAO: an overdue task's due day cannot be moved (or cleared) without saying why. Judged INSIDE the store's
  // lock against the CURRENT record: a day moved to the past since this door read the board is judged as it is now.
  let before: Task = task
  let needsReason = false
  let moved: DueReason | undefined
  const columns: TaskPatch = {
    ...(nextType !== undefined ? { type: nextType } : {}),
    ...(patch.title?.trim() ? { title: patch.title.trim() } : {}),
    // An EMPTY description is a deliberate clearing, which is why it is not filtered out the way an
    // empty title is: a title is an identity, a description is a note. Same for every field below:
    // an empty string CLEARS, an absent key leaves the value alone.
    ...(patch.detail !== undefined ? { detail: patch.detail.trim() } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...dueColumns,
    ...(patch.startDate !== undefined ? { startDate: patch.startDate.trim() } : {}),
    // A repository written by an EDIT is said by somebody on purpose: provenance `explicit`, and the session it may once
    // have been copied from is forgotten. Only an explicit repository counts for leading (`leadOp`).
    ...(nextRepo !== undefined ? { repo: nextRepo, repoSource: 'explicit' as const, repoFromSession: '' } : {}),
    ...(patch.labels !== undefined
      ? { labels: patch.labels.map(l => l.trim()).filter(Boolean) }
      : {}),
    updatedAt: now,
  }
  const ok = await w.store.patchTask(task.id, columns, {
    guard: unattributedContext(),
    gate: current => {
      before = current
      needsReason = dueChangeNeedsReason(current, { dueDate: patch.dueDate, reason: patch.reason }, Date.now())
      // The store applies `columns` after this gate: the reason lands in the SAME write as the new day.
      moved = dueReasonFor(current, patch, columns.dueDate, patch.actor?.trim() || 'you')
      if (moved) columns.dueReason = moved
      return needsReason
    },
  })
  if (needsReason && report) report.refused = OVERDUE_NEEDS_REASON
  if (!ok) return false
  const changes: TaskEvent[] = []
  const actor = patch.actor?.trim() || 'you'
  if (priority !== undefined && priority !== (task.priority ?? 'low')) {
    changes.push(event(task.id, actor, 'priority', { from: task.priority ?? 'low', to: priority }))
  }
  if (nextType !== undefined && nextType !== (task.type ?? '')) {
    changes.push(event(task.id, actor, 'type', { from: task.type ?? '', to: nextType }))
  }
  if (nextRepo !== undefined && nextRepo !== (task.repo ?? '')) {
    changes.push(event(task.id, actor, 'repo', { from: task.repo ?? '', to: nextRepo }))
  }
  await w.store.logEvents(changes)
  const toRecord = moved ?? unrecordedDueMove(before, patch)
  if (toRecord) await recordDueMove(task.id, undefined, toRecord)
  return true
}

/** The writers of the overdue paths' records, named so a test can make one fail. */
export const overdueRecordWriters = {
  event: (store: import('./task-store').TaskStore, e: TaskEvent): Promise<unknown> => store.logEvents([e]),
  comment: async (taskId: string, o: { author: string; body: string; subtaskId?: string }): Promise<void> => {
    const out = await addComment(taskId, o)
    if (!out.ok) throw new Error(`overdue comment refused: ${out.reason}`)
  },
}

/**
 * What this write must keep about a LATE day it moves (or clears); `undefined` when it moves none. `stored` is the day
 * this write actually saves, which differs from the asked one when the server estimates it.
 */
function dueReasonFor(current: { dueDate?: string; status: string; dueEstimated?: boolean }, patch: { dueDate?: string; reason?: string }, stored: string | undefined, by: string): DueReason | undefined {
  const why = patch.reason?.trim()
  const requested = patch.dueDate?.trim()
  if (!why || requested === undefined || requested === (current.dueDate ?? '') || !isOverdue(current, Date.now())) return undefined
  return { at: new Date().toISOString(), reason: why, from: current.dueDate ?? '', to: stored?.trim() ?? requested, requested, by }
}

/**
 * A RETRY of an already-applied move (the same request, or the day it stored, with the same reason): the stored
 * justification, to complete its record from.
 */
function unrecordedDueMove(before: { dueReason?: DueReason }, patch: { dueDate?: string; reason?: string }): DueReason | undefined {
  const last = before.dueReason
  const asked = patch.dueDate?.trim()
  if (!last || asked === undefined || patch.reason?.trim() !== last.reason) return undefined
  return asked === last.to || asked === last.requested ? last : undefined
}

/**
 * The comment and the `overdue` entry of a late day's move, composed from the item's `dueReason`. Best effort (the reason is
 * already saved with the day) and idempotent: each is written only when the item does not hold it yet.
 */
async function recordDueMove(taskId: string, subtaskId: string | undefined, m: DueReason): Promise<void> {
  const w = await loadTaskWorld()
  const mine = (x: { taskId: string; subtaskId?: string | undefined }) => x.taskId === taskId && (x.subtaskId ?? '') === (subtaskId ?? '')
  const on = subtaskId ? { subtaskId } : {}
  const author = m.by ?? 'you'
  const body = `Due day moved ${m.from || '(none)'} → ${m.to || '(none)'}: ${m.reason}`
  if (!w.book.events.some(e => mine(e) && e.kind === 'overdue' && e.at === m.at)) {
    const entry = event(taskId, author, 'overdue', { from: m.from, to: m.to, detail: `due day moved: ${m.reason}` })
    await overdueRecordWriters.event(w.store, { ...entry, at: m.at, ...on }).catch(() => undefined)
  }
  if (!w.book.comments.some(c => mine(c) && c.body === body && c.createdAt >= m.at)) {
    await overdueRecordWriters.comment(taskId, { author, body, ...on }).catch(() => undefined)
  }
}

/** One log line. The store caps the log; this only ever writes what happened. */
function event(
  taskId: string,
  actor: string,
  kind: string,
  o: { from?: string; to?: string; detail?: string } = {},
): TaskEvent {
  return {
    id: newEventId(), taskId, actor, kind, at: new Date().toISOString(),
    ...(o.from !== undefined ? { from: o.from } : {}),
    ...(o.to !== undefined ? { to: o.to } : {}),
    ...(o.detail !== undefined ? { detail: o.detail } : {}),
  }
}

/**
 * TAKE a task — the multi-agent primitive.
 *
 * The decision is the store's, under the lock (see `TaskStore.claimTask`); this layer only resolves
 * the reference, defaults the lease, and records what happened. A refusal NAMES the holder and when
 * their lease runs out, because "somebody has it" without saying who leaves the caller with nothing
 * to do but retry blindly.
 */
export async function claimTask(o: {
  ref: string
  by: string
  leaseMs?: number
  sessionId?: string
  note?: string
  takeover?: boolean
}): Promise<{ ok: boolean; task?: Task; reason?: string; heldBy?: string; until?: string }> {
  const w = await loadTaskWorld()
  const task = findTask(o.ref, w.book.tasks)
  if (!task) return { ok: false, reason: 'no_such_task' }
  const by = o.by.trim()
  if (!by) return { ok: false, reason: 'no_actor' }
  const res = await w.store.claimTask({
    id: task.id, by, nowMs: Date.now(),
    leaseMs: o.leaseMs && o.leaseMs > 0 ? o.leaseMs : DEFAULT_LEASE_MS,
    ...(o.sessionId ? { sessionId: o.sessionId } : {}),
    ...(o.note ? { note: o.note } : {}),
    ...(o.takeover ? { takeover: true } : {}),
  })
  if (!res.ok) {
    return {
      ok: false,
      reason: res.reason,
      ...(res.task?.claim ? { heldBy: await claimHolderShown(res.task.claim), until: res.task.claim.expiresAt } : {}),
    }
  }
  await w.store.logEvents([event(task.id, by, 'claim', {
    to: res.task.claim?.expiresAt ?? '',
    ...(o.takeover ? { detail: 'takeover' } : {}),
  })])
  return { ok: true, task: res.task }
}

/** Who a refusal says holds a lease: `assistant` for a hidden native session (RE-QA r8). */
async function claimHolderShown(claim: { by: string; sessionId?: string }): Promise<string> {
  if (nativeExperimentalOn()) return claim.by
  const w = await loadTaskWorld()
  return anonClaimHolder(claim, hiddenNativeNames(w.rollupRows)) ? 'assistant' : claim.by
}

export async function releaseTask(o: { ref: string; by: string; force?: boolean }):
Promise<{ ok: boolean; reason?: string; heldBy?: string }> {
  const w = await loadTaskWorld()
  const task = findTask(o.ref, w.book.tasks)
  if (!task) return { ok: false, reason: 'no_such_task' }
  const res = await w.store.releaseTask({
    id: task.id, by: o.by.trim(), ...(o.force ? { force: true } : {}),
  })
  if (!res.ok) {
    return { ok: false, reason: res.reason, ...(res.task?.claim ? { heldBy: await claimHolderShown(res.task.claim) } : {}) }
  }
  await w.store.logEvents([event(task.id, o.by.trim() || 'you', 'release')])
  return { ok: true }
}

/**
 * What an agent can pick up right now, and why the rest is withheld.
 *
 * The FILTER applies to the sessions a task's numbers are read from, not to which tasks exist, so
 * this deliberately takes none: "what can I work on" is not a question about a date range.
 */
export async function nextTasks(o: { actor?: string; limit?: number } = {}): Promise<{
  ready: Array<{ task: Task; position: number }>
  withheld: Array<{ id: string; title: string; why: string; detail?: string }>
  progress: ReturnType<typeof boardProgress>
}> {
  const w = await loadTaskWorld()
  const nowMs = Date.now()
  const plan = planNext({
    tasks: w.book.tasks, nowMs,
    ...(o.actor ? { actor: o.actor } : {}),
    ...(o.limit !== undefined ? { limit: o.limit } : {}),
  })
  // A lease a hidden native session holds reads as `assistant` (RE-QA r8); the plan itself ran on the real one.
  const shown = nativeExperimentalOn()
  const names = shown ? new Set<string>() : hiddenNativeNamesEver(w.rollupRows, w.book.nativeSessions, w.book.events)
  const anon = (t: Task) => shown ? t : scrubHiddenNativeClaim(t, names)
  const reply = {
    ready: plan.ready.map(r => ({ ...r, task: anon(r.task) })),
    withheld: plan.withheld.map(x => ({
      id: x.task.id,
      title: x.task.title,
      why: x.why.reason,
      ...(x.why.reason === 'blocked' ? { detail: x.why.by.join(', ') } : {}),
      ...(x.why.reason === 'claimed' ? { detail: `${anon(x.task).claim?.by ?? x.why.by} until ${x.why.until}` } : {}),
      ...(x.why.reason === 'status' ? { detail: x.why.status } : {}),
    })),
    progress: boardProgress(w.book.tasks, nowMs),
  }
  return shown ? reply : scrubNativeDeep(reply, names)
}

/** What the board concluded and when (`task-deliveries.ts`). Reads the book alone: no session store. */
export async function taskDeliveries(): Promise<Delivery[]> {
  const book = await openTaskStore().read()
  return deliveriesOf(book.tasks, book.subtasks)
}

/** The activity log, newest FIRST here — a reader starts at what just happened. */
export async function taskActivity(o: { ref?: string; limit?: number } = {}): Promise<TaskEvent[]> {
  const w = await loadTaskWorld()
  const task = o.ref ? findTask(o.ref, w.book.tasks) : null
  if (o.ref && !task) return []
  const all = task ? w.book.events.filter(e => e.taskId === task.id) : w.book.events
  const shown = nativeExperimentalOn()
  const newestFirst = scrubHiddenNativeEvents(all, w.book.nativeSessions, shown).reverse()
  return o.limit !== undefined ? newestFirst.slice(0, Math.max(0, o.limit)) : newestFirst
}

/**
 * Move a card by hand, within the column it is being dropped into.
 *
 * `index` is the position among the cards of that STATUS after the move, which is what a drag
 * actually knows. Moving between columns is a status change and is `markTask`'s job — done here it
 * would be two facts written by one call, and a failure halfway would leave the card in a column
 * its status does not name.
 */
export async function moveTask(o: { ref: string; index: number; actor?: string }):
Promise<{ ok: boolean; reason?: string }> {
  const w = await loadTaskWorld()
  const task = findTask(o.ref, w.book.tasks)
  if (!task) return { ok: false, reason: 'no_such_task' }
  const column = w.book.tasks
    .filter(t => t.status === task.status)
    .sort((a, b) => compareBy({ key: 'manual', dir: 'asc' }, { task: a }, { task: b }))
  await w.store.setRanks(planMove(column, task.id, o.index))
  await w.store.logEvents([event(task.id, o.actor?.trim() || 'you', 'move', {
    detail: `${task.status}#${o.index + 1}`,
  })])
  return { ok: true }
}

/**
 * r7 (re-QA r5 F4): the `<ref>` of `POST /api/tasks/<ref>/subtasks` must be the task the subtask belongs to. `ok` also for an id that names
 * no subtask (the door answers that itself); `no_such_task` / `wrong_task` are refused by the route, so a leader of T cannot act on T2's piece through T's path.
 */
export async function subtaskPathCheck(ref: string, subtaskId: string): Promise<'ok' | 'no_such_task' | 'wrong_task'> {
  const w = await loadTaskWorld()
  const task = findTask(ref, w.book.tasks)
  if (!task) return 'no_such_task'
  const found = w.book.subtasks.find(t => t.id === subtaskId)
  return found && found.taskId !== task.id ? 'wrong_task' : 'ok'
}

export async function deleteTask(ref: string, guard: GuardContext): Promise<boolean> {
  const w = await loadTaskWorld()
  const task = findTask(ref, w.book.tasks)
  if (!task) return false
  const ok = await w.store.removeTask(task.id, (remove, held) => withEvidenceDeletion({ taskId: task.id }, async () => {
    const removed = await remove()
    if (removed) await deleteTaskFiles(task.id)
    return removed
  }, held), { guard })
  if (!ok) return false
  // The bytes go with the record. The SESSIONS do not — see `TaskStore.removeTask`.
  // And the NAME leaves `preferences.finishedTasks`, which is the other place the migration reads
  // from: a tombstone alone would stop the re-mint while the cockpit went on listing it as finished.
  const prefs = await readPreferences().catch(() => null)
  const current = prefs?.finishedTasks ?? []
  if (current.includes(task.title)) {
    await writePreferences({ finishedTasks: current.filter(t => t !== task.title) }).catch(() => undefined)
  }
  return true
}

/**
 * Leave a comment on a task, or — with `subtaskId` — on one of its subtasks or subtask GROUPS.
 * An unknown, deleted or foreign subtask is REFUSED with a sentence (`planCommentTarget`), never
 * quietly filed on the task. The activity log names the target, so "someone commented" always says
 * on WHAT.
 */
export async function addComment(
  ref: string,
  o: {
    author: string; body: string; subtaskId?: string; attachments?: unknown
    /** Post INTO this thread (must be on the same task). */
    threadId?: string
    /** Open a thread and post into it, in one call. A session may only use `handback`/`block`. */
    newThread?: { title: string; kind?: ThreadKind; id?: string }
    /** A VERIFIED session id — the route verifies (`session-identity.ts`), never this function. */
    session?: string
    message?: { to: string; kind: 'handback' | 'block' | 'question' | 'notice'; /** FLUXO.AVISOS 8: one slice of a longer piece, not the end of it. */ intermediate?: boolean }
    /** The person wrote it on the board (no session identity). */
    owner?: boolean
    /** What the record is (handback, block, decision). Absent = a note. */
    kind?: CommentKind
  },
): Promise<
  | { ok: true; id: string; threadId?: string }
  | { ok: false; reason: 'empty' | 'no_such_task' | 'no_such_thread' | 'bad_title' | 'session_kind' | CommentTargetRefusal; message: string }
> {
  const body = o.body.trim()
  // Only paths inside agentop's attachments directory survive — see `commentAttachments.ts`.
  const attachments = sanitizeCommentAttachments(o.attachments, resolveAttachmentRead)
  if (!body && attachments.length === 0) {
    return { ok: false, reason: 'empty', message: 'A comment needs a body or an attachment.' }
  }
  const w = await loadTaskWorld()
  const task = findTask(ref, w.book.tasks)
  if (!task) return { ok: false, reason: 'no_such_task', message: `No task "${ref}" exists.` }
  const author = o.author.trim() || 'unknown'
  // A THREAD decides the target: a comment in a thread lives where the thread lives.
  let threadId: string | undefined
  let subtaskId: string | undefined = o.subtaskId
  if (o.newThread) {
    const opened = await openThread(task.id, {
      title: o.newThread.title, ...(o.newThread.kind ? { kind: o.newThread.kind } : {}), ...(o.newThread.id ? { id: o.newThread.id } : {}),
      ...(o.subtaskId ? { subtaskId: o.subtaskId } : {}), openedBy: author, ...(o.session ? { session: o.session } : {}),
    })
    if (!opened.ok) return opened as Extract<typeof opened, { ok: false }> & { reason: 'bad_title' | 'session_kind' | CommentTargetRefusal | 'no_such_task' }
    threadId = opened.thread.id
    subtaskId = opened.thread.subtaskId
  } else if (o.threadId) {
    const thread = w.book.threads.find(t => t.id === o.threadId && t.taskId === task.id)
    if (!thread) return { ok: false, reason: 'no_such_thread', message: `No thread "${o.threadId}" on this task.` }
    threadId = thread.id
    subtaskId = thread.subtaskId
  }
  const plan = planCommentTarget(task.id, subtaskId, w.book.subtasks)
  if (!plan.ok) return plan
  const id = newCommentId()
  await w.store.addComment({
    id,
    taskId: task.id,
    ...(plan.subtaskId ? { subtaskId: plan.subtaskId } : {}),
    author,
    body,
    ...(attachments.length > 0 ? { attachments } : {}),
    createdAt: new Date().toISOString(),
    ...(threadId ? { threadId } : {}),
    ...(o.session ? { role: 'session' as const, sessionId: o.session } : o.owner ? { role: 'owner' as const } : {}),
    ...(o.kind && o.kind !== 'note' ? { kind: o.kind } : {}),
  })
  if (threadId) await noteThreadComment(threadId, o.session)
  await w.store.logEvents([event(task.id, author, 'comment', { detail: o.message && o.session ? JSON.stringify({ message: { ...o.message, from: o.session } }) : commentTargetPhrase(plan.target) })])
  // FILIACAO.TOAST: a verified WORKER filed on this task with no subtask that reports on a piece of it
  // is filed on that piece (`task-worker-filing.ts`), so the piece it delivered can reach `done`.
  // Best effort: the comment is already durable and a refused filing (a blocked piece) changes nothing.
  if (o.session && plan.subtaskId) await fileReportingWorker(task.id, plan.subtaskId, o.session, w).catch(() => undefined)
  return { ok: true, id, ...(threadId ? { threadId } : {}) }
}

/** See `addComment`: the forward half of `task-worker-filing.ts`. */
async function fileReportingWorker(taskId: string, subtaskId: string, sessionId: string, w: TaskWorld): Promise<void> {
  const row = w.registryRows.find(r => r.id === sessionId)
  if (!row || row.taskId !== taskId || row.subtaskId) return
  const { effectiveRole } = await import('./session-roles')
  const { workerFilingTarget } = await import('./task-worker-filing')
  const target = workerFilingTarget({ row, role: await effectiveRole(row), commentTaskId: taskId, commentSubtaskId: subtaskId, subtasks: w.book.subtasks })
  if (target) await attachSession(taskId, sessionId, { subtaskId: target })
}

/**
 * FILIACAO.TOAST — the one-shot repair of an existing store: every worker conversation filed on a
 * task with no subtask whose verified comments name exactly one piece of it is filed there
 * (`planWorkerFilingBackfill`). Idempotent; `apply: false` is the dry run. `agentop task refile`.
 */
export async function backfillWorkerFiling(o: { apply: boolean }): Promise<{
  planned: { sessionId: string; taskId: string; subtaskId: string }[]
  filed: { sessionId: string; taskId: string; subtaskId: string }[]
  refused: { sessionId: string; taskId: string; subtaskId: string; reason: string }[]
  ambiguous: { sessionId: string; taskId: string; subtaskIds: string[] }[]
}> {
  const w = await loadTaskWorld()
  const { effectiveRole } = await import('./session-roles')
  const { planWorkerFilingBackfill } = await import('./task-worker-filing')
  const roles = new Map<string, 'leader' | 'worker' | undefined>()
  for (const r of w.registryRows) if (r.taskId && !r.subtaskId) roles.set(r.id, await effectiveRole(r))
  const plan = planWorkerFilingBackfill({ rows: w.registryRows, comments: w.book.comments, subtasks: w.book.subtasks, roleOf: r => roles.get(r.id) })
  const filed: typeof plan.file = []
  const refused: { sessionId: string; taskId: string; subtaskId: string; reason: string }[] = []
  if (o.apply) for (const f of plan.file) {
    const out = await attachSession(f.taskId, f.sessionId, { subtaskId: f.subtaskId })
    if (out.ok) filed.push(f); else refused.push({ ...f, reason: out.reason })
  }
  return { planned: plan.file, filed, refused, ambiguous: plan.ambiguous }
}

/** An empty body is a DELETE by another name, so it is refused rather than silently blanking a row. */
export async function editComment(commentId: string, body: string): Promise<boolean> {
  const text = body.trim()
  if (!text) return false
  const w = await loadTaskWorld()
  return await w.store.editComment(commentId, text)
}

/** S0d.6: who a comment speaks as — `undefined` when no comment carries that id. A plain book read, no world. */
export async function commentRole(commentId: string): Promise<'owner' | 'session' | null | undefined> {
  const { createTaskStore } = await import('./task-store')
  const c = (await createTaskStore(bookFile()).read()).comments.find(x => x.id === commentId)
  return c ? (c.role ?? null) : undefined
}

export async function removeComment(commentId: string): Promise<boolean> {
  const w = await loadTaskWorld()
  return await w.store.removeComment(commentId)
}

/**
 * Add a subtask — loose by default, or a GROUP (§F.1) when `o.isGroup` is true. `isGroup` is decided
 * only here: nothing today offers a way to convert an existing subtask into a group afterwards (or
 * a group back into a loose subtask), so a group's shape is fixed at creation.
 *
 * Returns the new subtask's id, or `null` on failure — the "create a group with…" gesture needs the
 * id back to join both the picked sibling and the row it was started from to it in the same flow
 * (`patchSubtask({ parentGroupId })`), which a bare boolean could not carry.
 */
export async function addSubtask(
  ref: string, title: string, o: { isGroup?: boolean; dueDate?: string; bySession?: boolean } = {},
): Promise<string | null> {
  return (await addSubtaskDetailed(ref, title, o))?.id ?? null
}

/** `addSubtask`, answering with the due day the piece ended up with — typed, or ESTIMATED when a session filed it with none. */
export async function addSubtaskDetailed(
  ref: string, title: string, o: { isGroup?: boolean; dueDate?: string; bySession?: boolean; guard?: GuardContext } = {},
): Promise<{ id: string; dueDate?: string; dueEstimated?: boolean } | null> {
  const t = title.trim()
  if (!t) return null
  const w = await loadTaskWorld()
  const task = findTask(ref, w.book.tasks)
  if (!task) return null
  const now = new Date().toISOString()
  const id = newSubtaskId()
  const typed = o.dueDate?.trim() || undefined
  const dueDate = typed ?? (needsEstimate({ bySession: o.bySession === true, dueDate: undefined }) ? estimatedDue() : undefined)
  const dueEstimated = typed === undefined && dueDate !== undefined
  const guard = o.guard ?? unattributedContext()
  await w.store.upsertSubtask({
    id, taskId: task.id, title: t,
    status: 'todo', done: false, createdAt: now, updatedAt: now,
    ...(o.isGroup === true ? { isGroup: true } : {}),
    ...(dueDate ? { dueDate } : {}),
    ...(dueEstimated ? { dueEstimated: true } : {}),
  }, guard)
  return { id, ...(dueDate ? { dueDate } : {}), ...(dueEstimated ? { dueEstimated: true } : {}) }
}

/**
 * Change any column of a subtask.
 *
 * `done` is never taken from the caller — it is derived from `status`, because two fields for one
 * fact drift and a row reading `done: false, status: 'done'` has no correct interpretation. A
 * caller that ticks the box sends `status: 'done'`; one that moves the status gets the tick free.
 *
 * A move INTO `done` requires a session filed under this specific subtask — see
 * docs/superpowers/specs/2026-09-11-alm-session-linking-ux.md §A.2. The guard is
 * `found.status !== 'done'`: a patch that is not actually a transition into `done` (editing the due
 * date of an already-done subtask) must not re-trigger it.
 *
 * `parentGroupId` (joining/leaving a group, §F.1) is checked BEFORE any of the above: a bad
 * reference is refused outright (`invalid_group`) rather than silently dropped, because joining a
 * group is a deliberate act and a caller who asked to join something needs to know it did not
 * happen — see `checkParentGroup`. Joining a group is ALSO refused when the subtask already has a
 * session filed on it (`subtask_has_sessions`) — a MEMBER never gets a rollup bucket of its own
 * (`subtaskViews` excludes it outright), so that session's cost would silently drop out of every
 * visible breakdown the instant it joins, while the task's own total keeps counting it.
 *
 * The `done_needs_session` gate below is SKIPPED for a group MEMBER (`Subtask.parentGroupId` set):
 * `task-attach.ts`'s `planAttach` unconditionally refuses filing a session on a member
 * (`subtask_in_group`), so a member can never satisfy "a session filed under this specific
 * subtask" — checking it here would make `done` permanently unreachable for every member and
 * defeat the whole point of `groupProgress` (§F.1): a member earns `done` through its own
 * completion (comments/attachments/status), never through a session it can never carry. A subtask
 * that is itself a GROUP (`isGroup: true`) keeps the gate unchanged — it is filed on exactly like a
 * loose subtask and still needs one of its own to close.
 *
 * That membership check runs against the EFFECTIVE post-patch `parentGroupId`
 * (`nextParentGroupId`), never against `found`'s pre-patch value: a single PATCH can combine
 * leaving a group (`parentGroupId: ''`) with `status: 'done'` in one call, and `found` still names
 * the OLD group while the record actually being written is already a loose subtask. Gating on the
 * stale value let a member leave its group and reach `done` with zero sessions filed on it, in one
 * request — the exact invariant this gate exists to hold.
 *
 * **The legacy `groupId` (§B) and the current `isGroup`/`parentGroupId` pair (§F) may never both
 * name a group on the same record** — two independent, unreconciled "which group" answers on one
 * subtask. Refused (`group_field_conflict`, the same 422 shape as `invalid_group`) rather than
 * having one silently win over the other, checked ONLY when this patch actually writes to one of
 * the two fields — an old row that already carries a stale `groupId` from before this rule existed
 * is left alone until the caller next touches either column. `isGroup` itself is never checked here
 * because it is decided at creation and this patch type offers no way to change it.
 *
 * `stagedSession` (board task t-918cc82233) is refused with `subtask_in_group` when this subtask is
 * a group MEMBER — reusing `isGroupMember`, never reimplementing the rule `task-attach.ts` already
 * states for filing a real session: a member can never receive one, so a draft that could never be
 * fired there is refused at the same point, judged against the EFFECTIVE post-patch
 * `parentGroupId` (`nextParentGroupId`) for the same reason the `done` gate below is. CLEARING the
 * draft (`stagedSession: null`) is never refused this way — a stale draft left over from before a
 * subtask joined a group must still be removable.
 *
 * **`startedAt`/`deliveredAt` are never taken from the caller** — there is no field for either in
 * this patch, on purpose (a product owner asked for these to be system facts, never something a
 * person types). They are stamped HERE, after the write, on an ACTUAL transition
 * (`found.status !== status`): `marksStart` stamps this subtask's own `startedAt` the first time it
 * leaves `backlog`/`todo` for real progress, and the SAME transition bubbles the stamp up to the
 * PARENT task's own `startedAt` too (only if the parent does not already have one — the task's is
 * the EARLIEST such moment across itself and every subtask, and time only moves forward, so "not
 * already set" is exactly "earlier than anything stamped since"). `subtaskDone(status)` stamps this
 * subtask's own `deliveredAt` the moment it reaches `done`. Once ALL of a task's TOP-LEVEL subtasks
 * (loose subtasks and groups; a group's MEMBERS are excluded — `statusAfterAllSubtasksDone`'s own
 * note explains why) are `done`, the parent is walked through `markTask` itself — the very same
 * `done_needs_session` gate a manual move to `done` goes through, never a second, looser path (and
 * it always passes here, because every top-level item that just reached `done` already needed a
 * session filed on IT to get there).
 */
/**
 * ENTREGA.GARANTIDA S2a — what a door answers when the STORE's guard refuses a write (`GuardRefused`, before a byte of either
 * document landed) or cannot take its locks (`GuardBusy`). One shape for REST, MCP and CLI, so all three say the same sentence.
 */
export interface GuardInfo { code: string; message: string; messagePt: string; missing: string[]; piece: string; status: 422 | 409 }
export type GuardReply = { ok: false; message: string; guard: GuardInfo }

export function guardInfoOf(e: unknown): GuardInfo | null {
  if (e instanceof GuardRefused) return { code: e.code, message: e.message, messagePt: e.messagePt, missing: e.missing, piece: e.piece, status: 422 }
  if (e instanceof GuardBusy) return { code: e.code, message: e.message, messagePt: 'outro processo do agentop está escrevendo no quadro; tente de novo', missing: [], piece: '', status: 409 }
  return null
}

async function guardedDoor<R>(run: () => Promise<R>): Promise<R | GuardReply> {
  try { return await run() } catch (e) {
    const info = guardInfoOf(e)
    if (!info) throw e
    return { ok: false, message: info.code, guard: info }
  }
}

/**
 * B.2 S1 (spec-on-board §4) — the facts the criteria gate and door read that live OUTSIDE the board: a piece's current
 * HEAD (O-4: a met `test` at an older head is open again), the evidence a piece carries (`met` checks its ids, kind and
 * head), whether the owner is away (a leader may waive only then), and a registry row's role. Defaults read the delivery
 * service, preferences and `effectiveRole`; a test replaces any of them (`setCriteriaFactsForTest`).
 */
export interface CriteriaEvidenceItem { id: string; kind: string; headSha: string | null; by: unknown; fileId?: string; repoRef?: { repo: string; sha: string; path: string } }
export interface CriteriaEvidence { items: CriteriaEvidenceItem[]; headSha: string | null }
export interface CriteriaFacts {
  headOf(pieceKey: string): Promise<string | null>
  evidenceOf(pieceKey: string): Promise<CriteriaEvidence | null>
  /** M2: a report item's text (its verdict line decides); null when it cannot be read (a repoRef, a missing file). */
  reportText(taskId: string, item: CriteriaEvidenceItem): Promise<string | null>
  ownerAway(): Promise<boolean>
  roleOfRow(row: unknown): Promise<string>
}
const defaultCriteriaFacts: CriteriaFacts = {
  evidenceOf: async piece => {
    const r = await (await import('../delivery/host')).deliveryService().evidenceList(piece).catch(() => null)
    if (!r || !r.ok) return null
    return { items: r.evidence.map(i => ({ id: i.id, kind: i.kind, headSha: i.headSha, by: i.by, ...(i.fileId ? { fileId: i.fileId } : {}), ...(i.repoRef ? { repoRef: i.repoRef } : {}) })), headSha: r.binding.headSha }
  },
  reportText: async (taskId, item) => {
    if (!item.fileId) return null
    const bytes = await readTaskFile(taskId, item.fileId).catch(() => null)
    return bytes ? new TextDecoder('utf-8', { fatal: false }).decode(bytes) : null
  },
  headOf: async piece => (await criteriaFacts().evidenceOf(piece))?.headSha ?? null,
  ownerAway: async () => {
    const { awayActive, parseAwayState } = await import('@agentistics/core')
    const prefs = await readPreferences().catch(() => null)
    return awayActive(parseAwayState((prefs as { away?: unknown } | null)?.away), Date.now())
  },
  roleOfRow: async row => String(await (await import('./session-roles')).effectiveRole(row as never)),
}
let criteriaOverride: Partial<CriteriaFacts> = {}
const criteriaFacts = (): CriteriaFacts => ({ ...defaultCriteriaFacts, ...criteriaOverride })
/** Test seam (out-of-process tests only): replace some of the criteria facts; `null` restores the defaults. */
export function setCriteriaFactsForTest(f: Partial<CriteriaFacts> | null): void { criteriaOverride = f ?? {} }

/**
 * The HEADs a criteria judgement of `scope` needs: one per piece carrying a met `test` criterion (`needsHead`), so a board
 * with no criteria — or with none that can go stale — costs no git read and behaves exactly as before.
 */
function headKeysOf(scope: readonly ScopedCriterion[], taskId: string): string[] {
  if (!needsHead(scope)) return []
  return [...new Set(scope.filter(s => s.criterion.verify.kind === 'test' && s.criterion.state === 'met').map(s => s.subtaskId ?? taskId))]
}
/**
 * Reads the HEADs not already in `into` (git/delivery: OUTSIDE the store's lock). A piece with no recorded head answers
 * `null` (unknown: nothing to be stale against). A read that THROWS is not "unknown" — it is a HEAD nobody could read, so
 * it is stored as `UNREAD_HEAD` and a met `test` on that piece is judged stale: the move fails CLOSED with
 * `criteria_open` / `criteria_unverified` and the keys, exactly like an unread HEAD on the last attempt (S1 r4).
 */
async function readHeads(keys: readonly string[], into: Map<string, string | null>): Promise<void> {
  const facts = criteriaFacts()
  for (const key of keys) if (!into.has(key)) into.set(key, await facts.headOf(key).catch(() => UNREAD_HEAD))
}
/** Never a real sha: a HEAD that could not be read (unread on the last attempt, or a read that threw) judges a met `test` as stale (fails closed). */
const UNREAD_HEAD = '(head not read)'

/** What a criteria refusal adds to a door's answer. */
export type CriteriaRefusal =
  | { ok: false; message: 'criteria_open'; openCriteria: OpenCriterion[] }
  | { ok: false; message: 'criteria_unverified'; missing: string[]; openCriteria: OpenCriterion[] }

/**
 * §4, PURE and synchronous so it can run INSIDE the store's lock against the CURRENT record (S1 r3): `done` → every
 * criterion in scope met/waived (`criteria_open`); `in_review` → no open test/evidence/print (`criteria_unverified`). No
 * option skips it. `heads` was read outside the lock; a HEAD the current scope needs and `heads` lacks is answered as
 * `needHeads` (the door reads them and judges again), or — `last` — as unread, which fails closed.
 */
function judgeCriteria(to: string, piece: CriteriaPiece, subtasks: readonly CriteriaSubtask[], taskId: string, heads: ReadonlyMap<string, string | null>, last: boolean): CriteriaRefusal | { needHeads: string[] } | null {
  if (to !== 'done' && to !== 'in_review') return null
  const scope = criteriaScope(piece, { subtasks })
  if (scope.length === 0) return null
  const keys = headKeysOf(scope, taskId)
  const missing = keys.filter(k => !heads.has(k))
  if (missing.length && !last) return { needHeads: missing }
  const open = openCriteria(scope, sid => { const k = sid ?? taskId; return heads.has(k) ? heads.get(k) ?? null : UNREAD_HEAD })
  if (to === 'done') return open.length ? { ok: false, message: 'criteria_open', openCriteria: open } : null
  const unverified = unverifiedKeys(open)
  return unverified.length ? { ok: false, message: 'criteria_unverified', missing: unverified, openCriteria: open.filter(o => o.kind !== 'manual') } : null
}

/**
 * The atomic shape every criteria-gated move takes (S1 r3, re-QA r2 MUST): `attempt` runs ONE store mutation whose gate
 * calls `judge` INSIDE the lock. HEADs are read before it (from the caller's snapshot `hint`) and, when the current record
 * needs one the snapshot did not, read and the move tried again — at most `CRITERIA_ATTEMPTS` times, the last failing closed.
 */
const CRITERIA_ATTEMPTS = 3
async function gatedMove<T>(hint: readonly string[], attempt: (judge: (to: string, piece: CriteriaPiece, subtasks: readonly CriteriaSubtask[], taskId: string) => CriteriaRefusal | null) => Promise<T>): Promise<{ refused: CriteriaRefusal } | { value: T }> {
  const heads = new Map<string, string | null>()
  await readHeads(hint, heads)
  for (let i = 0; ; i++) {
    const last = i >= CRITERIA_ATTEMPTS - 1
    const seen: { need: string[]; refused: CriteriaRefusal | null } = { need: [], refused: null }
    const value = await attempt((to, piece, subtasks, taskId) => {
      seen.need = []; seen.refused = null
      const j = judgeCriteria(to, piece, subtasks, taskId, heads, last)
      // Not a refusal: the write is withheld until the HEADs the CURRENT record needs have been read.
      if (j && 'needHeads' in j) { seen.need = j.needHeads; return { ok: false, message: 'criteria_open', openCriteria: [] } }
      seen.refused = j
      return j
    })
    if (seen.need.length && !last) { await readHeads(seen.need, heads); continue }
    return seen.refused ? { refused: seen.refused } : { value }
  }
}

/** The open criteria of `piece` judged now (async, outside any lock): the `pr_merge` gate and the snapshot HEAD hint. */
async function openCriteriaOf(piece: CriteriaPiece, subtasks: readonly CriteriaSubtask[], taskId: string): Promise<OpenCriterion[]> {
  const scope = criteriaScope(piece, { subtasks })
  if (scope.length === 0) return []
  const heads = new Map<string, string | null>()
  await readHeads(headKeysOf(scope, taskId), heads)
  return openCriteria(scope, sid => heads.get(sid ?? taskId) ?? null)
}

/** The open criteria of one piece (subtask id, or the task id for the task-level piece) — the delivery flow's `pr_merge` gate reads it. */
export async function pieceOpenCriteria(pieceKey: string): Promise<OpenCriterion[]> {
  const w = await loadTaskWorld()
  const sub = w.book.subtasks.find(s => s.id === pieceKey)
  if (sub) return openCriteriaOf({ kind: 'subtask', id: sub.id }, w.book.subtasks.filter(s => s.taskId === sub.taskId), sub.taskId)
  const task = w.book.tasks.find(t => t.id === pieceKey)
  if (!task) return []
  return openCriteriaOf({ kind: 'task', criteria: task.criteria }, w.book.subtasks.filter(s => s.taskId === task.id), task.id)
}

/**
 * `agentistics_task_criteria` / `POST /api/tasks/<ref>/criteria` / `agentop task criteria` — the ONE door (§8.1).
 * `subtaskId` absent = the task's own (delivery-level) criteria. Every change is an activity event (`criterion.*`) and a
 * comment on the piece carrying the §8.2 chips line (D-24). WHO may do what is derived from the guard's principal, never
 * from the request:
 *  - list: anyone;
 *  - add / edit / reopen: the owner, the task's leader, or the engine (flow) — a worker cannot rewrite its own bar;
 *  - met / fail: also the piece's OWN session; `met` needs evidence ids of THIS piece, of a kind the verify kind accepts,
 *    at the piece's current HEAD (recorded as `met.headSha`); a `manual` met needs a `report` unless the owner sets it;
 *  - waive: the owner, or the task's leader while the owner is away (`away: true`); a reason is required; a request
 *    naming a role is refused unless it equals the derived one, and `system` never passes here (D-25);
 *  - O-5: `PR-rerun` is met only by the engine (flow principal) with a `rerunId`.
 */
export interface CriteriaInput {
  action?: unknown; subtaskId?: unknown; key?: unknown; text?: unknown; verify?: unknown; reqKeys?: unknown
  evidenceIds?: unknown; reason?: unknown; role?: unknown; rerunId?: unknown
}
export type CriteriaReply =
  | { ok: true; status: 200; piece: string; criteria: import('@agentistics/core').Criterion[]; line: string; waiversToConfirm: ReturnType<typeof import('@agentistics/core').waiversToConfirm> }
  | { ok: false; status: number; error: string; sentence: string; missing?: string[] }

const CRITERIA_ACTIONS = ['list', 'add', 'edit', 'met', 'fail', 'waive', 'reopen'] as const

export async function taskCriteria(ref: string, input: CriteriaInput, guard: GuardContext, actorHint?: string): Promise<CriteriaReply> {
  const core = await import('@agentistics/core')
  const no = (status: number, error: string, sentence: string, missing?: string[]): CriteriaReply => ({ ok: false, status, error, sentence, ...(missing ? { missing } : {}) })
  const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
  const action = s(input.action) ?? 'list'
  if (!(CRITERIA_ACTIONS as readonly string[]).includes(action)) return no(400, 'bad_action', `action must be one of ${CRITERIA_ACTIONS.join(', ')}`)
  const w = await loadTaskWorld()
  const task = findTask(ref, w.book.tasks)
  if (!task) return no(404, 'no_such_task', `no task matches ${ref}`)
  const subtaskId = s(input.subtaskId)
  const sub = subtaskId ? w.book.subtasks.find(x => x.id === subtaskId) : undefined
  if (subtaskId && !sub) return no(404, 'no_such_subtask', `subtask ${subtaskId} does not exist`)
  if (sub && sub.taskId !== task.id) return no(422, 'wrong_delivery', `subtask ${sub.id} belongs to task ${sub.taskId}, not ${task.id}`)
  const pieceKey = sub?.id ?? task.id
  const current = (sub ? sub.criteria : task.criteria) ?? []
  const everyTaskCriterion = criteriaScope({ kind: 'task', criteria: task.criteria }, { subtasks: w.book.subtasks.filter(x => x.taskId === task.id) })
  const answer = (list: import('@agentistics/core').Criterion[]): CriteriaReply => ({
    ok: true, status: 200, piece: pieceKey, criteria: list, line: core.criteriaChipsLine(list),
    waiversToConfirm: core.waiversToConfirm(sub ? list.map(criterion => ({ criterion, subtaskId: sub.id })) : everyTaskCriterion),
  })
  if (action === 'list') return answer(current)

  // WHO — derived from the principal (D-25).
  const facts = criteriaFacts()
  const p = guard.principal as { kind: string; id?: string; engine?: string }
  let caller: import('@agentistics/core').CriteriaCaller = 'unattributed'
  let actor = actorHint?.trim() || 'unattributed'
  if (p.kind === 'owner') { caller = 'owner'; actor = 'owner' }
  else if (p.kind === 'flow') { caller = 'flow'; actor = `flow:${p.engine ?? 'engine'}` }
  else if (p.kind === 'session' && p.id) {
    actor = p.id
    const row = w.registryRows.find(r => r.id === p.id) as { id: string; taskId?: string; subtaskId?: string } | undefined
    if (row?.taskId === task.id && (await facts.roleOfRow(row).catch(() => '')) === 'leader') caller = 'leader'
    else if (row?.taskId === task.id && (sub ? row.subtaskId === sub.id : !row.subtaskId)) caller = 'piece'
    else caller = 'worker'
  }
  const curator = caller === 'owner' || caller === 'leader' || caller === 'flow'
  const now = new Date().toISOString()
  const key = s(input.key)
  const reason = s(input.reason)
  const rerunId = s(input.rerunId)
  const ids = Array.isArray(input.evidenceIds) ? [...new Set(input.evidenceIds.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()))] : []
  type Crit = import('@agentistics/core').Criterion
  type Decision = { next: Crit[]; eventKind: string; eventDetail: string; reopenedFrom: string; extraNote: string }

  const ownerAway = action === 'waive' && caller === 'leader' ? await facts.ownerAway().catch(() => false) : false
  const wantsEvidence = (action === 'met' || action === 'fail') && (ids.length > 0 || action === 'met')
  const ev = wantsEvidence ? await facts.evidenceOf(pieceKey).catch(() => null) : null
  const items = ev?.items ?? []
  const chosen = items.filter(i => ids.includes(i.id))
  const pieceRows = w.registryRows.filter(r => r.taskId === task.id && (sub ? r.subtaskId === sub.id : !r.subtaskId)) as Array<{ id: string; model?: string }>
  const authors: Array<{ id: string; model?: string | null }> = []
  for (const r of pieceRows) if ((await facts.roleOfRow(r).catch(() => '')) !== 'leader') authors.push({ id: r.id, model: r.model ?? null })
  const reports = action === 'met' ? await Promise.all(chosen.filter(i => i.kind === 'report').map(async i => {
    const by = typeof i.by === 'string' ? i.by : ''
    const row = w.registryRows.find(r => r.id === by) as { model?: string } | undefined
    const text = await facts.reportText(task.id, i).catch(() => null)
    return { id: i.id, by, model: row?.model ?? null, verdict: text === null ? null : core.reportVerdictPasses(text) }
  })) : []

  let refusal: CriteriaReply | null = null
  const decide = (current: readonly Crit[], book: import('./task-model').TaskBook): Decision | CriteriaReply => {
    let next = current.map(c => ({ ...c }))
    let eventKind = ''
    let eventDetail = ''
    let reopenedFrom = ''
    let extraNote = ''
    if (action === 'add') {
      if (!curator) return no(403, 'criteria_not_allowed', 'only the owner, the task leader or the engine adds a criterion')
      const text = s(input.text)
      const v = input.verify && typeof input.verify === 'object' ? input.verify as { kind?: unknown; ref?: unknown } : { kind: input.verify }
      const kind = typeof v.kind === 'string' ? v.kind.split(':')[0]! : ''
      const vref = s(v.ref) ?? (typeof v.kind === 'string' && v.kind.includes(':') ? v.kind.slice(v.kind.indexOf(':') + 1).trim() || undefined : undefined)
      if (!key) return no(400, 'key_required', 'a criterion needs a key (AC-n)')
      if (!text) return no(400, 'text_required', 'a criterion needs a testable sentence')
      if (!(core.CRITERION_VERIFY_KINDS as readonly string[]).includes(kind)) return no(400, 'verify_required', 'verify must be test, evidence, print or manual')
      const freshTask = book.tasks.find(t => t.id === task.id)
      const taken = criteriaScope({ kind: 'task', criteria: freshTask?.criteria }, { subtasks: book.subtasks.filter(x => x.taskId === task.id) })
      if (taken.some(x => x.criterion.key === key) || next.some(x => x.key === key)) return no(409, 'key_taken', `${key} already exists on this task`)
      const reqKeys = Array.isArray(input.reqKeys) ? input.reqKeys.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()) : []
      next.push({ id: `ac-${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`, key, text, verify: { kind: kind as import('@agentistics/core').CriterionVerifyKind, ...(vref ? { ref: vref } : {}) }, reqKeys, state: 'open', textHash: core.criterionTextHash(text) })
      eventKind = 'criterion.added'; eventDetail = `${key}: ${text}`
      return { next, eventKind, eventDetail, reopenedFrom, extraNote }
    }
    if (!key) return no(400, 'key_required', 'name the criterion by its key (AC-n)')
    const at = next.findIndex(c => c.key === key)
    if (at < 0) return no(404, 'no_such_criterion', `no criterion ${key} on ${pieceKey}`)
    const c = next[at]!
    if (action === 'edit') {
      if (!curator) return no(403, 'criteria_not_allowed', 'only the owner, the task leader or the engine edits a criterion')
      const text = s(input.text) ?? c.text
      const v = input.verify && typeof input.verify === 'object' ? input.verify as { kind?: unknown; ref?: unknown } : undefined
      const kind = v && typeof v.kind === 'string' && (core.CRITERION_VERIFY_KINDS as readonly string[]).includes(v.kind) ? v.kind as import('@agentistics/core').CriterionVerifyKind : c.verify.kind
      const ref = v ? s(v.ref) : c.verify.ref
      const hash = core.criterionTextHash(text)
      const changed = hash !== c.textHash || kind !== c.verify.kind || (ref ?? '') !== (c.verify.ref ?? '')
      const was = c.state
      next[at] = { ...c, text, verify: { kind, ...(ref ? { ref } : {}) }, textHash: hash,
        ...(changed && was !== 'open' ? { state: 'open' as const, met: undefined, failed: undefined, waiver: undefined } : {}) }
      eventKind = 'criterion.edited'; eventDetail = key
      if (changed && was !== 'open') reopenedFrom = was
    } else if (action === 'reopen') {
      if (!curator) return no(403, 'criteria_not_allowed', 'only the owner, the task leader or the engine reopens a criterion')
      next[at] = { ...c, state: 'open', met: undefined, failed: undefined, waiver: undefined }
      eventKind = 'criterion.reopened'; eventDetail = `${key} (era ${c.state})${reason ? `: ${reason}` : ''}`
    } else if (action === 'waive') {
      const role = core.waiverRoleFor(caller, ownerAway)
      const asked = s(input.role)
      if (!role || (asked !== undefined && asked !== role)) return no(403, 'waiver_not_allowed', 'a waiver is the owner\'s act, or the task leader\'s while the owner is away; the role is decided by the server')
      if (!reason) return no(400, 'reason_required', 'a waiver needs a reason')
      extraNote = `Renúncia ${key} (${role === 'owner' ? 'dono' : 'líder, dono ausente'}): ${reason}`
      next[at] = { ...c, state: 'waived', met: undefined, failed: undefined, waiver: { by: actor, role, away: role === 'leader', reason, at: now } }
      eventKind = 'criterion.waived'; eventDetail = `${key} (${role}): ${reason}`
    } else {
      if (!(curator || caller === 'piece')) return no(403, 'criteria_not_allowed', 'only the piece\'s own session, the task leader, the owner or the engine sets a criterion met or failed')
      if (action === 'met' && core.isEngineOnlyMetKey(c.key)) {
        if (caller !== 'flow') return no(403, 'rerun_engine_only', `${c.key} is set met only by the engine's independent review run, never by hand`)
        if (!rerunId) return no(400, 'rerun_id_required', `${c.key} met needs the review run id (rerunId)`)
      }
      if (action === 'met' && c.verify.kind === 'manual' && caller === 'piece') {
        return no(403, 'manual_self_review', `${c.key} is a manual criterion: it is approved by the owner, or by the leader with a report from a reviewer session on another model — never by the piece's own session`)
      }
      const needsEvidence = action === 'met' && !(c.verify.kind === 'manual' && caller === 'owner')
      let head: string | null = null
      if (ids.length || needsEvidence) {
        if (needsEvidence && ids.length === 0) return no(422, 'evidence_required', `met for a ${c.verify.kind} criterion needs evidence ids of this piece (${core.evidenceKindsFor(c.verify.kind).join(' / ')})`)
        const foreign = ids.filter(id => !items.some(i => i.id === id))
        if (foreign.length) return no(422, 'evidence_not_on_piece', `evidence ${foreign.join(', ')} is not on ${pieceKey}`, foreign)
        if (action === 'met') {
          const kinds = core.evidenceKindsFor(c.verify.kind)
          const wrong = chosen.filter(i => !kinds.includes(i.kind))
          if (wrong.length) return no(422, 'evidence_kind_mismatch', `a ${c.verify.kind} criterion is met by ${kinds.join(' / ')} evidence`, wrong.map(i => i.id))
          head = ev?.headSha ?? chosen[0]?.headSha ?? null
          const stale = head ? chosen.filter(i => i.headSha !== head) : []
          if (stale.length) return no(422, 'evidence_stale', `evidence ${stale.map(i => i.id).join(', ')} is not at the piece's current HEAD ${head!.slice(0, 9)}`, stale.map(i => i.id))
          if (c.verify.kind === 'print' && chosen.length < core.printsNeeded(c.verify.ref)) return no(422, 'evidence_required', `${c.key} needs ${core.printsNeeded(c.verify.ref)} screenshots (${c.verify.ref})`)
          if (c.verify.kind === 'manual' && caller !== 'owner' && caller !== 'flow') {
            for (const r of reports) {
              const why = core.manualReviewerRefusal({ by: r.by, model: r.model }, authors)
              if (why === 'manual_self_review') return no(403, why, `report ${r.id} was written by the piece's own session; a manual criterion needs a reviewer's report`, [r.id])
              if (why === 'manual_reviewer_unknown') return no(403, why, `report ${r.id}: its author is not a registered session with a known model, so "reviewed by another model" cannot be shown`, [r.id])
              if (why === 'manual_same_model') return no(403, why, `report ${r.id} was written on the same model as the piece; a manual criterion needs a reviewer on another model`, [r.id])
              if (r.verdict !== true) return no(422, 'manual_verdict_not_approved', `report ${r.id} ${r.verdict === false ? 'does not approve (its verdict line refuses)' : 'has no readable approving verdict line'}`, [r.id])
            }
          }
        }
      }
      if (action === 'met') {
        next[at] = { ...c, state: 'met', failed: undefined, waiver: undefined, met: { by: actor, at: now, evidenceIds: ids, headSha: head, ...(rerunId && caller === 'flow' ? { rerunId } : {}) } }
        eventKind = 'criterion.met'; eventDetail = `${key}${ids.length ? ` · ${ids.join(', ')}` : ''}`
      } else {
        if (!reason) return no(400, 'reason_required', 'a failed verification needs a reason')
        next[at] = { ...c, state: 'failed', met: undefined, waiver: undefined, failed: { by: actor, at: now, reason, evidenceIds: ids } }
        eventKind = 'criterion.failed'; eventDetail = `${key}: ${reason}`
      }
    }
    next = next.map(x => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined)) as typeof x)
    return { next, eventKind, eventDetail, reopenedFrom, extraNote }
  }

  let decision: Decision | null = null
  let freshScope: ReturnType<typeof criteriaScope> = everyTaskCriterion
  const found = await w.store.updateCriteria(pieceKey, (current, book) => {
    const d = decide(current, book)
    if ('ok' in d) { refusal = d; return null }
    decision = d
    const freshTask = book.tasks.find(t => t.id === task.id)
    const subs = book.subtasks.filter(x => x.taskId === task.id).map(x => (x.id === pieceKey ? { ...x, criteria: d.next } : x))
    freshScope = criteriaScope({ kind: 'task', criteria: sub ? freshTask?.criteria : d.next }, { subtasks: subs })
    return d.next
  }, guard)
  if (!found) return no(404, sub ? 'no_such_subtask' : 'no_such_task', `${pieceKey} no longer exists`)
  if (refusal) return refusal
  const done = decision as Decision | null
  if (!done) return no(409, 'criteria_conflict', 'the criteria changed under this request; read them again')
  let next = done.next

  const line = core.criteriaChipsLine(next)
  const posted = await addComment(task.id, { author: actor, body: done.extraNote ? `${done.extraNote}\n${line}` : line, ...(sub ? { subtaskId: sub.id } : {}) }).catch(() => null)
  if (done.eventKind === 'criterion.waived' && posted && posted.ok) {
    await w.store.updateCriteria(pieceKey, current => {
      if (!current.some(x => x.key === key && x.waiver?.at === now)) return null
      next = current.map(x => (x.key === key && x.waiver?.at === now ? { ...x, waiver: { ...x.waiver, commentId: posted.id } } : x))
      return next
    }, guard)
  }
  const on = sub ? { subtaskId: sub.id } : {}
  await w.store.logEvents([
    { ...event(task.id, actor, done.eventKind, { detail: done.eventDetail }), ...on },
    ...(done.reopenedFrom ? [{ ...event(task.id, actor, 'criterion.reopened', { from: done.reopenedFrom, to: 'open', detail: `${key} (texto mudou, era ${done.reopenedFrom})` }), ...on }] : []),
  ])
  return {
    ok: true, status: 200, piece: pieceKey, criteria: next, line: core.criteriaChipsLine(next),
    waiversToConfirm: core.waiversToConfirm(sub ? next.map(criterion => ({ criterion, subtaskId: sub.id })) : freshScope),
  }
}

/** Every door's write goes through here so a refusal by the store is an ANSWER, never a thrown 500. */
export async function patchSubtask(subtaskId: string, patch: Parameters<typeof patchSubtaskInner>[2], guard: GuardContext) {
  return guardedDoor(() => patchSubtaskInner(subtaskId, guard, patch))
}

async function patchSubtaskInner(subtaskId: string, guard: GuardContext, patch: {
  title?: string
  status?: TaskStatus
  dueDate?: string
  /** OVERDUE.REACAO: why the due day moves. REQUIRED to change the due day of a piece that is overdue now. */
  reason?: string
  /** CHAT.TAREFA-ALTERNAR: how a leader settles a composer request's priority (clears it from `triage`). */
  priority?: TaskPriority
  startDate?: string
  sessionId?: string
  notes?: string
  /** The write came from a verified SESSION: a subtask left with no due day gets an ESTIMATED one (flagged `dueEstimated`). */
  bySession?: boolean
  /** Sanitized against this subtask's OWN siblings — see `sanitizeSubtaskBlockedBy`. */
  blockedBy?: string[]
  /**
   * SUPERSEDED (§F) — see `Subtask.groupId`'s own docblock in `task-model.ts`. Still writable so
   * the §B-era UI keeps working until it moves to `parentGroupId`; no longer read by `subtaskViews`.
   */
  groupId?: string | null
  /**
   * Join (a group's own subtask id) or leave (`null`) a group — §F.1. Refused with
   * `invalid_group` when the id does not name an actual group of this SAME task, or when this
   * subtask is itself a group (a group can never be a member); refused with
   * `subtask_has_sessions` when this subtask already has a session filed on it — see
   * `checkParentGroup`.
   */
  parentGroupId?: string | null
  /** Set (a validated draft) or clear (`null`) the staged session — see this function's own note. */
  stagedSession?: StagedSessionDraft | null
  /** LIVE.COLUNAS-PRESAS: where the piece's work lives, stamped by the HOST only (`piece-provenance.ts`); no REST/MCP body reaches it. */
  provenance?: import('./task-model').SubtaskProvenance
}): Promise<
  {
    ok: true
    /** Set when the server ESTIMATED the due day for this write (a session left the piece with none). */
    dueEstimated?: true; dueDate?: string; notice?: string
  } | {
    ok: false
    message:
      | 'no_such_subtask' | 'done_needs_session' | 'invalid_group' | 'subtask_has_sessions'
      | 'group_field_conflict' | 'subtask_in_group' | 'unknown_status' | 'overdue_needs_reason'
  } | CriteriaRefusal
> {
  const w = await loadTaskWorld()
  const found = w.book.subtasks.find(t => t.id === subtaskId)
  if (!found) return { ok: false, message: 'no_such_subtask' }

  // Same write-time gate `markTask` applies to a task's own status — see its own note. Checked
  // before any of the group/done checks below, which all read `patch.status` themselves.
  if (patch.status !== undefined && !isKnownStatusId(patch.status, w.book.statuses)) {
    return { ok: false, message: 'unknown_status' }
  }

  // Computed once, before any of the checks below: whether THIS subtask id already has a session
  // filed on it right now, regardless of what it is currently filed under. Read by `checkParentGroup`
  // (`subtask_has_sessions`) and by the `done_needs_session` gate further down — both ask the exact
  // same question.
  //
  // Answered by `subtaskHasSession` (`task-report.ts`), NEVER by scanning raw rows: the board shows a
  // conversation on the subtask its NEWEST row names, so an old registry row still saying this
  // subtask (the person moved the conversation elsewhere) is history, not "a session filed here" —
  // counting it refused a group join with "detach the session first" when there was nothing to detach.
  //
  // Read from `rollupRows`, so a HISTORICAL conversation filed on this subtask (`HistoricalSession`)
  // counts exactly like a live one: the recovered subtask is the whole reason those exist, and a
  // done gate that could not see them would go on refusing the very subtasks they were filed to
  // close. It also keeps the group-join rule honest (`subtask_has_sessions`) — a member gets no
  // bucket of its own, so a historical link sitting on it would drop out of every breakdown too.
  const hasSession = subtaskHasSession({ id: found.taskId }, found.id, w.rollupRows)

  // The EFFECTIVE post-patch `parentGroupId` — what this subtask's group membership will be AFTER
  // this write, not what `found` (the pre-patch record) currently holds. A single PATCH can combine
  // leaving a group (`parentGroupId: ''`) with `status: 'done'` in the same call, so the
  // `done_needs_session` gate below must judge the record it is actually about to write, never the
  // stale one — see this function's own docblock.
  const nextParentGroupId = patch.parentGroupId !== undefined
    ? (patch.parentGroupId?.trim() ? patch.parentGroupId.trim() : undefined)
    : found.parentGroupId

  // The superseded `groupId` (§B) and the current `isGroup`/`parentGroupId` pair (§F) may never
  // both name a group on one record — see this function's own docblock. Checked only when this
  // patch actually touches one of the two fields, against the EFFECTIVE post-patch state of both.
  if (patch.groupId !== undefined || patch.parentGroupId !== undefined) {
    const nextGroupId = patch.groupId !== undefined
      ? (patch.groupId?.trim() ? patch.groupId.trim() : undefined)
      : found.groupId
    if (nextGroupId && (found.isGroup === true || nextParentGroupId)) {
      return { ok: false, message: 'group_field_conflict' }
    }
  }

  if (patch.parentGroupId !== undefined && patch.parentGroupId !== null) {
    const wanted = patch.parentGroupId.trim()
    if (wanted) {
      const check = checkParentGroup({
        subtaskId: found.id,
        taskId: found.taskId,
        isGroup: found.isGroup === true,
        parentGroupId: wanted,
        siblings: w.book.subtasks,
        hasSession,
      })
      if (!check.ok) return { ok: false, message: check.reason }
    }
  }

  const status = patch.status ?? found.status
  // See this function's own docblock: a group MEMBER can never hold a session, so the gate is
  // unreachable for it by construction and is skipped rather than left to refuse forever. Judged on
  // `nextParentGroupId` (the post-patch value), not `found` — see above.
  if (status === 'done' && found.status !== 'done' && !isGroupMember({ parentGroupId: nextParentGroupId })) {
    // FILIACAO.TOAST: a verified session of THIS task that reported on the piece is evidence too (a leader
    // that closed it, filed on the task because a conversation lives in one place) — `reportedByTaskSession`.
    // Only this gate reads it; the group-join rule above still asks about FILED sessions alone.
    if (!hasSession) {
      const pieceTaskId = found.taskId
      const pieceId = found.id
      const { reportedByTaskSession } = await import('./task-worker-filing')
      const { conversationOwners } = await import('./task-conversations')
      if (!reportedByTaskSession(pieceTaskId, pieceId, w.book.comments, w.registryRows, conversationOwners(w.rollupRows), w.book.subtasks)) {
        return { ok: false, message: 'done_needs_session' }
      }
    }
  }

  // SETTING a staged draft on a group member is refused for the exact reason `planAttach` refuses
  // to file a real session there — a draft that could never be fired on this row is not a draft
  // worth saving. CLEARING (`null`) is always allowed: a stale draft left over from before this
  // subtask joined a group must still be removable. Judged on `nextParentGroupId`, same as `done`.
  if (patch.stagedSession !== undefined && patch.stagedSession !== null
    && isGroupMember({ parentGroupId: nextParentGroupId })) {
    return { ok: false, message: 'subtask_in_group' }
  }

  const now = new Date().toISOString()
  // B.2 S1 r3 (re-QA r2 MUST): the criteria gate and the write are ONE step under the store's lock, judged against the
  // CURRENT record and book — a `fail` committed after this door read the board can no longer be overwritten or
  // ignored. The record is built from `current` (never from the `found` snapshot), so only the fields of THIS move
  // change. The gate is OUTSIDE the member skip above, so a member (door d) and a group with an open member criterion
  // (door a) are gated too, on the post-patch membership (`nextParentGroupId`), like `done`.
  const hintView = w.book.subtasks.filter(s => s.taskId === found.taskId).map(s => (s.id === found.id ? { ...s, status, parentGroupId: nextParentGroupId } : s))
  // S1 r4: JOINING a group that is already `done` puts this subtask's criteria into that group's scope (AC-19), so the
  // join is judged as the group's own `done` again — a member with an open/failed/stale criterion is refused
  // `criteria_open` with the keys instead of silently reopening the scope of a closed group. A join with nothing open passes.
  const joinsDoneGroup = (subtasks: readonly Subtask[], prior: string | undefined): Subtask | undefined => {
    if (!nextParentGroupId || nextParentGroupId === prior) return undefined
    const group = subtasks.find(s => s.id === nextParentGroupId)
    return group && group.status === 'done' ? group : undefined
  }
  const hintGroup = joinsDoneGroup(w.book.subtasks, found.parentGroupId)
  const hint = [
    ...(status !== found.status && (status === 'done' || status === 'in_review')
      ? headKeysOf(criteriaScope({ kind: 'subtask', id: found.id }, { subtasks: hintView }), found.taskId) : []),
    ...(hintGroup ? headKeysOf(criteriaScope({ kind: 'subtask', id: hintGroup.id }, { subtasks: hintView }), found.taskId) : []),
  ]
  let applied: { prior: Subtask; status: TaskStatus; startsNow: boolean; estimated?: string } | null = null
  let needsReason = false
  let moved: DueReason | undefined
  const move = await gatedMove(hint, judge => w.store.updateSubtask(found.id, (current, book) => {
    applied = null
    const status = patch.status ?? current.status
    // OVERDUE.REACAO: an overdue piece's due day cannot be moved (or cleared) without saying why — unless the same write
    // closes or parks it (an exempt status is not late any more). Judged here, on the CURRENT record under the lock.
    needsReason = !(patch.status !== undefined && OVERDUE_EXEMPT_STATUSES.has(patch.status))
      && dueChangeNeedsReason(current, { dueDate: patch.dueDate, reason: patch.reason }, Date.now())
    if (needsReason) return null
    const nextParent = patch.parentGroupId !== undefined ? nextParentGroupId : current.parentGroupId
    const view = book.subtasks.filter(s => s.taskId === current.taskId).map(s => (s.id === current.id ? { ...s, status, parentGroupId: nextParent } : s))
    if (status !== current.status && (status === 'done' || status === 'in_review')) {
      if (judge(status, { kind: 'subtask', id: current.id }, view, current.taskId)) return null
    }
    const doneGroup = patch.parentGroupId !== undefined ? joinsDoneGroup(book.subtasks, current.parentGroupId) : undefined
    if (doneGroup && judge('done', { kind: 'subtask', id: doneGroup.id }, view, current.taskId)) return null
    // `marksStart`/`subtaskDone` are judged on the ACTUAL transition (`current.status` -> `status`),
    // never on the patch merely repeating the status it already had — see this function's own
    // docblock. Both stamps are written ONLY when not already set, which is what makes them "first
    // time only, frozen forever" rather than something a later patch could quietly bump.
    const startsNow = !current.startedAt && marksStart(current.status, status)
    const finishesNow = !current.deliveredAt && subtaskDone(status) && !subtaskDone(current.status)
    // A typed day wins and clears the flag; a session's edit that leaves the piece with NO day gets an estimated one.
    const standingDue = patch.dueDate !== undefined ? patch.dueDate.trim() : current.dueDate
    const estimated = needsEstimate({ bySession: patch.bySession === true, dueDate: standingDue || undefined, closed: isClosedStatus(status) }) ? estimatedDue() : undefined
    applied = { prior: current, status, startsNow, ...(estimated ? { estimated } : {}) }
    moved = dueReasonFor(current, patch, estimated ?? patch.dueDate, 'you')
    const triage = settleTriage(current.triage, { priority: patch.priority !== undefined, dueDate: patch.dueDate !== undefined && !!patch.dueDate.trim() })
    return {
      ...current,
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(current.triage ? { triage } : {}),
      ...(patch.title?.trim() ? { title: patch.title.trim() } : {}),
      status,
      ...(status !== 'blocked' ? { blockedReason: undefined } : {}),
      done: subtaskDone(status),
      // An empty string CLEARS the column — that is how a date is removed, and it is why these are
      // not filtered out the way an empty title is. `startedAt`/`deliveredAt` are NEVER taken from
      // the caller (there is no field for either above) — only ever stamped here, by the system.
      ...(estimated ? { dueDate: estimated, dueEstimated: true }
        : patch.dueDate !== undefined ? { dueDate: patch.dueDate, dueEstimated: undefined } : {}),
      ...(moved ? { dueReason: moved } : {}),
      ...(patch.startDate !== undefined ? { startDate: patch.startDate } : {}),
      ...(startsNow ? { startedAt: now } : {}),
      ...(finishesNow ? { deliveredAt: now } : {}),
      ...(patch.sessionId !== undefined ? { sessionId: patch.sessionId } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
      ...(patch.blockedBy !== undefined ? {
        blockedBy: sanitizeSubtaskBlockedBy({
          subtaskId: current.id, taskId: current.taskId, ids: patch.blockedBy, siblings: book.subtasks,
        }),
      } : {}),
      // `undefined` is what the store writes as "absent": `JSON.stringify` drops the key, so the
      // subtask reads back as its own group of one — the pre-group behaviour, exactly.
      ...(patch.groupId !== undefined
        ? { groupId: patch.groupId?.trim() ? patch.groupId.trim() : undefined }
        : {}),
      // Already validated above (or cleared, or left alone) — this only ever writes the trimmed,
      // checked value (the same `nextParentGroupId` the gate judged), `undefined` to leave the column alone.
      ...(patch.parentGroupId !== undefined ? { parentGroupId: nextParentGroupId } : {}),
      // `null` clears (the store drops the key, same convention as every other identity field here);
      // an object SETS it, already validated above. `undefined` leaves the column alone.
      ...(patch.provenance ? { provenance: patch.provenance } : {}),
      ...(patch.stagedSession !== undefined
        ? { stagedSession: patch.stagedSession ?? undefined }
        : {}),
      updatedAt: now,
    }
  }, guard))
  if ('refused' in move) return move.refused
  if (!move.value) return { ok: false, message: 'no_such_subtask' }
  if (needsReason) return { ok: false, message: OVERDUE_NEEDS_REASON }
  const done = applied as { prior: Subtask; status: TaskStatus; startsNow: boolean; estimated?: string } | null
  if (!done) return { ok: true }
  // OVERDUE.REACAO: the reason a late piece's day moved is part of its history (an `overdue` entry and a comment).
  const toRecord = (moved as DueReason | undefined) ?? unrecordedDueMove(done.prior, patch)
  if (toRecord) await recordDueMove(found.taskId, found.id, toRecord)
  const startsNow = done.startsNow
  const subtaskDue = { estimated: done.estimated }
  // The rest of this door (parent bubbling) judges the transition that was actually WRITTEN, not the snapshot's.
  const writtenStatus = done.status
  const writtenFrom = done.prior.status

  const parent = w.book.tasks.find(t => t.id === found.taskId)
  if (parent) {
    // The task's OWN `startedAt` is the EARLIEST such moment across itself and every subtask, and
    // time only moves forward — so "not already set" is exactly "earlier than anything stamped
    // since". Bubbled independently of whether this subtask's start also nudges the parent's
    // STATUS forward (below): a task already `in_progress` still needs its `startedAt` filled the
    // first time real work is actually observed anywhere under it.
    if (startsNow && !parent.startedAt) {
      await w.store.patchTask(parent.id, { startedAt: now, updatedAt: now }, { guard: guard })
    }

    // See `statusAfterSubtaskProgress` — a subtask (or group member, §F.1) that actually STARTS
    // work is the same kind of evidence `statusAfterAttach` already reacts to when a session is
    // filed directly on the task: real progress on a piece of a delivery still sitting in
    // `backlog`/`todo` is exactly the confusion this fixes ("mudei uma subtask pra 'em andamento'
    // e o status da task pai simplesmente continuou em 'a fazer'"). Guarded on an ACTUAL
    // transition (`found.status !== status`) so a patch that leaves the status alone — or repeats
    // the one it already had — never re-triggers a write nobody asked for. `markTask` re-reads the
    // task world itself, so this always judges the task's CURRENT status, never a value cached
    // before this subtask's own write landed.
    if (patch.status !== undefined && writtenStatus !== writtenFrom) {
      const advanced = statusAfterSubtaskProgress(parent.status, writtenStatus)
      if (advanced) await markTaskInner(parent.id, advanced, found.title || found.id, { guard })
    }

    // ALL of the task's TOP-LEVEL subtasks (loose subtasks and groups; a group's own MEMBERS never
    // count separately — see `statusAfterAllSubtasksDone`'s own note) just reached `done` → the
    // task auto-delivers through the very same `markTask` a manual move to `done` goes through,
    // never a second, looser path. Re-checked on any write that could change WHICH subtasks are
    // top-level (a status change, or joining/leaving a group), against the EFFECTIVE post-patch
    // view — S1 r3: the board as it stands AFTER this write (re-read), never the snapshot this door
    // started from, so a sibling moved meanwhile is judged as it is now. `markTaskInner` then gates the
    // parent's move atomically against the current criteria (door b).
    if (patch.status !== undefined || patch.parentGroupId !== undefined) {
      const now2 = await w.store.read()
      const parentNow = now2.tasks.find(t => t.id === parent.id) ?? parent
      const topLevel = now2.subtasks.filter(s => s.taskId === found.taskId && !isGroupMember(s))
      const allDone = statusAfterAllSubtasksDone(parentNow.status, topLevel)
      if (allDone) {
        const delivered = await markTaskInner(parent.id, allDone, found.title || found.id, { guard })
        // B.2 door b (D-17): an open criterion HOLDS the parent where it is; the subtask's own move above still stands.
        if (!delivered.ok && delivered.message === 'criteria_open') {
          const keys = (delivered.openCriteria ?? []).map(c => c.key)
          await w.store.logEvents([event(parent.id, found.title || found.id, 'auto_deliver_held', { from: parentNow.status, to: 'done', detail: `critérios abertos: ${keys.join(', ')}` })])
        }
      }
    }
  }

  if (nextParentGroupId && nextParentGroupId !== found.parentGroupId) {
    // The join is already durable. Fold its former queue draft now; the minute tick retries a failed fold.
    await (await import('../delivery/host')).deliveryService().foldGroupMember(subtaskId)
      .catch(() => { console.warn('[delivery] group queue fold pending; the minute tick will retry') })
  }
  return { ok: true, ...(subtaskDue.estimated ? estimatedDueNotice(subtaskDue.estimated) : {}) }
}

type PlaceholderReply = { ok: true } | { ok: false; reason: 'placeholder_protected' | 'not_a_placeholder' | 'no_such_subtask' | 'member_accepted' | 'owner_proof_required'; message: string }
interface DismissDeps {
  isTaskLeader?: (sessionId: string, taskId: string) => Promise<boolean>
  /** Test seam: the world the door reads (default: the real one). */
  world?: () => Promise<{ store: import('./task-store').TaskStore; book: import('./task-model').TaskBook; registryRows: ReadonlyArray<{ id: string; taskId?: string }> }>
  /** Test seam: the effective role of a registry row (default: `effectiveRole`). */
  roleOf?: (row: never) => Promise<string>
}

/**
 * B4: the ONE door that dismisses a placeholder (REST `dismissPlaceholder: true`, MCP `agentistics_task_subtask`, CLI `task subtask dismiss`).
 * A piece is a placeholder ONLY when the sweep's ledger says so (`store.placeholderOf`); the `restoredBy` flag in tasks.json is a label.
 * Not a general remove: a real piece is refused (`not_a_placeholder`).
 */
export async function dismissPlaceholder(subtaskId: string, guard: GuardContext, deps: DismissDeps = {}): Promise<PlaceholderReply> {
  const w = await (deps.world ?? loadTaskWorld)()
  const found = w.book.subtasks.find(t => t.id === subtaskId)
  if (!found) return { ok: false, reason: 'no_such_subtask', message: `subtask ${subtaskId} does not exist` }
  const { mayDismissPlaceholder, isLeaderOfTask, PLACEHOLDER_PROTECTED_MESSAGE, NOT_A_PLACEHOLDER_MESSAGE } = await import('./placeholder-dismiss')
  if (!(await w.store.placeholderOf(subtaskId))) return { ok: false, reason: 'not_a_placeholder', message: NOT_A_PLACEHOLDER_MESSAGE }
  // r5 (re-QA r4 D1/D2): an ACCEPTED member is judged by the SAME rule as `removeSubtask`, BEFORE the leader/owner placeholder rule (the door is placeholder-only, so a non-placeholder is still `not_a_placeholder`): no session removes it, and the owner needs the vault.
  if (await w.store.acceptedMemberOf(subtaskId)) {
    const refused = await removeAcceptedMember(w.store, subtaskId, guard)
    return refused ?? { ok: true }
  }
  const may = await mayDismissPlaceholder({
    principal: guard?.principal, taskId: found.taskId,
    isTaskLeader: deps.isTaskLeader ?? (async (sid, tid) => isLeaderOfTask(w.registryRows.find(r => r.id === sid), tid, deps.roleOf ?? (async row => String(await (await import('./session-roles')).effectiveRole(row as never))))),
  })
  if (!may || !guard) return { ok: false, reason: 'placeholder_protected', message: PLACEHOLDER_PROTECTED_MESSAGE }
  const done = await w.store.removeSubtask(subtaskId, { guard, dismissPlaceholder: guard })
  return done ? { ok: true } : { ok: false, reason: 'not_a_placeholder', message: NOT_A_PLACEHOLDER_MESSAGE }
}

/**
 * The ONE rule for an ACCEPTED member, shared by `removeSubtask` and `dismissPlaceholder` (r5): only an owner whose proof is the vault removes it
 * (recorded as `ownerRemoved`); a session is `member_accepted`; a legacy-browser owner (two client-sent headers) is `owner_proof_required`. Null = removed.
 */
async function removeAcceptedMember(store: import('./task-store').TaskStore, subtaskId: string, guard?: GuardContext): Promise<{ ok: false; reason: 'member_accepted' | 'owner_proof_required'; message: string } | null> {
  if (guard?.principal.kind !== 'owner') return { ok: false, reason: 'member_accepted', message: MEMBER_ACCEPTED_MESSAGE }
  // r4 A1: the legacy-browser owner is two client-sent headers; for a piece that was ACCEPTED that is not proof.
  if (guard.principal.via !== 'vault-credential') return { ok: false, reason: 'owner_proof_required', message: OWNER_PROOF_REQUIRED_MESSAGE }
  await store.removeSubtask(subtaskId, { guard, ownerRemoval: guard })
  return null
}

export const MEMBER_ACCEPTED_MESSAGE = 'This subtask is an accepted member of a group (it carries an acceptance checkpoint); the piece was accepted, so only the owner may remove it.'

export const OWNER_PROOF_REQUIRED_MESSAGE = 'This subtask is an accepted member of a group: the piece was accepted, so only the owner may remove it, and the owner proof must come from the vault (a fresh grant, or the "required" owner-proof mode) — a browser header is not proof. Turn on the owner proof in Settings → Vault, or confirm the vault dialog, and retry.'

export async function removeSubtask(subtaskId: string, guard: GuardContext, deps: DismissDeps = {}): Promise<boolean | { ok: false; reason: 'placeholder_protected' | 'not_a_placeholder' | 'no_such_subtask' | 'member_accepted' | 'owner_proof_required'; message: string }> {
  const w = await (deps.world ?? loadTaskWorld)()
  const found = w.book.subtasks.find(t => t.id === subtaskId)
  if (!found) return false
  // r3: an ACCEPTED member (done, per the group's sealed checkpoint) is removed only by the owner (no session, a proven owner principal).
  // The owner's removal is recorded in the guard ledger so the sweep neither restores it nor reports it as missing.
  if (await w.store.acceptedMemberOf(subtaskId)) {
    const refused = await removeAcceptedMember(w.store, subtaskId, guard)
    return refused ?? true
  }
  // B4: a piece the sweep's LEDGER names is dismissed by the task leader or the owner — and only by them. The flag in the file is not consulted.
  if (await w.store.placeholderOf(subtaskId)) {
    const out = await dismissPlaceholder(subtaskId, guard, deps)
    return out.ok ? true : out
  }
  await w.store.removeSubtask(subtaskId, { guard })
  return true
}

/** The tick, expressed as what it means: a move to `done`, or back to `todo`. */
export async function setSubtaskDone(subtaskId: string, done: boolean, guard: GuardContext, bySession = false): Promise<
  {
    ok: true; dueEstimated?: true; dueDate?: string; notice?: string
  } | {
    ok: false
    message:
      | 'no_such_subtask' | 'done_needs_session' | 'invalid_group' | 'subtask_has_sessions'
      | 'group_field_conflict' | 'subtask_in_group' | 'unknown_status' | 'overdue_needs_reason'
  } | CriteriaRefusal | GuardReply
> {
  // Only ever passes `status`, so `group_field_conflict`/`subtask_in_group` cannot actually fire
  // through this path — the union member exists to match `patchSubtask`'s own return type exactly.
  const patch = { status: done ? 'done' : 'todo', ...(bySession ? { bySession: true } : {}) }
  return await patchSubtask(subtaskId, patch, guard)
}

/** The bytes land FIRST. A failed write must leave no record claiming the file exists. */
/**
 * Returns the new file's ID, never a bare `true`.
 *
 * A COMMENT can carry an attachment, and it references it by id — so an upload that answered only
 * "it worked" left the caller having to guess which of the task's files it had just created, which
 * on two screenshots pasted in the same second is a guess that goes wrong.
 */
export async function attachFile(
  ref: string,
  o: { name: string; bytes: Uint8Array; kind?: string; author?: string },
): Promise<string | null> {
  const name = o.name.trim()
  if (!name) return null
  const w = await loadTaskWorld()
  const task = findTask(ref, w.book.tasks)
  if (!task) return null
  const id = newFileId()
  let size: number
  try {
    size = await writeTaskFile(task.id, id, o.bytes)
  } catch {
    return null
  }
  try { await w.store.addFile({
    id, taskId: task.id, name, size,
    ...(o.kind ? { kind: o.kind } : {}),
    ...(o.author ? { author: o.author } : {}),
    createdAt: new Date().toISOString(),
  }) } catch (error) {
    try { await deleteTaskFile(task.id, id, true) }
    catch (cleanup) { throw new AggregateError([error, cleanup], `TaskFile upload rollback failed for ${id}`) }
    throw error
  }
  return id
}

export async function fetchFile(fileId: string): Promise<{ name: string; bytes: Uint8Array } | null> {
  const w = await loadTaskWorld()
  const rec = w.book.files.find(f => f.id === fileId)
  if (!rec) return null
  const bytes = await readTaskFile(rec.taskId, rec.id)
  // A record whose bytes are gone is a FACT, reported as a miss rather than an empty download that
  // looks like an empty file.
  return bytes ? { name: rec.name, bytes } : null
}

/** Like `fetchFile`, plus the task the file hangs off — evidence may only name a file of ITS OWN task. */
export async function fetchFileWithTask(fileId: string): Promise<{ taskId: string; name: string; bytes: Uint8Array } | null> {
  const w = await loadTaskWorld()
  const rec = w.book.files.find(f => f.id === fileId)
  if (!rec) return null
  const bytes = await readTaskFile(rec.taskId, rec.id)
  return bytes ? { taskId: rec.taskId, name: rec.name, bytes } : null
}

export async function removeFile(fileId: string): Promise<boolean> {
  const w = await loadTaskWorld()
  const rec = w.book.files.find(f => f.id === fileId)
  if (!rec) return false
  return await w.store.removeFile(fileId, (remove, held) => withEvidenceDeletion({ fileId }, async () => {
    const removed = await remove()
    if (removed) await deleteTaskFile(rec.taskId, rec.id, true)
    return removed
  }, held))
}

/**
 * Mark a task delivered or abandoned.
 *
 * `delivered` attaches the git evidence of the window; `abandoned` attaches NONE — commits under an
 * attempt that was given up on would read as a delivery, which is the one thing this record must
 * not say.
 *
 * The finished NAME is mirrored into `preferences.finishedTasks` so the cockpit's own `finishTask`,
 * which reads that list, never disagrees with the board about what is done.
 */
/**
 * Set which tasks block this one.
 *
 * Self-blocking is refused rather than sanitised away silently — asking for it is a mistake worth
 * hearing about. A blocker that does not exist is dropped: a dangling id would render as a blocker
 * nobody can find or clear.
 */
export async function setBlockedBy(ref: string, ids: readonly string[]): Promise<boolean> {
  const w = await loadTaskWorld()
  const task = findTask(ref, w.book.tasks)
  if (!task) return false
  const known = new Set(w.book.tasks.map(t => t.id))
  const clean = [...new Set(ids)].filter(id => id !== task.id && known.has(id))
  return await w.store.patchTask(task.id, { blockedBy: clean, updatedAt: new Date().toISOString() }, { guard: unattributedContext() })
}

/** Attach a link. Refused unless it is http(s) — see `sanitizeLink`. */
export async function addLink(
  ref: string,
  o: { url: string; label?: string; kind?: string },
): Promise<boolean> {
  const url = o.url.trim()
  if (!/^https?:\/\//i.test(url)) return false
  const w = await loadTaskWorld()
  const task = findTask(ref, w.book.tasks)
  if (!task) return false
  const link = {
    id: newLinkId(), url,
    ...(o.label?.trim() ? { label: o.label.trim() } : {}),
    ...(o.kind?.trim() ? { kind: o.kind.trim() } : {}),
  }
  return await w.store.patchTask(task.id, {
    links: [...(task.links ?? []), link],
    updatedAt: new Date().toISOString(),
  }, { guard: unattributedContext() })
}

export async function removeLink(ref: string, linkId: string): Promise<boolean> {
  const w = await loadTaskWorld()
  const task = findTask(ref, w.book.tasks)
  if (!task) return false
  return await w.store.patchTask(task.id, {
    links: (task.links ?? []).filter(l => l.id !== linkId),
    updatedAt: new Date().toISOString(),
  }, { guard: unattributedContext() })
}

/**
 * File an existing session under a task.
 *
 * Writes BOTH `taskId` and the free-text `task`: the id is what every rollup joins on, and the name
 * is what the cockpit, `session ls` and the harness-facing surfaces already read. Writing only one
 * would make the same session look filed in one place and loose in another.
 *
 * The task INHERITS the session's repository when it has none of its own. That is the point of
 * linking a live session first: the work is already somewhere, and asking a person to retype where
 * is asking them for a fact the machine holds. It never OVERWRITES a repo the task already carries
 * — a task that spans two repos keeps the one it was given.
 */
/**
 * File a session under a delivery, or under one of its SUBTASKS.
 *
 * `subtaskId` makes it a subtask filing, and it is a MOVE either way: `planAttach` decides the
 * whole pair, so filing under a subtask replaces a direct filing and filing under the task clears
 * the subtask. A session is never under both — see `task-attach.ts`, which is the only place that
 * rule exists.
 */
/**
 * What `attachSession` answers, instead of a bare boolean.
 *
 * A client that ends up here because a subtask is BLOCKED needs to say so in words and name what
 * is still open — the whole point of "diz que a subtask ainda está bloqueada e pergunta se você já
 * finalizou". A caller that only wants the yes/no still gets it: `ok` is always there.
 */
export type AttachResult =
  | {
    ok: true
    /**
     * Where the session WAS filed, when this write moved it (filing is a MOVE, never an add). Absent
     * when it was unfiled, or when it already sat exactly where it was asked to go — `ok` alone does
     * not say which of those happened, and a caller retrying a filing needs to.
     */
    movedFrom?: FilingTarget
  }
  | {
    ok: false
    reason: 'no_such_task' | 'no_such_session' | 'no_such_subtask' | 'needs_subtask'
      | 'wrong_delivery' | 'blocked' | 'subtask_in_group' | 'leader_only'
    /** Sentence for `leader_only`. */
    message?: string
    /** Set only for `reason: 'blocked'` — the subtask ids still open. */
    blockedBy?: readonly string[]
  }

/** A place a conversation can be filed: a delivery, and optionally one of its subtasks. */
export interface FilingTarget {
  taskId: string
  subtaskId?: string
}

export async function attachSession(
  ref: string,
  sessionId: string,
  o: { subtaskId?: string } = {},
): Promise<AttachResult> {
  const w = await loadTaskWorld()
  const task = findTask(ref, w.book.tasks)
  if (!task) return { ok: false, reason: 'no_such_task' }
  // The REGISTRY, never `rollupRows`: this resolves a session id to a row it will PATCH, and a
  // historical link has no row to patch (it is refiled through `attachConversation`).
  const row = w.registryRows.find(r => r.id === sessionId)
  if (!row) return { ok: false, reason: 'no_such_session' }

  // Only a leader is filed on the task itself; a worker must name a subtask.
  if (!o.subtaskId) {
    const { effectiveRole } = await import('./session-roles')
    if (!directFilingAllowed(await effectiveRole(row))) {
      return { ok: false, reason: 'leader_only', message: LEADER_ONLY_MESSAGE }
    }
  }

  // Direct filing under the task is allowed too — `o.subtaskId` is optional. `planAttach` decides
  // the pair either way, which is what makes this a MOVE rather than an add: filing under a
  // subtask replaces a direct filing and filing under the task clears the subtask.
  const plan = planAttach({
    target: o.subtaskId ? { kind: 'subtask', id: o.subtaskId } : { kind: 'task', id: task.id },
    taskIds: w.book.tasks.map(t => t.id),
    subtasks: w.book.subtasks.map(st => ({
      id: st.id, taskId: st.taskId, done: st.done, blockedBy: st.blockedBy,
      parentGroupId: st.parentGroupId,
    })),
  })
  if (!plan.ok) {
    return plan.reason === 'blocked'
      ? { ok: false, reason: 'blocked', blockedBy: plan.blockedBy }
      : { ok: false, reason: plan.reason }
  }
  // A subtask of ANOTHER delivery is refused rather than quietly re-parenting the session: the
  // caller named a task, and honouring a subtask outside it would file the work somewhere nobody
  // asked for.
  if (plan.taskId !== task.id) return { ok: false, reason: 'wrong_delivery' }

  // What this write displaces, read from the row BEFORE it is patched. An empty `taskId` is the mark a
  // detach leaves (`detachSession`) and means "filed nowhere"; the same target is not a move.
  const before: FilingTarget | undefined = row.taskId
    ? { taskId: row.taskId, ...(row.subtaskId ? { subtaskId: row.subtaskId } : {}) }
    : undefined
  const movedFrom = before && (before.taskId !== task.id || (before.subtaskId ?? null) !== plan.subtaskId)
    ? before
    : undefined

  const { patchSession } = await import('./registry')
  const ok = await patchSession(row.id, {
    taskId: task.id,
    task: task.title,
    // `null` CLEARS — a move from a subtask back to the delivery leaves nothing behind.
    subtaskId: plan.subtaskId,
  })
  if (!ok) return { ok: false, reason: 'no_such_session' }

  // See `statusAfterAttach` — a session actually filed under this delivery is real progress, and a
  // status still reading "backlog"/"todo" beside it is exactly the confusion this fixes ("não faz
  // sentido ter sessão working ou waiting e status estarem em todo"). `task.status` here is read
  // from the SAME `task` object resolved from `ref` above: attaching never renames or moves the
  // task itself, so it is still that task's current status.
  const advanced = statusAfterAttach(task.status)
  if (advanced) await markTask(task.id, advanced, row.label || sessionId, { guard: unattributedContext() })
  // The same forward-only nudge for the subtask the session is now filed on (never downgrades
  // done / in_review / blocked). `patchSubtask` also moves the parent task if still unstarted.
  if (plan.subtaskId) {
    const sub = w.book.subtasks.find(s => s.id === plan.subtaskId)
    const next = sub ? statusAfterAttach(sub.status) : null
    if (next) await patchSubtask(plan.subtaskId, { status: next }, unattributedContext())
    if (sub?.ownerRequest) {
      const { effectiveRole } = await import('./session-roles')
      const current = (await w.store.read()).subtasks.find(s => s.id === sub.id)
      if (current) {
        const now = new Date().toISOString()
        await w.store.upsertSubtask({ ...current, startedAt: current.startedAt ?? now, startDate: current.startDate ?? current.startedAt ?? now,
          assignee: await effectiveRole(row) === 'worker' ? 'worker' : 'leader' }, unattributedContext())
      }
    }
  }

  // The record first, then LIVE git. Every row written before `ManagedSession.repo` existed carries
  // nothing, which is most of the fleet on a machine that has been running a while — and reading
  // `row.repo` alone made "link a session to inherit its repo" inherit nothing at all. `repoFacts`
  // is the same resolver the fleet uses: it prefers live git, falls back to the record, and says
  // `missing` for a directory that is gone rather than inventing a name from the path.
  if (!task.repo) {
    const { repoFacts } = await import('./repo-facts')
    const facts = await repoFacts(row.cwd, row.repo).catch(() => null)
    const inherit = repoInheritancePatch(task, sessionId, facts?.repo)
    if (inherit) await w.store.patchTask(task.id, { ...inherit, updatedAt: new Date().toISOString() }, { guard: unattributedContext() })
  }
  await w.store.logEvents([event(task.id, row.label || sessionId, 'session', {
    to: sessionId, detail: row.harness,
  })])
  return { ok: true, ...(movedFrom ? { movedFrom } : {}) }
}

/**
 * File a HISTORICAL conversation — one the consolidate store holds and the fleet registry does not —
 * under a delivery or one of its subtasks. The other door into `attachSession`'s job, for the case it
 * cannot serve: it resolves a live REGISTRY row, and a conversation whose row was purged has none.
 *
 * The link is written on the BOARD (`TaskStore.fileHistorical`), never as a stub registry row — see
 * `HistoricalSession` for why. Everything else mirrors `attachSession` on purpose, and shares its
 * rules rather than restating them: `planAttach` decides the target (so `no_such_task`,
 * `no_such_subtask`, `subtask_in_group`, `blocked` and `wrong_delivery` are the very same refusals),
 * the progress nudge is `statusAfterAttach`, the repository is inherited the same way, and a
 * `session` event is logged.
 *
 * Two refusals are this door's own (`planConversationFiling`): `no_such_conversation` (nothing in the
 * store to price — never a link that reads as a delivery that cost nothing) and
 * `conversation_in_fleet` (a registry row exists: file THAT one with `attachSession`; the answer names
 * its id).
 *
 * It is a MOVE: a conversation holds one link, so filing it elsewhere REPLACES the old one and the
 * answer says where it came from (`movedFrom`).
 */
export type AttachConversationResult =
  | {
    ok: true
    /** The link's own id (`hist:<conversationId>`) — what `detachSession` also accepts. */
    id: string
    conversationId: string
    harness: string
    movedFrom?: FilingTarget
  }
  | {
    ok: false
    reason: 'no_such_task' | 'no_such_subtask' | 'needs_subtask' | 'wrong_delivery' | 'blocked'
      | 'subtask_in_group' | 'no_such_conversation' | 'conversation_in_fleet'
    /** Set only for `blocked` — the subtask ids still open. */
    blockedBy?: readonly string[]
    /** Set only for `conversation_in_fleet` — the registry row to file instead. */
    sessionId?: string
  }

export async function attachConversation(
  ref: string,
  conversationId: string,
  o: { subtaskId?: string; harness?: string; note?: string } = {},
): Promise<AttachConversationResult> {
  const w = await loadTaskWorld()
  const task = findTask(ref, w.book.tasks)
  if (!task) return { ok: false, reason: 'no_such_task' }

  const conv = planConversationFiling({
    conversationId: conversationId.trim(),
    ...(o.harness ? { harness: o.harness } : {}),
    metas: w.metas,
    registryRows: w.registryRows,
  })
  if (!conv.ok) {
    return conv.reason === 'conversation_in_fleet'
      ? { ok: false, reason: 'conversation_in_fleet', sessionId: conv.sessionId }
      : { ok: false, reason: 'no_such_conversation' }
  }

  const plan = planAttach({
    target: o.subtaskId ? { kind: 'subtask', id: o.subtaskId } : { kind: 'task', id: task.id },
    taskIds: w.book.tasks.map(t => t.id),
    subtasks: w.book.subtasks.map(st => ({
      id: st.id, taskId: st.taskId, done: st.done, blockedBy: st.blockedBy,
      parentGroupId: st.parentGroupId,
    })),
  })
  if (!plan.ok) {
    return plan.reason === 'blocked'
      ? { ok: false, reason: 'blocked', blockedBy: plan.blockedBy }
      : { ok: false, reason: plan.reason }
  }
  if (plan.taskId !== task.id) return { ok: false, reason: 'wrong_delivery' }

  const conversation = conversationId.trim()
  const link: HistoricalSession = {
    id: historicalLinkId(conversation),
    conversationId: conversation,
    harness: conv.harness,
    taskId: task.id,
    ...(plan.subtaskId ? { subtaskId: plan.subtaskId } : {}),
    linkedAt: new Date().toISOString(),
    ...(o.note?.trim() ? { note: o.note.trim() } : {}),
  }
  const { replaced } = await w.store.fileHistorical(link)
  const movedFrom: FilingTarget | undefined = replaced
    && (replaced.taskId !== link.taskId || (replaced.subtaskId ?? null) !== (link.subtaskId ?? null))
    ? { taskId: replaced.taskId, ...(replaced.subtaskId ? { subtaskId: replaced.subtaskId } : {}) }
    : undefined

  const label = sessionLabel(conv.meta) || conversation
  const advanced = statusAfterAttach(task.status)
  if (advanced) await markTask(task.id, advanced, label, { guard: unattributedContext() })

  // The meta names where the conversation ran, which is all a purged row would have told us. Live git
  // first (the directory may well still exist), then the store's own remote — the same order
  // `attachSession` reads the record and then live git, and it never overwrites a repo already set.
  if (!task.repo) {
    const { repoFacts } = await import('./repo-facts')
    const facts = await repoFacts(conv.meta.project_path ?? '').catch(() => null)
    const repo = facts?.repo || (conv.meta.git_remote ? repoShortName(conv.meta.git_remote) : '')
    const inherit = repoInheritancePatch(task, conversation, repo)
    if (inherit) await w.store.patchTask(task.id, { ...inherit, updatedAt: new Date().toISOString() }, { guard: unattributedContext() })
  }
  await w.store.logEvents([event(task.id, label, 'session', {
    to: conversation, detail: `${conv.harness} · historical`,
  })])
  return {
    ok: true, id: link.id, conversationId: conversation, harness: conv.harness,
    ...(movedFrom ? { movedFrom } : {}),
  }
}

/**
 * Unfile a session.
 *
 * The row keeps existing and keeps its history — only the attribution goes. `patchSession` writes
 * fields rather than clearing them, so the empty strings here are what "no longer filed" looks like
 * on this record; `rowsOfTask` matches on a non-empty id or name, so an empty one belongs to no task.
 *
 * **The empty `taskId` is also read as a STATEMENT** by `conversationOwners` (task-conversations.ts):
 * it is the only thing that tells "the person took this conversation off its task" from "a reopen
 * that did not carry the filing" (`taskId` ABSENT). Writing `undefined`/deleting the key here would
 * make a detach fall back to an older row still filed on another task, so the conversation would
 * come back to it. Keep writing `''`.
 */
export async function detachSession(sessionId: string): Promise<boolean> {
  const { patchSession } = await import('./registry')
  // The SUBTASK goes with it. Unfiling a session that left a `subtaskId` behind would leave it
  // drawn under a subtask of a delivery it is no longer part of.
  const unfiled = await patchSession(sessionId, {
    taskId: '', attemptId: '', task: '', subtaskId: null,
  })
  if (unfiled) return true

  // No registry row by that id: it may name a HISTORICAL link — by its own id (`hist:<conv>`, what a
  // task's `sessions` list reports for one) or by the conversation id it was filed with. Dropping the
  // link removes the filing STATEMENT and writes nothing else: unlike a registry row there is no older
  // row of the same conversation to fall back to, so no explicit "unfiled" mark is needed —
  // `conversationOwners` finds no statement at all and the conversation belongs to no task, which is
  // what a detach means. (Were a registry row for it to appear later, its own filing speaks for it.)
  const w = await loadTaskWorld()
  if ((await w.store.unfileHistorical(sessionId)) !== null) return true
  // Or a NATIVE link (`native:<ses_…>` or the session id) — the same "drop the statement" act.
  return (await w.store.unfileNative(sessionId)) !== null
}

/**
 * File a NATIVE session (the engine's `ses_…`) under a task or one of its subtasks — the host's
 * implementation of `EngineHostServices.tasks.fileNative`, the ONE write into a public store an
 * engine gets (engine-interface spec §4.6). Judged by the same `planAttach` a fleet session's filing
 * is (`no_such_task`, `no_such_subtask`, `wrong_delivery`, `blocked`, `subtask_in_group`), it is a
 * MOVE like every filing, it advances the task's status the way a first session does, and it is
 * logged on the task's activity. The engine is trusted for WHICH session; the board decides WHERE.
 */
export type FileNativeResult =
  | { ok: true; id: string; movedFrom?: FilingTarget }
  | {
    ok: false
    reason: 'no_such_task' | 'no_such_subtask' | 'needs_subtask' | 'wrong_delivery' | 'blocked' | 'subtask_in_group' | 'bad_session'
    blockedBy?: readonly string[]
  }

const NATIVE_SESSION_ID = /^ses_[0-9a-f]{32}$/

export async function fileNativeSession(o: {
  sessionId: string
  taskId: string
  subtaskId?: string
  label?: string
  cwd?: string
  usage?: NativeSessionUsage
}): Promise<FileNativeResult> {
  if (!NATIVE_SESSION_ID.test(o.sessionId)) return { ok: false, reason: 'bad_session' }
  const w = await loadTaskWorld()
  const task = findTask(o.taskId, w.book.tasks)
  if (!task) return { ok: false, reason: 'no_such_task' }
  const plan = planAttach({
    target: o.subtaskId ? { kind: 'subtask', id: o.subtaskId } : { kind: 'task', id: task.id },
    taskIds: w.book.tasks.map(t => t.id),
    subtasks: w.book.subtasks.map(st => ({
      id: st.id, taskId: st.taskId, done: st.done, blockedBy: st.blockedBy, parentGroupId: st.parentGroupId,
    })),
  })
  if (!plan.ok) {
    return plan.reason === 'blocked' ? { ok: false, reason: 'blocked', blockedBy: plan.blockedBy } : { ok: false, reason: plan.reason }
  }
  if (plan.taskId !== task.id) return { ok: false, reason: 'wrong_delivery' }

  const usage = o.usage ? sanitizeNativeUsage(o.usage) : null
  const link: NativeSessionLink = {
    id: nativeLinkId(o.sessionId),
    sessionId: o.sessionId,
    taskId: task.id,
    ...(plan.subtaskId ? { subtaskId: plan.subtaskId } : {}),
    linkedAt: new Date().toISOString(),
    ...(o.label?.trim() ? { label: o.label.trim().slice(0, 300) } : {}),
    ...(o.cwd?.trim() ? { cwd: o.cwd.trim() } : {}),
    ...(usage ? { usage } : {}),
  }
  const { replaced } = await w.store.fileNative(link)
  const movedFrom: FilingTarget | undefined = replaced
    && (replaced.taskId !== link.taskId || (replaced.subtaskId ?? null) !== (link.subtaskId ?? null))
    ? { taskId: replaced.taskId, ...(replaced.subtaskId ? { subtaskId: replaced.subtaskId } : {}) }
    : undefined
  const label = link.label ?? o.sessionId
  const advanced = statusAfterAttach(task.status)
  if (advanced) await markTask(task.id, advanced, label, { guard: unattributedContext() })
  if (plan.subtaskId) {
    const sub = w.book.subtasks.find(s => s.id === plan.subtaskId)
    if (sub?.ownerRequest) {
      const now = new Date().toISOString()
      await w.store.upsertSubtask({ ...sub, status: statusAfterAttach(sub.status) ?? sub.status,
        startedAt: sub.startedAt ?? now, startDate: sub.startDate ?? now, assignee: 'worker', updatedAt: now }, unattributedContext())
    }
  }
  await w.store.logEvents([event(task.id, label, 'session', { to: o.sessionId, detail: 'agentistics · native' })])
  return { ok: true, id: link.id, ...(movedFrom ? { movedFrom } : {}) }
}

/** Where a native session is filed — task id, title and subtask — or null when it is not. */
export async function nativeFilingOf(sessionId: string): Promise<{ taskId: string; taskTitle: string; subtaskId?: string } | null> {
  if (!NATIVE_SESSION_ID.test(sessionId)) return null
  // Hidden harness: no surface may place a native session on a task (owner, 2026-12-01).
  if (!nativeExperimentalOn()) return null
  const w = await loadTaskWorld()
  const link = w.book.nativeSessions.find(n => n.sessionId === sessionId)
  const task = link ? w.book.tasks.find(t => t.id === link.taskId) : undefined
  if (!link || !task) return null
  return { taskId: task.id, taskTitle: task.title, ...(link.subtaskId ? { subtaskId: link.subtaskId } : {}) }
}

/**
 * Where EVERY native session is filed, keyed by session id (UI.UNIFY): the fleet list shows a native
 * session as an ordinary row, and a row carries its task and its cost — one read for the whole list
 * instead of one per row. `usage` is the engine's own snapshot; absent = nothing reported yet, which
 * the row renders as no figure rather than a zero.
 */
export async function nativeFilingsAll(): Promise<Record<string, { taskId: string; taskTitle: string; subtaskId?: string; costUSD?: number; tokens?: number }>> {
  const w = await loadTaskWorld()
  const out: Record<string, { taskId: string; taskTitle: string; subtaskId?: string; costUSD?: number; tokens?: number }> = {}
  // Hidden harness: no native row exists on any surface, so there is nothing to annotate.
  if (!nativeExperimentalOn()) return out
  for (const link of w.book.nativeSessions) {
    const task = w.book.tasks.find(t => t.id === link.taskId)
    if (!task) continue
    out[link.sessionId] = {
      taskId: task.id,
      taskTitle: task.title,
      ...(link.subtaskId ? { subtaskId: link.subtaskId } : {}),
      ...(typeof link.usage?.costUSD === 'number' ? { costUSD: link.usage.costUSD } : {}),
      ...(typeof link.usage?.tokens === 'number' ? { tokens: link.usage.tokens } : {}),
    }
  }
  return out
}

/** `EngineHostServices.tasks.reportNativeUsage`: refresh a filed session's snapshot; never files one. */
export async function reportNativeSessionUsage(sessionId: string, raw: NativeSessionUsage): Promise<boolean> {
  const usage = sanitizeNativeUsage(raw)
  if (!usage) return false
  const w = await loadTaskWorld()
  return w.store.reportNativeUsage(sessionId, usage)
}

export type MarkOptions = {
  /** Why, in the blocker's own words. Required by `blocked` unless a blocking TASK is named. */
  reason?: string
  /** Explicit caller decision after seeing the still-open top-level pieces. */
  allowOpenSubtasks?: boolean
  /** Blocking task ids to set as part of the same move — the other way to answer "why". */
  blockedBy?: readonly string[]
  /** ENTREGA.GARANTIDA S2c: who is asking. REQUIRED — a door that cannot say passes `unattributedContext()`, and a move that raises a piece's rank from it is refused when the guarantee is on. */
  guard: GuardContext
  /** The move came from a verified SESSION: a task left with no due day gets an ESTIMATED one. */
  bySession?: boolean
}
export type MarkResult = { ok: boolean; dueEstimated?: true; dueDate?: string; notice?: string; evidence?: DeliveryEvidence; message?: string; openSubtaskIds?: string[]; guard?: GuardInfo; /** B.2: `criteria_open` / `criteria_unverified`. */ openCriteria?: OpenCriterion[]; missing?: string[] }

export async function markTask(ref: string, to: TaskStatus, actor: string | undefined, o: MarkOptions): Promise<MarkResult> {
  return guardedDoor(() => markTaskInner(ref, to, actor, o))
}

async function markTaskInner(
  ref: string,
  to: TaskStatus,
  actor: string | undefined,
  o: MarkOptions,
): Promise<MarkResult> {
  const w = await loadTaskWorld()
  const task = findTask(ref, w.book.tasks)
  if (!task) return { ok: false, message: 'no_such_task' }

  // A status is no longer a closed type the compiler can check — it is whatever `TaskBook.statuses`
  // currently lists (see `task-model.ts`'s `TaskStatus`) — so the one WRITE-time gate every caller
  // (browser, CLI, MCP) goes through lives here, binding all three the same way `blocked_needs_reason`
  // already does. Checked BEFORE any of the status-specific gates below: a `to` that names nothing
  // is not "this move is missing a reason", it is not a move at all.
  if (!isKnownStatusId(to, w.book.statuses)) return { ok: false, message: 'unknown_status' }
  if (to === 'in_review' && o.allowOpenSubtasks !== true) {
    const open = w.book.subtasks.filter(s => s.taskId === task.id && !s.parentGroupId && !['done', 'abandoned'].includes(s.status))
    if (open.length) return { ok: false, message: 'open_subtasks', openSubtaskIds: open.map(s => s.id) }
  }

  const now = new Date().toISOString()
  const reason = o.reason?.trim() ?? ''

  /*
   * `blocked` must SAY what it is waiting on.
   *
   * It is the one status that names a problem somebody has to go and solve, and a board of blocked
   * cards that do not say why is a board nobody can unblock: the fact lives only in the head of
   * whoever moved it, who by then has moved on. `task_next` already reports these as withheld —
   * without a reason that report is "you cannot have this" with no way forward.
   *
   * The check is HERE and not in the browser, so it binds the MCP and the CLI too. An assistant
   * that cannot say why it is blocked has not finished thinking about being blocked.
   */
  if (to === 'blocked') {
    const blockers = o.blockedBy ?? task.blockedBy ?? []
    if (!reason && blockers.length === 0) {
      return { ok: false, message: 'blocked_needs_reason' }
    }
    if (o.blockedBy) {
      await w.store.patchTask(task.id, {
        blockedBy: [...new Set(o.blockedBy.filter(id => id !== task.id))],
        updatedAt: now,
      }, { guard: o.guard })
    }
  }
  /*
   * `done` requires a session filed under the task — same shape as `blocked_needs_reason` above,
   * checked BEFORE the write so it binds the browser, the CLI and the MCP alike. `rowsOfTask`
   * counts a session ANYWHERE under the task — filed directly, or under any of its subtasks,
   * regardless of `subtaskId` — so this one check is correct for a task with subtasks, without
   * subtasks, or a mix, with no new counting logic (see
   * docs/superpowers/specs/2026-09-11-alm-session-linking-ux.md §A.3). The guard is
   * `task.status !== 'done'`: a move that is not actually a transition into `done` (re-marking an
   * already-done task) must not re-trigger it. Computed once and reused below for the
   * delivery-evidence block, rather than calling `rowsOfTask` a second time.
   */
  const mine = to === 'done' && task.status !== 'done' ? rowsOfTask(task, w.rollupRows) : undefined
  if (mine && mine.length === 0) return { ok: false, message: 'done_needs_session' }

  // B.2 (§4, doors b/c/e): HERE, inside the inner function, so the parent auto-deliver (which calls this directly) is gated
  // like a manual move. `allowOpenSubtasks` relaxes `open_subtasks` only — never this (AC-6, D-25). S1 r3: judged INSIDE
  // the store's lock on the move's own write (`patchTask`'s `gate`), against the CURRENT task and every current subtask,
  // group and member — a `fail` committed after this door read the board refuses the move instead of being overtaken.
  const hint = to !== task.status && (to === 'done' || to === 'in_review')
    ? headKeysOf(criteriaScope({ kind: 'task', criteria: task.criteria }, { subtasks: w.book.subtasks.filter(s => s.taskId === task.id) }), task.id) : []

  // `done` is the ONE status that stamps a delivery. Every other move is a change of where the work
  // stands, and stamping one of those would close rounds-to-delivery on work that is not delivered.
  // `!task.deliveredAt` is what makes it "first time only, frozen forever" — see `Task.startedAt`'s
  // own note on why a stamp is never overwritten once set: re-marking an already-delivered task
  // `done` (or a person moving it away and back) must not slide the figure that closes
  // rounds-to-delivery to a later moment.
  const done = to === 'done'
  // See `marksStart` — the task's OWN transition is the same evidence a subtask starting already
  // bubbles up through `patchSubtask`, and it is judged and stamped here rather than there so a
  // task moved straight from the board (never touching a subtask at all) still gets one.
  const startsNow = !task.startedAt && marksStart(task.status, to)
  const markEstimate = needsEstimate({ bySession: o.bySession === true, dueDate: task.dueDate || undefined, closed: isClosedStatus(to) || isClosedStatus(task.status) })
  const markDue = markEstimate ? estimatedDue() : undefined
  const gated = await gatedMove(hint, judge => w.store.patchTask(task.id, {
    status: to,
    updatedAt: now,
    ...(done && !task.deliveredAt ? { deliveredAt: now } : {}),
    ...(startsNow ? { startedAt: now } : {}),
    // The reason belongs to THIS block. Leaving `blocked` clears it: a sentence that outlived its
    // block reads as current, which is worse than none.
    ...(to === 'blocked' ? { blockedReason: reason } : { blockedReason: '' }),
  }, {
    allowOpenSubtasks: o.allowOpenSubtasks, guard: o.guard,
    gate: (current, book) => to !== current.status && !!judge(to, { kind: 'task', criteria: current.criteria }, book.subtasks.filter(s => s.taskId === current.id), current.id),
  }))
  if ('refused' in gated) return gated.refused
  const moved = gated.value
  if (!moved) return { ok: false, message: to === 'in_review' ? 'open_subtasks' : 'no_such_task' }
  if (markDue) await w.store.patchTask(task.id, { dueDate: markDue, dueEstimated: true, updatedAt: now }, { guard: o.guard })
  // Attempts only ever settle when the TASK settles. An in-progress task leaves them running.
  if (done || to === 'abandoned') {
    for (const a of w.book.attempts.filter(a => a.taskId === task.id && a.status === 'running')) {
      await w.store.patchAttempt(a.id, {
        status: done ? 'delivered' : 'abandoned',
        updatedAt: now,
        ...(done ? { deliveredAt: now } : {}),
      })
    }
  }

  // The status change is the log's most important line: on a board several agents drive, "who
  // moved this to blocked, and when" is not rhetorical.
  await w.store.logEvents([event(task.id, actor?.trim() || 'you', 'status', {
    from: task.status, to,
    // The log carries the reason with the move, so "why was this blocked on Tuesday" survives the
    // task being unblocked and the field being cleared.
    ...(to === 'blocked' && reason ? { detail: reason } : {}),
    ...(to === 'in_review' && o.allowOpenSubtasks === true ? { detail: 'Explicit review override with open subtasks' } : {}),
  })])

  const prefs = await readPreferences().catch(() => null)
  const current = prefs?.finishedTasks ?? []
  const next = done
    ? [...new Set([...current, task.title])]
    : current.filter(t => t !== task.title)
  if (next.length !== current.length) {
    await writePreferences({ finishedTasks: next }).catch(() => undefined)
  }

  const markNotice = markDue ? estimatedDueNotice(markDue) : {}
  if (!done) return { ok: true, ...markNotice }

  const rows = mine ?? rowsOfTask(task, w.rollupRows)
  const dirs = [...new Set(rows.map(r => r.cwd).filter(Boolean))]
  const bySha = new Map<string, { sha: string; message: string; atMs: number }>()
  for (const dir of dirs) {
    // Deduped by sha: two sessions of one task routinely share a checkout, and the same commit read
    // twice would double every count in the evidence block.
    for (const c of await getCommitsInWindow(dir, task.createdAt, now)) {
      if (!bySha.has(c.sha)) bySha.set(c.sha, c)
    }
  }
  return {
    ok: true,
    evidence: planDeliveryEvidence({
      startedMs: Date.parse(task.createdAt) || 0,
      deliveredMs: Date.parse(now),
      commits: [...bySha.values()],
    }),
  }
}

/**
 * The status VOCABULARY — list, create, edit, delete. See `@agentistics/core`'s `taskStatus.ts` for
 * the rules (`PROTECTED_STATUS_IDS`, `canDeleteStatus`) and `task-source.ts`'s `ensureStatusesSeeded`
 * for how the list comes to exist in the first place. These are the ONLY functions that touch
 * `TaskBook.statuses` — `/api/tasks/statuses` (index.ts), the MCP's status-listing tool, and the new
 * management UI all come through here, the same door every other task mutation does.
 */

export interface TaskStatusRow extends TaskStatusDef {
  /**
   * How many tasks or subtasks currently carry this status — computed here, once, so the
   * management UI can grey out a delete control and say "in use by N" WITHOUT a failed round-trip
   * to `deleteStatus` first. The same count `deleteStatus`'s own `canDeleteStatus` gate re-checks
   * at delete time, against a fresher read — this one is a courtesy for the UI, not the guard.
   */
  usageCount: number
}

/** Ordered left to right — the same order the board would draw its columns in. */
export async function listStatuses(): Promise<TaskStatusRow[]> {
  const w = await loadTaskWorld()
  return sortTaskStatuses(w.book.statuses).map(s => ({
    ...s,
    usageCount: w.book.tasks.filter(t => t.status === s.id).length
      + w.book.subtasks.filter(sub => sub.status === s.id).length,
  }))
}

/**
 * A new, non-protected status. The id is DERIVED from the label (`nextStatusId`) and returned to
 * the caller — it is never chosen by the caller, so two people typing the same label on two devices
 * cannot collide on an id neither of them typed.
 */
export async function createStatus(o: { label: string; color: string }): Promise<
  { ok: true; status: TaskStatusDef } | { ok: false; message: 'label_required' | 'bad_color' }
> {
  const label = o.label.trim()
  if (!label) return { ok: false, message: 'label_required' }
  if (!isValidStatusColor(o.color)) return { ok: false, message: 'bad_color' }
  const w = await loadTaskWorld()
  const id = nextStatusId(label, w.book.statuses.map(s => s.id))
  const order = w.book.statuses.reduce((max, s) => Math.max(max, s.order), -1) + 1
  // The stage is classified ONCE, here, from what the person just typed; it is stored and never re-derived (S0c).
  // Creating a status whose stage is guarded is allowed — the guard binds the stage, not the id.
  const def: TaskStatusDef = { id, label, color: o.color, protected: false, order, stage: classifyStatusStage({ id, label }) }
  await w.store.upsertStatus(def)
  await writeStatusStageMirror(bookFile(), [...w.book.statuses, def])
  return { ok: true, status: def }
}

/**
 * Edit a status's label and/or color. Works on a PROTECTED status exactly like any other — only its
 * `id` can never change, and this never offers a way to change it (there is no `id` in the patch).
 */
export async function editStatus(id: string, patch: { label?: string; color?: string; stage?: string }): Promise<
  { ok: true } | { ok: false; message: 'no_such_status' | 'bad_color' | 'bad_stage' } | { ok: false; message: 'status_stage_in_use'; usageCount: number }
> {
  const w = await loadTaskWorld()
  const found = w.book.statuses.find(s => s.id === id)
  if (!found) return { ok: false, message: 'no_such_status' }
  if (patch.color !== undefined && !isValidStatusColor(patch.color)) {
    return { ok: false, message: 'bad_color' }
  }
  // A label edit NEVER touches the stored stage. Changing the stage itself is refused while anything points at the
  // status: a card would silently change rank without a transition (spec §2.2).
  let stage = found.stage
  if (patch.stage !== undefined) {
    const usageCount = w.book.tasks.filter(t => t.status === id).length + w.book.subtasks.filter(s => s.status === id).length
    const check = canChangeStatusStage({ current: found.stage, next: patch.stage, usageCount })
    if (!check.ok) return check.reason === 'bad_stage' ? { ok: false, message: 'bad_stage' } : { ok: false, message: 'status_stage_in_use', usageCount: check.usageCount }
    stage = patch.stage as StatusStage
  }
  const label = patch.label?.trim()
  const next: TaskStatusDef = {
    ...found,
    ...(label ? { label } : {}),
    ...(patch.color !== undefined ? { color: patch.color } : {}),
    ...(stage !== undefined ? { stage } : {}),
  }
  await w.store.upsertStatus(next)
  if (stage !== found.stage) await writeStatusStageMirror(bookFile(), w.book.statuses.map(s => (s.id === id ? next : s)))
  return { ok: true }
}

export async function reorderStatuses(ids: readonly string[]): Promise<boolean> {
  const w = await loadTaskWorld(); const known = new Set(w.book.statuses.map(s => s.id))
  if (ids.length !== known.size || ids.some(id => !known.has(id))) return false
  await w.store.reorderStatuses(ids); return true
}

/**
 * Delete a NON-protected, UNUSED status. Refused (422, via the route) for either reason — never a
 * silent no-op — and NAMES which reason: a caller cannot fix "in use" the same way it fixes
 * "protected". Usage is counted against BOTH tasks and subtasks, the whole book, not the current
 * filter's scope: a status "unused" only because a filter is hiding its one task would delete a
 * column out from under a task the caller simply cannot see right now.
 */
export async function deleteStatus(id: string): Promise<
  { ok: true } | { ok: false; message: 'no_such_status' | 'protected' | 'in_use'; usageCount?: number }
> {
  const w = await loadTaskWorld()
  const found = w.book.statuses.find(s => s.id === id)
  if (!found) return { ok: false, message: 'no_such_status' }
  const usageCount = w.book.tasks.filter(t => t.status === id).length
    + w.book.subtasks.filter(s => s.status === id).length
  const check = canDeleteStatus({ status: found, usageCount })
  if (!check.ok) return { ok: false, message: check.reason, ...(check.reason === 'in_use' ? { usageCount } : {}) }
  await w.store.removeStatus(id)
  return { ok: true }
}

/**
 * The TYPE vocabulary — list, create, edit, delete. The same door and the same shape as the status
 * functions above (`@agentistics/core`'s `taskType.ts`); a type has no protected set, so the only
 * delete refusal is `in_use`.
 */
export interface TaskTypeRow extends TaskTypeDef {
  /** Tasks carrying this type — a courtesy for the UI; `deleteType` re-checks against a fresh read. */
  usageCount: number
}

export async function listTypes(): Promise<TaskTypeRow[]> {
  const w = await loadTaskWorld()
  return sortTaskTypes(w.book.types).map(t => ({
    ...t, usageCount: w.book.tasks.filter(x => x.type === t.id).length,
  }))
}

export async function createType(o: { label: string; color: string }): Promise<
  { ok: true; type: TaskTypeDef } | { ok: false; message: 'label_required' | 'bad_color' }
> {
  const label = o.label.trim()
  if (!label) return { ok: false, message: 'label_required' }
  if (!isValidTypeColor(o.color)) return { ok: false, message: 'bad_color' }
  const w = await loadTaskWorld()
  const id = nextTypeId(label, w.book.types.map(t => t.id))
  const order = w.book.types.reduce((max, t) => Math.max(max, t.order), -1) + 1
  const def: TaskTypeDef = { id, label, color: o.color, order }
  await w.store.upsertType(def)
  return { ok: true, type: def }
}

export async function editType(id: string, patch: { label?: string; color?: string }): Promise<
  { ok: true } | { ok: false; message: 'no_such_type' | 'bad_color' }
> {
  const w = await loadTaskWorld()
  const found = w.book.types.find(t => t.id === id)
  if (!found) return { ok: false, message: 'no_such_type' }
  if (patch.color !== undefined && !isValidTypeColor(patch.color)) return { ok: false, message: 'bad_color' }
  const label = patch.label?.trim()
  await w.store.upsertType({
    ...found,
    ...(label ? { label } : {}),
    ...(patch.color !== undefined ? { color: patch.color } : {}),
  })
  return { ok: true }
}

export async function reorderTypes(ids: readonly string[]): Promise<boolean> {
  const w = await loadTaskWorld(); const known = new Set(w.book.types.map(t => t.id))
  if (ids.length !== known.size || ids.some(id => !known.has(id))) return false
  await w.store.reorderTypes(ids); return true
}

export async function deleteType(id: string): Promise<
  { ok: true } | { ok: false; message: 'no_such_type' | 'in_use'; usageCount?: number }
> {
  const w = await loadTaskWorld()
  const found = w.book.types.find(t => t.id === id)
  if (!found) return { ok: false, message: 'no_such_type' }
  const usageCount = w.book.tasks.filter(t => t.type === id).length
  const check = canDeleteType({ usageCount })
  if (!check.ok) return { ok: false, message: 'in_use', usageCount }
  await w.store.removeType(id)
  return { ok: true }
}

/**
 * FLUXO.ENTREGA-DSL — the delivery flow writes the CI · publicando signal onto the subtask (`null` clears it).
 * Flow-only: no route lets a person set it, because the Live moves a card to Publicado on it.
 */
export async function setSubtaskCi(subtaskId: string, ci: Subtask['ci'] | null, guard: GuardContext): Promise<boolean> {
  const w = await loadTaskWorld()
  const found = w.book.subtasks.find(t => t.id === subtaskId)
  if (!found) return false
  const next: Subtask = { ...found, updatedAt: found.updatedAt }
  if (ci) next.ci = ci
  else delete next.ci
  await w.store.upsertSubtask(next, guard)
  return true
}

/** FLUXO.ENTREGA-DSL — a `step` activity event (`to` = the 1-based step of the current phase), read by `task-live.ts`. */
export async function logSubtaskStep(taskId: string, subtaskId: string, step: number, actor: string): Promise<void> {
  const w = await loadTaskWorld()
  await w.store.logEvents([{ ...event(taskId, actor, 'step', { to: String(step), detail: `passo ${step}` }), subtaskId }])
}

/**
 * Any other reader's reply as served while the native harness is hidden (`scrubNativeDeep` with every
 * identity a native session ever had here) — the delivery routes use it (RE-QA r9). Unchanged when shown.
 */
/** The hidden native identities to scrub from printed output, or `null` while the native harness is shown. */
export async function hiddenNativeNamesForOutput(): Promise<Set<string> | null> {
  if (nativeExperimentalOn()) return null
  const w = await loadTaskWorld()
  return hiddenNativeNamesEver(w.rollupRows, w.book.nativeSessions, w.book.events)
}

/**
 * Run a board CLI with its whole printed output scrubbed while the native harness is hidden: every `console.*` line
 * and every write to stdout/stderr passes `scrubNativeLine`. Commands print records in many shapes (tables, JSON,
 * summaries — RE-QA r13: `task criteria` printed a waiver signer), so the guard sits on the output, not on each
 * command. With the native harness shown it only runs `fn`.
 */
export async function withHiddenNativeOutput<T>(fn: () => Promise<T>): Promise<T> {
  const names = await hiddenNativeNamesForOutput().catch(() => null)
  if (!names) return fn()
  const { scrubNativeLine } = await import('./task-native')
  const { format } = await import('node:util')
  const clean = (chunk: unknown): unknown => (typeof chunk === 'string' ? scrubNativeLine(chunk, names)
    : chunk instanceof Uint8Array ? Buffer.from(scrubNativeLine(Buffer.from(chunk).toString('utf8'), names), 'utf8') : chunk)
  const saved = { log: console.log, info: console.info, warn: console.warn, error: console.error, out: process.stdout.write, err: process.stderr.write }
  const line = (orig: (...a: unknown[]) => void) => (...a: unknown[]) => orig(clean(format(...a)))
  console.log = line(saved.log); console.info = line(saved.info); console.warn = line(saved.warn); console.error = line(saved.error)
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => (saved.out as (...a: unknown[]) => boolean).call(process.stdout, clean(chunk), ...rest)) as typeof process.stdout.write
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => (saved.err as (...a: unknown[]) => boolean).call(process.stderr, clean(chunk), ...rest)) as typeof process.stderr.write
  try { return await fn() } finally {
    console.log = saved.log; console.info = saved.info; console.warn = saved.warn; console.error = saved.error
    process.stdout.write = saved.out; process.stderr.write = saved.err
  }
}

/** The board's READ routes: every JSON they answer passes the hidden-native scrub (RE-QA r12: a route the per-route
 *  wiring missed — GET …/evidence — still returned a raw `ses_` author). */
export const HIDDEN_NATIVE_SCRUB_PATH = /^\/api\/(tasks|deliveries)(\/|$)/

/**
 * Last line for the board's routes (read AND write answers, RE-QA r14) while the native harness is hidden: a JSON answer is re-read and scrubbed as a
 * whole, so a reader added later cannot leak a hidden session's id or title by forgetting to call the scrub. Streams
 * (SSE) and non-JSON bodies pass untouched; with the native harness shown nothing is re-read.
 */
export async function scrubHiddenNativeResponse(res: Response, method: string, pathname: string): Promise<Response> {
  if (method === 'OPTIONS' || method === 'HEAD' || !HIDDEN_NATIVE_SCRUB_PATH.test(pathname) || nativeExperimentalOn()) return res
  if (!(res.headers.get('content-type') ?? '').includes('application/json')) return res
  let parsed: unknown
  try { parsed = JSON.parse(await res.clone().text()) } catch { return res }
  const headers = new Headers(res.headers)
  headers.delete('content-length')
  return new Response(JSON.stringify(await scrubForHiddenNative(parsed)), { status: res.status, statusText: res.statusText, headers })
}

export async function scrubForHiddenNative<T>(value: T): Promise<T> {
  if (nativeExperimentalOn()) return value
  const w = await loadTaskWorld()
  return scrubNativeDeep(value, hiddenNativeNamesEver(w.rollupRows, w.book.nativeSessions, w.book.events))
}

/**
 * OVERDUE.REACAO — the board half of the overdue sweep (`overdue-reaction.ts`, wired in `retire-runner.ts`): every task and
 * subtask the sweep may judge, the record it leaves on an item and the per-day mark. It lives here because only this module
 * may hold the board's writers (`delivery/doors.lint`).
 */
export async function overdueItems(): Promise<import('./overdue-reaction').OverdueItem[]> {
  const w = await loadTaskWorld()
  const taskById = new Map(w.book.tasks.map(t => [t.id, t]))
  const out: import('./overdue-reaction').OverdueItem[] = []
  for (const t of w.book.tasks) {
    if (!t.dueDate) continue
    out.push({ kind: 'task', id: t.id, taskId: t.id, title: t.title, taskTitle: t.title, dueDate: t.dueDate, dueEstimated: t.dueEstimated, status: t.status, taskStatus: t.status, noticeDay: t.overdueNotice?.day })
  }
  for (const s of w.book.subtasks) {
    const parent = taskById.get(s.taskId)
    if (!s.dueDate || !parent) continue
    out.push({ kind: 'subtask', id: s.id, taskId: s.taskId, title: s.title, taskTitle: parent.title, dueDate: s.dueDate, dueEstimated: s.dueEstimated, status: s.status, taskStatus: parent.status, noticeDay: s.overdueNotice?.day })
  }
  return out
}

/** The records of ONE item: the task's own (no `subtaskId`), or that subtask's. */
const ofItem = (r: import('./overdue-reaction').OverdueReaction) => (x: { taskId: string; subtaskId?: string | undefined }) =>
  x.taskId === r.taskId && (x.subtaskId ?? '') === (r.kind === 'subtask' ? r.id : '')

/** The day's `overdue` entry names who was told. */
async function overdueEntryTold(r: import('./overdue-reaction').OverdueReaction): Promise<string | undefined> {
  const w = await loadTaskWorld()
  const entry = w.book.events.filter(ofItem(r)).find(e => e.kind === 'overdue' && e.actor === 'agentistics' && e.to === r.day)
  return entry?.detail?.split('· told ')[1]
}

/** Who this day's reaction on the item already reached: the item's sent stamp, else the day's `overdue` entry. */
export async function overdueDeliveredTo(r: import('./overdue-reaction').OverdueReaction): Promise<string | undefined> {
  const w = await loadTaskWorld()
  const item: { overdueNotice?: import('./task-model').OverdueNotice } | undefined = r.kind === 'task'
    ? w.book.tasks.find(t => t.id === r.id)
    : w.book.subtasks.find(s => s.id === r.id)
  const stamp = item?.overdueNotice
  return stamp?.sentDay === r.day ? stamp.sentTo : overdueEntryTold(r)
}

/** Write the item's `overdueNotice` through the guarded door. Throws when nothing was written. */
async function writeOverdueNotice(r: import('./overdue-reaction').OverdueReaction, overdueNotice: import('./task-model').OverdueNotice): Promise<void> {
  const w = await loadTaskWorld()
  const written = r.kind === 'task'
    ? await w.store.patchTask(r.id, { overdueNotice }, { guard: unattributedContext() })
    : await w.store.updateSubtask(r.id, cur => ({ ...cur, overdueNotice }), unattributedContext())
  if (!written) throw new Error(`overdue mark refused for ${r.id}`)
}

/** Stamp a delivery BEFORE it is recorded, so a restart completes the record instead of sending again. */
export async function stampOverdueSent(r: import('./overdue-reaction').OverdueReaction, to: string): Promise<void> {
  await writeOverdueNotice(r, { sentDay: r.day, sentTo: to })
}

/**
 * The comment and the `overdue` activity entry a reaction leaves on its item. Each is written only when the item does not
 * hold the day's one yet, so a retry after a failure completes the record instead of doubling it. Throws on failure.
 */
export async function recordOverdueReaction(r: import('./overdue-reaction').OverdueReaction, to: string): Promise<void> {
  const { overdueCommentText, overdueCommentHeads } = await import('./overdue-reaction')
  const w = await loadTaskWorld()
  const on = r.kind === 'subtask' ? { subtaskId: r.id } : {}
  if (!(await overdueEntryTold(r))) {
    await overdueRecordWriters.event(w.store, { ...event(r.taskId, 'agentistics', 'overdue', { from: r.dueDate, to: r.day, detail: `${r.daysLate}d late · told ${to}` }), ...on })
  }
  const heads = overdueCommentHeads(r.day)
  if (w.book.comments.filter(ofItem(r)).some(c => c.author === 'agentistics' && heads.some(h => c.body.startsWith(h)))) return
  await overdueRecordWriters.comment(r.taskId, { author: 'agentistics', body: overdueCommentText(r, to), ...on })
}

/** Stamp the item's per-day mark (the sweep's only write on the item itself). Throws when nothing was marked. */
export async function markOverdueReaction(r: import('./overdue-reaction').OverdueReaction): Promise<void> {
  await writeOverdueNotice(r, { day: r.day })
}
