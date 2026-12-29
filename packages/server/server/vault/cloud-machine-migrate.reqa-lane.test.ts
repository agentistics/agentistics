/**
 * FLAKE.VAULT-Q7B regression: run `cloud-machine-migrate.reqa.test.ts` with EVERY test forced to overrun (bun's timeout
 * at 300 ms and the lane's budget at 1 ms) and prove that nothing escapes a test. Before the lane, the same run printed
 * nine "Unhandled error between tests" (a timed-out body kept running and its `VaultRefusalError: uninitialized` landed
 * after its test, and once in the NEXT test as a wrong secret). Spawns `bun test`, so it is in scripts/slow-tests.txt.
 */
import { expect, test } from 'bun:test'
import { join } from 'node:path'

test('every reqa test timing out: each fails inside itself, no error between tests, no straggler into the next test', async () => {
  const file = join(import.meta.dir, 'cloud-machine-migrate.reqa.test.ts')
  const proc = Bun.spawn([process.execPath, 'test', '--timeout', '300', file], {
    cwd: join(import.meta.dir, '..', '..', '..', '..'),
    // GITHUB_ACTIONS off: on CI bun repeats every error as an `::error` annotation, which doubled the budget count.
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'GITHUB_ACTIONS')), AGENTISTICS_TEST_LANE_BUDGET_MS: '1' },
    stdout: 'pipe', stderr: 'pipe',
  })
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  await proc.exited
  const all = out + err
  expect(all).not.toContain('Unhandled error')
  expect(all).not.toMatch(/\n\s*[1-9]\d* errors?\n/)
  const fails = all.split('\n').filter(l => l.startsWith('(fail)')).length
  const budgeted = (all.match(/ran past its 1 ms budget/g) ?? []).length
  expect(fails).toBeGreaterThan(0)
  expect(budgeted).toBe(fails) // every failure is the lane's own overrun, never a contaminated assertion
}, 120_000)
