// COFRE-PROVIDER (contract 1.32) — a `model-api` key says whose it is when it is written, and a legacy one without a
// provider asks for it on its own row. Driven through the real sheets against a FAKE Cloud, so the bytes on the wire
// and the account step-up are what is asserted.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement, type ReactElement } from 'react'
import { cloudSource, NO_PLACES, type PlacesView, type RemoteKey, type VaultPlacesSource } from '../../lib/vaultPlaces'
import type { VaultPlaces } from './VaultPlaces'

let createRoot: typeof import('react-dom/client').createRoot
let P: typeof import('./VaultPlaces')
let unmounts: (() => Promise<void>)[] = []

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true, writable: true })
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  createRoot = (await import('react-dom/client')).createRoot
  P = await import('./VaultPlaces')
})
afterAll(async () => {
  await new Promise(r => setTimeout(r, 30))
  await GlobalRegistrator.unregister()
  delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT
})
beforeEach(async () => {
  for (const u of unmounts.splice(0)) await u()
  document.body.innerHTML = ''
})

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 20)) })
async function mount(el: ReactElement) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(el) })
  await settle()
  unmounts.push(() => act(async () => root.unmount()))
}
const $ = <T extends Element = HTMLButtonElement>(sel: string) => document.body.querySelector<T>(sel)
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click() }); await settle() }
async function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await act(async () => { set.call(input, value); input.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event) })
}
const secretInput = () => $<HTMLInputElement>('input[type="password"]')!
/** Open the provider select and take one option by its label. */
async function choose(label: string) {
  await click($('[data-vault-provider] button'))
  await click(Array.from(document.body.querySelectorAll('button, [role="option"]')).find(b => b.textContent?.trim() === label))
}

interface Write { method: string; path: string; body: Record<string, unknown> }
/** A fake Cloud that asks for the account's step-up on the first write. */
function fakeCloud(refusal?: { status: number; error: string }) {
  const writes: Write[] = []
  const ups: number[] = []
  let steppedUp = false
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    writes.push({ method: init?.method ?? 'GET', path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body ?? '{}')) })
    if (!steppedUp) return Response.json({ error: 'stepup_required' }, { status: 403 })
    if (refusal) return Response.json({ error: refusal.error }, { status: refusal.status })
    return Response.json({ key: {} })
  }) as typeof fetch
  const source = cloudSource({ base: 'https://c', machineId: 'm', fetch: fetchImpl, stepUp: async () => { ups.push(1); steppedUp = true; return true } })
  return { writes, ups, source }
}

const key = (over: Partial<RemoteKey> = {}): RemoteKey =>
  ({ id: 'k1', place: 'ws', name: 'MODEL', ref: 'vault://ws.MODEL', kind: 'model-api', version: 4, groupId: null, via: [], expiresAt: null, canChange: true, provider: null, ...over })
const placesOf = (source: VaultPlacesSource, view: Partial<PlacesView> = {}): VaultPlaces => ({
  view: { ...NO_PLACES, state: 'ready', source: 'cloud', can: { wsCreate: true, use: true, orgManage: true, orgRelease: true }, ...view },
  reload: async () => {}, source,
})
const rows = (places: VaultPlaces, lang: 'en' | 'pt' = 'en') =>
  createElement(P.RemoteRows, { lang, isMobile: false, places, filter: { place: 'all', q: '', kind: 'all' }, onFlash: () => {} })

describe('a legacy model key without a provider', () => {
  test('the row asks for it; picking it and pasting the value writes {value, expectedVersion, provider} under step-up', async () => {
    const fc = fakeCloud()
    await mount(rows(placesOf(fc.source, { keys: [key()] })))
    const ask = $('[data-vault-set-provider]')
    expect(ask?.textContent).toContain('Set provider')
    await click(ask)
    expect(document.body.textContent).toContain('Set the provider of “MODEL”')
    expect(document.body.textContent).toContain('paste the key again')
    // The provider is required: a value alone does not enable the write.
    await type(secretInput(), 'sk-pasted-again')
    expect($('[data-vault-value-save]')!.disabled).toBe(true)
    await choose('OpenAI')
    expect($('[data-vault-value-save]')!.disabled).toBe(false)
    await click($('[data-vault-value-save]'))
    const put = { method: 'PUT', path: '/v1/workspace/vault/keys/k1', body: { value: 'sk-pasted-again', expectedVersion: 4, provider: 'openai' } }
    // Refused for the step-up, raised once, sent again.
    expect(fc.ups.length).toBe(1)
    expect(fc.writes).toEqual([put, put])
  })

  test('pt-BR: "Definir provedor", and an organization key goes to the organization route', async () => {
    const fc = fakeCloud()
    await mount(rows(placesOf(fc.source, { keys: [key({ place: 'org', canChange: null })] }), 'pt'))
    await click($('[data-vault-set-provider]'))
    expect(document.body.textContent).toContain('cole a chave de novo')
    await choose('Anthropic')
    await type(secretInput(), 'v')
    await click($('[data-vault-value-save]'))
    expect(fc.writes.at(-1)).toEqual({ method: 'PUT', path: '/v1/org/vault/keys/k1', body: { value: 'v', expectedVersion: 4, provider: 'anthropic' } })
  })

  test('a key of another provider is said as such, and nothing closes', async () => {
    const fc = fakeCloud({ status: 409, error: 'provider_mismatch' })
    await mount(rows(placesOf(fc.source, { keys: [key()] })))
    await click($('[data-vault-set-provider]'))
    await choose('Gemini')
    await type(secretInput(), 'sk-ant-x')
    await click($('[data-vault-value-save]'))
    expect(document.body.textContent).toContain('looks like another provider’s')
    expect($('[data-vault-value-save]')).toBeTruthy()
  })

  test('not offered for a key that has one, one the source does not state, or another kind', async () => {
    const fc = fakeCloud()
    await mount(rows(placesOf(fc.source, { keys: [key({ id: 'a', provider: 'xai' }), key({ id: 'b', provider: undefined }), key({ id: 'c', kind: 'api-key' })] })))
    expect($('[data-vault-set-provider]')).toBeNull()
    expect(document.body.textContent).toContain('xAI')
  })

  test('somebody who may not change it sees it disabled, with the reason', async () => {
    const fc = fakeCloud()
    await mount(rows(placesOf(fc.source, { keys: [key({ canChange: false })] })))
    expect($('[data-vault-set-provider]')!.disabled).toBe(true)
    expect($('[data-vault-set-provider]')!.getAttribute('title')).toContain('Only who created it')
  })
})

describe('new and changed model keys carry the provider', () => {
  const create = (places: VaultPlaces) => createElement(P.CreateRemoteSheet, { lang: 'en', isMobile: false, place: 'ws', places, onClose: () => {}, onFlash: () => {} })

  test('create: Model API asks for the provider and sends it', async () => {
    const fc = fakeCloud()
    await mount(create(placesOf(fc.source)))
    expect($('[data-vault-provider]')).toBeNull() // the default kind is not a model key
    await click(Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === 'API key'))
    await click(Array.from(document.body.querySelectorAll('button, [role="option"]')).find(b => b.textContent?.trim() === 'Model API'))
    await type($<HTMLInputElement>('input[maxlength="120"]')!, 'MODEL')
    await type(secretInput(), 'v')
    expect($('[data-vault-create-save]')!.disabled).toBe(true)
    await choose('Groq')
    await click($('[data-vault-create-save]'))
    expect(fc.writes.at(-1)).toEqual({ method: 'POST', path: '/v1/workspace/vault/keys', body: { name: 'MODEL', kind: 'model-api', value: 'v', provider: 'groq' } })
  })

  test('change value of a model key: the stored provider is preselected and sent', async () => {
    const fc = fakeCloud()
    await mount(rows(placesOf(fc.source, { keys: [key({ provider: 'mistral' })] })))
    await click($('button[aria-haspopup="menu"]'))
    await click(Array.from(document.body.querySelectorAll('[role="menuitem"]')).find(i => i.textContent?.trim() === 'Change value'))
    expect($('[data-vault-provider]')!.textContent).toContain('Mistral')
    await type(secretInput(), 'v2')
    await click($('[data-vault-value-save]'))
    expect(fc.writes.at(-1)!.body).toEqual({ value: 'v2', expectedVersion: 4, provider: 'mistral' })
  })
})
