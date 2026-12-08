/**
 * deliveryCalendar.ts — PURE. The read model of the Delivery calendar ("Calendário de entregas"): when each
 * piece of work started, when it is expected to ship, which release version it rides, when a version really
 * went out, and the moments of the context that matter to a schedule (an account's usage window renewing, a
 * task's due day).
 *
 * ONE builder and ONE filter serve the screen, `GET /api/deliveries/calendar`, the MCP tool
 * `agentistics_delivery_calendar` and `agentop flow calendario`. A second implementation of "which piece is
 * active" or "when does 2.202.0 ship" would be a second answer to the same question, which is the bug the
 * board's own `task-reopen.ts` exists to have fixed once.
 *
 * Rules that are the whole point:
 *  - NOTHING IS INVENTED. An ETA is only ever what the Live read model computed from delivered work
 *    (`kind: 'none'` stays "no estimate" and is never given a date); a version's predicted date is the LATEST
 *    ETA of its pieces and is absent — flagged `partial` or `none` — when any piece cannot say.
 *  - A PUBLISHED instant is the delivery record's `publishedAt` (the green release run's own completion), never
 *    the moment somebody noticed.
 *  - A day is a BRT day (`America/Sao_Paulo`, UTC-3 — Brazil has no daylight saving since 2019), whatever zone
 *    the reader's machine is in: a delivery planned for "Sat 07" is Sat 07 for everybody on the team.
 */

import { BRT_OFFSET_MS, brtDay } from './brtDay'
import { dueDayPassed, overdueStateOf } from './overdue'

export { BRT_OFFSET_MS, brtDay }
export const CAL_TZ = 'America/Sao_Paulo'

export const CAL_STAGES = ['queue', 'blocked', 'running', 'qa', 'adjust', 'leader', 'merge', 'ci', 'published'] as const
export type CalStage = (typeof CAL_STAGES)[number]
export type CalPriority = 'urgent' | 'high' | 'medium' | 'low'
export const CAL_PRIORITIES: readonly CalPriority[] = ['urgent', 'high', 'medium', 'low']
/** `owner`: not a forecast at all — the date the board's own due day plans. */
export type CalConfidence = 'low' | 'medium' | 'high' | 'owner'

/** The ETA of a piece reaching Publicado (or leaving its stage) — `none` is "no estimate", never a time. */
export type CalEta =
  | { kind: 'estimate'; atMs: number; confidence: CalConfidence | null }
  | { kind: 'none'; reason: string | null }

/** One real visit to a stage, from the activity log; `ms` runs to now for the stage the piece is in. */
export interface CalVisit { stage: CalStage; enteredMs: number; ms: number }

export interface CalPiece {
  /** `<taskId>` or `<taskId>/<subtaskId>`. */
  key: string
  taskId: string
  taskTitle: string
  subtaskId: string | null
  title: string
  /** The GROUP subtask this piece is a member of (`Subtask.parentGroupId`), and its title — the middle level of the Cronograma tree. Absent: the piece hangs straight off its task. */
  groupId?: string | null
  groupTitle?: string | null
  kind?: 'owner-request'
  leaderAvailabilityReasonCode?: 'fleet-unreadable' | 'no-live-leader'
  stage: CalStage
  /** The release version it rides (`2.202.0`); null when none is declared (or the piece was deferred to `next`). */
  version: string | null
  harness: string | null
  model: string | null
  priority: CalPriority | null
  /** A piece of a task being worked on now. The default filter. */
  active: boolean
  startedAtMs: number | null
  stageSinceMs: number | null
  /** The stages the piece really went through, oldest first — what the schedule's coloured bars are drawn from. */
  trail: CalVisit[]
  /** Expected time of leaving the current stage. */
  stageEta: CalEta
  /** Expected time of reaching Publicado. */
  publishEta: CalEta
  /** The original stage estimate that has elapsed without the piece leaving the stage. */
  overdueSinceMs?: number | null
  /** True when the stage ran past its typical time with no due day: the date drawn is the stage's ceiling forecast, to be reviewed. */
  review?: boolean
  /** The real publication instant (the release's own) — null until it shipped. */
  publishedAtMs: number | null
  /** `yyyy-MM-dd` — the piece's OWN due day (its subtask's; a task-level piece's is the task's). Never inherited. */
  dueDate: string | null
  /** True when `dueDate` was ESTIMATED by the server (a session filed the piece with none): shown as approximate, "estimado". */
  dueEstimated?: boolean
  /** The parent task's due day, shown only as a mark of the parent — it never makes the piece late. */
  parentDueDate?: string
  /** Published, or an estimate with at least medium confidence. "só confirmadas" keeps exactly these. */
  confirmed: boolean
  /**
   * REALLY late (QUADRO.ESTADO-REAL): open work whose OWN, typed due day has passed. A piece past its day that is only
   * waiting on the owner's validation, or whose day was estimated by the server, is not late — see `overdueKind`.
   */
  late: boolean
  /** Why a piece past its due day is past it; absent while the day has not passed (or the piece is closed). */
  overdueKind?: CalOverdueKind
}

/**
 * QUADRO.ESTADO-REAL (owner 29/11, "324 atrasadas"): the 326 the old reading counted are, with this code on a copy of the
 * real board, 12 really late + 295 waiting the owner's validation + 19 with a day the server ESTIMATED in bulk (25/11).
 * Review beats estimate, and the board's `in_review` beats a stale `executando` record. Three facts, counted apart, never one red number:
 *   - `late`                 open work whose own typed due day has passed;
 *   - `awaiting-validation`  delivered and in "Revisão do líder" (board `in_review`): nothing left to do but validate it;
 *   - `estimated`            the due day was estimated by the server (`dueEstimated`), never typed by anybody.
 */
export type CalOverdueKind = 'late' | 'awaiting-validation' | 'estimated'

/** PURE: the kind of a passed due day. Review beats estimate: a delivered piece waits on a person whatever its day was. */
export function overdueKindOf(stage: CalStage, dueEstimated: boolean): CalOverdueKind {
  if (stage === 'leader') return 'awaiting-validation'
  return dueEstimated ? 'estimated' : 'late'
}

/** PURE: the three counters of the calendar's overdue line, from the SAME pieces it draws. */
export function calendarOverdueCounts(pieces: readonly Pick<CalPiece, 'overdueKind'>[]): Record<CalOverdueKind, number> {
  const out: Record<CalOverdueKind, number> = { late: 0, 'awaiting-validation': 0, estimated: 0 }
  for (const p of pieces) if (p.overdueKind) out[p.overdueKind] += 1
  return out
}

export interface CalVersion {
  version: string
  state: 'published' | 'planned'
  /** Published: the real instant. Planned: the latest piece ETA (null when no piece can say). */
  atMs: number | null
  basis: 'published' | 'estimate' | 'partial' | 'none'
  /** True when publication was proven by a release tag and its green run. */
  taggedRelease?: boolean
  /** Lowest confidence among the pieces that carry an estimate. */
  confidence: CalConfidence | null
  pieceKeys: string[]
  stageCounts: Partial<Record<CalStage, number>>
}

export type CalMark =
  | { kind: 'account-reset'; atMs: number; harness: string; account: string; label: string; window: '5h' | 'week' }
  | { kind: 'task-due'; day: string; taskId: string; label: string; priority: CalPriority | null }

export interface CalendarReply {
  generatedAt: string
  nowMs: number
  timezone: typeof CAL_TZ
  pieces: CalPiece[]
  versions: CalVersion[]
  marks: CalMark[]
}

// ---------------------------------------------------------------------------------------------- inputs

/** What the builder needs of a Live delivery — structural, so core imports nothing from the server. */
export interface CalLiveInput {
  key: string
  taskId: string
  taskTitle: string
  subtaskId: string | null
  title: string
  kind?: 'owner-request'
  leaderAvailabilityReasonCode?: 'fleet-unreadable' | 'no-live-leader'
  stage: CalStage
  startedAtMs: number | null
  stageSinceMs: number | null
  harnesses: readonly string[]
  models: readonly string[]
  trail?: readonly CalVisit[]
  eta: { kind: 'estimate'; confidence: CalConfidence } | { kind: 'none'; reason?: string }
  stageEta: { kind: 'estimate'; atMs: number } | { kind: 'none'; reason?: string }
  publishEta: { kind: 'estimate'; atMs: number } | { kind: 'none'; reason?: string }
  overdueSinceMs?: number | null
  /** Publication forecast from the stage's declared ceiling (`stageCeilingForecast`) — what a stage past its median keeps instead of "no date". */
  ceilingEtaMs?: number | null
  deliveredAtMs: number | null
}
export interface CalRecordInput {
  subtaskId: string; taskId: string; phase: string; versionTarget?: string; publishedAt?: string; tag?: string
  /** ISO of the record's first and latest phase moves (its history) — when the piece began and entered this phase. */
  firstAt?: string; lastAt?: string
}
/** A real semver release observed from the repository's release source. */
export interface CalReleaseInput { version: string; publishedAt: string }

/** The Live stage each delivery phase reads as (`delivery/host.ts` LIVE_STAGE) — a record with no Live card still has one. */
const PHASE_STAGE: Record<string, CalStage> = {
  fila: 'queue', executando: 'running', qa: 'qa', ajuste: 'adjust', revisao_lider: 'leader', pr_merge: 'merge', ci: 'ci', publicado: 'published', bloqueado: 'blocked',
}
export interface CalTaskInput { id: string; title: string; status: string; priority?: string; dueDate?: string; /** The due day was ESTIMATED by the server, not typed. */ dueEstimated?: boolean }
export interface CalSubtaskInput { id: string; taskId: string; title: string; status?: string; priority?: string; dueDate?: string; dueEstimated?: boolean; parentGroupId?: string }
export interface CalResetInput { harness: string; account: string; label: string; window: '5h' | 'week'; resetsAt: number }

const toPriority = (p: string | undefined): CalPriority | null => (p === 'urgent' || p === 'high' || p === 'medium' || p === 'low' ? p : null)
const pickVersion = (v: string | undefined): string | null => (v && v !== 'next' && /^\d+\.\d+\.\d+/.test(v) ? v : null)
const parseMs = (iso: string | undefined): number | null => { const n = iso ? Date.parse(iso) : NaN; return Number.isFinite(n) ? n : null }
/**
 * What a passed due day means for one piece, from the SAME rule the board's badge and the server's sweep read
 * (`overdue.ts`): null = nothing passed, or the piece (or its task) is closed or parked. A piece in the leader's review,
 * by stage or by the board's `in_review`, only waits on a person.
 */
const passedKind = (o: { stage: CalStage; board: string; parentStatus?: string | undefined; dueDate: string | null; dueEstimated: boolean; nowMs: number }): CalOverdueKind | null => {
  if (!dueDayPassed(o.dueDate, o.nowMs)) return null
  if (o.board === 'abandoned' || o.board === 'ideias_adiado') return null
  if (o.stage === 'leader' || o.board === 'in_review') return 'awaiting-validation'
  const state = overdueStateOf({ dueDate: o.dueDate!, status: o.board, dueEstimated: o.dueEstimated, parentStatus: o.parentStatus }, o.nowMs)
  return state ? overdueKindOf(o.stage, state.kind === 'estimated') : null
}
const eta = (e: { kind: string; atMs?: number; reason?: string }, confidence: CalConfidence | null): CalEta =>
  e.kind === 'estimate' && typeof e.atMs === 'number' ? { kind: 'estimate', atMs: e.atMs, confidence } : { kind: 'none', reason: e.reason ?? null }

/** The BRT clock reading of an instant: day, hour, minute. */
export function brtParts(ms: number): { day: string; hour: number; minute: number } {
  const d = new Date(ms + BRT_OFFSET_MS)
  return { day: d.toISOString().slice(0, 10), hour: d.getUTCHours(), minute: d.getUTCMinutes() }
}
/** Epoch ms of 00:00 BRT of a `yyyy-MM-dd`. */
export function brtDayStartMs(day: string): number { return Date.parse(`${day}T00:00:00.000Z`) - BRT_OFFSET_MS }

const RANK: Record<CalConfidence, number> = { low: 0, medium: 1, high: 2, owner: 3 }

/** A piece the owner parked or dropped: on the board, but not part of what is being worked on. */
const INACTIVE_STATUSES: ReadonlySet<string> = new Set(['ideias_adiado', 'abandoned'])

/** The instant a board due day plans publication for: a bare day is 18:00 BRT, an explicit time is itself. */
const plannedEta = (due: string | null, estimated = false): Extract<CalEta, { kind: 'estimate' }> | null => {
  if (!due) return null
  const ms = due.includes('T') ? Date.parse(due) : brtDayStartMs(due.slice(0, 10)) + 18 * 3600_000
  // A server-ESTIMATED day is drawn like any other approximation (`~`, low confidence), never as the owner's own date.
  return Number.isFinite(ms) ? { kind: 'estimate', atMs: ms, confidence: estimated ? 'low' : 'owner' } : null
}

export function buildCalendar(o: {
  nowMs: number
  lives: readonly CalLiveInput[]
  records: readonly CalRecordInput[]
  releases?: readonly CalReleaseInput[]
  tasks: readonly CalTaskInput[]
  subtasks: readonly CalSubtaskInput[]
  resets: readonly CalResetInput[]
  /**
   * Versions the host PROVED for pieces that carry none on their delivery record (key → `x.y.z`): the first release
   * tag that contains the commit the piece delivered. Absent for a piece nothing proves anything about.
   */
  inferredVersions?: Readonly<Record<string, string>>
}): CalendarReply {
  const taskById = new Map(o.tasks.map(t => [t.id, t]))
  const subById = new Map(o.subtasks.map(s => [s.id, s]))
  const recBySub = new Map(o.records.map(r => [r.subtaskId, r]))

  // Which versions really went out, and when: the repository's releases, then a delivery record's own tagged release.
  const releasePublishedAt = new Map<string, number>()
  for (const r of o.releases ?? []) {
    const version = pickVersion(r.version)
    const publishedAt = parseMs(r.publishedAt)
    if (!version || publishedAt === null) continue
    const previous = releasePublishedAt.get(version)
    if (previous === undefined || publishedAt > previous) releasePublishedAt.set(version, publishedAt)
  }
  for (const r of o.records) {
    const version = pickVersion(r.versionTarget)
    const publishedAt = parseMs(r.publishedAt)
    if (!version || !r.tag || publishedAt === null) continue
    const previous = releasePublishedAt.get(version)
    if (previous === undefined || publishedAt > previous) releasePublishedAt.set(version, publishedAt)
  }

  // A version the HOST proved (a release tag carries the delivered commit) counts only when it is a release this calendar
  // shows (an older real tag outside the list became a fake "planned · no estimate" version drawn on today) and only for a
  // piece that is, or by it becomes, published: an open piece (queue, a new round) is never put under a shipped release.
  const FLIPS: ReadonlySet<CalStage> = new Set<CalStage>(['leader', 'merge', 'ci'])
  // r4: and never a release that went out BEFORE the piece started (a commit it only cited sits in an older tag): that
  // link is dropped, not moved — the piece stays where its own record puts it.
  const provenVersion = (key: string, stage: CalStage, startedAtMs: number | null): string | null => {
    const v = pickVersion(o.inferredVersions?.[key])
    if (!v || !(stage === 'published' || FLIPS.has(stage))) return null
    const at = releasePublishedAt.get(v)
    if (at === undefined) return null
    return startedAtMs !== null && at < startedAtMs ? null : v
  }

  const preferShipped = (declared: string | null, proven: string | null): string | null =>
    proven !== null && releasePublishedAt.has(proven) && (declared === null || !releasePublishedAt.has(declared)) ? proven : declared ?? proven

  const pieces: CalPiece[] = []
  const seen = new Set<string>()
  for (const l of o.lives) {
    const rec = l.subtaskId ? recBySub.get(l.subtaskId) : undefined
    const task = taskById.get(l.taskId)
    const proven = provenVersion(l.key, l.stage, l.startedAtMs)
    const declared = pickVersion(rec?.versionTarget)
    // Rule 5: a commit PROVEN inside a tag that went out wins over a declared release that has not (declared on the
    // next version, rode an earlier one).
    const version = preferShipped(declared, proven)
    // A piece waiting on the leader/merge/CI whose version already went out IS published: the board keeps it
    // in_review until the OWNER validates, so the calendar must not read that as still being reviewed.
    const releasedAt = version ? releasePublishedAt.get(version) ?? null : null
    const shipped = releasedAt !== null && FLIPS.has(l.stage)
    const stage: CalStage = shipped ? 'published' : l.stage
    const publishedAtMs = parseMs(rec?.publishedAt) ?? (shipped ? releasedAt : l.stage === 'published' ? l.deliveredAtMs : null)
    const confidence = l.eta.kind === 'estimate' ? l.eta.confidence : null
    const sub = l.subtaskId ? subById.get(l.subtaskId) : undefined
    // The piece's OWN deadline. The parent task's day is context (`parentDueDate`), never copied onto every piece;
    // a task-level piece (no subtask) IS the task, so its deadline is the task's.
    const dueDate = l.subtaskId ? sub?.dueDate ?? null : task?.dueDate ?? null
    const dueEstimated = dueDate !== null && (l.subtaskId ? sub?.dueEstimated : task?.dueEstimated) === true
    const parentDueDate = l.subtaskId ? task?.dueDate ?? null : null
    // A finished piece without a release (`completed`) is closed: neither open nor late.
    const published = stage === 'published' || (stage as string) === 'completed'
    // THE BOARD'S PLAN OUTRANKS THE STAGE CLOCK. A due day is the date the piece is planned for; "overdue" is that day
    // having passed, never a stage running past its median. With no due day, a stage past its median keeps the
    // ceiling forecast (flagged for review) instead of a piece with no date at all.
    const dueEta = plannedEta(published ? null : dueDate, dueEstimated)
    // The piece's own publish estimate already behind us, with no due day, is not a forecast either: review, not late.
    const ownEtaPast = !published && dueEta === null && !shipped && l.publishEta.kind === 'estimate' && typeof l.publishEta.atMs === 'number' && l.publishEta.atMs < o.nowMs
    const review = !published && dueEta === null && !shipped && (l.overdueSinceMs != null || ownEtaPast)
    const parked = INACTIVE_STATUSES.has((l.subtaskId ? sub?.status : task?.status) ?? '')
    // A parked/abandoned/closed piece is never overdue, whatever filter shows it.
    const overdueKind = published || dueEta === null ? null : passedKind({
      stage, board: (l.subtaskId ? sub?.status : task?.status) ?? '', parentStatus: l.subtaskId ? task?.status : undefined, dueDate, dueEstimated, nowMs: o.nowMs,
    })
    const overdueSinceMs = overdueKind && dueEta ? dueEta.atMs : null
    // A ceiling forecast already in the past is not a forecast: the piece gets no date (flagged for review), never a past day.
    const ceilingFuture = l.ceilingEtaMs != null && l.ceilingEtaMs >= o.nowMs
    const publishEta: CalEta = stage === 'published' ? { kind: 'none', reason: 'final' }
      : dueEta ?? (review ? (ceilingFuture ? { kind: 'estimate', atMs: l.ceilingEtaMs as number, confidence: 'low' } : { kind: 'none', reason: 'review' }) : eta(l.publishEta, confidence))
    pieces.push({
      key: l.key, taskId: l.taskId, taskTitle: l.taskTitle, subtaskId: l.subtaskId, title: l.title, ...(l.kind ? { kind: l.kind } : {}), ...(l.leaderAvailabilityReasonCode ? { leaderAvailabilityReasonCode: l.leaderAvailabilityReasonCode } : {}), stage,
      version,
      harness: l.harnesses[0] ?? null, model: l.models[0] ?? null,
      priority: toPriority(sub?.priority ?? task?.priority),
      active: !published && !parked,
      startedAtMs: l.startedAtMs, stageSinceMs: l.stageSinceMs, trail: l.trail ? l.trail.map(v => ({ ...v })) : [],
      stageEta: published ? { kind: 'none', reason: 'final' } : eta(l.stageEta, confidence),
      publishEta, overdueSinceMs, ...(review ? { review: true } : {}), publishedAtMs, dueDate, ...(dueEstimated ? { dueEstimated: true } : {}), ...(parentDueDate ? { parentDueDate } : {}),
      confirmed: published || (publishEta.kind === 'estimate' && publishEta.confidence !== null && RANK[publishEta.confidence] >= RANK.medium),
      late: overdueKind === 'late',
      ...(overdueKind ? { overdueKind } : {}),
    })
    seen.add(l.key)
  }
  // Pieces that shipped long enough ago to have left the Live line: the delivery record still states when and in
  // which version, which is what the calendar's history needs.
  for (const r of o.records) {
    const key = `${r.taskId}/${r.subtaskId}`
    if (seen.has(key)) continue
    const publishedAtMs = parseMs(r.publishedAt)
    const task = taskById.get(r.taskId)
    const sub = subById.get(r.subtaskId)
    const dueDate = sub?.dueDate ?? null
    const parentDueDate = task?.dueDate ?? null
    const phaseStage = PHASE_STAGE[r.phase]
    // THE BOARD OUTRANKS A STALE RECORD (same rule as the Live projection, `task-live.ts`): an unpublished record is a
    // piece only while the board still says it is open. Abandoned/done work is closed, and a rework (in_progress/todo/
    // blocked) is not waiting on the leader/merge/CI any more.
    if (phaseStage && phaseStage !== 'published') {
      const board = sub?.status
      if (board === 'abandoned' || board === 'done') continue
      if ((board === 'in_progress' || board === 'todo' || board === 'blocked') && (phaseStage === 'leader' || phaseStage === 'merge' || phaseStage === 'ci')) continue
    }
    // Waiting on the leader/merge/CI with a version that already went out: published, exactly as for a Live piece.
    const openVersion = phaseStage && phaseStage !== 'published' ? preferShipped(pickVersion(r.versionTarget), provenVersion(key, phaseStage, parseMs(r.firstAt))) : null
    const flippedAt = openVersion && phaseStage && FLIPS.has(phaseStage) ? releasePublishedAt.get(openVersion) ?? null : null
    if (flippedAt !== null) {
      seen.add(key)
      pieces.push({
        key, taskId: r.taskId, taskTitle: task?.title ?? r.taskId, subtaskId: r.subtaskId,
        title: subById.get(r.subtaskId)?.title ?? r.subtaskId, stage: 'published', version: openVersion,
        harness: null, model: null, priority: toPriority(sub?.priority ?? task?.priority), active: false,
        startedAtMs: parseMs(r.firstAt), stageSinceMs: null, trail: [],
        stageEta: { kind: 'none', reason: 'final' }, publishEta: { kind: 'none', reason: 'final' },
        publishedAtMs: publishedAtMs ?? flippedAt, dueDate, ...(parentDueDate ? { parentDueDate } : {}), confirmed: true, late: false, overdueSinceMs: null,
      })
      continue
    }
    // QUADRO.ESTADO-REAL: the reverse of the rule above. A record still saying `executando`/`fila`/`qa`/`ajuste` while the
    // board says `in_review` is a piece that was DELIVERED and is waiting on its review — measured 29/11: 43 such pieces drawn
    // as "Em desenvolvimento · atrasada" though nobody had worked on them for days. The board's statement wins.
    const reviewed = sub?.status === 'in_review' && (phaseStage === 'queue' || phaseStage === 'running' || phaseStage === 'qa' || phaseStage === 'adjust')
    const stage: CalStage | undefined = reviewed ? 'leader' : phaseStage
    if (stage && stage !== 'published') {
      // A piece the delivery flow tracks (it has a phase, maybe a version) that the Live line does not draw — planned
      // work with no session yet. It belongs on a calendar; the Live model produced no estimate, so its date is the
      // board's own due day when it has one, and "not started" only when it has none.
      seen.add(key)
      const plannedEstimated = dueDate !== null && sub?.dueEstimated === true
      const planned = plannedEta(dueDate, plannedEstimated)
      const parked = INACTIVE_STATUSES.has(sub?.status ?? task?.status ?? '')
      const kind = planned === null ? null : passedKind({ stage, board: sub?.status ?? '', parentStatus: task?.status, dueDate, dueEstimated: plannedEstimated, nowMs: o.nowMs })
      const noDate: CalEta = { kind: 'none', reason: 'not-started' }
      pieces.push({
        key, taskId: r.taskId, taskTitle: task?.title ?? r.taskId, subtaskId: r.subtaskId,
        title: subById.get(r.subtaskId)?.title ?? r.subtaskId, stage, version: openVersion,
        harness: null, model: null, priority: toPriority(sub?.priority ?? task?.priority), active: task?.status === 'in_progress' && !parked,
        startedAtMs: parseMs(r.firstAt), stageSinceMs: parseMs(r.lastAt), trail: [],
        stageEta: noDate, publishEta: planned ?? noDate,
        publishedAtMs: null, dueDate, ...(plannedEstimated ? { dueEstimated: true } : {}), ...(parentDueDate ? { parentDueDate } : {}), confirmed: planned !== null && !plannedEstimated, overdueSinceMs: kind && planned ? planned.atMs : null,
        late: kind === 'late',
        ...(kind ? { overdueKind: kind } : {}),
      })
      continue
    }
    if (r.phase !== 'publicado' || publishedAtMs === null) continue
    pieces.push({
      key, taskId: r.taskId, taskTitle: task?.title ?? r.taskId, subtaskId: r.subtaskId,
      title: subById.get(r.subtaskId)?.title ?? r.subtaskId, stage: 'published', version: pickVersion(r.versionTarget) ?? provenVersion(key, 'published', null),
      harness: null, model: null, priority: toPriority(sub?.priority ?? task?.priority), active: false,
      startedAtMs: null, stageSinceMs: null, trail: [],
      stageEta: { kind: 'none', reason: 'final' }, publishEta: { kind: 'none', reason: 'final' },
      publishedAtMs, dueDate, ...(parentDueDate ? { parentDueDate } : {}), confirmed: true, late: false, overdueSinceMs: null,
    })
  }

  // The group each member piece sits under (the Cronograma tree's middle level) — read off the board, never inferred.
  for (const p of pieces) {
    const parent = p.subtaskId ? subById.get(p.subtaskId)?.parentGroupId : undefined
    const g = parent ? subById.get(parent) : undefined
    if (parent && g) { p.groupId = parent; p.groupTitle = g.title }
  }

  // ---- versions: the pieces that ride one release, and when it ships (or shipped).
  const byVersion = new Map<string, CalPiece[]>()
  for (const p of pieces) if (p.version) { const l = byVersion.get(p.version); if (l) l.push(p); else byVersion.set(p.version, [p]) }
  // A release is a version-level fact. One release record can carry the tag and the
  // green release run's completion even while sibling pieces still have stale phases.
  // Keep this separate from piece publication so a partial record cannot turn a real
  // release into a planned version with "no estimate".
  const versions: CalVersion[] = []
  for (const [version, ps] of byVersion) {
    const stageCounts: Partial<Record<CalStage, number>> = {}
    for (const p of ps) stageCounts[p.stage] = (stageCounts[p.stage] ?? 0) + 1
    const allPublished = ps.every(p => p.stage === 'published')
    const confs = ps.flatMap(p => (p.publishEta.kind === 'estimate' && p.publishEta.confidence ? [p.publishEta.confidence] : []))
    const lowest = confs.length ? confs.reduce((a, b) => (RANK[b] < RANK[a] ? b : a)) : null
    const releaseAtMs = releasePublishedAt.get(version)
    if (releaseAtMs !== undefined) {
      // A release that went out holds what was PUBLISHED in it; a piece still open under that number (a new round
      // declared against it) is not part of what shipped and is not counted on its card.
      const shippedPs = ps.filter(p => p.stage === 'published')
      versions.push({ version, state: 'published', atMs: releaseAtMs, basis: 'published', taggedRelease: true, confidence: null, pieceKeys: shippedPs.map(p => p.key), stageCounts: shippedPs.length ? { published: shippedPs.length } : {} })
      continue
    }
    if (allPublished) {
      const times = ps.flatMap(p => (p.publishedAtMs !== null ? [p.publishedAtMs] : []))
      versions.push({ version, state: 'published', atMs: times.length ? Math.max(...times) : null, basis: times.length ? 'published' : 'none', confidence: null, pieceKeys: ps.map(p => p.key), stageCounts })
      continue
    }
    const open = ps.filter(p => p.stage !== 'published')
    const known = open.flatMap(p => (p.publishEta.kind === 'estimate' ? [p.publishEta.atMs] : []))
    versions.push({
      version, state: 'planned',
      atMs: known.length ? Math.max(...known) : null,
      basis: known.length === 0 ? 'none' : known.length === open.length ? 'estimate' : 'partial',
      confidence: lowest, pieceKeys: ps.map(p => p.key), stageCounts,
    })
  }
  // A release no piece of the board belongs to is NOT a version: it only dates the ones above. (The app's own update
  // feed once arrived here and drew every agentistics release as the user's.)
  versions.sort((a, b) => compareVersions(a.version, b.version))

  // ---- marks of the context
  const marks: CalMark[] = o.resets.map(r => ({ kind: 'account-reset' as const, atMs: r.resetsAt, harness: r.harness, account: r.account, label: r.label, window: r.window }))
  for (const t of o.tasks) {
    if (!t.dueDate || t.status === 'done') continue
    marks.push({ kind: 'task-due', day: t.dueDate.slice(0, 10), taskId: t.id, label: t.title, priority: toPriority(t.priority) })
  }
  return { generatedAt: new Date(o.nowMs).toISOString(), nowMs: o.nowMs, timezone: CAL_TZ, pieces, versions, marks }
}

/** `2.10.0` > `2.9.0` — numeric by part, not text. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(n => Number.parseInt(n, 10) || 0), pb = b.split('.').map(n => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] ?? 0) - (pb[i] ?? 0); if (d) return d }
  return 0
}

// ---------------------------------------------------------------------------------------------- filter

export interface CalFilters {
  /** `active` (default): tasks being worked on now. `all`: every piece the calendar knows. */
  tasks?: 'active' | 'all'
  /** A task id, or part of its title (case-insensitive). */
  task?: string
  subtaskId?: string
  versions?: readonly string[]
  stages?: readonly CalStage[]
  harnesses?: readonly string[]
  priorities?: readonly CalPriority[]
  confirmedOnly?: boolean
  /** Epoch ms bounds (inclusive); an item is kept when its time span touches the window. */
  fromMs?: number
  toMs?: number
}

/** The instants a piece occupies: start → end (published / ETA). A piece with one known instant is a point. */
export function pieceSpan(p: CalPiece): { startMs: number; endMs: number } | null {
  const start = p.startedAtMs ?? p.stageSinceMs
  const end = p.publishedAtMs ?? (p.publishEta.kind === 'estimate' ? p.publishEta.atMs : null)
  if (start === null && end === null) return null
  const s = start ?? end!, e = end ?? start!
  return { startMs: Math.min(s, e), endMs: Math.max(s, e) }
}

/** A piece that has not finished only "was on" a day it did something, and on today only if that was in the last 24h. */
export const RECENT_ACTIVITY_MS = 24 * 3600_000
const BLIP_MS = 15 * 60_000

export interface CalPresence {
  fromMs: number; toMs: number; expected: boolean
  /** The block's REAL start, before any clipping to a day. A day view must label with this, never with the clipped 00:00. */
  realFromMs?: number
  /** True when a day clip cut the block at midnight: the piece began on an earlier day (a continuation, not a 00:00 start). */
  continued?: boolean
  /** The PIECE's real start when this block does not itself begin there (an expected block begins at "now"). Absent when unknown. */
  startMs?: number
  /** True when a day clip cut the block at the END of the day: the work goes on, it did not stop at 00h00. */
  continues?: boolean
}

/**
 * THE one rule for "what is on a day" — the Day and phone Week views draw from it and the API's date window filters
 * with it, so the screen and `GET /api/deliveries/calendar?from=&to=` can never count differently.
 *  - published: start → publication.
 *  - open with a FUTURE publish ETA: start → ETA (real until now, expected after).
 *  - open with no ETA or an ETA already past: NOT stretched across the days between; only the instants of real
 *    activity (start, stage entries from the trail, the current stage's start), plus now when the last one is < 24h old.
 *  - no activity data at all: nothing — a piece is never extended on the strength of nothing.
 */
export function piecePresence(p: CalPiece, nowMs: number): CalPresence[] {
  const start = p.startedAtMs ?? p.stageSinceMs
  if (p.publishedAtMs !== null) {
    const s = start ?? p.publishedAtMs
    return [{ fromMs: Math.min(s, p.publishedAtMs), toMs: Math.max(Math.max(s, p.publishedAtMs), Math.min(s, p.publishedAtMs) + BLIP_MS), expected: false }]
  }
  const eta = p.publishEta.kind === 'estimate' ? p.publishEta.atMs : null
  if (eta !== null && eta >= nowMs) {
    const out: CalPresence[] = []
    if (start !== null && start < nowMs) out.push({ fromMs: start, toMs: nowMs, expected: false })
    out.push({ fromMs: Math.max(nowMs, start ?? nowMs), toMs: Math.max(eta, nowMs + BLIP_MS), expected: true, ...(start !== null ? { startMs: start } : {}) })
    return out
  }
  const at = [p.startedAtMs, p.stageSinceMs, ...p.trail.map(v => v.enteredMs)].filter((x): x is number => x !== null && Number.isFinite(x))
  if (at.length === 0) return []
  const out: CalPresence[] = at.map(a => ({ fromMs: a, toMs: a + BLIP_MS, expected: false }))
  const last = Math.max(...at)
  if (last >= nowMs - RECENT_ACTIVITY_MS) out.push({ fromMs: last, toMs: Math.max(nowMs, last + BLIP_MS), expected: false })
  return out
}

/** The presence clipped to one BRT day. */
export function pieceDayPresence(p: CalPiece, day: string, nowMs: number): CalPresence[] {
  const d0 = brtDayStartMs(day), d1 = d0 + 86_400_000
  return piecePresence(p, nowMs).flatMap(b => {
    const from = Math.max(b.fromMs, d0), to = Math.min(b.toMs, d1)
    const real = b.startMs ?? (b.expected ? undefined : b.fromMs)
    return to > from ? [{ fromMs: from, toMs: to, expected: b.expected, ...(real !== undefined ? { realFromMs: real } : {}), continued: b.fromMs < d0, continues: b.toMs > d1 }] : []
  })
}

const touches = (p: CalPiece, f: CalFilters, nowMs: number): boolean => {
  if (f.fromMs === undefined && f.toMs === undefined) return true
  return piecePresence(p, nowMs).some(b => b.toMs > (f.fromMs ?? -Infinity) && b.fromMs <= (f.toMs ?? Infinity))
}

export function pieceMatches(p: CalPiece, f: CalFilters, nowMs: number = Date.now()): boolean {
  if ((f.tasks ?? 'active') === 'active' && !p.active) return false
  if (f.task) {
    const q = f.task.toLowerCase()
    if (p.taskId !== f.task && !p.taskTitle.toLowerCase().includes(q)) return false
  }
  if (f.subtaskId && p.subtaskId !== f.subtaskId) return false
  if (f.versions?.length && (!p.version || !f.versions.includes(p.version))) return false
  if (f.stages?.length && !f.stages.includes(p.stage)) return false
  if (f.harnesses?.length && (!p.harness || !f.harnesses.includes(p.harness))) return false
  if (f.priorities?.length && (!p.priority || !f.priorities.includes(p.priority))) return false
  if (f.confirmedOnly && !p.confirmed) return false
  return touches(p, f, nowMs)
}

export interface CalendarView { pieces: CalPiece[]; versions: CalVersion[]; marks: CalMark[] }

/**
 * The calendar the filters leave. A version is kept when one of its kept pieces rides it; a version whose pieces
 * are ALL history (none active) is context and stays only while nothing narrows by task, stage, harness or
 * priority — narrowing by those is a question about pieces, not about releases.
 */
export function filterCalendar(reply: CalendarReply, f: CalFilters = {}): CalendarView {
  const pieces = reply.pieces.filter(p => pieceMatches(p, f, reply.nowMs))
  const keep = new Set(pieces.map(p => p.key))
  const narrowsPieces = !!(f.task || f.subtaskId || f.stages?.length || f.harnesses?.length || f.priorities?.length || f.confirmedOnly)
  const versions = reply.versions.filter(v => {
    if (f.versions?.length && !f.versions.includes(v.version)) return false
    if (v.pieceKeys.some(k => keep.has(k))) return true
    // only the version's OWN pieces: an open piece declared against a release that already went out is not on its card,
    // and must not hide the real release (2.205.1 vanished in r3 before this)
    const hasActive = reply.pieces.some(p => p.version === v.version && p.active && v.pieceKeys.includes(p.key))
    if (hasActive || narrowsPieces) return false
    if (f.confirmedOnly && v.basis !== 'published') return false
    const at = v.atMs
    if (f.fromMs !== undefined || f.toMs !== undefined) return at !== null && at >= (f.fromMs ?? -Infinity) && at <= (f.toMs ?? Infinity)
    return true
  })
  const taskIds = new Set(pieces.map(p => p.taskId))
  const marks = reply.marks.filter(m => {
    if (m.kind === 'task-due') {
      if (narrowsPieces || (f.tasks ?? 'active') === 'active') { if (!taskIds.has(m.taskId)) return false }
      const at = brtDayStartMs(m.day)
      return (f.fromMs === undefined || at + 86_400_000 > f.fromMs) && (f.toMs === undefined || at <= f.toMs)
    }
    return (f.fromMs === undefined || m.atMs >= f.fromMs) && (f.toMs === undefined || m.atMs <= f.toMs)
  })
  return { pieces, versions, marks }
}

// ---------------------------------------------------------------------------------------------- .ics

const icsStamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
const icsEscape = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')

/** RFC 5545 text of the filtered view: one event per publication (real or expected) and per version. */
export function calendarToIcs(view: CalendarView, nowMs: number): string {
  const ev = (uid: string, at: number, summary: string, desc: string) => [
    'BEGIN:VEVENT', `UID:${uid}@agentistics`, `DTSTAMP:${icsStamp(nowMs)}`, `DTSTART:${icsStamp(at)}`, `DTEND:${icsStamp(at + 30 * 60_000)}`,
    `SUMMARY:${icsEscape(summary)}`, `DESCRIPTION:${icsEscape(desc)}`, 'END:VEVENT',
  ]
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//agentistics//delivery-calendar//EN', 'CALSCALE:GREGORIAN']
  for (const v of view.versions) {
    if (v.atMs === null) continue
    lines.push(...ev(`v-${v.version}`, v.atMs, `${v.version} · ${v.state === 'published' ? 'published' : 'expected'}`, `${v.pieceKeys.length} piece(s)`))
  }
  for (const p of view.pieces) {
    const at = p.publishedAtMs ?? (p.publishEta.kind === 'estimate' ? p.publishEta.atMs : null)
    if (at === null) continue
    lines.push(...ev(`p-${p.key}`, at, `${p.title}${p.version ? ` · ${p.version}` : ''}`, `${p.taskTitle} · ${p.stage}${p.publishedAtMs === null ? ' · expected' : ''}`))
  }
  lines.push('END:VCALENDAR')
  return lines.join('\r\n') + '\r\n'
}
