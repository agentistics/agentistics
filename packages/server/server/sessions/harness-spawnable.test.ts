import { beforeEach, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { uninstalledHarnesses } from './harness-available'
import { harnessSpawnability, noteFreshSpawn, resetHarnessSpawnability, STARTUP_FAILURE_TTL_MS } from './harness-spawnable'
import { spawnDeath } from './spawn-check'
import { spawnOutcome } from './spawn-outcome'

const installed = () => '/test/bin/codex'
const failure = spawnOutcome(['error: unexpected argument', 'Pane is dead (status 2)'])
beforeEach(resetHarnessSpawnability)

test('missing binary is unavailable even after a successful spawn', () => {
  noteFreshSpawn('codex', undefined, 0, 0)
  expect(harnessSpawnability('codex', 1, () => null)).toMatchObject({ spawnable: false })
})

test('startup refusal expires after thirty minutes', () => {
  noteFreshSpawn('codex', failure, 0, 0)
  expect(harnessSpawnability('codex', STARTUP_FAILURE_TTL_MS - 1, installed).spawnable).toBe(false)
  expect(harnessSpawnability('codex', STARTUP_FAILURE_TTL_MS, installed)).toEqual({ spawnable: true })
})

test('a later successful fresh spawn clears the failure', () => {
  noteFreshSpawn('codex', failure, 0, 0)
  noteFreshSpawn('codex', undefined, 1, 1)
  expect(harnessSpawnability('codex', 2, installed)).toEqual({ spawnable: true })
  // An older concurrent startup check must not overwrite the latest fresh start.
  noteFreshSpawn('codex', failure, 0, 3)
  expect(harnessSpawnability('codex', 4, installed)).toEqual({ spawnable: true })
})

test('an immediate clean exit is not a startup refusal', () => {
  noteFreshSpawn('codex', spawnOutcome(['Pane is dead (status 0)']), 0, 0)
  expect(harnessSpawnability('codex', 1, installed).spawnable).toBe(true)
})

test('fresh spawn polling records failure and clears it on success; resume checks do neither', async () => {
  const backend = { capture: async () => ['error: unexpected argument', 'Pane is dead (status 2)'] }
  await spawnDeath(backend, 'fresh', 1, 'codex')
  expect(harnessSpawnability('codex', Date.now(), installed).spawnable).toBe(false)
  await spawnDeath({ capture: async () => [] }, 'resume', 1)
  expect(harnessSpawnability('codex', Date.now(), installed).spawnable).toBe(false)
  await spawnDeath({ capture: async () => [] }, 'fresh-success', 1, 'codex')
  expect(harnessSpawnability('codex', Date.now(), installed).spawnable).toBe(true)
  await spawnDeath(backend, 'resume-failure', 1)
  expect(harnessSpawnability('codex', Date.now(), installed).spawnable).toBe(true)
})

test('a wholly unobservable fresh check preserves the previous failure', async () => {
  noteFreshSpawn('codex', failure, 0)
  await spawnDeath({ capture: async () => { throw new Error('capture unavailable') } }, 'unobservable', 1, 'codex')
  expect(harnessSpawnability('codex', Date.now(), installed).spawnable).toBe(false)
})

for (const failed of [true, false]) {
  test(`expired ${failed ? 'failure' : 'success'} drops its ordering veto`, () => {
    // A bounded future clock skew must stop vetoing updates after the observation expires.
    noteFreshSpawn('codex', failed ? failure : undefined, STARTUP_FAILURE_TTL_MS * 2, 0)
    noteFreshSpawn('codex', failure, STARTUP_FAILURE_TTL_MS, STARTUP_FAILURE_TTL_MS)
    expect(harnessSpawnability('codex', STARTUP_FAILURE_TTL_MS + 1, installed).spawnable).toBe(false)
  })
}

test('opencode has a session launcher (V-OPENCODE.2): spawnable when its binary is on PATH, never "has no session launcher"', () => {
  expect(harnessSpawnability('opencode', 0, bin => (bin === 'opencode' ? '/test/bin/opencode' : null))).toEqual({ spawnable: true })
  const missing = harnessSpawnability('opencode', 0, () => null)
  expect(missing.spawnable).toBe(false)
  expect(missing.unavailableReason).toBe('opencode is not on PATH: install opencode')
  expect(JSON.stringify(missing)).not.toContain('no session launcher')
})

test('hermes is omitted from terminal spawnability even when its binary is on PATH', () => {
  expect(harnessSpawnability('hermes', 0, bin => (bin === 'hermes' ? '/test/bin/hermes' : null))).toEqual({
    spawnable: false,
    unavailableReason: 'Hermes runs only as a structured chat (ACP)',
  })
  const missing = harnessSpawnability('hermes', 0, () => null)
  expect(missing).toEqual({ spawnable: false, unavailableReason: 'Hermes runs only as a structured chat (ACP)' })
  expect(JSON.stringify(missing)).not.toContain('no session launcher')
})

// FLAKE.CI-1658: plan-limits.scope.test.ts lost its agy row in CI because an earlier test in the same
// process had memoised the installed set (15 s) under a PATH without agy. The test seam must clear it.
test('resetHarnessSpawnability also clears the install-detection memo', () => {
  const savedPath = process.env.PATH
  const savedHome = process.env.HOME
  const without = mkdtempSync(join(tmpdir(), 'hs-memo-a-'))
  const withAgy = mkdtempSync(join(tmpdir(), 'hs-memo-b-'))
  try {
    for (const [dir, bins] of [[without, ['claude']], [withAgy, ['claude', 'agy']]] as const) {
      for (const bin of bins) { writeFileSync(join(dir, bin), '#!/bin/sh\nexit 0\n'); chmodSync(join(dir, bin), 0o755) }
    }
    process.env.PATH = without
    process.env.HOME = without
    expect(uninstalledHarnesses()).toContain('antigravity')
    process.env.PATH = withAgy
    process.env.HOME = withAgy
    expect(uninstalledHarnesses()).toContain('antigravity') // the memo still answers for the old PATH
    resetHarnessSpawnability()
    expect(uninstalledHarnesses()).not.toContain('antigravity')
  } finally {
    process.env.PATH = savedPath
    process.env.HOME = savedHome
    resetHarnessSpawnability()
    rmSync(without, { recursive: true, force: true })
    rmSync(withAgy, { recursive: true, force: true })
  }
})
