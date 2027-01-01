/** RN.12 · "Send to the Cloud" in the session menu: only once launched, only for Claude Code. */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { setCloudLaunchedForTests } from '../../lib/cloudLaunch'
import type { FleetRow } from '../../lib/fleet'

let createRoot: typeof import('react-dom/client').createRoot
let SessionActions: typeof import('./SessionActions').SessionActions
const realFetch = globalThis.fetch

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  globalThis.fetch = (async () => Response.json(null)) as unknown as typeof fetch
  createRoot = (await import('react-dom/client')).createRoot
  SessionActions = (await import('./SessionActions')).SessionActions
})
afterAll(async () => {
  setCloudLaunchedForTests(null)
  await new Promise(r => setTimeout(r, 50))
  globalThis.fetch = realFetch
  await GlobalRegistrator.unregister()
})

// The Cloud takes only Claude Code sessions from a computer (contract 1.34), though it runs Gemini too.
for (const [launched, harness, shown] of [[true, 'claude', true], [true, 'gemini', false], [true, 'codex', false], [true, 'copilot', false], [false, 'claude', false]] as const) {
  test(`launched=${launched} harness=${harness} → ${shown ? 'offered' : 'absent'}`, async () => {
    setCloudLaunchedForTests(launched)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const row = { id: 'a1', harness, cwd: '/p', title: 't', state: 'waiting', stateLabel: 'w', verbs: [] } as unknown as FleetRow
    await act(async () => { root.render(createElement(MemoryRouter, null,
      createElement(SessionActions, { row, lang: 'pt', inline: true, act: async () => ({ ok: true, message: '' }) }))) })
    expect(document.querySelector('[data-send-to-cloud-item]') !== null).toBe(shown)
    if (!shown) expect(host.textContent).not.toContain('Nuvem')
    await act(async () => root.unmount())
    host.remove()
  })
}
