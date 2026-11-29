/**
 * orphan-worker-notice.ts — a LIVE worker whose parent session ENDED with no successor is told ONCE (CUSTODIA.WORKER-ORFAO).
 *
 * Incident 2026-11-28: a project's leader died at 04:01Z and its worker went on working, then waited ~11h45 with nobody
 * to hand back to — and nothing said so. Custody rule C (`delivery/custody-tick.ts`) is `off` by default and writes
 * nothing in `shadow`; the orphan-REVIEW notice (`orphan-review-notice.ts`) only covers a piece in leader review and only
 * when the Live is read. This sweep is independent of both and of rule C: it watches the FLEET.
 *
 * A worker is ORPHANED when it is alive, it records the session that started it (`parentSessionId`), and that parent is
 * neither alive (by its managed id, or by its conversation after a reopen) nor handed off to a live leader (the handoff
 * chain, `leader-succession.ts`). Then, after `ORPHAN_WORKER_DELAY_MS` orphaned:
 *  - a LIVE LEADER of the worker's task (filed on it, or declaring it in `leads`) is messaged — it is the custody now;
 *  - with none, the OWNER's bell gets ONE informational notice ("worker X has had no leader since HH:MM").
 * One notice per orphaning, never per tick. The mark is cleared when the worker ends or is adopted (its parent is
 * reopened, handed off to a live leader, or the row is re-parented), so a later orphaning is told again.
 *
 * The mark lives ON the worker's own registry row (`ManagedSession.orphanNotice`), written through the registry's patch door,
 * so a server restart never repeats a notice and this feature adds no file and no writer of its own (the delivery guard's
 * `doors.lint` refuses new ones).
 * This module does no IO: the planner is pure and `sweepOrphanWorkers` acts through what it is handed. A fleet or registry
 * that could not be read changes NOTHING. The server wiring is in `retire-runner.ts`.
 */
import { successorOf } from './leader-succession'

/** How long a worker must stay orphaned before anybody is told (a leader that is just being reopened is not an orphaning). */
export const ORPHAN_WORKER_DELAY_MS = 10 * 60_000
/** The sweep rides the hub's poll (every few seconds); it judges at most this often. */
export const ORPHAN_WORKER_SWEEP_EVERY_MS = 60_000

export interface OrphanRow {
  /** The mark stored on this row by an earlier sweep. */
  mark?: OrphanEntry | undefined
  id: string
  /** Alive right now (the backend runs it and its command is alive). */
  alive: boolean
  leader: boolean
  title?: string | undefined
  taskId?: string | undefined
  conversationId?: string | undefined
  parentSessionId?: string | undefined
  parentConversationId?: string | undefined
  handoffTo?: string | null | undefined
  /** When the row ended (epoch ms), when the registry says. */
  endedMs?: number | undefined
  /** Last observed alive (epoch ms). */
  lastSeenMs?: number | undefined
  /** Tasks a leader declared it leads (besides its own filing). */
  leads?: readonly string[] | undefined
}

export interface OrphanEntry {
  /** When the worker became orphaned (the parent's end when known, else when this sweep first saw it). */
  since: number
  /** Set once the notice was delivered. */
  notifiedAt?: number
  /** Who was told: a leader's id, or `owner`. */
  to?: string
}

export type OrphanLedger = Record<string, OrphanEntry>

export interface OrphanNotice {
  workerId: string
  title: string
  taskId?: string
  since: number
  /** The live leader of the task to message, or absent = the owner's bell. */
  leaderId?: string
}

export interface OrphanWorkerPlan {
  /** The ledger to persist (every currently orphaned worker, nothing else). */
  ledger: OrphanLedger
  notices: OrphanNotice[]
  /** True when `ledger` differs from the one given (a write is needed). */
  changed: boolean
}

/** PURE: is this worker orphaned now, and since when (best known; `null` = not known from the rows). */
export function orphanOf(w: OrphanRow, byId: ReadonlyMap<string, OrphanRow>, rows: readonly OrphanRow[], liveLeaders: ReadonlySet<string>): { since: number | null } | null {
  if (!w.alive || w.leader || !w.parentSessionId) return null
  const parent = byId.get(w.parentSessionId)
  if (parent?.alive) return null
  // A reopened parent is a new managed id with the SAME conversation: it is still the custody.
  const conv = w.parentConversationId ?? parent?.conversationId
  if (conv && rows.some(r => r.alive && r.id !== w.id && r.conversationId === conv)) return null
  // Handed off: the chain ends in a live leader, which inherits the worker (`inheritedLeads`).
  const heir = successorOf(w.parentSessionId, byId, liveLeaders)
  if (heir && heir !== w.id) return null
  const since = parent?.endedMs ?? parent?.lastSeenMs ?? null
  return { since }
}

/** PURE: the live leader that holds the worker's task (filed on it or declaring it), newest id order for a stable pick. */
export function taskLeaderOf(w: OrphanRow, rows: readonly OrphanRow[]): string | undefined {
  if (!w.taskId) return undefined
  const leaders = rows.filter(r => r.alive && r.leader && r.id !== w.id && (r.taskId === w.taskId || r.leads?.includes(w.taskId!)))
  return leaders.map(r => r.id).sort()[0]
}

/** PURE: the whole decision for one sweep. */
export function planOrphanWorkers(o: { rows: readonly OrphanRow[]; ledger: OrphanLedger; now: number; delayMs?: number }): OrphanWorkerPlan {
  const delay = o.delayMs ?? ORPHAN_WORKER_DELAY_MS
  const byId = new Map(o.rows.map(r => [r.id, r]))
  const liveLeaders = new Set(o.rows.filter(r => r.alive && r.leader).map(r => r.id))
  const ledger: OrphanLedger = {}
  const notices: OrphanNotice[] = []
  for (const w of o.rows) {
    const orphan = orphanOf(w, byId, o.rows, liveLeaders)
    if (!orphan) continue
    const prev = o.ledger[w.id]
    const since = prev?.since ?? orphan.since ?? o.now
    const entry: OrphanEntry = prev ? { ...prev } : { since }
    ledger[w.id] = entry
    if (entry.notifiedAt !== undefined || o.now - since < delay) continue
    const leaderId = taskLeaderOf(w, o.rows)
    notices.push({ workerId: w.id, title: w.title?.trim() || w.id.slice(0, 8), since, ...(w.taskId ? { taskId: w.taskId } : {}), ...(leaderId ? { leaderId } : {}) })
  }
  return { ledger, notices, changed: JSON.stringify(ledger) !== JSON.stringify(o.ledger) }
}

/** PURE: `HH:MM` on the machine's local clock (the bell is read on the same machine). */
export function clockOf(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** PURE: what the task's live leader is told (it is the custody now; it decides what to do with the worker). */
export function leaderNoticeText(n: OrphanNotice): string {
  return [
    `[from agentistics · custody · notice — no reply needed]`,
    `Worker "${n.title}" (${n.workerId}) has had no leader since ${clockOf(n.since)}: the session that started it ended with no successor.`,
    `You lead its task${n.taskId ? ` (${n.taskId})` : ''}: adopt it (read its state and tell it to report to you), or end it if its work is done.`,
  ].join('\n')
}

/** PURE: a stored mark, only if it is shaped like one (the registry is a hand-editable file). */
export function orphanEntryOf(raw: unknown): OrphanEntry | undefined {
  const x = raw as { since?: unknown; notifiedAt?: unknown; to?: unknown } | null | undefined
  if (!x || typeof x !== 'object' || typeof x.since !== 'number' || !Number.isFinite(x.since)) return undefined
  return { since: x.since, ...(typeof x.notifiedAt === 'number' ? { notifiedAt: x.notifiedAt } : {}), ...(typeof x.to === 'string' ? { to: x.to } : {}) }
}

export interface OrphanSweepDeps {
  /** Persist one worker's mark on its row; `null` clears it. */
  saveMark(workerId: string, mark: OrphanEntry | null): Promise<unknown>
  now: number
  /** `null` = the fleet/registry could not be read: nothing is decided, nothing is cleared. */
  rows: readonly OrphanRow[] | null
  /** Message the task's live leader; `false` = not delivered. */
  messageLeader(leaderId: string, text: string): Promise<boolean>
  /** The owner's bell (informational). */
  notifyOwner(n: OrphanNotice): Promise<unknown>
  delayMs?: number
}

let sweeping = false

/**
 * Sweep once: plan, deliver, THEN mark. A leader that cannot be reached falls back to the owner's bell (a notice must reach
 * somebody); a delivery that fails outright is tried again next sweep. Single flight per process; never throws.
 */
export async function sweepOrphanWorkers(d: OrphanSweepDeps): Promise<OrphanWorkerPlan | null> {
  if (sweeping || d.rows === null) return null
  sweeping = true
  try {
    const stored: OrphanLedger = {}
    for (const r of d.rows) if (r.mark) stored[r.id] = r.mark
    const plan = planOrphanWorkers({ rows: d.rows, ledger: stored, now: d.now, ...(d.delayMs !== undefined ? { delayMs: d.delayMs } : {}) })
    for (const n of plan.notices) {
      let to: string | null = null
      if (n.leaderId && await d.messageLeader(n.leaderId, leaderNoticeText(n)).catch(() => false)) to = n.leaderId
      if (!to) {
        try { await d.notifyOwner(n); to = 'owner' } catch { /* retried next sweep */ }
      }
      if (to) plan.ledger[n.workerId] = { ...plan.ledger[n.workerId]!, notifiedAt: d.now, to }
    }
    // Only the rows whose mark changed are written; a mark that is no longer in the plan is cleared.
    for (const id of new Set([...Object.keys(stored), ...Object.keys(plan.ledger)])) {
      const next = plan.ledger[id]
      if (JSON.stringify(next) !== JSON.stringify(stored[id])) await d.saveMark(id, next ?? null)
    }
    return plan
  } catch { return null } finally { sweeping = false }
}
