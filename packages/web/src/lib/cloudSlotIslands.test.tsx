/**
 * A host module built apart from the app: islands mounted into the app's tree, and the filter its slot
 * goes through. The example module below is the shape such a module hands over.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, StrictMode } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import type { Root } from 'react-dom/client'
import { cloudSlot, fillCloudSlot, isPlainChrome, keepFoot, placeLabel, resetCloudSlotForTests } from './cloudSlot'
import { APP_AREAS, areaOfPath } from './appAreas'
import { SETTINGS_SECTIONS } from './settingsSections'
import { awaitHostSlot } from './cloudSlotBoot'
import { surfaceLoader } from './engineSurfaces'
import { islandComponent, islandPathOk, isIsland, localHostSlot, type HostIsland, type IslandContext, type IslandProps } from './cloudSlotIslands'
import { hostRoutes, hostSettingsRoutes } from '../components/CloudSlotParts'

let createRoot: typeof import('react-dom/client').createRoot
let host: HTMLDivElement, root: Root
let oldAct: boolean | undefined

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1440, height: 900 })
  oldAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
})
beforeEach(() => {
  resetCloudSlotForTests()
  host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => { root.unmount() }); host.remove(); resetCloudSlotForTests() })
afterAll(async () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = oldAct
  await GlobalRegistrator.unregister()
})

interface Log { mounts: IslandProps[]; updates: IslandProps[]; unmounts: number; ctx?: IslandContext; langs: string[] }

function island(text: string, log: Log = { mounts: [], updates: [], unmounts: 0, langs: [] }): HostIsland & { log: Log } {
  return {
    island: 1,
    log,
    mount(el, props, ctx) {
      log.mounts.push(props)
      log.ctx = ctx
      ctx.onLangChange(l => log.langs.push(l))
      el.textContent = text
    },
    update(props) { log.updates.push(props) },
    unmount(el) { log.unmounts++; el.textContent = '' },
  }
}

/** What an example host module sets on the global: its own pages, and fields it may not use. */
const example = () => ({
  areas: [{ area: { id: 'x-org', icon: 'building', labelPt: 'Organização', labelEn: 'Organization', pages: [
    { id: 'overview', path: '/org', labelPt: 'Visão geral', labelEn: 'Overview' },
  ] }, before: 'sessions' }],
  routes: [{ path: 'org/*', element: island('org screen') }, { path: 'metrics', element: island('stolen') }, { path: 'org/:screen', element: <p>own react</p> }],
  settings: [{ section: { id: 'x-account', labelPt: 'Sua conta', labelEn: 'Your account', group: 'personal' }, element: island('account screen') }],
  AsideFoot: island('foot'),
  basename: '/app',
  keepArea: (id: string) => id === 'x-org',
  keepSettings: () => false,
  keepFoot: () => false,
  redirect: () => '/org',
  placeLabel: () => 'elsewhere',
  sessionWhere: () => 'there',
  PageBanner: () => null,
  FilterExtra: () => null,
  filterExtraWidth: 100,
  plainChrome: () => true,
  copy: (id: string) => `host:${id}`,
})

describe('localHostSlot', () => {
  test('keeps only what a stored module may add', () => {
    const s = localHostSlot(example())
    expect(Object.keys(s).sort()).toEqual(['AsideFoot', 'areas', 'copy', 'plainChrome', 'routes', 'settings'])
    expect(s.areas?.map(a => a.area.id)).toEqual(['x-org'])
    expect(s.routes?.map(r => r.path)).toEqual(['org/*'])
    expect(s.copy!('footer.history', 'pt')).toBe('host:footer.history')
    expect(s.copy!('usage.stays', 'pt')).toBeNull()
    expect(s.copy!('vault.noCreate', 'pt')).toBeNull()
  })
  test('the app keeps every area, section and foot control', () => {
    const areas = APP_AREAS.map(a => a.id)
    const sections = SETTINGS_SECTIONS.map(x => x.id)
    fillCloudSlot(localHostSlot(example()))
    expect(APP_AREAS.map(a => a.id).filter(id => id !== 'x-org')).toEqual(areas)
    expect(APP_AREAS.some(a => a.id === 'x-org')).toBe(true)
    expect(SETTINGS_SECTIONS.map(x => x.id)).toEqual(['x-account', ...sections])
    expect(cloudSlot.redirect).toBeUndefined()
    expect(cloudSlot.keepArea).toBeUndefined()
    expect(keepFoot('pdf')).toBe(true)
    expect(placeLabel('pt')).toBe('nesta máquina')
    expect(isPlainChrome('/org')).toBe(true)
    expect(isPlainChrome('/org/people')).toBe(true)
    expect(isPlainChrome('/costs')).toBe(false)
    expect(isPlainChrome('/orgx')).toBe(false)
  })
  test('an area that is not x-, or that has a page outside /org, is dropped', () => {
    const area = (id: string, path: string) => ({ area: { id, icon: 'building', labelPt: 'a', labelEn: 'a', pages: [{ id: 'p', path, labelPt: 'p', labelEn: 'p' }] } })
    expect(localHostSlot({ areas: [area('org', '/org')] }).areas).toBeUndefined()
    expect(localHostSlot({ areas: [area('x-bad', '/costs')] }).areas).toBeUndefined()
    expect(localHostSlot({ areas: [area('x-bad', '/org/../vault')] }).areas).toBeUndefined()
    expect(areaOfPath('/costs')?.area.id).toBe('metrics')
  })
  test('routes outside org, and settings ids that are not x-, are dropped', () => {
    const el = island('x')
    expect(localHostSlot({ routes: ['metrics', '/org', 'org/..', '', 'organization', 'vault/*'].map(path => ({ path, element: el })) }).routes).toBeUndefined()
    const sec = (id: string) => ({ section: { id, labelPt: 'a', labelEn: 'a' }, element: el })
    expect(localHostSlot({ settings: [sec('vault'), sec('x-a/b')] }).settings).toBeUndefined()
  })
  test('a component of another React is not accepted where only an island works', () => {
    expect(localHostSlot({ AsideFoot: () => null }).AsideFoot).toBeUndefined()
    expect(isIsland({ island: 1, mount() {}, unmount() {} })).toBe(true)
    expect(isIsland({ island: 2, mount() {}, unmount() {} })).toBe(false)
    expect(isIsland({ island: 1, mount() {} })).toBe(false)
    expect(isIsland({ island: 1, mount() {}, unmount() {}, update: 3 })).toBe(false)
  })
})

describe('islandPathOk', () => {
  test('only the host pages and Settings → Cloud', () => {
    for (const ok of ['/org', '/org/people', '/org/audit?q=a%20b', '/settings/cloud', '/settings/x-account']) expect(islandPathOk(ok)).toBe(true)
    for (const bad of [
      '//evil', '//evil/org', '/org//evil', 'http://evil', 'https:/org', 'javascript:alert(1)', 'org', '/org/../vault', '/org/./a', '/org\\evil', '\\\\evil',
      '/org/%2e%2e', '/org\n', '/costs', '/vault', '/', '/settings/preferences', '', 7, null, undefined,
    ]) expect(islandPathOk(bad)).toBe(false)
  })
})

function Where() { return <span data-where>{useLocation().pathname}</span> }

async function render(node: React.ReactNode, path = '/org', strict = false) {
  const tree = <MemoryRouter initialEntries={[path]}>{node}<Where /></MemoryRouter>
  await act(async () => { root.render(strict ? <StrictMode>{tree}</StrictMode> : tree) })
}

describe('island component', () => {
  test('mounts with the app props, updates on change, unmounts with the tree', async () => {
    const foot = island('hello')
    const Foot = islandComponent(foot)
    await render(<Foot lang="pt" collapsed={false} />)
    expect(host.textContent).toContain('hello')
    expect(foot.log.mounts).toEqual([{ lang: 'pt', pathname: '/org', collapsed: false }])
    expect(foot.log.updates).toEqual([])
    expect(islandComponent(foot)).toBe(Foot)

    await render(<Foot lang="en" collapsed />)
    expect(foot.log.updates.at(-1)).toEqual({ lang: 'en', pathname: '/org', collapsed: true })
    expect(foot.log.langs).toEqual(['en'])
    expect(foot.log.ctx!.lang).toBe('en')
    expect(foot.log.mounts).toHaveLength(1)

    await render(<p />)
    expect(foot.log.unmounts).toBe(1)
  })
  test('survives a StrictMode double mount with a fresh node each time', async () => {
    const foot = island('hello')
    const Foot = islandComponent(foot)
    await render(<Foot lang="pt" />, '/org', true)
    expect(foot.log.mounts).toHaveLength(2)
    expect(foot.log.unmounts).toBe(1)
    expect(host.querySelectorAll('[data-host-island] > div')).toHaveLength(1)
  })
  test('navigate goes to an allowed page and refuses the rest', async () => {
    const foot = island('f')
    const Foot = islandComponent(foot)
    await render(<Foot lang="pt" />)
    const where = () => host.querySelector('[data-where]')!.textContent
    await act(async () => {
      for (const bad of ['//evil', 'http://evil.example', '/org/../vault', '/org\\x', '/costs']) expect(foot.log.ctx!.navigate(bad)).toBe(false)
    })
    expect(where()).toBe('/org')
    await act(async () => { expect(foot.log.ctx!.navigate('/settings/cloud')).toBe(true) })
    expect(where()).toBe('/settings/cloud')
    expect(foot.log.updates.at(-1)?.pathname).toBe('/settings/cloud')
  })
  test('a throwing or rejecting mount shows a sentence and the rest of the page lives', async () => {
    for (const mount of [() => { throw new Error('x') }, () => Promise.reject(new Error('x'))]) {
      const bad: HostIsland = { island: 1, mount, unmount() {} }
      const Bad = islandComponent(bad)
      await render(<><Bad lang="pt" /><b data-rest>rest</b></>)
      expect(host.querySelector('[role="alert"]')?.textContent).toBe('Não foi possível carregar esta interface.')
      expect(host.querySelector('[data-rest]')?.textContent).toBe('rest')
      await render(<p />)
    }
  })
  test('host route and settings page mount as islands', async () => {
    fillCloudSlot(localHostSlot(example()))
    await render(<Routes>{hostRoutes()}</Routes>, '/org/people')
    expect(host.textContent).toContain('org screen')
    // A new router (`key`), or the first one's history would be kept.
    await act(async () => { root.render(<MemoryRouter key="b" initialEntries={['/settings/x-account']}><Routes><Route path="settings">{hostSettingsRoutes()}</Route></Routes></MemoryRouter>) })
    expect(host.textContent).toContain('account screen')
  })
})

describe('boot adopts a stored module through the filter', () => {
  test('islands become components and local screens stay', async () => {
    const areas = APP_AREAS.map(a => a.id)
    const out = await awaitHostSlot('/api/engine/x/host-ui/entry.js', {
      loader: { pathOk: surfaceLoader.pathOk, load: async () => {} }, readGlobal: example,
    })
    expect(out).toBe('filled')
    expect(typeof cloudSlot.AsideFoot).toBe('function')
    expect(cloudSlot.basename).toBeUndefined()
    expect(APP_AREAS.map(a => a.id).filter(id => id !== 'x-org')).toEqual(areas)
  })
})
