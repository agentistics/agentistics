// COFRE.M3 r4 · R6 — the `:vault` picker reads the organization / workspace keys AGAIN when its own phase becomes
// `ready` (the personal vault unlocked under it). A read made while locked says nothing, and the list must not stay empty.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import { NO_PLACES, setVaultPlacesSource, type PlacesView, type VaultPlacesSource } from '../../lib/vaultPlaces'

let fetchBefore: typeof fetch
beforeAll(() => {
  GlobalRegistrator.register({ width: 1280, height: 800 })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  delete (window.Element.prototype as unknown as Record<string, unknown>).animate
  window.matchMedia = (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as never
  Object.assign(globalThis, {
    EventSource: class { readyState = 0; addEventListener() {} removeEventListener() {} close() {} },
    WebSocket: class { readyState = 0; addEventListener() {} removeEventListener() {} send() {} close() {} },
  })
  fetchBefore = globalThis.fetch
})
afterAll(async () => {
  globalThis.fetch = fetchBefore; setVaultPlacesSource(null)
  await GlobalRegistrator.unregister(); delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT
})
const tick = async (ms = 0) => { await new Promise(r => setTimeout(r, ms)) }

test('the picker re-reads the remote keys when its phase turns ready: a first read made before the unlock does not stay', async () => {
  let reads = 0
  const key = { id: 'k1', place: 'org', name: 'ORG_KEY_ONE', ref: 'vault://org.one', kind: 'api-key', version: 1, groupId: null, via: [], expiresAt: null, canChange: null }
  // The first read is the one made while the vault is still being opened: nothing. Every later one sees the key.
  const source = { kind: 'machine', load: async (): Promise<PlacesView> => (++reads === 1 ? { ...NO_PLACES, state: 'locked' } : { ...NO_PLACES, state: 'ready', source: 'cloud', keys: [key as never] }) } as unknown as VaultPlacesSource
  setVaultPlacesSource(source)
  globalThis.fetch = (async (input: unknown) => {
    const path = String(typeof input === 'string' ? input : (input as Request).url)
    if (path === '/api/vault') { await tick(20); return Response.json({ state: 'open', wrappers: [], gates: {} }) }
    if (path === '/api/vault/personal') return Response.json({ ok: true, items: [], groups: [] })
    return Response.json({})
  }) as typeof fetch
  const { createRoot } = await import('react-dom/client')
  const { VaultPicker } = await import('./VaultPicker')
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => { root.render(<VaultPicker lang="en" isMobile={false} initial={null} onConfirm={() => {}} onClear={() => {}} onClose={() => {}} />); await tick(120) })
    await act(async () => { await tick(60) })
    expect(reads).toBeGreaterThanOrEqual(2)
    expect(document.body.textContent).toContain('ORG_KEY_ONE')
  } finally {
    try { await act(async () => root.unmount()) } catch { /* the loader cancels its animation on unmount */ }
    host.remove(); setVaultPlacesSource(null)
  }
})
