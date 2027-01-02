/**
 * The phone's "More" sheet and the host slot. On a phone the aside IS this sheet, so the host's
 * `AsideFoot` is drawn at its top. With an empty slot the sheet is the app's own, pinned by a
 * snapshot taken from the tree before the slot reached it.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'
import type { Root } from 'react-dom/client'
import { fillCloudSlot, resetCloudSlotForTests } from './cloudSlot'

let createRoot: typeof import('react-dom/client').createRoot
let MobileAreaBar: typeof import('../components/nav/MobileAreaBar').MobileAreaBar
let host: HTMLDivElement, root: Root
let oldAct: boolean | undefined

beforeAll(async () => {
  GlobalRegistrator.register({ width: 390, height: 844 })
  oldAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  MobileAreaBar = (await import('../components/nav/MobileAreaBar')).MobileAreaBar
})
beforeEach(() => {
  resetCloudSlotForTests()
  host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => { root.unmount() }); host.remove(); sessionStorage.clear(); resetCloudSlotForTests() })
afterAll(async () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = oldAct
  await GlobalRegistrator.unregister()
})

async function openSheet(lang: 'pt' | 'en') {
  await act(async () => {
    root.render(<MemoryRouter><MobileAreaBar lang={lang} pathname="/usage" onNavigate={() => {}} actions={[]} /></MemoryRouter>)
  })
  const more = document.body.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!
  await act(async () => { more.click() })
  return document.body.querySelector<HTMLElement>('[data-bottom-sheet]')!
}

for (const lang of ['pt', 'en'] as const) {
  test(`no host slot: the phone sheet is unchanged (${lang})`, async () => {
    expect((await openSheet(lang)).outerHTML).toMatchSnapshot()
  })
}

test('the host foot is the first thing in the phone sheet, never collapsed', async () => {
  fillCloudSlot({ AsideFoot: ({ lang, collapsed }: { lang: 'pt' | 'en'; collapsed: boolean }) => <div data-host-foot>{lang}:{String(collapsed)}</div> })
  const sheet = await openSheet('en')
  const foot = sheet.querySelector<HTMLElement>('[data-host-foot]')!
  expect(foot.textContent).toBe('en:false')
  expect(foot.previousElementSibling).toBeNull()
  expect(foot.nextElementSibling).not.toBeNull()
})
