import { expect, test } from 'bun:test'
import { fmtImpact, impactTokens, tokenImpact, tokenImpactExplained, tokenImpactLabels } from './tokenImpact'

const fresh = (input: number) => ({ input, output: 0, cacheRead: 0, cacheWrite: 0 })
const none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

test('factors: 1B fresh tokens = 600 kWh, ~650 L, ~3.4 trees', () => {
  const i = tokenImpact(fresh(1e9))
  expect(i.kwh).toBeCloseTo(600, 6)
  expect(i.litres).toBeCloseTo(650, 0)
  expect(i.trees).toBeCloseTo(3.445, 2)
})

test('zero, negative and NaN read as none', () => {
  for (const v of [0, -5, NaN, Infinity]) expect(tokenImpact(fresh(v))).toEqual({ kwh: 0, litres: 0, trees: 0 })
  expect(tokenImpact(none)).toEqual({ kwh: 0, litres: 0, trees: 0 })
})

test('cache reads count 10%, input/output/cache write count in full', () => {
  expect(impactTokens({ input: 100, output: 100, cacheRead: 1000, cacheWrite: 100 })).toBe(400)
  // 1B cache-read tokens = 100M weighted = 60 kWh (a full count would be 600).
  expect(tokenImpact({ ...none, cacheRead: 1e9 }).kwh).toBeCloseTo(60, 6)
  expect(tokenImpact({ input: 1e8, output: 1e8, cacheRead: 7e8, cacheWrite: 1e8 }).kwh).toBeCloseTo(222, 6)
})

test('locale formatting', () => {
  expect(fmtImpact(1234, 'pt')).toBe('1,2 mil')
  expect(fmtImpact(1234, 'en')).toBe('1.2k')
  expect(fmtImpact(0.004, 'en')).toBe('< 0.01')
  expect(fmtImpact(5_400_000, 'pt')).toBe('5,4 mi')
})

test('labels and explanation per language', () => {
  const pt = tokenImpactLabels(fresh(1.9e9), 'pt')
  expect(pt.water).toMatch(/^≈ .* L$/)
  expect(pt.trees).toContain('árvores')
  expect(pt.energy).toContain('kWh')
  expect(tokenImpactLabels(fresh(1.9e9), 'en').trees).toContain('trees')
  expect(tokenImpactExplained('pt')).toContain('brincadeira')
  expect(tokenImpactExplained('en')).toContain('for fun')
  expect(tokenImpactExplained('pt')).toContain('Leituras de cache contam 10%, porque custam muito menos processamento.')
  expect(tokenImpactExplained('en')).toContain('Cache reads count 10%')
})

test('small totals: the final label has no "≈" before a "<" bound (1M tokens)', () => {
  const pt = tokenImpactLabels(fresh(1e6), 'pt')
  expect(pt.trees).toBe('< 0,01 árvores')
  expect(pt.water).toBe('≈ 0,65 L')
  expect(pt.energy).toBe('≈ 0,6 kWh')
  const en = tokenImpactLabels(fresh(1e6), 'en')
  expect(en.trees).toBe('< 0.01 trees')
  expect(en.water).toBe('≈ 0.65 L')
  for (const l of [...Object.values(pt), ...Object.values(en)]) expect(l).not.toContain('≈ <')
})

test('zero total labels keep the "≈ 0" form', () => {
  expect(tokenImpactLabels(none, 'en').trees).toBe('≈ 0 trees')
})
