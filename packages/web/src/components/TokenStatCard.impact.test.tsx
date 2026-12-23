import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { TokenStatCard } from './TokenStatCard'

const tokens = { input: 1e8, output: 1e8, cacheRead: 7e8, cacheWrite: 1e8 }

test('impact row renders in PT and EN, absent with no tokens', () => {
  const root = globalThis as { window?: unknown }
  const previous = root.window
  root.window = { innerWidth: 1280 }
  try {
    const pt = renderToStaticMarkup(<TokenStatCard tokens={tokens} lang="pt" />)
    expect(pt).toContain('data-testid="token-impact"')
    expect(pt).toContain('árvores')
    expect(pt).toContain('brincadeira')
    expect(pt).toContain('kWh')
    const en = renderToStaticMarkup(<TokenStatCard tokens={tokens} lang="en" />)
    expect(en).toContain('trees')
    expect(en).toContain('for fun')
    const none = renderToStaticMarkup(<TokenStatCard tokens={{ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }} lang="en" />)
    expect(none).not.toContain('token-impact')
  } finally { if (previous === undefined) delete root.window; else root.window = previous }
})
