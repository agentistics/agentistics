/**
 * Settings → Preferences → Mouse cursor: the switch for the agentistics cursor set.
 *
 * Two things were wrong with the first attempt at this and both are asserted here: picking the other
 * option must make the page DIRTY (the Save button is the only thing that stores it), and the choice
 * must actually reach <html>, because `cursors.css` matches nothing else.
 */
import React, { act } from 'react'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import type { Root } from 'react-dom/client'

let createRoot: typeof import('react-dom/client').createRoot
let PreferencesSettings: typeof import('./PreferencesSettings').default
let RR: typeof import('react-router-dom')
let cursors: typeof import('../../lib/cursors')
const originalFetch = globalThis.fetch
beforeAll(async () => {
  GlobalRegistrator.register({ width: 1440, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  globalThis.fetch = (async () => new Response('{}', { status: 200 })) as unknown as typeof globalThis.fetch
  createRoot = (await import('react-dom/client')).createRoot
  RR = await import('react-router-dom')
  cursors = await import('../../lib/cursors')
  PreferencesSettings = (await import('./PreferencesSettings')).default
})
afterAll(async () => { globalThis.fetch = originalFetch; await GlobalRegistrator.unregister() })

let saved: unknown = null
const ctx = (on: boolean) => ({
  lang: 'pt', theme: 'dark', currency: 'USD', cursors: on,
  cardOrder: ['messages'], cardPrecision: {},
  savePreferences: (d: unknown) => { saved = d },
})

async function mount(on: boolean) {
  const host = document.createElement('div')
  document.body.append(host)
  let root!: Root
  await act(async () => {
    root = createRoot(host)
    root.render(
      <RR.MemoryRouter initialEntries={['/settings']}>
        <RR.Routes>
          <RR.Route element={<RR.Outlet context={ctx(on)} />}>
            <RR.Route path="/settings" element={<PreferencesSettings />} />
          </RR.Route>
        </RR.Routes>
      </RR.MemoryRouter>,
    )
  })
  const btn = (text: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === text)
  return { host, root, btn }
}

describe('Settings → Preferences: the mouse cursor', () => {
  test('both options are offered, and choosing the system one arms Save and stores it', async () => {
    saved = null
    const { host, root, btn } = await mount(true)
    expect(host.textContent).toContain('Cursor do mouse')
    expect(btn('agentistics')).toBeTruthy()

    const save = btn('Salvar')!
    // Nothing touched yet: the page is clean, so Save is inert.
    expect(save.disabled).toBe(true)

    await act(async () => { btn('Do sistema')!.click() })
    expect(save.disabled).toBe(false)          // <- the bug reported: Save stayed dead

    await act(async () => { save.click() })
    expect((saved as { cursors: boolean }).cursors).toBe(false)
    await act(async () => root.unmount())
  })
})

describe('lib/cursors: the flag the stylesheet keys on', () => {
  test('off is written on <html> and remembered for the next first paint', () => {
    const html = document.documentElement
    cursors.applyCursors(true, html)
    expect(html.getAttribute('data-cursors')).toBe('on')
    expect(cursors.readLocalCursors()).toBe(true)

    cursors.applyCursors(false, html)
    expect(html.getAttribute('data-cursors')).toBe('off')   // <- the bug reported: still orange
    expect(cursors.readLocalCursors()).toBe(false)

    cursors.applyCursors(true, html)
  })
})
