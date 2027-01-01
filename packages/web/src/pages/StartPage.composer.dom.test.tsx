/**
 * INICIO.COMPOSER-IGUAL (owner 01/01): the Home box IS the session composer — paste, drop, attach,
 * saved draft and Send carry the files to wherever the words go.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { emptyStatsCache } from '@agentistics/core'
import { fakeIdb } from '../lib/fakeIdb.testutil'


let createRoot: typeof import('react-dom/client').createRoot
let Router: typeof import('react-router-dom')
let StartPage: typeof import('./HomePage').StartPage
let front: typeof import('../lib/composerFront')
let voice: typeof import('../lib/voiceController')
let scratch: typeof import('../lib/sessionScratch')
let nudgeFleet: typeof import('../lib/fleet').nudgeFleet
let store: typeof import('../lib/appFlags').homeScreenStore
let root: Root | undefined
let posts: { url: string; body: unknown }[] = []
let uploads: string[] = []
let sessions: unknown[] = []
const realFetch = globalThis.fetch
const DIR = '/h/.agentistics/attachments'

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900, url: 'http://localhost/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: undefined, writable: true })
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    if (url.startsWith('/api/fleet/attach') && init?.method === 'POST') {
      const file = (init.body as FormData).get('file') as File
      uploads.push(file.name)
      return Response.json({ ok: true, name: file.name, path: `${DIR}/${file.name}` })
    }
    if (init?.method === 'POST') posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : null })
    const body = url.startsWith('/api/fleet/nay') ? { ok: true, id: 'nay1', message: 'ok' }
      : url.startsWith('/api/fleet/new') ? { harnesses: [], projects: [] }
        : url.startsWith('/api/fleet') ? { sessions, rows: sessions, attention: 0, tasks: [], finishedTasks: [] } : {}
    return Response.json(body)
  }) as typeof fetch
  ;(globalThis as { EventSource?: unknown }).EventSource ??= class { addEventListener() {} removeEventListener() {} close() {} }
  createRoot = (await import('react-dom/client')).createRoot
  Router = await import('react-router-dom')
  StartPage = (await import('./HomePage')).StartPage
  front = await import('../lib/composerFront')
  voice = await import('../lib/voiceController')
  scratch = await import('../lib/sessionScratch')
  nudgeFleet = (await import('../lib/fleet')).nudgeFleet
  store = (await import('../lib/appFlags')).homeScreenStore
})
const forget = () => { scratch.sessionScratch.clearDraft('row:home'); scratch.sessionScratch.writeAttachments('row:home', []) }
beforeEach(() => { posts = []; uploads = []; sessions = []; store.set(true); forget() })
const unmount = async () => { await act(async () => root?.unmount()); root = undefined; document.body.innerHTML = '' }
afterEach(async () => { await unmount(); forget(); store.set(false) })
afterAll(async () => { globalThis.fetch = realFetch; await GlobalRegistrator.unregister() })

async function render() {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const { MemoryRouter, Outlet, Route, Routes, useLocation } = Router
  const Where = () => <i data-at>{useLocation().pathname}</i>
  const ctx = { lang: 'pt', data: { sessions: [], statsCache: emptyStatsCache() }, capabilities: {} }
  await act(async () => root!.render(
    <MemoryRouter initialEntries={['/home']}><Where /><Routes><Route element={<Outlet context={ctx} />}>
      <Route path="home" element={<StartPage />} /><Route path="*" element={null} />
    </Route></Routes></MemoryRouter>,
  ))
  await act(async () => { nudgeFleet(); await new Promise(r => setTimeout(r, 300)) })
  return host
}
const tick = () => act(async () => { await new Promise(r => setTimeout(r, 30)) })
const at = (h: HTMLElement) => h.querySelector('[data-at]')!.textContent
const box = (h: HTMLElement) => h.querySelector<HTMLTextAreaElement>('[data-home-ask] textarea')!
const attachments = (h: HTMLElement) => h.querySelector('[aria-label="Anexos desta mensagem"]')
async function type(h: HTMLElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(h), text)
    box(h).dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = async (h: HTMLElement, key: string) => {
  await act(async () => { box(h).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
  await tick()
}
async function paste(h: HTMLElement, files: File[], text = '') {
  const e = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(e, 'clipboardData', { value: { files, getData: () => text } })
  await act(async () => { box(h).dispatchEvent(e) })
  await tick()
  return e
}
async function drop(h: HTMLElement, files: File[]) {
  const data = { files, types: ['Files'], getData: () => '' }
  const over = new Event('dragover', { bubbles: true, cancelable: true })
  const e = new Event('drop', { bubbles: true, cancelable: true })
  for (const ev of [over, e]) Object.defineProperty(ev, 'dataTransfer', { value: data })
  await act(async () => { box(h).dispatchEvent(over); box(h).dispatchEvent(e) })
  await tick()
  return { over, drop: e }
}
const png = () => new File([new Uint8Array([137, 80, 78, 71])], 'print.png', { type: 'image/png' })
const pdf = () => new File(['x'], 'nota.pdf', { type: 'application/pdf' })
const nayBody = () => posts.find(p => p.url.startsWith('/api/fleet/nay'))?.body as { prompt?: string } | undefined

describe('the Home box is the session composer', () => {
  test('pasting text is left to the field: nothing blocks it', async () => {
    const h = await render()
    expect((await paste(h, [], 'um texto colado')).defaultPrevented).toBe(false)
    expect(uploads).toEqual([])
  })

  test('a pasted screenshot becomes an attachment and goes to Nay with the words', async () => {
    const h = await render()
    expect((await paste(h, [png()])).defaultPrevented).toBe(true)
    expect(uploads).toEqual(['print.png'])
    expect(attachments(h)?.querySelector('img')).not.toBeNull()
    await type(h, 'Quanto trabalharam hoje?')
    await press(h, 'Enter')
    expect(nayBody()?.prompt).toContain(`${DIR}/print.png`)
    expect(nayBody()?.prompt).toContain('Quanto trabalharam hoje?')
    expect(at(h)).toBe('/sessions/nay1')
  })

  test('a dropped file is attached, and files alone can be sent to a new session', async () => {
    const h = await render()
    const ev = await drop(h, [pdf()])
    expect([ev.over.defaultPrevented, ev.drop.defaultPrevented]).toEqual([true, true])
    expect(attachments(h)?.textContent).toContain('nota.pdf')
    expect(Array.from(h.querySelectorAll('[data-option]')).map(e => e.getAttribute('data-option'))).toEqual(['new', 'ask'])
    await press(h, 'Enter')
    // The New session screen carries the file; nothing started by itself.
    const dialog = Array.from(document.querySelectorAll('[aria-label="Anexos desta mensagem"]'))
    expect(dialog.some(d => !h.querySelector('[data-home-ask]')!.contains(d) && d.textContent?.includes('nota.pdf'))).toBe(true)
    expect(posts.filter(p => p.url.startsWith('/api/fleet'))).toEqual([])
  })

  test('the attach button uploads and the click on an option sends the same message', async () => {
    const h = await render()
    const input = h.querySelector<HTMLInputElement>('[data-home-ask] input[type=file]')!
    Object.defineProperty(input, 'files', { configurable: true, value: [pdf()] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await tick()
    expect(h.querySelector('[data-home-ask] [aria-label="Anexar arquivo"]')).not.toBeNull()
    await type(h, 'o que é isto?')
    await act(async () => { h.querySelector<HTMLButtonElement>('[data-option="ask"]')!.click() })
    await tick()
    expect(nayBody()?.prompt).toBe(`${DIR}/nota.pdf\n\no que é isto?`)
  })

  test('opening a found session hands it the files, unsent', async () => {
    sessions = [{ id: 'w1', title: 'Loja nova', harness: 'claude', cwd: '/w/p', project: 'loja', state: 'waiting', stateLabel: 'waiting', actionable: true, attached: false, managed: true, attachCommand: '', verbs: [] }]
    const h = await render()
    await drop(h, [pdf()])
    await type(h, 'loja')
    await press(h, 'Enter')
    expect(at(h)).toBe('/sessions/w1')
    expect(front.takeComposerHandoff('w1')).toEqual({ text: 'loja', attachments: [{ name: 'nota.pdf', path: `${DIR}/nota.pdf` }], send: false })
  })

  test('what was written and attached is still there after leaving and coming back', async () => {
    let h = await render()
    await drop(h, [pdf()])
    await type(h, 'um pedido pela metade')
    await unmount()
    h = await render()
    expect(box(h).value).toBe('um pedido pela metade')
    expect(attachments(h)?.textContent).toContain('nota.pdf')
  })

  test('the field is the composer: its voice button, vault trigger and no session-only controls', async () => {
    const h = await render()
    expect(h.querySelector('[data-home-ask] [data-composer-field]')).not.toBeNull()
    expect(h.querySelector('[data-home-ask] [data-composer-status]')).toBeNull()
    expect(h.querySelector('[data-home-ask] [data-composer-menu-trigger]')).toBeNull()
    await press(h, 'Shift')
    await type(h, 'linha um\nlinha dois')
    expect(box(h).value).toBe('linha um\nlinha dois')
  })

  test('the command in the text is painted by the same live mirror, and `:vault` opens the picker', async () => {
    const h = await render()
    await type(h, 'veja #«Loja nova · ab12» agora')
    expect(h.querySelector('[data-home-ask] [aria-hidden] span[style*="accent-blue"]')).not.toBeNull()
    await type(h, ':vault')
    await tick()
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })

  test('Enter while recording sends the audio, the words and the file to where the words go', async () => {
    let clock = 1000
    const realNow = performance.now.bind(performance)
    performance.now = () => clock
    const g = globalThis as Record<string, unknown>
    g.indexedDB = fakeIdb().factory
    g.MediaRecorder = class {
      state = 'inactive'; mimeType = 'audio/webm'
      ondataavailable: ((e: { data: Blob }) => void) | null = null
      onstop: (() => void) | null = null
      start() { this.state = 'recording' }
      pause() {}
      resume() {}
      stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['sound']) }); queueMicrotask(() => this.onstop?.()) }
    }
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } })
    voice.resetVoiceController()
    try {
      const h = await render()
      await drop(h, [pdf()])
      await type(h, 'Quanto trabalharam hoje?')
      await act(async () => { h.querySelector<HTMLButtonElement>('[data-home-ask] [data-voice-button]')!.click() })
      await tick()
      clock += 5000
      await press(h, 'Enter')
      await act(async () => { await new Promise(r => setTimeout(r, 200)) })
      expect(uploads.length).toBe(2)
      expect(nayBody()?.prompt).toContain(`${DIR}/${uploads[1]}`)
      expect(nayBody()?.prompt).toContain(`${DIR}/nota.pdf`)
      expect(nayBody()?.prompt).toContain('Quanto trabalharam hoje?')
    } finally {
      performance.now = realNow
      voice.resetVoiceController()
    }
  })
})

describe('what the Home box hands to a session', () => {
  test('lands in that composer, and an already-sent message leaves by itself', async () => {
    const { SessionChat } = await import('../components/sessions/SessionChat')
    const sent: string[] = []
    const act_ = async (req: { action: string; text?: string }) => {
      if (req.action === 'prompt') sent.push(req.text ?? '')
      return { ok: true, delivery: 'confirmed' as const, message: '' }
    }
    const session = { id: 'n9', title: 't', harness: 'claude', cwd: '/w', project: 'w', state: 'waiting', stateLabel: 'waiting', actionable: true, attached: false } as never
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    front.handComposerOver('n9', { text: 'resuma isto', attachments: [{ name: 'nota.pdf', path: `${DIR}/nota.pdf` }], send: true })
    const source = { turns: [], working: false, liveText: null, act: act_, canStop: false }
    await act(async () => root!.render(<Router.MemoryRouter><SessionChat session={session} lang="pt" act={act_} source={source} /></Router.MemoryRouter>))
    await tick()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain(`${DIR}/nota.pdf`)
    expect(sent[0]).toContain('resuma isto')
    expect(front.takeComposerHandoff('n9')).toBeNull()
  })
})
