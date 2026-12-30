/** Which screen the app shows when it is opened, reloaded or reached with Back, with the Home switch on and off. */
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'

let createRoot: typeof import('react-dom/client').createRoot
let Router: typeof import('react-router-dom')
let store: typeof import('./appFlags').homeScreenStore
let root: Root | undefined
let go: (to: string) => void = () => {}
let visit = 0

beforeAll(async () => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.fetch = (async () => new Response('{}')) as unknown as typeof fetch
  createRoot = (await import('react-dom/client')).createRoot
  Router = await import('react-router-dom')
  store = (await import('./appFlags')).homeScreenStore
})
const realFetch = globalThis.fetch
const realEntries = performance.getEntriesByType
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  Object.defineProperty(performance, 'getEntriesByType', { configurable: true, writable: true, value: realEntries })
})
afterAll(async () => { store.set(false); globalThis.fetch = realFetch; await GlobalRegistrator.unregister() })

/** One page load. The rule remembers "already landed" per load, so each one gets a fresh module. */
async function load(how: 'navigate' | 'reload' | 'back_forward', path: string, on = true) {
  store.set(on)
  Object.defineProperty(performance, 'getEntriesByType', { configurable: true, writable: true, value: () => [{ type: how }] })
  const fresh = `./homeScreen.ts?visit=${++visit}`
  const { useHomeLanding } = await import(fresh) as typeof import('./homeScreen')
  const App = () => {
    const at = Router.useLocation().pathname
    go = Router.useNavigate()
    useHomeLanding(at)
    return <i>{at}</i>
  }
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<Router.MemoryRouter initialEntries={[path]}><App /></Router.MemoryRouter>))
  return () => host.textContent
}

test('opening the app lands on Home; the Overview entry pressed later stays on the Overview', async () => {
  const at = await load('navigate', '/')
  expect(at()).toBe('/home')
  await act(async () => go('/'))
  expect(at()).toBe('/')
})

test('a reload and Back keep the page the person was on', async () => {
  expect((await load('reload', '/'))()).toBe('/')
  await act(async () => root?.unmount())
  expect((await load('back_forward', '/'))()).toBe('/')
})

test('opening another page stays there, and going to the Overview from it is not an opening', async () => {
  const at = await load('navigate', '/costs')
  expect(at()).toBe('/costs')
  await act(async () => go('/'))
  expect(at()).toBe('/')
})

test('switch off: the app opens on the Overview', async () => {
  expect((await load('navigate', '/', false))()).toBe('/')
})

test('the switch answered by the server after the first paint still lands on Home', async () => {
  const at = await load('navigate', '/', false)
  await act(async () => store.set(true))
  expect(at()).toBe('/home')
})

test('the app applies the rule to its own location', async () => {
  expect(await Bun.file(new URL('../App.tsx', import.meta.url)).text()).toMatch(/^\s*useHomeLanding\(location\.pathname\)$/m)
})
