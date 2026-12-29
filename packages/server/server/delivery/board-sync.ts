/**
 * delivery/board-sync.ts — PURE. BENCH.FIX C7: a record stuck in `executando` follows the board once the board says the work was
 * handed back (`in_review`) or closed (`done`).
 *
 * It moves ONLY a record that is still nothing but a mirror of the board: the flow adopted it (its whole history is that
 * adoption) and no gate, QA, review, PR or sha was ever recorded on it. Re-mirroring such a record skips no guarantee, because
 * none was ever in force. A record the flow really carried (`fila → executando → qa`) is never touched: its way to the review is
 * the QA edge, and the board status a handback sets must not stand in for a QA verdict.
 *
 * The target is always `revisao_lider`, never `publicado`: a `done` piece reaches `publicado` through the release proof the
 * automatic reconcile already reads. The write goes through the guarded store, so a guard refusal stays a refusal.
 */
import type { DeliveryRecord } from './machine'
import { REVIEW_NUDGE_MAX } from './ciclo'

/** The detail prefix of a board-sync move: the Live reads it as bookkeeping and the benchmark leaves it out of the timeline. */
export const BOARD_SYNC_DETAIL = 'reconciliação com o quadro:'
export const BOARD_SYNC_ACTOR = 'flow:reconcile'
/** A tick moves at most this many; the rest come on the next ticks. */
export const BOARD_SYNC_PER_TICK = 50
/** A piece the guard refused is asked again only after this long. */
export const BOARD_SYNC_REFUSED_RETRY_MS = 6 * 3600_000

export type BoardSyncStatus = 'in_review' | 'done'
export type BoardSyncSkip = 'not_executando' | 'flow_activity' | 'human_gate' | 'refused_recently' | 'board_not_ahead' | 'board_unknown'

/** Why the RECORD alone forbids the move; null = only the board has to say. */
export function boardSyncBlocker(r: DeliveryRecord, nowMs: number): Exclude<BoardSyncSkip, 'board_not_ahead' | 'board_unknown'> | null {
  if (r.phase !== 'executando' || r.dequeued) return 'not_executando'
  const [first, ...rest] = r.history
  const mirrorOnly = rest.length === 0 && first?.from === 'fila' && first.to === 'executando' && first.detail.startsWith('adotada')
  if (!mirrorOnly || Object.keys(r.gates).length > 0 || r.headSha || r.branch || r.pr || r.mergeSha || r.authorSessionId || r.qaSessionId
    || r.qa || r.qaSha || r.review || r.declaredRelease || r.mergeDetected) return 'flow_activity'
  if (r.humanGates.includes('revisao_lider')) return 'human_gate'
  const refusedAt = r.tickNote?.failed && r.tickNote.phase === r.phase ? Date.parse(r.tickNote.at) : NaN
  if (Number.isFinite(refusedAt) && nowMs - refusedAt < BOARD_SYNC_REFUSED_RETRY_MS) return 'refused_recently'
  return null
}

/** `status`: what the board says about the piece; null/undefined = it could not be said. */
export function boardSyncTarget(status: string | null | undefined): { ok: true; status: BoardSyncStatus } | { ok: false; skip: 'board_not_ahead' | 'board_unknown' } {
  if (!status) return { ok: false, skip: 'board_unknown' }
  if (status === 'in_review' || status === 'done') return { ok: true, status }
  return { ok: false, skip: 'board_not_ahead' }
}

/** The record after the move. The board is NOT written: a `done` piece must never be pulled back to In review. */
export function boardSynced(r: DeliveryRecord, status: BoardSyncStatus, at: string): DeliveryRecord {
  const next: DeliveryRecord = structuredClone(r)
  next.phase = 'revisao_lider'
  next.revision = r.revision + 1
  next.updatedAt = at
  delete next.step
  delete next.tickNote
  delete next.leaderTouchedAt
  delete next.queueAsk
  delete next.queueHold
  delete next.reviewNudge
  // A piece the board already closed waits on nobody: its reminders are spent before they start.
  if (status === 'done') next.reviewNudge = { phase: next.phase, revision: next.revision, sent: REVIEW_NUDGE_MAX }
  next.history = [...r.history, { from: r.phase, to: next.phase, at, actor: BOARD_SYNC_ACTOR, detail: `${BOARD_SYNC_DETAIL} o quadro já está em ${status}`, revision: next.revision }]
  return next
}

export interface BoardSyncReport {
  /** Records in the store. */
  total: number
  /** Records in `executando`. */
  executando: number
  /** How many the rule would move, by what the board says. */
  move: Record<BoardSyncStatus, number>
  /** Executando records left where they are, by reason. */
  skipped: Record<Exclude<BoardSyncSkip, 'not_executando'>, number>
  ids: Array<{ subtaskId: string; taskId: string; board: BoardSyncStatus }>
}

/** `statusOf` is asked only for a record the record-side rules let through. */
export async function planBoardSync(records: readonly DeliveryRecord[], statusOf: (id: string) => Promise<string | null | undefined>, nowMs: number): Promise<BoardSyncReport> {
  const out: BoardSyncReport = { total: records.length, executando: 0, move: { in_review: 0, done: 0 }, skipped: { flow_activity: 0, human_gate: 0, refused_recently: 0, board_not_ahead: 0, board_unknown: 0 }, ids: [] }
  for (const r of [...records].sort((a, b) => a.subtaskId.localeCompare(b.subtaskId))) {
    if (r.phase !== 'executando') continue
    out.executando++
    const blocker = boardSyncBlocker(r, nowMs)
    if (blocker === 'not_executando') continue // dequeued
    if (blocker) { out.skipped[blocker]++; continue }
    const target = boardSyncTarget(await statusOf(r.subtaskId))
    if (!target.ok) { out.skipped[target.skip]++; continue }
    out.move[target.status]++
    out.ids.push({ subtaskId: r.subtaskId, taskId: r.taskId, board: target.status })
  }
  return out
}
