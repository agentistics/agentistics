import { expect, test } from 'bun:test'
import type { SessionMeta } from '@agentistics/core'
import { baselineSample } from './fleet-baseline'
import { nativeExperimentalOn } from '../native-gate'
const baselineSessions = (load: () => Promise<SessionMeta[]>) => baselineSample(load, () => nativeExperimentalOn())

test('the fleet baseline leaves the hidden native harness out, even with the provider flag on', async () => {
  const before = process.env.AGENTISTICS_PROVIDER
  process.env.AGENTISTICS_PROVIDER = '1'
  try {
    const rows = [{ session_id: 'c', harness: 'claude' }, { session_id: 'ses_x', harness: 'agentistics' }] as unknown as SessionMeta[]
    expect((await baselineSessions(async () => rows)).map(s => s.session_id)).toEqual(['c'])
  } finally {
    if (before === undefined) delete process.env.AGENTISTICS_PROVIDER
    else process.env.AGENTISTICS_PROVIDER = before
  }
})

// RE-QA r4 F3: the REAL callers (cli-start's cockpit/server baseline) go through `fleetBaseline`,
// which filters before the shared cache is filled.
import { fleetBaseline, resetBaselineCache } from './fleet-baseline'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

test('fleetBaseline (the caller cli-start uses) never counts the hidden native identity in the cache it fills', async () => {
  const before = process.env.AGENTISTICS_PROVIDER
  process.env.AGENTISTICS_PROVIDER = '1'
  resetBaselineCache()
  try {
    const mk = (id: string, harness: string) => ({ session_id: id, harness, start_time: new Date().toISOString(), user_message_count: 2, assistant_message_count: 2 })
    const rows = [mk('c', 'claude'), mk('x', 'codex'), mk('ses_n', 'agentistics')] as unknown as SessionMeta[]
    const b = await fleetBaseline(false, async () => rows, () => nativeExperimentalOn())
    expect(b?.sessions).toBe(2)
  } finally {
    resetBaselineCache()
    if (before === undefined) delete process.env.AGENTISTICS_PROVIDER
    else process.env.AGENTISTICS_PROVIDER = before
  }
})

test('cli-start feeds both baselines through fleetBaseline, never a raw loadConsolidated', () => {
  const src = readFileSync(join(import.meta.dir, '..', 'cli-start.ts'), 'utf8')
  expect(src).toContain('fleetBaseline(isServerProcess(), async () => [...(await loadConsolidated()).values()], async () => (await import(\'./native-gate\')).nativeExperimentalOn())')
  expect(src).not.toMatch(/(cachedBaseline|backgroundBaseline)\(/)
})
