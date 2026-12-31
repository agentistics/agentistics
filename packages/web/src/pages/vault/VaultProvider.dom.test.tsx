// COFRE-PROVIDER (contract 1.32) — a `model-api` key says whose it is when it is written, and a legacy one without a
// provider asks for it on its own row. Driven through the real sheets against a FAKE Cloud. The fake HOLDS the account
// step-up open, so each write is proven to finish only after it; and the typed secret is gone after every outcome.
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
const byText = (sel: string, label: string) => Array.from(document.body.querySelectorAll(sel)).find(b => b.textContent?.trim() === label)
async function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  await act(async () => { set.call(input, value); input.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event) })
}
const secretInput = () => $<HTMLInputElement>('input[type="password"]')!
/** Open the provider select and take one option by its label. */
async function choose(label: string) {
  await click($('[data-vault-provider] button'))
  await click(byText('button, [role="option"]', label))
}

interface Write { method: string; path: string; body: Record<string, unknown> }
/**
 * A fake Cloud that refuses every write until the account's step-up is confirmed, and leaves that confirmation to the
 * test: `confirm(true)` is the person confirming, `confirm(false)` cancelling. `log` is the order things happened in.
 */
function fakeCloud(after: { status: number; error: string } | 'network' | null = null, stepUpThrows = false) {
  const writes: Write[] = []
  const log: string[] = []
  let steppedUp = false
  let answer: ((ok: boolean) => void) | null = null
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    writes.push({ method: init?.method ?? 'GET', path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body ?? '{}')) })
    if (!steppedUp) { log.push('refused'); return Response.json({ error: 'stepup_required' }, { status: 403 }) }
    if (after === 'network') throw new Error('offline')
    if (after) { log.push(after.error); return Response.json({ error: after.error }, { status: after.status }) }
    log.push('written')
    return Response.json({ key: {} })
  }) as typeof fetch
  const source = cloudSource({
    base: 'https://c', machineId: 'm', fetch: fetchImpl,
    stepUp: () => {
      log.push('step-up asked')
      if (stepUpThrows) return Promise.reject(new Error('passkey broke'))
      return new Promise<boolean>(resolve => { answer = ok => { steppedUp = ok; log.push(ok ? 'step-up confirmed' : 'step-up cancelled'); resolve(ok) } })
    },
  })
  const confirm = async (ok: boolean) => { expect(answer).not.toBeNull(); await act(async () => { answer!(ok) }); await settle() }
  /** What the sheet told its parent, in the same log. */
  const spies = { onClose: () => { log.push('closed') }, onFlash: (s: string) => { log.push(`flash ${s}`) } }
  return { writes, log, source, confirm, spies }
}
type Fake = ReturnType<typeof fakeCloud>

const key = (over: Partial<RemoteKey> = {}): RemoteKey =>
  ({ id: 'k1', place: 'ws', name: 'MODEL', ref: 'vault://ws.MODEL', kind: 'model-api', version: 4, groupId: null, via: [], expiresAt: null, canChange: true, provider: null, ...over })
const placesOf = (source: VaultPlacesSource, view: Partial<PlacesView> = {}): VaultPlaces => ({
  view: { ...NO_PLACES, state: 'ready', source: 'cloud', can: { wsCreate: true, use: true, orgManage: true, orgRelease: true }, ...view },
  reload: async () => {}, source,
})
const rows = (places: VaultPlaces, lang: 'en' | 'pt' = 'en', onFlash: (s: string) => void = () => {}) =>
  createElement(P.RemoteRows, { lang, isMobile: false, places, filter: { place: 'all', q: '', kind: 'all' }, onFlash })

/** The three writes of a model key, each opened and filled up to the moment before "save". */
const flows = {
  'create': {
    async open(fc: Fake) {
      await mount(createElement(P.CreateRemoteSheet, { lang: 'en', isMobile: false, place: 'ws', places: placesOf(fc.source), ...fc.spies }))
      await click(byText('button', 'API key'))
      await click(byText('button, [role="option"]', 'Model API'))
      await type($<HTMLInputElement>('input[maxlength="120"]')!, 'MODEL')
      await choose('Groq')
    },
    save: '[data-vault-create-save]', done: 'flash New key here',
    write: { method: 'POST', path: '/v1/workspace/vault/keys', body: { name: 'MODEL', kind: 'model-api', value: 'sk-secret', provider: 'groq' } },
  },
  'change value': {
    async open(fc: Fake) {
      await mount(createElement(P.ValueSheet, { lang: 'en', isMobile: false, k: key({ provider: 'mistral' }), places: placesOf(fc.source), ...fc.spies }))
    },
    save: '[data-vault-value-save]', done: 'flash Change value',
    write: { method: 'PUT', path: '/v1/workspace/vault/keys/k1', body: { value: 'sk-secret', expectedVersion: 4, provider: 'mistral' } },
  },
  'set provider': {
    async open(fc: Fake) {
      await mount(createElement(P.ValueSheet, { lang: 'en', isMobile: false, k: key(), places: placesOf(fc.source), ...fc.spies }))
      await choose('OpenAI')
    },
    save: '[data-vault-value-save]', done: 'flash Set provider',
    write: { method: 'PUT', path: '/v1/workspace/vault/keys/k1', body: { value: 'sk-secret', expectedVersion: 4, provider: 'openai' } },
  },
}
/** Nothing typed is left, and the same value cannot be sent again without typing it. */
function expectCleared(save: string) {
  expect(secretInput().value).toBe('')
  expect($(save)!.disabled).toBe(true)
}

for (const [name, flow] of Object.entries(flows)) {
  describe(`${name}: step-up first, and no secret left behind`, () => {
    const submit = async (fc: Fake) => {
      await flow.open(fc)
      await type(secretInput(), 'sk-secret')
      await click($(flow.save))
    }

    test('nothing is done until the step-up is confirmed; then written, closed, cleared', async () => {
      const fc = fakeCloud()
      await submit(fc)
      // Waiting on the person: refused once, nothing closed, nothing said, and the save cannot be pressed twice.
      expect(fc.log).toEqual(['refused', 'step-up asked'])
      expect($(flow.save)!.disabled).toBe(true)
      await fc.confirm(true)
      expect(fc.log).toEqual(['refused', 'step-up asked', 'step-up confirmed', 'written', 'closed', flow.done])
      expect(fc.writes).toEqual([flow.write, flow.write])
      expectCleared(flow.save)
    })

    test('a cancelled step-up writes nothing more, says so, and clears the value', async () => {
      const fc = fakeCloud()
      await submit(fc)
      await fc.confirm(false)
      expect(fc.log).toEqual(['refused', 'step-up asked', 'step-up cancelled'])
      expect(fc.writes.length).toBe(1)
      expect(document.body.textContent).toContain('Confirm it is you')
      expectCleared(flow.save)
    })

    for (const [label, after, sentence] of [
      ['a key of another provider', { status: 409, error: 'provider_mismatch' }, 'looks like another provider’s'],
      ['a Cloud refusal', { status: 500, error: 'boom' }, 'The Cloud did not accept it'],
      ['a lost connection', 'network', 'The Cloud did not accept it'],
    ] as const) {
      test(`${label} is said, nothing closes, and the value is cleared`, async () => {
        const fc = fakeCloud(after)
        await submit(fc)
        await fc.confirm(true)
        expect(fc.log).not.toContain('closed')
        expect(document.body.textContent).toContain(sentence)
        expectCleared(flow.save)
      })
    }

    test('a step-up that throws is a failure too, and the value is cleared', async () => {
      const fc = fakeCloud(null, true)
      await submit(fc)
      expect(fc.log).toEqual(['refused', 'step-up asked'])
      expect(document.body.textContent).toContain('The Cloud did not accept it')
      expectCleared(flow.save)
    })

    test('closing the sheet drops the typed value', async () => {
      const fc = fakeCloud()
      await flow.open(fc)
      await type(secretInput(), 'sk-secret')
      // The spy keeps the sheet mounted, so what it still holds is visible.
      await click(byText('button', 'Cancel'))
      expect(fc.log).toEqual(['closed'])
      expectCleared(flow.save)
    })
  })
}

describe('a legacy model key without a provider', () => {
  test('the row asks for it, in words, and the provider is required', async () => {
    const fc = fakeCloud()
    const flashes: string[] = []
    await mount(rows(placesOf(fc.source, { keys: [key()] }), 'en', s => flashes.push(s)))
    const ask = $('[data-vault-set-provider]')
    expect(ask?.textContent).toContain('Set provider')
    await click(ask)
    expect(document.body.textContent).toContain('Set the provider of “MODEL”')
    expect(document.body.textContent).toContain('paste the key again')
    // A value alone does not enable the write.
    await type(secretInput(), 'sk-pasted-again')
    expect($('[data-vault-value-save]')!.disabled).toBe(true)
    await choose('OpenAI')
    await click($('[data-vault-value-save]'))
    await fc.confirm(true)
    expect(fc.writes.at(-1)!.body).toEqual({ value: 'sk-pasted-again', expectedVersion: 4, provider: 'openai' })
    expect(flashes).toEqual(['Set provider'])
    expect($('[data-vault-value-save]')).toBeNull()
  })

  test('pt-BR: "Definir provedor", and an organization key goes to the organization route', async () => {
    const fc = fakeCloud()
    await mount(rows(placesOf(fc.source, { keys: [key({ place: 'org', canChange: null })] }), 'pt'))
    await click($('[data-vault-set-provider]'))
    expect(document.body.textContent).toContain('cole a chave de novo')
    await choose('Anthropic')
    await type(secretInput(), 'v')
    await click($('[data-vault-value-save]'))
    await fc.confirm(true)
    expect(fc.writes.at(-1)).toEqual({ method: 'PUT', path: '/v1/org/vault/keys/k1', body: { value: 'v', expectedVersion: 4, provider: 'anthropic' } })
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

  test('a new key of another kind asks for no provider', async () => {
    const fc = fakeCloud()
    await mount(createElement(P.CreateRemoteSheet, { lang: 'en', isMobile: false, place: 'ws', places: placesOf(fc.source), ...fc.spies }))
    expect($('[data-vault-provider]')).toBeNull()
  })
})
