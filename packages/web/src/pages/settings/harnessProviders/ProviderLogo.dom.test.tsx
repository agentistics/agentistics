import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement as h } from 'react'
import type { Root } from 'react-dom/client'

let createRoot: typeof import('react-dom/client').createRoot
let ProviderLogo: typeof import('./hpParts').ProviderLogo
let root: Root | undefined

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost:48199', settings: { enableImageFileLoading: false } })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;({ createRoot } = await import('react-dom/client'))
  ;({ ProviderLogo } = await import('./hpParts'))
})
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = '' })
afterAll(async () => { await GlobalRegistrator.unregister() })

describe('ProviderLogo', () => {
  for (const status of [404, 429]) {
    test(`a ${status} image failure falls back once and survives 12 remounts without another image request`, async () => {
      const logo = `/api/harness-providers/logo/dom-missing-${status}`
      let requests = 0
      const mount = async () => {
        const container = document.createElement('div')
        document.body.append(container)
        root = createRoot(container)
        await act(async () => root!.render(h(ProviderLogo, { id: `missing-${status}`, name: 'Missing Provider', logo })))
        const img = container.querySelector('img')
        if (img) requests++ // An img with src is the browser's request boundary.
        return { container, img }
      }
      const first = await mount()
      expect(first.img?.getAttribute('src')).toBe(logo)
      // Browsers expose all HTTP image failures through error, without the status code.
      await act(async () => { first.img!.dispatchEvent(new Event('error')) })
      expect(first.container.querySelector('img')).toBeNull()
      expect(first.container.querySelector('[data-hp-logo="mono"]')?.textContent).toBe('MI')
      await act(async () => root!.unmount()); root = undefined
      for (let opening = 0; opening < 12; opening++) {
        const next = await mount()
        expect(next.img).toBeNull()
        expect(next.container.querySelector('[data-hp-logo="mono"]')).not.toBeNull()
        await act(async () => root!.unmount()); root = undefined
      }
      expect(requests).toBe(1)
    })
  }
  test('a different URL still loads after the previous URL failed', async () => {
    const container = document.createElement('div'); document.body.append(container)
    root = createRoot(container)
    await act(async () => root!.render(h(ProviderLogo, { id: 'changed', name: 'Changed', logo: '/failed-changed.svg' })))
    await act(async () => { container.querySelector('img')!.dispatchEvent(new Event('error')) })
    await act(async () => root!.render(h(ProviderLogo, { id: 'changed', name: 'Changed', logo: '/fresh-changed.svg' })))
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/fresh-changed.svg')
  })
})
