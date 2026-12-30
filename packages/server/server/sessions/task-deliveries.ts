/**
 * task-deliveries.ts — PURE. What the board concluded, and when: the Overview's "tasks delivered".
 *
 * One delivery per PIECE of work that is `done`: every subtask (a group is a container, so its
 * members count and it does not), and a task only when it was not broken into subtasks.
 */

export interface Delivery { at: string; title: string; task: string }

interface Piece { status: string; deliveredAt?: string; title: string }

export function deliveriesOf(
  tasks: readonly (Piece & { id: string })[],
  subtasks: readonly (Piece & { taskId: string; isGroup?: boolean })[],
): Delivery[] {
  const titleOf = new Map(tasks.map(t => [t.id, t.title]))
  const split = new Set(subtasks.map(s => s.taskId))
  const out: Delivery[] = []
  for (const s of subtasks) {
    const task = titleOf.get(s.taskId)
    if (task === undefined || s.isGroup || s.status !== 'done' || !s.deliveredAt) continue
    out.push({ at: s.deliveredAt, title: s.title, task })
  }
  for (const t of tasks) {
    if (split.has(t.id) || t.status !== 'done' || !t.deliveredAt) continue
    out.push({ at: t.deliveredAt, title: t.title, task: t.title })
  }
  return out
}
