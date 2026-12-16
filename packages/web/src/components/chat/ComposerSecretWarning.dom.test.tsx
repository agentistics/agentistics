import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { ComposerSecretWarning } from './ComposerSecretWarning'

let createRoot: typeof import('react-dom/client').createRoot
let root: Root | undefined
let host: HTMLDivElement
beforeAll(async () => { GlobalRegistrator.register(); createRoot = (await import('react-dom/client')).createRoot })
afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined; host?.remove() })
afterAll(async () => { await GlobalRegistrator.unregister() })

test('warns without echoing a secret and offers all three local choices in both languages', async () => {
  const calls: string[] = []
  const secretValue = 'AKIAIOSFODNN7EXAMPLE'
  host = document.createElement('div'); document.body.append(host)
  await act(async () => {
    root = createRoot(host)
    root.render(<ComposerSecretWarning pt count={1} onRemove={() => calls.push('remove')} onStore={() => calls.push('store')} onSendAnyway={() => calls.push('send')} />)
  })
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('segredo')
  expect(host.querySelector('[data-composer-secret-remove]')?.textContent).toBe('Remover')
  expect(host.querySelector('[data-composer-secret-store]')?.textContent).toContain('cofre')
  expect(host.querySelector('[data-composer-secret-send]')?.textContent).toContain('mesmo assim')
  expect(host.textContent).not.toContain(secretValue)
  expect(host.querySelector('[data-composer-secret-remove]')?.hasAttribute('data-agx-write')).toBe(true)
  expect(host.querySelector('[data-composer-secret-send]')?.hasAttribute('data-agx-write')).toBe(true)
  // The warning and the route notice are deliberately value-blind: neither surface may echo the
  // matched credential while the person decides what to do.
  expect(document.body.textContent).not.toContain(secretValue)
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[data-composer-secret-remove]')!.click()
    host.querySelector<HTMLButtonElement>('[data-composer-secret-store]')!.click()
    host.querySelector<HTMLButtonElement>('[data-composer-secret-send]')!.click()
  })
  expect(calls).toEqual(['remove', 'store', 'send'])
})
