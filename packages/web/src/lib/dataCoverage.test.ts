import { describe, expect, test } from 'bun:test'
import { HARNESS_ORDER, NATIVE_HARNESS_ID, SURFACE_HARNESS_ORDER, CAPABILITY_REFINEMENTS, HARNESS_CAPABILITIES } from '@agentistics/core'
import { COVERAGE_METRICS, conversationsLabel, coverageRows, coverageState, coverageWhy, freshness } from './dataCoverage'

describe('coverageState', () => {
  test('reads the legacy flag and lets a refinement narrow or lift it to partial', () => {
    expect(coverageState('claude', 'agents')).toBe('measured')
    expect(coverageState('codex', 'agents')).toBe('unavailable')
    expect(coverageState('codex', 'tokens')).toBe('partial') // true narrowed
    expect(coverageState('antigravity', 'agents')).toBe('partial') // false lifted
    expect(coverageState(NATIVE_HARNESS_ID, 'tokens')).toBe('measured')
  })
  test('every assistant × metric is answered from the registries (no hand-written list)', () => {
    for (const h of SURFACE_HARNESS_ORDER) for (const m of COVERAGE_METRICS) {
      const refined = h !== NATIVE_HARNESS_ID && CAPABILITY_REFINEMENTS[h]?.[m]
      const expected = refined ? 'partial' : HARNESS_CAPABILITIES[h][m] ? 'measured' : 'unavailable'
      expect(coverageState(h, m)).toBe(expected)
    }
  })
  test('the reasons are plain words in both languages and never name a file or a path', () => {
    for (const m of COVERAGE_METRICS) for (const st of ['measured', 'partial', 'unavailable'] as const) for (const l of ['pt', 'en'] as const) {
      const t = coverageWhy(st, m, l)
      expect(t.length).toBeGreaterThan(10)
      expect(t).not.toMatch(/~\/|\.jsonl|\.json|\.db|sqlite|\/\w+\//i)
    }
  })
})

describe('coverageRows', () => {
  const now = Date.parse('2026-12-23T12:00:00Z')
  test('counts conversations, takes the newest end, defaults a legacy session to claude', () => {
    const rows = coverageRows([
      { start_time: '2026-12-23T10:00:00Z', end_time: '2026-12-23T11:58:00Z' },
      { harness: 'codex', start_time: '2026-12-20T10:00:00Z' },
      { harness: 'codex', start_time: '2026-12-22T10:00:00Z', end_time: 'garbage' },
    ], ['claude', 'codex'])
    const claude = rows.find(r => r.harness === 'claude')!
    expect(claude.conversations).toBe(1)
    expect(freshness(claude.lastDataMs, now, 'pt')).toBe('atualizado há 2 min')
    expect(rows.find(r => r.harness === 'codex')!.conversations).toBe(2)
  })
  test('lists every assistant of the registry, those with data first, and an empty one says so', () => {
    const rows = coverageRows([{ harness: 'kimi', start_time: '2026-12-23T11:00:00Z' }], ['kimi'])
    expect(rows.map(r => r.harness).sort()).toEqual([...HARNESS_ORDER].sort())
    expect(rows[0]!.harness).toBe('kimi')
    const empty = rows.find(r => r.harness === 'gemini')!
    expect(empty.conversations).toBe(0)
    expect(freshness(empty.lastDataMs, now, 'en')).toBe('no data yet')
  })
})

describe('freshness / conversationsLabel', () => {
  const now = Date.parse('2026-12-23T12:00:00Z')
  test('picks the coarse unit', () => {
    expect(freshness(now - 20_000, now, 'en')).toBe('updated just now')
    expect(freshness(now - 3 * 3600_000, now, 'pt')).toBe('atualizado há 3 h')
    expect(freshness(now - 2 * 86400_000, now, 'pt')).toBe('atualizado há 2 dias')
    expect(freshness(now - 86400_000, now, 'en')).toBe('updated 1 day ago')
  })
  test('plural', () => {
    expect(conversationsLabel(1, 'pt')).toBe('1 conversa')
    expect(conversationsLabel(412, 'en')).toBe('412 conversations')
  })
})
