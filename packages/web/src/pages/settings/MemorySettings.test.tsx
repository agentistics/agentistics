import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import MemorySettings from './MemorySettings'

describe('MemorySettings while the native harness is hidden (RE-QA r3 F2)', () => {
  test('the direct URL renders no native memory page', () => {
    for (const lang of ['pt', 'en'] as const) {
      const html = renderToStaticMarkup(
        <MemoryRouter initialEntries={['/settings/memory']}>
          <Routes>
            <Route element={<Outlet context={{ lang }} />}>
              <Route path="/settings/memory" element={<MemorySettings />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      )
      expect(html).not.toContain(lang === 'pt' ? 'sessões nativas' : 'native sessions')
      expect(html).not.toContain('memory-loading')
    }
  })
})
