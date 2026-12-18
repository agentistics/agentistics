import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'

// USO.NOME-DA-CONTA: the row's title is the NAME the owner gave the account; the line under it is the
// plan with its product; an unlabelled account falls back to the assistant's own name; a long name wraps.
let createRoot: typeof import('react-dom/client').createRoot
let PlanUsageRowCells: typeof import('./PlanLimitMeter').PlanUsageRowCells
let accountTitle: typeof import('../lib/planLimits').accountTitle
let planSubline: typeof import('../lib/planLimits').planSubline
let host: HTMLDivElement
let root: Root

beforeAll(async () => {
  GlobalRegistrator.register({ width: 390, height: 844 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  PlanUsageRowCells = (await import('./PlanLimitMeter')).PlanUsageRowCells
  ;({ accountTitle, planSubline } = await import('../lib/planLimits'))
})
afterAll(async () => { await GlobalRegistrator.unregister() })
afterEach(async () => { await act(async () => { root.unmount() }); host.remove() })

async function row(harness: 'claude' | 'codex', label: string | undefined, plan: string | undefined) {
  host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root.render(createElement('div', null, createElement(PlanUsageRowCells, {
      compact: true, harness, name: accountTitle(harness, label), plan: planSubline(harness, plan), limits: null, now: Date.now(), lang: 'pt',
    })))
  })
  return { name: host.querySelector('[data-plan-row-name]') as HTMLElement, plan: host.querySelector('[data-plan-row-plan]') as HTMLElement }
}

test('the account name is the title and the plan type sits below it', async () => {
  const r = await row('claude', 'Nayara', 'Claude Max 5x')
  expect(r.name.textContent).toBe('Nayara')
  expect(r.plan.textContent).toBe('Claude Max 5x')
})

test('a plan without its product gets it: Codex · ChatGPT Plus', async () => {
  const r = await row('codex', 'Principal', 'ChatGPT Plus')
  expect(r.name.textContent).toBe('Principal')
  expect(r.plan.textContent).toBe('Codex · ChatGPT Plus')
})

test('an unlabelled account falls back to the assistant name', async () => {
  const r = await row('claude', undefined, 'Claude Pro')
  expect(r.name.textContent).toBe('Claude Code')
  expect(r.plan.textContent).toBe('Claude Pro')
  expect(accountTitle('claude', 'Claude Code')).toBe('Claude Code')
})

test('a long name wraps instead of being clipped', async () => {
  const r = await row('claude', 'Conta pessoal da Nayara com um nome bem comprido', 'Claude Pro')
  expect(r.name.textContent).toContain('bem comprido')
  expect(r.name.style.overflow).not.toBe('hidden')
  expect(r.name.style.textOverflow).toBe('')
  expect(r.name.style.whiteSpace).not.toBe('nowrap')
})
