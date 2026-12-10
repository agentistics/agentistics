/**
 * With NO host slot (every local install) the app must be byte-for-byte the app it was before the
 * seam existed. The snapshot in `__snapshots__/` was written from the tree BEFORE `cloudSlot.ts`
 * landed; any drift here is the seam leaking into a local install.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import type { Filters } from '@agentistics/core'
import { APP_AREAS } from './appAreas'
import { SETTINGS_SECTIONS, visibleSettingsSections } from './settingsSections'
import { versionedAsset } from './brand'
import { AreaTree } from '../components/nav/AreaTree'
import { FiltersBar } from '../components/FiltersBar'
import { SessionLine } from '../components/nav/SessionLine'
import { hostPageBanner } from '../components/CloudSlotParts'
import { BillingIntroModal } from '../components/BillingIntroModal'
import { ADD_COPY } from '../pages/settings/addAccountLogic'
import { cloudCopy, isPlainChrome } from './cloudSlot'
import { VAULT_TEXT, vt } from './vaultText'

const root = globalThis as unknown as { window?: unknown }
const had = root.window
function at<T>(width: number, f: () => T): T {
  root.window = { innerWidth: width, matchMedia: () => ({ matches: width < 768, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} }
  try { return f() } finally { root.window = had }
}
afterAll(() => { root.window = had })

const filters: Filters = { dateRange: 'all', customStart: '', customEnd: '', projects: [], models: ['claude-opus-5'], harnesses: ['claude', 'codex'] }
const session = {
  id: 'row1', title: 'A session', harness: 'claude', cwd: '/x', project: 'x', state: 'waiting',
  stateLabel: 'needs you', actionable: true, attachCommand: '', verbs: [],
} as never

describe('no host slot: the app is unchanged', () => {
  test('areas, settings sections and their visibility', () => {
    expect(JSON.stringify(APP_AREAS, null, 1)).toMatchSnapshot()
    expect(JSON.stringify(SETTINGS_SECTIONS)).toMatchSnapshot()
    const viewers = [{}, { localChat: false, localShell: false }, { nativeRuntime: true }, { localChat: true, localShell: true, nativeRuntime: false }]
    expect(JSON.stringify(viewers.map(v => visibleSettingsSections(v).map(s => s.id)))).toMatchSnapshot()
  })
  test('no page banner: the panel above the page frame gets nothing', () => {
    for (const p of ['/', '/sessions', '/vault', '/settings/preferences']) {
      expect(hostPageBanner('pt', p)).toBeNull()
      expect(renderToStaticMarkup(<main>{hostPageBanner('en', p)}<div /></main>)).toBe('<main><div></div></main>')
    }
  })
  test('every page keeps the filter strip and totals, and every sentence is the app\'s own', () => {
    for (const p of ['/', '/costs', '/org', '/vault', '/settings/preferences']) expect(isPlainChrome(p)).toBe(false)
    for (const [k, pair] of Object.entries(VAULT_TEXT)) {
      expect([vt(k as keyof typeof VAULT_TEXT, 'pt'), vt(k as keyof typeof VAULT_TEXT, 'en')]).toEqual([pair.pt, pair.en])
    }
    expect(cloudCopy('vault.noCreate', 'pt')).toBeNull()
    expect(ADD_COPY(true).notInstalled(['Codex'])).toBe('Codex não está instalado neste computador. Instale em')
    expect(ADD_COPY(false).notInstalled(['Codex', 'Kimi'])).toBe('Codex, Kimi are not installed on this computer. Install in')
    const billing = renderToStaticMarkup(<MemoryRouter><BillingIntroModal open mode="intro" gaps={[]} lang="pt" onClose={() => {}} /></MemoryRouter>)
    expect(billing).toContain('Tudo fica nesta máquina. Nada disso sai dela.')
  })
  test('asset paths', () => {
    expect(['/logo.png', '/icons/icon-192.png', 'relative.png'].map(versionedAsset)).toMatchSnapshot()
  })
  for (const lang of ['pt', 'en'] as const) {
    test(`area tree markup (${lang})`, () => {
      for (const p of ['/', '/settings/preferences', '/sessions']) {
        expect(renderToStaticMarkup(<MemoryRouter initialEntries={[p]}><AreaTree lang={lang} pathname={p} /></MemoryRouter>)).toMatchSnapshot()
      }
    })
    test(`filters bar markup (${lang})`, () => {
      for (const w of [390, 1440]) {
        expect(at(w, () => renderToStaticMarkup(
          <FiltersBar compact={w < 768} filters={filters} onChange={() => {}} projects={[]} sessionCountByProject={{}} models={['claude-opus-5']}
            harnesses={['claude', 'codex']} lang={lang} />,
        ))).toMatchSnapshot()
      }
    })
    test(`session line markup (${lang})`, () => {
      expect(renderToStaticMarkup(<SessionLine session={session} selected={false} onOpen={() => {}} lang={lang} time="1 min" facts={<span>x</span>} />)).toMatchSnapshot()
    })
  }
})
