/**
 * Eval per harness (LIDER.OUTROS-HARNESSES): whatever the delivery fit of a harness (argv flag,
 * instructions dir, generated files, first message, held block, structured driver), a LEADER must
 * receive every mandatory leadership item. The check reads the text exactly as that harness gets it.
 */
import { describe, expect, test } from 'bun:test'
import { HARNESS_ORDER, LEADER_RULE_ITEMS, missingLeaderItems, roleChangeNote, type HarnessId } from '@agentistics/core'
import { briefingSkills } from '../briefing'
import { buildSpawnContext, pendingContextFor } from './spawn-context'
import { SPAWN_SPECS, planSpawn } from './spawn-spec'

const leaderContext = (harness: HarnessId, lang: 'en' | 'pt' = 'en') =>
  buildSpawnContext({ sessionId: 's1', cwd: '/w', harness, lang, role: 'leader', harnesses: ['x'] })

/** What this harness actually receives for a fresh spawn. */
function delivered(harness: HarnessId, prompt: string | undefined): string {
  const context = leaderContext(harness)
  const r = planSpawn({ harness, cwd: '/w', ...(prompt ? { prompt } : {}), context })
  if (!r.ok) throw new Error(`${harness}: ${r.error.code}`)
  const p = r.plan
  return [
    ...p.argv,
    p.contextFile?.text ?? '',
    ...(p.contextExtraFiles ?? []).map(f => f.text),
    p.initialPrompt && 'text' in p.initialPrompt ? p.initialPrompt.text : '',
    // No channel and no first message: held and prepended to the first message later.
    pendingContextFor(p, context) ?? '',
  ].join('\n')
}

const spawnable = HARNESS_ORDER.filter(h => SPAWN_SPECS[h])

describe('every harness leader gets the same mandatory items', () => {
  test('the harnesses under test include the ones the owner named', () => {
    for (const h of ['claude', 'codex', 'copilot', 'opencode', 'hermes'] as const) expect(spawnable).toContain(h)
  })

  for (const h of spawnable) {
    test(`${h}: with a first prompt`, () => {
      // argv escapes (codex TOML string) keep the item words intact.
      expect(missingLeaderItems(delivered(h, 'oi'))).toEqual([])
    })
    test(`${h}: with no first prompt`, () => {
      expect(missingLeaderItems(delivered(h, undefined))).toEqual([])
    })
    test(`${h}: the structured driver's instructions text`, () => {
      expect(missingLeaderItems(leaderContext(h).text)).toEqual([])
    })
  }

  test('the check turns RED when any one item is removed', () => {
    const full = leaderContext('opencode').text
    for (const item of LEADER_RULE_ITEMS) {
      expect(missingLeaderItems(full.split(item.text).join(''))).toEqual([item.id])
    }
  })

  test('a session that becomes leader later is told the same items', () => {
    expect(missingLeaderItems(roleChangeNote('leader'))).toEqual([])
    const auto = buildSpawnContext({ sessionId: 's1', cwd: '/w', harness: 'codex', harnesses: ['x'] }).text
    expect(missingLeaderItems(auto)).toEqual([])
  })

  test('a worker is not given the leader rules', () => {
    const w = buildSpawnContext({ sessionId: 's1', cwd: '/w', harness: 'opencode', role: 'worker', harnesses: ['x'] }).text
    expect(missingLeaderItems(w).length).toBe(LEADER_RULE_ITEMS.length)
  })

  test('the installed hand-offs skill points at the leader rules instead of repeating them (workers read it too)', () => {
    const body = briefingSkills().find(s => s.name === 'agentistics-sessions-hand-offs')!.body
    expect(body).toContain('arrive with the leader role')
    expect(missingLeaderItems(body).length).toBe(LEADER_RULE_ITEMS.length)
  })
})
