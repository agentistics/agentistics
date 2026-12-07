import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'

let root: Root | undefined
let createRoot: typeof import('react-dom/client').createRoot
let Badge: typeof import('./OverdueBadge').OverdueBadge

// 2026-12-06 00:00 in São Paulo.
const NOW = Date.parse('2026-12-06T03:00:00Z')

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  Badge = (await import('./OverdueBadge')).OverdueBadge
})
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; document.body.innerHTML = '' })
afterAll(async () => GlobalRegistrator.unregister())

async function mount(props: { dueDate: string | undefined; status: string; lang: 'pt' | 'en'; dueEstimated?: boolean }) {
  const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(Badge, { ...props, nowMs: NOW })))
  return host
}

test('a late open task shows the overdue badge with its days, in both languages', async () => {
  const en = await mount({ dueDate: '2026-12-03', status: 'in_progress', lang: 'en' })
  expect(en.querySelector('[data-overdue-badge]')?.textContent).toBe('Overdue · 3 d')
  await act(async () => root?.unmount())
  const pt = await mount({ dueDate: '2026-12-03', status: 'todo', lang: 'pt' })
  expect(pt.querySelector('[data-overdue-badge]')?.textContent).toBe('Atrasada · 3 d')
})

test('a passed ESTIMATE says so, in the warning tone; a typed date uses the danger one', async () => {
  const badge = async (dueEstimated: boolean, lang: 'pt' | 'en') => {
    const host = await mount({ dueDate: '2026-12-03', status: 'todo', lang, dueEstimated })
    const el = host.querySelector<HTMLElement>('[data-overdue-badge]')!
    const out = { kind: el.getAttribute('data-overdue-badge'), text: el.textContent, style: el.getAttribute('style') ?? '' }
    await act(async () => root?.unmount())
    return out
  }
  const estimate = await badge(true, 'en')
  expect([estimate.kind, estimate.text]).toEqual(['estimated', 'Estimate passed · 3 d'])
  expect(estimate.style).toContain('--accent-amber')
  expect((await badge(true, 'pt')).text).toBe('Estimativa vencida · 3 d')
  const typed = await badge(false, 'en')
  expect(typed.kind).toBe('late')
  expect(typed.style).toContain('--accent-red')
})

test('no badge once the work is delivered or in review, with no date, or before the day has passed', async () => {
  for (const props of [
    { dueDate: '2026-12-03', status: 'done' }, { dueDate: '2026-12-03', status: 'in_review' },
    { dueDate: undefined, status: 'todo' }, { dueDate: '2026-12-06', status: 'todo' },
  ]) {
    const host = await mount({ ...props, lang: 'en' })
    expect(host.querySelector('[data-overdue-badge]')).toBeNull()
    await act(async () => root?.unmount())
  }
})
