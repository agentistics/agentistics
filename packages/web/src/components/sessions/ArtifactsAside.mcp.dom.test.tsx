import { afterAll, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import { vaultHeaderRefusalText } from '@agentistics/core'
import type { McpAssistant, McpEntry } from '../../lib/mcpPanel'

let createRoot: typeof import('react-dom/client').createRoot
let McpTab: typeof import('./ArtifactsAside').McpTab
const originalFetch = globalThis.fetch
beforeAll(async () => {
  GlobalRegistrator.register({ width: 390, height: 844 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as never
  createRoot = (await import('react-dom/client')).createRoot
  McpTab = (await import('./ArtifactsAside')).McpTab
})
afterAll(async () => { globalThis.fetch = originalFetch; await GlobalRegistrator.unregister() })

const config = (header: string) => JSON.stringify({ url: 'https://example.invalid/mcp', headers: { Authorization: header } })
async function click(el: Element | undefined | null) {
  expect(el).toBeTruthy()
  await act(async () => { (el as HTMLElement).click() })
}
async function type(host: HTMLElement, value: string) {
  const input = host.querySelector('textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

for (const assistant of ['claude', 'opencode', 'hermes'] satisfies McpAssistant[]) {
  for (const lang of ['pt', 'en'] as const) {
    for (const editing of [false, true]) {
      test(`${assistant} ${lang} ${editing ? 'save' : 'add'} gate shows the refusal and disables the real button`, async () => {
        const calls: string[] = []
        globalThis.fetch = (async (url: unknown) => {
          calls.push(String(url))
          return Response.json({ ok: true, names: ['remote'] })
        }) as typeof fetch
        const host = document.createElement('div'); document.body.appendChild(host)
        const root = createRoot(host)
        const entry: McpEntry = { name: 'remote', scope: 'user', transport: 'http', config: config('original'), run: { state: 'remote' } }
        const button = (label: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === label)
        try {
          await act(async () => { root.render(createElement(McpTab, {
            lang, assistant, list: { canWrite: true, servers: editing ? [entry] : [] }, error: null, onChanged() {},
          })) })
          await click(editing ? host.querySelector(`[aria-label="${lang === 'pt' ? 'Editar' : 'Edit'}"]`)
            : button(lang === 'pt' ? 'Adicionar um MCP' : 'Add an MCP'))
          const action = () => button(editing ? (lang === 'pt' ? 'Salvar' : 'Save') : (lang === 'pt' ? 'Adicionar' : 'Add'))!
          await type(host, config('ordinary-header'))
          expect(action().disabled).toBe(false)
          await type(host, config('Bearer vault://test-token'))
          expect(host.textContent).toContain(vaultHeaderRefusalText(lang))
          expect(action().disabled).toBe(true)
          await click(action())
          if (!editing) {
            // Enter/programmatic submission must also be refused, even with the button disabled.
            await act(async () => { host.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })) })
          }
          expect(calls).toEqual([])
          await type(host, config('ordinary-again'))
          expect(host.textContent).not.toContain(vaultHeaderRefusalText(lang))
          expect(action().disabled).toBe(false)
        } finally {
          await act(() => root.unmount()); host.remove()
        }
      })
    }
  }
}
