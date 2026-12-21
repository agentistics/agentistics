import { expect, test } from 'bun:test'
import { FLOCK_BUSY_CODE, HEAVY_BLOCK_WAIT_S, HEAVY_LOCK_DIR_ENV, heavyAttempts, heavyFlockArgs, heavyLockDir, heavyLockDirRefusal, heavyLockPath, heavyMarkerPath, heavyWaitLine, mergeHeavyJobs, queuePosition } from './heavy'

test('runHeavy argv probes without waiting and blocks only on the final slot-zero attempt', () => {
  const attempts = heavyAttempts(1, 2)
  expect(attempts.map(attempt => heavyFlockArgs(attempt, ['echo', 'ok'], '/private'))).toEqual([
    ['-n', '-E', String(FLOCK_BUSY_CODE), '/private/agentistics-heavy.lock', 'echo', 'ok'],
    ['-n', '-E', String(FLOCK_BUSY_CODE), '/private/agentistics-heavy.1.lock', 'echo', 'ok'],
    ['-w', HEAVY_BLOCK_WAIT_S, '-E', String(FLOCK_BUSY_CODE), '/private/agentistics-heavy.lock', 'echo', 'ok'],
  ])
})

test('only the head tries slots, then joins blocking flock on slot zero', () => {
  expect(heavyAttempts(1, 2)).toEqual([
    { slot: 0, blocking: false }, { slot: 1, blocking: false }, { slot: 0, blocking: true },
  ])
  expect(heavyAttempts(2, 2)).toEqual([])
})

test('manual waiters do not prevent the agentop head joining the kernel queue', () => {
  expect(queuePosition([
    { pid: 1, sinceMs: 1, command: 'manual', manual: true },
    { pid: 2, sinceMs: 2, command: 'agentop' },
  ], 2, () => true)).toEqual({ position: 1, of: 1 })
})

test('waiting status names the manual holder and counts manual waiters', () => {
  expect(heavyWaitLine({ slots: 1, availableBytes: null,
    running: [{ command: 'git commit', manual: true }], waiting: [{ manual: true }, { manual: true }],
  }, 1, 1)).toBe('agentop heavy: waiting — position 1 of 1, 1 running in 1 slot(s), ? available (manual running: git commit), 2 manual waiter(s)')
})

test('a blocking child stays queued once, then becomes an owned running job on acquisition', () => {
  const parent = { pid: 2, sinceMs: 2, command: 'agentop job', flockPid: 3 }
  const child = { pid: 3, sinceMs: 3, command: 'flock job', slot: 0, usedBytes: null, manual: true }
  expect(mergeHeavyJobs([], [parent], { running: [], waiting: [child] })).toEqual({ running: [], waiting: [parent] })
  expect(mergeHeavyJobs([], [parent], { running: [child], waiting: [] })).toEqual({
    running: [{ ...child, sinceMs: 2, command: 'agentop job', manual: false }], waiting: [],
  })
})

test('the lock directory defaults to /tmp and AGENTISTICS_HEAVY_LOCK_DIR moves every slot', () => {
  expect(heavyLockDir({})).toBe('/tmp')
  expect(heavyLockDir({ [HEAVY_LOCK_DIR_ENV]: '' })).toBe('/tmp')
  expect(heavyLockDir({ [HEAVY_LOCK_DIR_ENV]: '/priv/' })).toBe('/priv')
  const saved = process.env[HEAVY_LOCK_DIR_ENV]
  try {
    delete process.env[HEAVY_LOCK_DIR_ENV]
    expect(heavyLockPath(0)).toBe('/tmp/agentistics-heavy.lock')
    expect(heavyLockPath(1)).toBe('/tmp/agentistics-heavy.1.lock')
    process.env[HEAVY_LOCK_DIR_ENV] = '/priv'
    expect(heavyLockPath(0)).toBe('/priv/agentistics-heavy.lock')
    expect(heavyLockPath(2)).toBe('/priv/agentistics-heavy.2.lock')
    expect(heavyFlockArgs({ slot: 1, blocking: false }, ['x']).includes('/priv/agentistics-heavy.1.lock')).toBe(true)
  } finally {
    if (saved === undefined) delete process.env[HEAVY_LOCK_DIR_ENV]; else process.env[HEAVY_LOCK_DIR_ENV] = saved
  }
})

test('a marker wraps the job: the marker is the first argument, the lock stays the flock target', () => {
  const marker = heavyMarkerPath('/state', '7:1:99')
  expect(marker).toBe('/state/acquired/7:1:99')
  const args = heavyFlockArgs({ slot: 0, blocking: false }, ['echo', 'ok'], '/private', marker)
  expect(args.slice(0, 4)).toEqual(['-n', '-E', String(FLOCK_BUSY_CODE), '/private/agentistics-heavy.lock'])
  expect(args.slice(-3)).toEqual([marker, 'echo', 'ok'])
})

test('a relative AGENTISTICS_HEAVY_LOCK_DIR is refused in words; absolute and unset are fine', () => {
  expect(heavyLockDirRefusal({})).toBeNull()
  expect(heavyLockDirRefusal({ [HEAVY_LOCK_DIR_ENV]: '' })).toBeNull()
  expect(heavyLockDirRefusal({ [HEAVY_LOCK_DIR_ENV]: '/abs/locks' })).toBeNull()
  expect(heavyLockDirRefusal({ [HEAVY_LOCK_DIR_ENV]: 'locks' })).toContain('absolute')
  expect(heavyLockDirRefusal({ [HEAVY_LOCK_DIR_ENV]: './locks' })).toContain(HEAVY_LOCK_DIR_ENV)
})
