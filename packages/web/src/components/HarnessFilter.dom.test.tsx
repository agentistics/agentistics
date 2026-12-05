import { afterAll, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import { NATIVE_HARNESS_ENABLED, NATIVE_HARNESS_ID, surfaceHarnesses } from '@agentistics/core'
import { HarnessFilter } from './HarnessFilter'

let createRoot: typeof import('react-dom/client').createRoot

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1200, height: 800 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
})
afterAll(async () => { await GlobalRegistrator.unregister() })

test('harness filter does not offer the native harness when the engine says it is visible', async () => {
  const harnesses = surfaceHarnesses(true)
  expect(NATIVE_HARNESS_ENABLED).toBe(false)
  expect(harnesses.includes(NATIVE_HARNESS_ID)).toBe(false)

  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(createElement(HarnessFilter, { harnesses, selected: [], onChange: () => {}, lang: 'en' }))
  })
  await act(async () => { (host.querySelector('button') as HTMLButtonElement).click() })

  expect(host.textContent?.includes('Agentistics')).toBe(false)
  expect(host.textContent).toContain('Claude Code')
  await act(async () => { root.unmount() })
})
