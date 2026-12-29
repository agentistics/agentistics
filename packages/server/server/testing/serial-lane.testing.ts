/**
 * A test lane: the tests of one file run their bodies ONE AT A TIME, and a body that overruns is never abandoned.
 *
 * Why it exists (FLAKE.VAULT-Q7B, 2026-12-23). `bun test`'s timeout fails a test and moves on, but it does not cancel
 * the test's async body: the body keeps running. A file whose tests share process-global state (the vault service's
 * `__resetVaultForTests`, the Cloud machine key, an armed crash point) then has a STRAGGLER running against the NEXT
 * test's state, or against the fresh empty vault `afterAll` leaves behind. Measured: under a loaded pre-commit
 * `cloud-machine-migrate.reqa.test.ts`'s Q7b ran past 5 s, its loop went on, and its next `read()` threw
 * `VaultRefusalError: uninitialized` (ops.ts) with no test left to own it — "Unhandled error between tests", which the
 * hook treats as not retryable. With `--timeout 400` the same file printed 9 such errors, and one straggler made the
 * NEXT test read the wrong secret. It is not an import cycle: the error is the vault answering correctly to a test
 * that no longer exists.
 *
 * The rules, each one load-bearing:
 *  - a body's rejection is always owned: the lane keeps a handled copy of every body it started, so a late failure is
 *    never an unhandled rejection;
 *  - a test waits for the previous body to SETTLE before its own starts, so no two bodies ever touch the shared state
 *    at once, whatever bun's timer did;
 *  - the lane enforces its OWN budget, below bun's timeout: an overrunning body is waited for (bounded only by the body
 *    itself) and then the test fails in words — the failure is reported inside the test that caused it;
 *  - a test bun has abandoned while it was still waiting never starts its body late (a later test has superseded it);
 *  - `drain()` is what an `afterAll` awaits before it resets the shared state.
 */
import { test as bunTest } from 'bun:test'

export type LaneState = { pending: Promise<void>; seq: number }

export const newLaneState = (): LaneState => ({ pending: Promise.resolve(), seq: 0 })

export class LaneTimeoutError extends Error {
  constructor(readonly budgetMs: number) {
    super(`the test body ran past its ${budgetMs} ms budget; it was allowed to finish before the next test started`)
  }
}

/**
 * Runs `body` in the lane. Resolves when the body succeeded within `budgetMs`; rejects with the body's own error, or with
 * `LaneTimeoutError` once an overrunning body has settled. Resolves `'superseded'` without running the body when a later
 * call entered the lane while this one was still waiting for its turn.
 */
export async function runInLane(state: LaneState, body: () => unknown, budgetMs: number): Promise<'ran' | 'superseded'> {
  const mine = ++state.seq
  await state.pending
  if (mine !== state.seq) return 'superseded'
  const run = Promise.resolve().then(body)
  state.pending = run.then(() => {}, () => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), budgetMs) })
  try {
    if ((await Promise.race([run.then(() => 'done' as const), late])) === 'late') {
      await state.pending
      throw new LaneTimeoutError(budgetMs)
    }
  } finally {
    clearTimeout(timer)
  }
  return 'ran'
}

/** Bun's own timeout sits well above the lane's budget: the lane reports first, bun's timer is only the backstop. */
export const bunTimeoutFor = (budgetMs: number) => budgetMs * 2 + 30_000

/**
 * The lane's test function, a drop-in for `bun:test`'s `test(name, fn, timeout?)`; `timeout` becomes the lane budget.
 * `AGENTISTICS_TEST_LANE_BUDGET_MS` forces every budget (the regression test uses it to make every test overrun).
 */
export function serialLane(defaultBudgetMs = 15_000, state: LaneState = newLaneState()) {
  const forced = Number(process.env.AGENTISTICS_TEST_LANE_BUDGET_MS) || 0
  const test = (name: string, fn: () => unknown, timeoutMs?: number) => {
    const budget = forced || (timeoutMs ?? defaultBudgetMs)
    bunTest(name, async () => { await runInLane(state, fn, budget) }, bunTimeoutFor(budget))
  }
  return { test, drain: () => state.pending }
}
