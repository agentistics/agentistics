// COFRE.M3 r3 — what a static render cannot see, in a real DOM (happy-dom):
//  1. The ⋯ menu of an organization / workspace row is OPENED and its items read: only what the role allows plus
//     "Open in the Cloud", never a copy / view / versions entry (QA mutant Q1).
//  2. The page → LockedPlaces wiring: a LOCKED personal vault on this computer shows the ONE honest line and the
//     unlock — not a list, not the contradictory "your own are still available" (QA mutant Q3).
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import { NO_PLACES, type PlacesView, type RemoteKey, type VaultPlacesSource } from '../../lib/vaultPlaces'
import type { VaultPlaces } from './VaultPlaces'

beforeAll(() => {
  GlobalRegistrator.register({ width: 1280, height: 800 })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  // The loader skips its animation when `animate` is absent (happy-dom rejects a cancelled one, unhandled).
  delete (window.Element.prototype as unknown as Record<string, unknown>).animate
  window.matchMedia = (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as never
  Object.assign(globalThis, {
    EventSource: class { readyState = 0; addEventListener() {} removeEventListener() {} close() {} },
    WebSocket: class { readyState = 0; addEventListener() {} removeEventListener() {} send() {} close() {} },
  })
})
afterAll(async () => { await GlobalRegistrator.unregister(); delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT })
const tick = async (ms = 0) => { await new Promise(r => setTimeout(r, ms)) }

const key = (id: string, place: 'ws' | 'org', canChange: boolean | null = null): RemoteKey =>
  ({ id, place, name: `KEY_${id}`, ref: `vault://${place}.k${id}`, kind: 'api-key', version: 1, groupId: null, via: [], expiresAt: null, canChange })
const placesOf = (view: Partial<PlacesView>): VaultPlaces => ({
  view: { ...NO_PLACES, state: 'ready', source: 'cloud', ...view }, reload: async () => {}, source: { kind: 'cloud' } as VaultPlacesSource,
})

/** Mount `node`, open the first ⋯ menu inside it and return the labels of its items. */
async function openMenu(node: React.ReactElement): Promise<string[]> {
  const { createRoot } = await import('react-dom/client')
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => { root.render(node); await tick() })
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')
    expect(trigger).not.toBeNull()
    expect(host.querySelector('[role="menu"]')).toBeNull() // closed until asked
    await act(async () => { trigger!.click(); await tick() })
    const menu = host.querySelector('[role="menu"]')
    expect(menu).not.toBeNull()
    return Array.from(menu!.querySelectorAll('[role="menuitem"]')).map(i => (i.textContent ?? '').trim())
  } finally {
    await act(async () => root.unmount()); host.remove()
  }
}
const FORBIDDEN = /copy|copiar|view value|ver valor|reveal|versions?|versões|trash|lixeira|import|export|download|baixar/i

test('the ⋯ of a remote row, opened: the machine offers only "Open in the Cloud"', async () => {
  const { RemoteKeyRow } = await import('./VaultPlaces')
  const places = placesOf({ source: 'machine', keys: [key('1', 'org')], cloudUrl: 'https://cloud.test' })
  for (const lang of ['en', 'pt'] as const) {
    const items = await openMenu(<RemoteKeyRow k={key('1', 'org')} lang={lang} isMobile={false} places={places} onAct={() => {}} />)
    expect(items).toEqual([lang === 'en' ? 'Open in the Cloud' : 'Abrir na Cloud'])
  }
})

test('the ⋯ of a remote row, opened, with the role that may change it: change / release / delete — still no copy or view', async () => {
  const { RemoteKeyRow } = await import('./VaultPlaces')
  const places = placesOf({ keys: [key('2', 'ws', true)], can: { wsCreate: true, use: true, orgManage: true, orgRelease: true } })
  const items = await openMenu(<RemoteKeyRow k={key('2', 'ws', true)} lang="en" isMobile={false} places={places} onAct={() => {}} />)
  expect(items.length).toBeGreaterThan(0)
  for (const i of items) expect(i).not.toMatch(FORBIDDEN)
  expect(items).toEqual(['Change value', 'Delete key', 'Release to workspaces'].filter(x => items.includes(x)))
  expect(items).not.toContain('Open in the Cloud')
})

test('the locked VaultPage on this computer: one honest line + the unlock, no list, no contradiction (page → LockedPlaces)', async () => {
  const calls: string[] = []
  const fetchBefore = globalThis.fetch
  const view = { state: 'locked', wrappers: ['keychain'], presence: false, presenceAvailable: ['password'], unlockMethods: [{ id: 'password', advanced: false, gestures: { enroll: 0, unlock: 0 } }],
    recoveryCreatedAt: null, autoLockMinutes: 30, gates: {}, setupCode: { owed: false }, loopback: true, items: [] }
  globalThis.fetch = (async (input: unknown) => {
    const path = String(typeof input === 'string' ? input : (input as Request).url)
    calls.push(path)
    if (path === '/api/vault') return Response.json(view)
    if (path === '/api/vault/personal/places') return Response.json({ ok: true, state: 'locked', keys: [] })
    return Response.json({ ok: false, code: 'locked', sentence: 'locked' }, { status: 403 })
  }) as typeof fetch
  const { createRoot } = await import('react-dom/client')
  const { MemoryRouter, Routes, Route, Outlet } = await import('react-router-dom')
  const VaultPage = (await import('../VaultPage')).default
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/vault']}>
          <Routes><Route element={<Outlet context={{ lang: 'en' }} />}><Route path="/vault" element={<VaultPage />} /></Route></Routes>
        </MemoryRouter>,
      )
      await tick(50)
    })
    await act(async () => { await tick(50) })
    const section = host.querySelector('[data-vault-locked-places="locked"]')
    if (!section) throw new Error(`no locked places; page says: ${(host.textContent ?? "").slice(0, 300)}; calls: ${calls.join(",")}`)
    const text = section!.textContent ?? ''
    expect(text).toContain('need your vault unlocked to reach Agentistics Cloud')
    expect(text).not.toContain('do not need it')
    expect(text).not.toContain('Your own are still available')
    expect(host.textContent).not.toContain('Your own are still available')
    expect(section!.querySelector('[data-vault-places-unlock]')).not.toBeNull() // the existing unlock action
    expect(section!.querySelectorAll('[data-vault-new-remote], [role="menu"], input').length).toBe(0) // no list, no filters
    expect(calls).toContain('/api/vault/personal/places')
  } finally {
    try { await act(async () => root.unmount()) } catch { /* the loader cancels its animation on unmount */ }
    host.remove(); globalThis.fetch = fetchBefore
  }
})

test('r4 · R7: when the locked page opens, it reads the places again (a list from before the unlock is never kept)', async () => {
  const calls: string[] = []
  const fetchBefore = globalThis.fetch
  let open = false
  const locked = { state: 'locked', wrappers: ['keychain'], presence: false, presenceAvailable: ['password'], unlockMethods: [{ id: 'password', advanced: false, gestures: { enroll: 0, unlock: 0 } }],
    recoveryCreatedAt: null, autoLockMinutes: 30, gates: {}, setupCode: { owed: false }, loopback: true, items: [] }
  globalThis.fetch = (async (input: unknown) => {
    const path = String(typeof input === 'string' ? input : (input as Request).url)
    calls.push(path)
    if (path === '/api/vault') return Response.json(open ? { ...locked, state: 'open' } : locked)
    if (path === '/api/vault/personal/places') return Response.json({ ok: true, state: open ? 'cloud' : 'locked', keys: [] })
    if (path === '/api/vault/personal') return Response.json({ ok: true, items: [], groups: [] })
    return Response.json({ ok: false, code: 'locked', sentence: 'locked' }, { status: 403 })
  }) as typeof fetch
  const { createRoot } = await import('react-dom/client')
  const { MemoryRouter, Routes, Route, Outlet } = await import('react-router-dom')
  const VaultPage = (await import('../VaultPage')).default
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/vault']}>
          <Routes><Route element={<Outlet context={{ lang: 'en' }} />}><Route path="/vault" element={<VaultPage />} /></Route></Routes>
        </MemoryRouter>,
      )
      await tick(50)
    })
    await act(async () => { await tick(50) })
    const button = host.querySelector<HTMLButtonElement>('[data-vault-places-unlock]')
    expect(button).not.toBeNull()
    const before = calls.filter(c => c === '/api/vault/personal/places').length
    open = true // the vault is opened elsewhere (the unlock flow); the page then reads the vault again
    await act(async () => { button!.click(); await tick(80) })
    await act(async () => { await tick(80) })
    expect(host.querySelector('[data-vault-locked-places="locked"]')).toBeNull() // the page left the locked state
    expect(calls.filter(c => c === '/api/vault/personal/places').length).toBeGreaterThan(before)
  } finally {
    try { await act(async () => root.unmount()) } catch { /* the loader cancels its animation on unmount */ }
    host.remove(); globalThis.fetch = fetchBefore
  }
})
