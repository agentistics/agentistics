import { expect, test } from 'bun:test'
import { apiErrorDetailOf } from './api-error-detail'

const crit = (n: number) => ({ id: `ac-${n}`, key: `AC-${n}`, text: `criterion number ${n}: the exported report shows totals per repository and per harness`, state: 'open', kind: 'print', subtaskId: 's-ba16382173' })

test('QA S1: a criteria_open refusal names EVERY open key, however long the body', () => {
  const raw = JSON.stringify({ ok: false, message: 'criteria_open', openCriteria: [crit(1), crit(2), crit(3), crit(4)] })
  expect(raw.length).toBeGreaterThan(400)
  const d = apiErrorDetailOf(raw)
  for (const k of ['AC-1', 'AC-2', 'AC-3', 'AC-4']) expect(d).toContain(k)
  expect(d.startsWith('criteria_open: criteria still open')).toBe(true)
})

test('QA S1: criteria_unverified names every missing key', () => {
  const raw = JSON.stringify({ ok: false, message: 'criteria_unverified', missing: ['AC-1', 'AC-2', 'AC-3', 'AC-4'], openCriteria: [crit(1), crit(2), crit(3), crit(4)] })
  const d = apiErrorDetailOf(raw)
  expect(d).toContain('criteria_unverified')
  for (const k of ['AC-1', 'AC-2', 'AC-3', 'AC-4']) expect(d).toContain(k)
})

test('a guard refusal and a sentence keep their code and words; plain text is kept', () => {
  expect(apiErrorDetailOf(JSON.stringify({ guard: { code: 'g1', message: 'no' } }))).toBe('g1: no')
  expect(apiErrorDetailOf(JSON.stringify({ error: 'manual_self_review', sentence: 'never the piece' }))).toBe('manual_self_review: never the piece')
  expect(apiErrorDetailOf('oops')).toBe('oops')
})
