/**
 * finish-task-outcome.ts — PURE. What the cockpit's `finishTask` (asked when a session is stopped) says after the board's
 * `markTask(…, 'done')` answered (B.2 S1, spec-on-board §4 door e, AC-20).
 *
 * `markTask` answers a refusal as a RESOLVED `{ok:false, message}` (`guardedDoor`), so a `.catch` alone never sees it, and
 * the cockpit used to report "task finished" over a board that had refused the move. An open criterion is now said in
 * words with its keys, and the task is NOT hidden as finished. Any other refusal keeps the old best-effort behaviour (the
 * cockpit's own hide switch is a view preference): only the criteria gate is new here, so nothing else changes.
 */
export interface FinishBoardAnswer { ok: boolean; message?: string; openCriteria?: ReadonlyArray<{ key: string }> }

export type FinishOutcome = { finished: true } | { finished: false; code: 'criteria_open'; keys: string[] }

export function finishTaskOutcome(out: FinishBoardAnswer | null | undefined): FinishOutcome {
  if (out && out.ok === false && out.message === 'criteria_open') return { finished: false, code: 'criteria_open', keys: (out.openCriteria ?? []).map(c => c.key) }
  return { finished: true }
}

/** What the cockpit's `finishTask` needs from the host — the board's door, the hide switch, and its own words. */
export interface FinishTaskDeps {
  markDone(task: string): Promise<unknown>
  finished(): Promise<readonly string[]>
  setFinished(next: string[]): Promise<void>
  say: { criteriaOpen(task: string, keys: readonly string[]): string; finished(task: string): string; reopened(task: string): string }
}

/**
 * The cockpit's `finishTask(task, done)` (QA S3: its behaviour is tested here, not grepped in `cli-start.ts`). `done`:
 * the board is asked FIRST; a `criteria_open` refusal returns `ok:false` with the keys and leaves the hide switch alone.
 * A thrown door or any other refusal keeps the old best-effort finish. `!done` reopens: only the hide switch moves.
 */
export async function finishTaskOnBoard(task: string, done: boolean, deps: FinishTaskDeps): Promise<{ ok: boolean; message: string }> {
  if (done) {
    const out = await deps.markDone(task).catch(() => null)
    const outcome = finishTaskOutcome(out && typeof out === 'object' ? out as FinishBoardAnswer : null)
    if (!outcome.finished) return { ok: false, message: deps.say.criteriaOpen(task, outcome.keys) }
  }
  const current = await deps.finished()
  const next = done ? (current.includes(task) ? [...current] : [...current, task]) : current.filter(t => t !== task)
  await deps.setFinished(next)
  return { ok: true, message: done ? deps.say.finished(task) : deps.say.reopened(task) }
}
