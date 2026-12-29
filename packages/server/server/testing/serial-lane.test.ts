import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LaneTimeoutError, newLaneState, runInLane, serialLane } from './serial-lane.testing'

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

describe('serial test lane (FLAKE.VAULT-Q7B)', () => {
  test('an overrunning body is waited for, then the test fails in words; its late error is never unhandled', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (e: unknown) => { unhandled.push(e) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const state = newLaneState()
      let settled = false
      const err = await runInLane(state, async () => { await sleep(80); settled = true; throw new Error('late refusal') }, 10).catch(e => e)
      expect(err).toBeInstanceOf(LaneTimeoutError)
      expect(settled).toBe(true) // the body finished BEFORE the lane let the test end
      await sleep(20)
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  test("a body's own error fails its test; a fast body passes", async () => {
    const state = newLaneState()
    expect(await runInLane(state, async () => { throw new Error('boom') }, 1000).catch(e => (e as Error).message)).toBe('boom')
    expect(await runInLane(state, () => 1, 1000)).toBe('ran')
  })

  test('the next body starts only after the previous one settled, and a waiting call that was superseded never runs', async () => {
    const state = newLaneState()
    const order: string[] = []
    // A straggler: bun gave up on its test, the lane still owns it.
    const first = runInLane(state, async () => { order.push('a:start'); await sleep(60); order.push('a:end') }, 1000)
    await sleep(5)
    // Abandoned while waiting its turn…
    const abandoned = runInLane(state, () => { order.push('b:ran') }, 1000)
    // …because the next test already entered the lane.
    const next = runInLane(state, () => { order.push('c:ran') }, 1000)
    expect(await abandoned).toBe('superseded')
    expect(await next).toBe('ran')
    await first
    expect(order).toEqual(['a:start', 'a:end', 'c:ran'])
  })

  test('drain() resolves only once a straggling body has settled — what afterAll waits for before it resets shared state', async () => {
    const state = newLaneState()
    const lane = serialLane(1000, state)
    let settled = false
    const straggler = runInLane(state, async () => { await sleep(60); settled = true }, 5).catch(() => {})
    await sleep(15) // the lane has already given up on the test (budget 5 ms); the body is still running
    expect(settled).toBe(false)
    await lane.drain()
    expect(settled).toBe(true)
    await straggler
  })

  test('the reqa test file awaits lane.drain() in its afterAll (dropping it must fail here)', () => {
    const src = readFileSync(join(import.meta.dir, '..', 'vault', 'cloud-machine-migrate.reqa.test.ts'), 'utf8')
    const after = src.match(/afterAll\(async \(\) => \{([\s\S]*?)\n\}\)/)
    expect(after, 'afterAll block').not.toBeNull()
    expect(after![1]).toMatch(/await lane\.drain\(\)/)
  })
})
