import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'

let createRoot: typeof import('react-dom/client').createRoot
let HarnessInstallDialog: typeof import('./HarnessInstallDialog').HarnessInstallDialog
const realFetch = globalThis.fetch
let oldAct: boolean | undefined
let authReady = false
let loginCalls: string[] = []
let accountSignInStore: typeof import('../lib/accountSignIn').accountSignInStore
let providerConnectStore: typeof import('../lib/accountSignIn').providerConnectStore

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900 })
  oldAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  HarnessInstallDialog = (await import('./HarnessInstallDialog')).HarnessInstallDialog
  ;({ accountSignInStore, providerConnectStore } = await import('../lib/accountSignIn'))
})
afterAll(async () => { await new Promise(r => setTimeout(r, 50)); globalThis.fetch = realFetch; (globalThis as any).IS_REACT_ACT_ENVIRONMENT = oldAct; await GlobalRegistrator.unregister() })
beforeEach(() => {
  loginCalls = []
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    if (url.includes('/install')) return new Response('data: {"type":"progress","message":"Verificando a versão…"}\n\ndata: {"type":"done","version":"1.0"}\n\n')
    if (url.startsWith('/api/chat-harnesses')) return Response.json([{ id: 'codex', label: 'Codex', installed: true, authReady, ready: authReady, models: [], defaultModel: '', setup: {} }])
    if (url.startsWith('/api/fleet')) { loginCalls.push(url + (init?.body ?? '')); return Response.json({ ok: true, id: 's1' }) }
    return Response.json(null)
  }) as unknown as typeof fetch
})

async function install(lang: 'pt' | 'en', signed: string[], closed: string[]) {
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host)
  await act(async () => { root.render(<HarnessInstallDialog target={{ id: 'codex', label: 'Codex' }} pt={lang === 'pt'} onClose={() => closed.push('x')} onDone={() => {}} onSignIn={() => signed.push('sign-in')} />) })
  const button = (label: string) => Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === label)
  await act(async () => button(lang === 'pt' ? 'Instalar' : 'Install')!.click())
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  return { host, button, cleanup: async () => { await act(async () => root.unmount()); host.remove() } }
}

for (const lang of ['pt', 'en'] as const) {
  test(`CONTAS.LOGIN r4: "Sign in now" asks for the account sign-in dialog and never starts a session (${lang})`, async () => {
    authReady = false
    const signed: string[] = []; const closed: string[] = []
    const { button, cleanup } = await install(lang, signed, closed)
    expect(button(lang === 'pt' ? 'Depois' : 'Later')).toBeTruthy()
    await act(async () => button(lang === 'pt' ? 'Entrar agora' : 'Sign in now')!.click())
    expect(loginCalls).toEqual([])
    expect(accountSignInStore.get()?.harness).toBe('codex')
    expect(signed).toEqual(['sign-in']); expect(closed).toHaveLength(1)
    accountSignInStore.take(accountSignInStore.get()!.nonce)
    await cleanup()
  })
  test(`D4: after installing Hermes the offer opens the PROVIDER wizard, never the second-account login (${lang})`, async () => {
    const before = globalThis.fetch
    globalThis.fetch = (async (url: string) => url.includes('/install')
      ? new Response('data: {"type":"done","version":"1.0"}\n\n')
      : Response.json([{ id: 'hermes', label: 'Hermes', installed: true, authReady: false, ready: false, models: [], defaultModel: '', setup: {} }])) as unknown as typeof fetch
    const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host)
    await act(async () => { root.render(<HarnessInstallDialog target={{ id: 'hermes', label: 'Hermes' }} pt={lang === 'pt'} onClose={() => {}} onDone={() => {}} />) })
    const button = (label: string) => Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent === label)
    await act(async () => button(lang === 'pt' ? 'Instalar' : 'Install')!.click())
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(document.body.textContent).toContain(lang === 'pt'
      ? 'Hermes foi instalado, mas ainda falta conectar um provedor de IA. Quer conectar agora?'
      : 'Hermes was installed, but it still needs an AI provider. Connect one now?')
    await act(async () => button(lang === 'pt' ? 'Conectar provedor' : 'Connect a provider')!.click())
    expect(providerConnectStore.get()?.harness).toBe('hermes')
    expect(accountSignInStore.get()).toBeNull()
    providerConnectStore.take(providerConnectStore.get()!.nonce)
    globalThis.fetch = before
    await act(async () => root.unmount()); host.remove()
  })
  test(`installed with login keeps the plain done state (${lang})`, async () => {
    authReady = true
    const { host, button, cleanup } = await install(lang, [], [])
    expect(button(lang === 'pt' ? 'Entrar agora' : 'Sign in now')).toBeUndefined()
    expect(document.body.textContent).toContain(lang === 'pt' ? 'Pronto!' : 'Done!')
    // QA F4 (OPENCODE.CORREÇÕES): the installer's last progress line does not stand beside "Done".
    expect(document.body.textContent).not.toContain('Verificando a versão')
    await cleanup()
  })
  test(`hermes (managed): the confirm text says agentistics installs it in its own folder at a pinned version (${lang})`, async () => {
    const before = globalThis.fetch
    globalThis.fetch = (async () => Response.json([{ id: 'hermes', installed: false, installDir: '~/.agentistics/harnesses/hermes' }])) as unknown as typeof fetch
    const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host)
    await act(async () => { root.render(<HarnessInstallDialog target={{ id: 'hermes', label: 'Hermes Agent' }} pt={lang === 'pt'} onClose={() => {}} onDone={() => {}} />) })
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    globalThis.fetch = before
    const text = document.body.textContent ?? ''
    expect(text).not.toContain(lang === 'pt' ? 'instalador oficial' : 'official installer')
    expect(text).toContain('~/.agentistics/harnesses/hermes')
    expect(text).toContain(lang === 'pt' ? 'O agentistics vai instalar o Hermes Agent, da Nous Research, sozinho' : 'agentistics will install Hermes Agent from Nous Research by itself')
    expect(text).toContain(lang === 'pt' ? 'versão fixa' : 'pinned')
    await act(async () => root.unmount()); host.remove()
  })
  test(`a vendor-installed harness keeps the official-installer text (${lang})`, async () => {
    const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host)
    await act(async () => { root.render(<HarnessInstallDialog target={{ id: 'kimi', label: 'Kimi' }} pt={lang === 'pt'} onClose={() => {}} onDone={() => {}} />) })
    expect(document.body.textContent).toContain(lang === 'pt' ? 'pelo instalador oficial' : 'using its official installer')
    await act(async () => root.unmount()); host.remove()
  })
}
