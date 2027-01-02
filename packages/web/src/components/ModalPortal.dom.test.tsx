/**
 * MODAL.HEADER-POR-CIMA — the owner's print (01/01): with "Instalar Hermes?" open, the session tabs and
 * header stayed lit above the scrim. The dialog was opened from the left aside (a stacking context at
 * z 200, under the top bar's 300), so its own z never counted. happy-dom computes no paint order, so the
 * z-order is asserted where it is decided: which box on <body> the modal ends up in, and its z.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, type ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import { ASIDE_Z, NAY_FAB_Z, TOPBAR_Z, PANEL_FULLSCREEN_Z } from '../lib/zLayers'

let createRoot: typeof import('react-dom/client').createRoot
let M: typeof import('./ModalPortal')
let ConfirmModal: typeof import('../pages/settings/primitives').ConfirmModal
let TopBar: typeof import('./nav/TopBar').TopBar
let host: HTMLDivElement
let root: Root

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 800 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  globalThis.ResizeObserver ??= class { observe() {} disconnect() {} unobserve() {} } as never
  createRoot = (await import('react-dom/client')).createRoot
  M = await import('./ModalPortal')
  ;({ ConfirmModal } = await import('../pages/settings/primitives'))
  ;({ TopBar } = await import('./nav/TopBar'))
})
afterAll(async () => { await GlobalRegistrator.unregister() })
afterEach(async () => { await act(async () => { root.unmount() }); host.remove() })

async function show(node: ReactNode) {
  host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(node) })
}
const dialog = (title: string) => <ConfirmModal open title={title} message="" confirmLabel="ok" cancelLabel="no" onConfirm={() => {}} onCancel={() => {}} />
const layerOf = (el: Element) => el.closest<HTMLElement>(`[${M.MODAL_LAYER_ATTR}]`)!
const titled = (text: string) => Array.from(document.querySelectorAll('[role="dialog"]')).find(d => d.textContent!.includes(text))!
const z = (el: Element) => Number(layerOf(el).style.zIndex)

describe('a modal covers the whole app, wherever it was opened from', () => {
  test('opened inside the aside (z 200) it leaves it and sits above the top bar, the panels and the Nay button', async () => {
    await show(<>
      <TopBar height={40} asideWidth={200} above={<div data-session-tabs>tabs</div>} aboveHeight={40} trailing={<div data-session-header>header</div>} />
      <aside style={{ position: 'fixed', zIndex: ASIDE_Z }}>
        <M.ModalPortal z={400}>
          <div role="dialog" aria-modal="true" style={{ position: 'fixed', inset: 0 }}>Nova sessão{dialog('Instalar Hermes?')}</div>
        </M.ModalPortal>
      </aside>
    </>)
    for (const title of ['Nova sessão', 'Instalar Hermes?']) {
      const layer = layerOf(titled(title))
      expect(layer.parentElement).toBe(document.body)
      expect(layer.style.position).toBe('fixed')
      for (const under of [TOPBAR_Z, PANEL_FULLSCREEN_Z, NAY_FAB_Z]) expect(z(titled(title))).toBeGreaterThan(under)
      // The header and the tabs are outside the layer: its backdrop is what a press on them hits.
      expect(layer.contains(document.querySelector('[data-session-header]'))).toBe(false)
      expect(layer.contains(document.querySelector('[data-session-tabs]'))).toBe(false)
    }
    const inner = Array.from(document.querySelectorAll('[role="dialog"]')).find(d => d.getAttribute('aria-labelledby'))!
    expect((inner.parentElement as HTMLElement).style.inset).toBe('0')
  })

  test('a modal opened from a higher modal is above it, even when it asks for less', async () => {
    await show(<M.ModalPortal z={3000}>
      <div>parent<M.ModalPortal z={500}><div role="dialog">lightbox</div></M.ModalPortal></div>
    </M.ModalPortal>)
    const child = titled('lightbox')
    const parent = document.querySelector(`[${M.MODAL_LAYER_ATTR}="3000"]`)!
    expect(z(child)).toBeGreaterThan(3000)
    expect(layerOf(child)).not.toBe(parent)
  })

  test('a tier under the dialog floor is lifted to it', async () => {
    await show(<M.ModalPortal z={200}><div role="dialog">low</div></M.ModalPortal>)
    expect(z(titled('low'))).toBeGreaterThan(TOPBAR_Z)
  })

  test('a press in a modal is not "outside" for what is under it, and stays "outside" for what is inside it', async () => {
    await show(<><div data-under /><M.ModalPortal><div data-inside><button>in</button></div></M.ModalPortal></>)
    const button = document.querySelector('[data-inside] button')!
    expect(M.inModalLayerAbove(button, document.querySelector('[data-under]'))).toBe(true)
    expect(M.inModalLayerAbove(button, document.querySelector('[data-inside]'))).toBe(false)
    expect(M.inModalLayerAbove(document.body, null)).toBe(false)
  })
})
