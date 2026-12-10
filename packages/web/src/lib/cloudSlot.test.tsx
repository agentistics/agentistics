/**
 * The optional host slot with a FAKE host (test-only fixture): every use point reads it, and nothing
 * leaks once the slot is emptied again. The empty-slot case is `cloudSlot.empty.test.tsx`.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { Filters } from '@agentistics/core'
import {
  cloudCopy, cloudSlot, fillCloudSlot, filterExtraWidth, isPlainChrome, keepFoot, placeLabel, resetCloudSlotForTests,
  sanitizeCloudSlot, sealCloudSlot, type CloudSlot,
} from './cloudSlot'
import { APP_AREAS, areaOfPath, composeAreas, type Area } from './appAreas'
import { SETTINGS_SECTIONS, visibleSettingsSections } from './settingsSections'
import { versionedAsset } from './brand'
import { AsideFootBlock, gated, hostPageBanner, hostRoutes, hostSettingsRoutes, routerProps } from '../components/CloudSlotParts'
import { Banner } from '../components/cloud/CloudBanners'
import { FiltersBar } from '../components/FiltersBar'
import { SessionLine } from '../components/nav/SessionLine'
import { AreaTree } from '../components/nav/AreaTree'
import { BillingIntroModal } from '../components/BillingIntroModal'
import { UnlockControl } from '../components/vault/VaultUnlock'
import { ADD_COPY } from '../pages/settings/addAccountLogic'
import { vt } from './vaultText'

afterEach(() => resetCloudSlotForTests())

const ORG: Area = {
  id: 'x-org', icon: 'building', labelPt: 'Organização', labelEn: 'Organization', pages: [
    { id: 'overview', path: '/org', labelPt: 'Visão geral', labelEn: 'Overview' },
    { id: 'people', path: '/org/people', labelPt: 'Pessoas', labelEn: 'People' },
  ],
}

const fake = (extra: Partial<CloudSlot> = {}): CloudSlot => ({
  areas: [{ area: ORG, before: 'sessions' }],
  routes: [{ path: 'org/*', element: <p>org page</p> }],
  settings: [{ section: { id: 'x-account', labelPt: 'Sua conta', labelEn: 'Your account', group: 'personal' }, element: <p>account page</p> }],
  AsideFoot: ({ lang, collapsed }) => <div data-host-foot>{lang}:{String(collapsed)}</div>,
  FilterExtra: ({ lang, compact }) => <span data-host-filter>{lang}:{String(compact)}</span>,
  filterExtraWidth: 140,
  plainChrome: p => p.startsWith('/org'),
  sessionWhere: (row, lang) => `${lang === 'pt' ? 'em' : 'on'} m-${row.id}`,
  placeLabel: lang => (lang === 'pt' ? 'na organização' : 'in the organization'),
  keepFoot: id => id !== 'pdf',
  copy: (id, lang) => (id === 'footer.history' ? `host:${lang}` : null),
  ...extra,
})

describe('sanitize', () => {
  test('non-objects are empty; unknown and malformed fields are dropped, good ones kept', () => {
    expect(sanitizeCloudSlot(undefined)).toEqual({})
    expect(sanitizeCloudSlot('x')).toEqual({})
    const s = sanitizeCloudSlot({ basename: '/app', filterExtraWidth: -3, areas: 'no', keepArea: 1, evil: () => 1, redirect: () => null })
    expect(Object.keys(s).sort()).toEqual(['basename', 'redirect'])
    expect(sanitizeCloudSlot({ basename: '/' })).toEqual({})
    expect(sanitizeCloudSlot({ basename: 'app' })).toEqual({})
    expect(sanitizeCloudSlot({ basename: '/app/' })).toEqual({})
  })
  test('an array is never a component or a function', () => {
    const arr = [() => null]
    expect(sanitizeCloudSlot({ PageBanner: arr, AsideFoot: arr, FilterExtra: arr, keepArea: arr })).toEqual({})
    const comp = { $$typeof: Symbol.for('react.memo'), type: () => null }
    expect(Object.keys(sanitizeCloudSlot({ PageBanner: comp, AsideFoot: comp, FilterExtra: comp })).sort())
      .toEqual(['AsideFoot', 'FilterExtra', 'PageBanner'])
  })
  test('a component or a function slot never takes an array or a plain value', () => {
    for (const k of ['AsideFoot', 'PageBanner', 'FilterExtra', 'plainChrome', 'sessionWhere', 'placeLabel', 'keepArea', 'keepSettings', 'redirect', 'keepFoot', 'copy']) {
      for (const bad of [[], [() => null], 'x', 1, true]) expect(sanitizeCloudSlot({ [k]: bad })).toEqual({})
    }
    // A memo / forwardRef component is an object, and stays accepted.
    const memo = { $$typeof: Symbol.for('react.memo') }
    expect(sanitizeCloudSlot({ AsideFoot: memo }).AsideFoot as unknown).toBe(memo)
  })
})

describe('host words', () => {
  const copy: NonNullable<CloudSlot['copy']> = (id, lang) => (id === 'usage.notInstalled' ? `host ${lang}: {labels}.` : `host:${id}:${lang}`)
  const billing = () => renderToStaticMarkup(<MemoryRouter><BillingIntroModal open mode="intro" gaps={[]} lang="en" onClose={() => {}} /></MemoryRouter>)
  const unlock = () => renderToStaticMarkup(
    <UnlockControl view={{ state: 'uninitialized', wrappers: [] } as never} lang="en" onOpened={() => {}} btn={{}} isMobile={false} />,
  )

  test('each sentence follows the host', () => {
    fillCloudSlot({ copy })
    expect(vt('title', 'pt')).toBe('host:vault.title:pt')
    expect(billing()).toContain('host:usage.stays:en')
    expect(ADD_COPY(false).notInstalled(['Codex', 'Kimi'])).toBe('host en: Codex, Kimi.')
  })
  test('vault.noCreate leaves the hint and no form', () => {
    fillCloudSlot(fake({ copy: id => (id === 'vault.noCreate' ? 'yes' : null) }))
    const html = unlock()
    expect(html).toContain('data-vault-create')
    expect(html).not.toContain('<form')
    expect(html).not.toContain('<button')
    resetCloudSlotForTests()
    expect(unlock()).toContain('<form')
  })
  test('the tags page asks for its lead line', async () => {
    const src = await Bun.file(new URL('../pages/TagsPage.tsx', import.meta.url)).text()
    expect(src).toContain("cloudCopy('tags.lead', pt ? 'pt' : 'en') ?? (pt")
  })
})

describe('areas', () => {
  test('a host area lands before the named area, with its subpages, and is found by path', () => {
    fillCloudSlot(fake())
    const ids = APP_AREAS.map(a => a.id)
    expect(ids.indexOf('x-org')).toBe(ids.indexOf('sessions') - 1)
    expect(areaOfPath('/org/people')?.page?.id).toBe('people')
    expect(areaOfPath('/org/people')?.area.id).toBe('x-org')
  })
  test('`before` unknown or absent appends; a duplicate id is ignored', () => {
    const base = composeAreas(APP_AREAS, [], {})
    const out = composeAreas(base, [], { areas: [{ area: ORG, before: 'nope' }, { area: { ...ORG, labelEn: 'dup' } }] })
    expect(out.at(-1)?.id).toBe('x-org')
    expect(out.filter(a => a.id === 'x-org')).toHaveLength(1)
  })
  test('keepArea filters the app\'s own areas too', () => {
    fillCloudSlot(fake({ keepArea: id => id === 'x-org' || id === 'settings' }))
    expect(APP_AREAS.map(a => a.id)).toEqual(['x-org', 'settings'])
  })
  test('the tree draws the host area with its icon', () => {
    fillCloudSlot(fake())
    const html = renderToStaticMarkup(<MemoryRouter initialEntries={['/org']}><AreaTree lang="en" pathname="/org" /></MemoryRouter>)
    expect(html).toContain('Organization')
    expect(html).toContain('lucide-building')
    expect(html).toContain('href="/org/people"')
  })
  test('emptying the slot puts the app\'s list back, same array', () => {
    const before = JSON.stringify(APP_AREAS)
    const ref = APP_AREAS
    fillCloudSlot(fake())
    expect(JSON.stringify(APP_AREAS)).not.toBe(before)
    resetCloudSlotForTests()
    expect(APP_AREAS).toBe(ref)
    expect(JSON.stringify(APP_AREAS)).toBe(before)
  })
})

describe('settings', () => {
  test('a host section comes first, is an Ajustes page, and keepSettings hides sections', () => {
    fillCloudSlot(fake({ keepSettings: id => id !== 'backup' }))
    expect(SETTINGS_SECTIONS[0]?.id).toBe('x-account')
    expect(APP_AREAS.find(a => a.id === 'settings')?.pages[0]?.path).toBe('/settings/x-account')
    const ids = visibleSettingsSections({}).map(s => s.id)
    expect(ids[0]).toBe('x-account')
    expect(ids).not.toContain('backup')
  })
})

const renderAt = (path: string) => renderToStaticMarkup(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route element={gated(<main>layout</main>)}>
        <Route index element={<p>home</p>} />
        {hostRoutes()}
        <Route path="settings">
          {hostSettingsRoutes()}
          <Route path="preferences" element={<p>prefs</p>} />
        </Route>
      </Route>
    </Routes>
  </MemoryRouter>,
)

describe('router', () => {
  test('empty: no basename, no host route, no gate', () => {
    expect(routerProps()).toEqual({})
    expect(hostRoutes()).toEqual([])
    expect(hostSettingsRoutes()).toEqual([])
    const el = <main>layout</main>
    expect(gated(el)).toBe(el)
  })
  test('basename is passed and prefixes asset paths', () => {
    fillCloudSlot({ basename: '/app' })
    expect(routerProps()).toEqual({ basename: '/app' })
    expect(versionedAsset('/logo.png')).toBe('/app/logo.png')
    expect(versionedAsset('relative.png')).toBe('relative.png')
  })
  test('a host route and a host settings section mount', () => {
    fillCloudSlot(fake({ routes: [{ path: 'org/*', element: <p>org page</p> }] }))
    // `gated` without `redirect` keeps the layout's own element; the Outlet-less test layout renders the layout only,
    // so assert through a layout that renders its children route.
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/org/people']}>
        <Routes>{hostRoutes()}<Route path="settings">{hostSettingsRoutes()}</Route></Routes>
      </MemoryRouter>,
    )
    expect(html).toBe('<p>org page</p>')
    const acc = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/settings/x-account']}>
        <Routes><Route path="settings">{hostSettingsRoutes()}</Route></Routes>
      </MemoryRouter>,
    )
    expect(acc).toBe('<p>account page</p>')
  })
  test('the redirect gate sends an address the host refuses elsewhere, and leaves the rest', () => {
    const seen: string[] = []
    fillCloudSlot({ redirect: (p: string) => { seen.push(p); return p.startsWith('/settings') ? '/' : null } })
    expect(renderAt('/')).toBe('<main>layout</main>')
    // `<Navigate>` renders nothing on the server; the gate did not render the layout.
    expect(renderAt('/settings/preferences')).toBe('')
    expect(seen).toContain('/settings/preferences')
  })
})

describe('chrome', () => {
  test('helpers answer today\'s behaviour when empty', () => {
    expect(keepFoot('pdf')).toBe(true)
    expect(keepFoot('plan-usage')).toBe(true)
    expect(cloudCopy('footer.history', 'pt')).toBeNull()
    expect(placeLabel('pt')).toBe('nesta máquina')
    expect(placeLabel('en')).toBe('on this machine')
    expect(isPlainChrome('/org')).toBe(false)
    expect(filterExtraWidth()).toBe(0)
  })
  test('helpers follow the slot', () => {
    fillCloudSlot(fake())
    expect(keepFoot('pdf')).toBe(false)
    expect(keepFoot('plan-usage')).toBe(true)
    expect(cloudCopy('footer.history', 'en')).toBe('host:en')
    expect(placeLabel('pt')).toBe('na organização')
    expect(isPlainChrome('/org/people')).toBe(true)
    expect(isPlainChrome('/costs')).toBe(false)
    expect(filterExtraWidth()).toBe(140)
    fillCloudSlot({ filterExtraWidth: 140 })
    expect(filterExtraWidth()).toBe(0)
  })
  test('AsideFoot replaces the account block', () => {
    const w = globalThis as unknown as { window?: unknown }
    const prev = w.window
    w.window = { location: { origin: 'http://localhost' }, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) }
    let local = ''
    try { local = renderToStaticMarkup(<MemoryRouter><AsideFootBlock lang="pt" collapsed={false} /></MemoryRouter>) } finally { w.window = prev }
    expect(local).not.toContain('data-host-foot')
    fillCloudSlot(fake())
    expect(renderToStaticMarkup(<AsideFootBlock lang="en" collapsed />)).toBe('<div data-host-foot="true">en:true</div>')
  })
})

describe('page banner', () => {
  const PageBanner: NonNullable<CloudSlot['PageBanner']> = ({ lang, pathname }) => <div data-host-banner>{lang}:{pathname}</div>

  test('the sanitizer keeps a component and drops anything else', () => {
    expect(sanitizeCloudSlot({ PageBanner }).PageBanner).toBe(PageBanner)
    expect(sanitizeCloudSlot({ PageBanner: 'text' })).toEqual({})
  })
  test('a filled slot draws it with the language and the path', () => {
    expect(fillCloudSlot(fake({ PageBanner }))).toBe(true)
    expect(renderToStaticMarkup(<>{hostPageBanner('en', '/costs')}</>)).toBe('<div data-host-banner="true">en:/costs</div>')
    resetCloudSlotForTests()
    expect(hostPageBanner('en', '/costs')).toBeNull()
  })
  test('the layout asks for it right above the page frame, sessions workspace included', async () => {
    const app = await Bun.file(new URL('../App.tsx', import.meta.url)).text()
    expect(app).toMatch(/\n\s*\{hostPageBanner\(lang === 'pt' \? 'pt' : 'en', location\.pathname\)\}\n\s*<PageRouteFrame /)
  })
  test('the app\'s own Cloud banner is there for the host, with the machine kind', () => {
    const prev = (globalThis as unknown as { window?: unknown }).window
    ;(globalThis as unknown as { window?: unknown }).window = { innerWidth: 1440, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} }
    try {
      const html = renderToStaticMarkup(<Banner kind="machine" tone="#f59e0b" icon={null} title="T." text="body" actions={[]} />)
      expect(html).toContain('data-cloud-banner="machine"')
      expect(html).toContain('body')
    } finally { (globalThis as unknown as { window?: unknown }).window = prev }
  })
})

const root = globalThis as unknown as { window?: unknown }
const had = root.window
afterAll(() => { root.window = had })
const filters: Filters = { dateRange: 'all', customStart: '', customEnd: '', projects: [], models: [], harnesses: [] }
const bar = (width: number) => {
  root.window = { innerWidth: width, matchMedia: () => ({ matches: width < 768, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} }
  try {
    return renderToStaticMarkup(<FiltersBar compact={width < 768} filters={filters} onChange={() => {}} projects={[]} sessionCountByProject={{}} models={[]} harnesses={[]} lang="pt" />)
  } finally { root.window = had }
}

describe('filters bar and session rows', () => {
  test('FilterExtra is drawn in the bar with the bar\'s language', () => {
    expect(bar(1440)).not.toContain('data-host-filter')
    fillCloudSlot(fake())
    expect(bar(1440)).toContain('data-host-filter')
    expect(bar(1440)).toMatch(/data-host-filter="true">pt:false</)
    expect(bar(390)).toContain('data-host-filter')
  })
  const row = { id: 'r1', title: 'T', harness: 'claude', cwd: '/x', project: 'x', state: 'waiting', stateLabel: 'needs you', actionable: true, attachCommand: '', verbs: [] } as never
  test('sessionWhere adds where the row runs to its facts', () => {
    const line = () => renderToStaticMarkup(<SessionLine session={row} selected={false} onOpen={() => {}} lang="en" />)
    expect(line()).not.toContain('data-session-where')
    fillCloudSlot(fake())
    expect(line()).toContain('data-session-where')
    expect(line()).toContain('on m-r1')
  })
})

describe('seal', () => {
  test('a fill after the seal is ignored', () => {
    sealCloudSlot()
    expect(fillCloudSlot(fake())).toBe(false)
    expect(cloudSlot.areas).toBeUndefined()
    expect(APP_AREAS.some(a => a.id === 'x-org')).toBe(false)
  })
})
