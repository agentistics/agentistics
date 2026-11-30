/**
 * pack-events.test.ts — J.5 D1b / J.7 0.2 §C: the `pack.*` canonical events. Ids and PUBLIC stage names only —
 * no field exists to carry a pack's text (D5).
 */
import { describe, expect, test } from 'bun:test'
import type { AgentisticsEvent, PackLoadedData, PackStageData } from './event'
import { CANONICAL_EVENT_SCHEMA, EVENT_TYPES, isEventType } from './event'

const envelope = {
  schema: CANONICAL_EVENT_SCHEMA, occurredAt: '2026-11-28T12:00:00.000Z', recordedAt: '2026-11-28T12:00:01.000Z',
  source: { kind: 'runtime' as const, id: 'agentistics-engine' }, provenance: { mode: 'native' as const, confidence: 'exact' as const, adapterVersion: 'packs/1' },
}

describe('J.5 D1b pack events', () => {
  test('the five types are in the closed vocabulary, once, appended in order (group D S1 appended its seven after them)', () => {
    expect(EVENT_TYPES.slice(-12, -7)).toEqual(['pack.loaded', 'pack.stage', 'pack.done', 'pack.accepted', 'pack.declined'] as never)
    for (const t of ['pack.loaded', 'pack.stage', 'pack.done', 'pack.accepted', 'pack.declined']) expect(isEventType(t)).toBe(true)
    expect(new Set(EVENT_TYPES).size).toBe(EVENT_TYPES.length)
  })
  test('shapes: ids and public stage names, never text', () => {
    const loaded: AgentisticsEvent<'pack.loaded'> = { ...envelope, eventId: 'p1', type: 'pack.loaded', data: { packId: 'site-builder', by: 'user' } }
    const stage: AgentisticsEvent<'pack.stage'> = { ...envelope, eventId: 'p2', type: 'pack.stage', data: { packId: 'site-builder', stage: 'Briefing', index: 1, of: 5 } }
    // @ts-expect-error — the point: who loaded it is one of three, never free text
    const badBy: PackLoadedData = { packId: 'x', by: 'someone' }
    // @ts-expect-error — the point: a stage event carries no body
    const badStage: PackStageData = { packId: 'x', stage: 's', index: 1, of: 1, text: 'skill body' }
    expect(loaded.data.by).toBe('user')
    expect(stage.data.of).toBe(5)
    void badBy; void badStage
  })
})
