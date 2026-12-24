import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HeaderTotals } from './HeaderTotals'

const base = { sessions: 1234, costText: '$56.78', costTitle: 'cost', tokens: 9_876_543, tokensTitle: 'tok' }

describe('HeaderTotals — the header strip while the payload is a subset', () => {
  for (const singular of [true, false]) {
    for (const lang of ['pt', 'en'] as const) {
      test(`subset (${singular ? 'desktop' : 'phone'}, ${lang}): placeholders only, none of the three totals`, () => {
        const html = renderToStaticMarkup(<HeaderTotals {...base} subset lang={lang} singular={singular} />)
        expect(html).toContain('data-testid="header-totals-loading"')
        expect(html).toContain('aria-busy="true"')
        expect(html).toContain(lang === 'pt' ? 'carregando' : 'loading')
        expect(html).not.toContain('1,234')
        expect(html).not.toContain('1.234')
        expect(html).not.toContain('$56.78')
        expect(html).not.toContain('tok')
      })
    }
  }

  test('full payload: the three totals are drawn and no placeholder', () => {
    const html = renderToStaticMarkup(<HeaderTotals {...base} subset={false} lang="en" />)
    expect(html).not.toContain('header-totals-loading')
    expect(html).toContain('$56.78')
    expect(html).toContain('sessions')
    expect(html).toContain('tok')
  })

  test('desktop says "1 session", the phone row always the plural', () => {
    expect(renderToStaticMarkup(<HeaderTotals {...base} sessions={1} subset={false} lang="en" singular />)).toContain('> session<')
    expect(renderToStaticMarkup(<HeaderTotals {...base} sessions={1} subset={false} lang="en" />)).toContain('> sessions<')
  })
})

// App.tsx cannot be mounted in a test (a thousand-line component, no router/data harness), so the
// WIRING is pinned over its source: both header strips — the desktop fleet tab and the phone's — must
// hand `HeaderTotals` the subset flag, and that flag must come from `isSubsetPayload(data)`.
describe('App.tsx — both header strips are fed by isSubsetPayload', () => {
  const src = readFileSync(join(import.meta.dir, '..', 'App.tsx'), 'utf8')
  test('the flag is derived from the payload, never a constant', () => {
    expect(src).toMatch(/const headerSubset = isSubsetPayload\(data\)/)
  })
  test('the desktop tab and the phone row both pass it', () => {
    const uses = src.match(/<HeaderTotals subset=\{headerSubset\}/g) ?? []
    expect(uses.length).toBe(2)
  })
})
