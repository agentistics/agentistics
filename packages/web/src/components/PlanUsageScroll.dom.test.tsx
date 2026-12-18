import { afterAll, afterEach, beforeAll, expect, mock, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement as h } from 'react'
import type { Root } from 'react-dom/client'
import { PlanUsageScroll } from './PlanUsageScroll'

let createRoot: typeof import('react-dom/client').createRoot
let root: Root | undefined
beforeAll(async () => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
})
afterEach(async () => { await act(async () => root?.unmount()); document.body.innerHTML = '' })
afterAll(async () => GlobalRegistrator.unregister())

function render() {
  const host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(h(PlanUsageScroll, { lang: 'pt', children: Array.from({ length: 10 }, (_, i) => h('div', { key: i, 'data-plan-scroll-item': true }, `Account ${i}`)) })))
  const el = host.querySelector<HTMLElement>('[data-plan-usage-scroll]')!
  Object.defineProperties(el, { clientHeight: { configurable: true, value: 250 }, scrollHeight: { configurable: true, value: 1000 } })
  for (const item of Array.from(host.querySelectorAll<HTMLElement>('[data-plan-scroll-item]'))) item.getBoundingClientRect = () => ({ height: 96 }) as DOMRect
  act(() => el.dispatchEvent(new Event('scroll', { bubbles: true })))
  return { host, el }
}

const visible = (host: HTMLElement) => host.querySelector<HTMLElement>('button')!.style.visibility

test('overflow shows an accessible arrow; end and no overflow hide it; resize updates it', () => {
  const { host, el } = render()
  expect(host.querySelector('button')?.getAttribute('aria-label')).toBe('Rolar para mais contas')
  expect(visible(host)).toBe('visible')
  el.scrollTop = 750
  act(() => el.dispatchEvent(new Event('scroll', { bubbles: true })))
  expect(visible(host)).toBe('hidden')
  el.scrollTop = 0
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 250 })
  act(() => window.dispatchEvent(new Event('resize')))
  expect(visible(host)).toBe('hidden')
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: 1000 })
  act(() => window.dispatchEvent(new Event('resize')))
  expect(visible(host)).toBe('visible')
})

test('click advances a rounded number of visible items smoothly and caps at the end', () => {
  const { host, el } = render()
  const scroll = mock(() => {})
  el.scrollBy = scroll
  act(() => host.querySelector('button')!.click())
  expect(scroll).toHaveBeenLastCalledWith({ top: 300, behavior: 'smooth' })
  el.scrollTop = 700
  act(() => host.querySelector('button')!.click())
  expect(scroll).toHaveBeenLastCalledWith({ top: 50, behavior: 'smooth' })
})

test('the arrow has its own row: a sibling after the scroll area, never inside or absolute over it', () => {
  const { host, el } = render()
  const button = host.querySelector<HTMLElement>('button')!
  expect(el.contains(button)).toBe(false)
  expect(button.parentElement).toBe(el.parentElement)
  expect(el.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(button.style.position).not.toBe('absolute')
  expect(host.querySelector('[data-plan-scroll-fade]')).toBeNull()
})

test('embedded mode renders no arrow', () => {
  const host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
  act(() => root!.render(h(PlanUsageScroll, { lang: 'en', embedded: true, children: h('div', null, 'x') })))
  expect(host.querySelector('button')).toBeNull()
})
