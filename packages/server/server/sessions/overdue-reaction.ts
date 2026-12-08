/**
 * overdue-reaction.ts — a task or subtask whose due day PASSED is reacted to, once per item per day (OVERDUE.REACAO).
 *
 * Owner, 2026-12-05: "when tasks on the calendar are late, nothing happens, absolutely nothing". The calendar drew a late
 * piece and nobody was told. This sweep finds every open task/subtask whose `dueDate` is before today (the rule is core's
 * `overdueStateOf`, the same one the board and the calendar read) and, ONCE PER ITEM PER DAY:
 *  - messages the task's live LEADER, who must either set a NEW due day with a written `reason` or resume the work;
 *  - with no live leader, rings the OWNER's bell instead (a reaction must reach somebody) — and waits for the bell's
 *    store to have written it;
 *  - records it on the item: a comment and an `overdue` activity entry.
 * A day the server only ESTIMATED reacts too (somebody has to re-estimate), in its own words: "estimate passed".
 *
 * The mark (`overdueNotice.day`) lives on the item itself, written through the board's own door, and is the LAST step: a
 * failed delivery or a failed record leaves no mark and is retried next sweep. A retry repeats nothing that already
 * happened: right after a delivery the item is stamped (`sentDay`/`sentTo`, durable, so a restart reads it) and each
 * record is written only when the day does not hold it yet.
 * ACCEPTED LIMIT: when that stamp itself cannot be written, only this process remembers the delivery (`unstamped`), so a
 * restart before the record lands may send it again: at most one extra notice per such failure episode (stamp write
 * failing, then a restart), not a cap over repeated episodes.
 *
 * This module does no IO: the planner is pure and `sweepOverdue` acts through what it is handed (wiring: `retire-runner.ts`).
 */
import { brtDay, overdueStateOf, type OverdueKind } from '@agentistics/core'

/** The sweep rides the hub's poll; it judges at most this often. */
export const OVERDUE_SWEEP_EVERY_MS = 10 * 60_000

export interface OverdueItem {
  kind: 'task' | 'subtask'
  id: string
  taskId: string
  title: string
  taskTitle: string
  dueDate: string
  /** The due day was estimated by the server, not typed. */
  dueEstimated?: boolean | undefined
  status: string
  /** The status of the item's task (a subtask of a closed task is not late). */
  taskStatus: string
  /** The day this item was last reacted to. */
  noticeDay?: string | undefined
}

export interface OverdueReaction extends OverdueItem {
  /** `late` for a typed day, `estimated` for a day the server guessed. */
  overdueKind: OverdueKind
  /** Whole days the due day is behind today. */
  daysLate: number
  /** The owner's-clock day this reaction is for. */
  day: string
}

const stateOf = (i: OverdueItem, now: number) => overdueStateOf(
  { dueDate: i.dueDate, status: i.status, dueEstimated: i.dueEstimated, ...(i.kind === 'subtask' ? { parentStatus: i.taskStatus } : {}) }, now,
)

/** PURE: the items to react to NOW: overdue, open, and not already reacted to today. */
export function planOverdue(o: { items: readonly OverdueItem[]; now: number }): OverdueReaction[] {
  const day = brtDay(o.now)
  const out: OverdueReaction[] = []
  for (const i of o.items) {
    if (i.noticeDay === day) continue
    const state = stateOf(i, o.now)
    if (!state) continue
    out.push({ ...i, overdueKind: state.kind, daysLate: state.days, day })
  }
  return out
}

/** The item as a person reads it. */
export function overdueLabel(r: OverdueReaction): string {
  return r.kind === 'subtask' ? `${r.taskTitle} › ${r.title}` : r.title
}

const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`

/** PURE: what the task's live leader is told. It requires an answer: a new day with a reason, or resuming. */
export function leaderOverdueText(r: OverdueReaction): string {
  const ref = r.kind === 'subtask'
    ? `agentistics_task_subtask { ref: "${r.taskId}", id: "${r.id}", dueDate: "yyyy-mm-dd", reason: "…" }`
    : `agentistics_task_edit { ref: "${r.taskId}", dueDate: "yyyy-mm-dd", reason: "…" }`
  const estimated = r.overdueKind === 'estimated'
  return [
    `[from agentistics · overdue · notice — action required]`,
    estimated
      ? `The ESTIMATE for "${overdueLabel(r)}" has passed: ${days(r.daysLate)} ago (estimated ${r.dueDate}). Nobody typed that date.`
      : `"${overdueLabel(r)}" is ${days(r.daysLate)} overdue (due ${r.dueDate}).`,
    `You lead it: either (1) set a NEW due day with a written reason — ${ref} — or (2) resume the work and comment what is next. It stays marked, and you are told again each day, until the date is moved with a reason or it is delivered.`,
  ].join('\n')
}

/** How the comment of one day's reaction opens — what makes writing it idempotent. */
export function overdueCommentHeads(day: string): string[] {
  return [`Overdue (${day}):`, `Estimate passed (${day}):`]
}

/** PURE: the comment left on the item (written once per day, so the history says how long it sat late). */
export function overdueCommentText(r: OverdueReaction, to: string): string {
  const [late, estimate] = overdueCommentHeads(r.day)
  const what = r.overdueKind === 'estimated'
    ? `${estimate} estimated ${r.dueDate}, ${days(r.daysLate)} ago.`
    : `${late} due ${r.dueDate}, ${days(r.daysLate)} late.`
  return `${what} ${to === 'owner' ? 'No live leader: the owner was notified.' : 'The leader was asked for a new date with a reason, or to resume.'}`
}

export interface OverdueSweepDeps {
  now: number
  /** `null` = the board could not be read: nothing is decided. */
  items: readonly OverdueItem[] | null
  /** The task's live leader (a session id), if any. */
  leaderOf(taskId: string): Promise<string | undefined>
  /** Message that leader; `false` = not delivered. */
  messageLeader(leaderId: string, text: string): Promise<boolean>
  /** The owner's bell. Resolves only once the notification is STORED; throws when it is not. */
  notifyOwner(r: OverdueReaction): Promise<unknown>
  /** Who this day's reaction already reached, as the board records it. */
  deliveredTo(r: OverdueReaction): Promise<string | undefined>
  /** Stamp the delivery on the item, durably, before anything else is written; throws on failure. */
  stampSent(r: OverdueReaction, to: string): Promise<unknown>
  /** Deliveries whose stamp could NOT be written: this process still does not repeat them. */
  unstamped: Map<string, string>
  /** Leave the comment and the `overdue` activity entry on the item — idempotent per item and day; throws on failure. */
  record(r: OverdueReaction, to: string): Promise<unknown>
  /** Stamp the item's per-day mark; throws on failure. */
  mark(r: OverdueReaction): Promise<unknown>
}

let sweeping = false

/** Sweep once. Single flight per process; never throws. Returns what was completed (`to` = leader id or `owner`). */
export async function sweepOverdue(d: OverdueSweepDeps): Promise<Array<{ reaction: OverdueReaction; to: string }> | null> {
  if (sweeping || d.items === null) return null
  sweeping = true
  const done: Array<{ reaction: OverdueReaction; to: string }> = []
  try {
    for (const r of planOverdue({ items: d.items, now: d.now })) {
      try {
        const key = `${r.kind}:${r.id}:${r.day}`
        let to = await d.deliveredTo(r) ?? d.unstamped.get(key)
        if (!to) {
          const leader = await d.leaderOf(r.taskId).catch(() => undefined)
          if (leader && await d.messageLeader(leader, leaderOverdueText(r)).catch(() => false)) to = leader
          else { await d.notifyOwner(r); to = 'owner' }
          try { await d.stampSent(r, to) } catch { d.unstamped.set(key, to) }
        }
        await d.record(r, to)
        await d.mark(r)
        d.unstamped.delete(key)
        done.push({ reaction: r, to })
      } catch { /* not marked: retried next sweep; one item never stops the rest */ }
    }
    return done
  } catch { return null } finally { sweeping = false }
}

export interface OverdueListed { kind: 'task' | 'subtask'; id: string; taskId: string; title: string; taskTitle: string; dueDate: string; status: string; overdueKind: OverdueKind; daysLate: number }

/** PURE: every item that is overdue now (reacted to or not), most late first — what `?overdue=1` and the MCP filter return. */
export function overdueListing(items: readonly OverdueItem[], now: number): OverdueListed[] {
  const out: OverdueListed[] = []
  for (const i of items) {
    const state = stateOf(i, now)
    if (!state) continue
    out.push({ kind: i.kind, id: i.id, taskId: i.taskId, title: i.title, taskTitle: i.taskTitle, dueDate: i.dueDate, status: i.status, overdueKind: state.kind, daysLate: state.days })
  }
  return out.sort((a, b) => b.daysLate - a.daysLate || a.id.localeCompare(b.id))
}
