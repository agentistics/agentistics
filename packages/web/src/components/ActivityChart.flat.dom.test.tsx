import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'

// The owner's rule: no gradients, fills included. And the axis dates are written in the UI's language.

// react-dom and recharts are imported AFTER the DOM is registered.
let createRoot: typeof import('react-dom/client').createRoot
let ActivityChart: typeof import('./ActivityChart').ActivityChart
let root: Root | undefined
let rect: typeof Element.prototype.getBoundingClientRect

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // happy-dom has no layout, and recharts draws nothing into a box without a size.
  rect = Element.prototype.getBoundingClientRect
  // The span recharts measures tick labels with gets a text-sized box, or every label collides and only one is drawn.
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const [width, height] = this.id === 'recharts_measurement_span' ? [32, 12] : [600, 220]
    return { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0, toJSON() {} } as DOMRect
  }
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  createRoot = (await import('react-dom/client')).createRoot
  ActivityChart = (await import('./ActivityChart')).ActivityChart
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
})
afterAll(async () => {
  Element.prototype.getBoundingClientRect = rect
  await GlobalRegistrator.unregister()
})

const data = [
  { date: '2026-11-30', value: 3, sessions: 1, tools: 2 },
  { date: '2026-12-01', value: 5, sessions: 2, tools: 4 },
  { date: '2026-12-02', value: 2, sessions: 1, tools: 1 },
]

async function render(props: { lang?: 'pt' | 'en'; forcedOverlay?: boolean }) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<ActivityChart data={data} {...props} />))
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  return host
}

const areas = (host: HTMLElement) => Array.from(host.querySelectorAll('.recharts-area-area'))

describe('ActivityChart', () => {
  for (const overlay of [false, true]) test(`${overlay ? 'overlaid' : 'single'} areas are flat fills, with no gradient anywhere`, async () => {
    const host = await render({ forcedOverlay: overlay })
    expect(areas(host).length).toBe(overlay ? 3 : 1)
    expect(host.innerHTML.toLowerCase()).not.toContain('gradient')
    for (const a of areas(host)) {
      expect(a.getAttribute('fill')).toStartWith('#')
      expect(Number(a.getAttribute('fill-opacity'))).toBeLessThanOrEqual(0.14)
    }
  })

  test('PT dates read "30 nov"', async () => {
    const text = (await render({ lang: 'pt' })).textContent ?? ''
    expect(text).toContain('30 nov')
    expect(text).not.toContain('Nov 30')
  })

  test('EN dates read "Nov 30", also when no language is given', async () => {
    for (const lang of ['en', undefined] as const) {
      const text = (await render({ lang })).textContent ?? ''
      expect(text).toContain('Nov 30')
      await act(async () => root?.unmount())
      root = undefined
      document.body.innerHTML = ''
    }
  })
})
