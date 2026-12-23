/**
 * QUADRO.ESTADO-REAL — "Em andamento 103" (owner 29/11). Measured the same day: the tab held 98 cards = 5 running + 9 adjust +
 * 58 "Revisão do líder" + 8 "Sem líder" + 9 PR · merge + 9 CI. The breakdown names those three facts and adds up to the tab.
 */
import { expect, test } from 'bun:test'
import { liveActiveBreakdown, liveTabCounts, type LiveTabbable } from './liveBoard'

const NOW = Date.parse('2026-11-29T17:26:13.207Z')
const many = (n: number, c: LiveTabbable): LiveTabbable[] => Array.from({ length: n }, () => ({ ...c }))

test('the 29/11 board without the leader columns (LIVE.SEM-COLUNAS-LIDER): 32 in progress = 14 working + 0 awaiting + 18 publishing', () => {
  const cards = [
    ...many(1, { stage: 'queue' }), ...many(5, { stage: 'running' }), ...many(9, { stage: 'adjust' }),
    ...many(66, { stage: 'leader' }), ...many(9, { stage: 'merge' }), ...many(9, { stage: 'ci' }),
    ...many(3, { stage: 'published', deliveredAtMs: NOW - 3600_000 }),
    ...many(160, { stage: 'leader', old: true }), // the antigas: neither counted nor broken down
  ]
  const counts = liveTabCounts(cards, '24h', NOW)
  const b = liveActiveBreakdown(cards, '24h', NOW)
  expect(counts.active).toBe(32) // the 66 leader-stage pieces are in no column, so in no count
  expect(b).toEqual({ working: 14, awaiting: 0, publishing: 18 })
  expect(b.working + b.awaiting + b.publishing).toBe(counts.active)
  expect(counts.all).toBe(counts.active + counts.queue + counts.published)
})

test('blocked and qa are work still to do', () => {
  expect(liveActiveBreakdown([{ stage: 'blocked' }, { stage: 'qa' }], '24h', NOW)).toEqual({ working: 2, awaiting: 0, publishing: 0 })
})
