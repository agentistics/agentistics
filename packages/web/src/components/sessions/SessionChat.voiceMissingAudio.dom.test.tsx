/**
 * CHAT.AUDIO-RASCUNHO (QA follow-up): the "Nada foi enviado: um áudio do rascunho perdeu o som" notice
 * describes a block on screen; once that block is removed it is no longer true and must go away.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import type { ControlSession } from '@agentistics/tui/control/session-fleet'
import { fakeIdb } from '../../lib/fakeIdb.testutil'

let createRoot: typeof import('react-dom/client').createRoot
let SessionChat: typeof import('./SessionChat').SessionChat
let ctl: typeof import('../../lib/voiceController')
let scratch: typeof import('../../lib/sessionScratch')
let st: typeof import('../../lib/voiceStore')
let host: HTMLDivElement, root: Root
let previousAct: unknown
const realFetch = globalThis.fetch

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 800, url: 'http://localhost/' })
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  Object.defineProperty(window.Element.prototype, 'animate', { configurable: true, value: undefined, writable: true })
  previousAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  SessionChat = (await import('./SessionChat')).SessionChat
  ctl = await import('../../lib/voiceController')
  scratch = await import('../../lib/sessionScratch')
  st = await import('../../lib/voiceStore')
})
beforeEach(() => {
  ;(globalThis as any).EventSource = undefined
  ;(globalThis as any).indexedDB = fakeIdb().factory
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined, writable: true })
  globalThis.fetch = (async (url: unknown) => {
    if (String(url).includes('/api/fleet/chat')) return Response.json({ turns: [], live: true })
    return new Response('{}', { status: 404 })
  }) as typeof fetch
  ctl.resetVoiceController()
  localStorage.clear(); sessionStorage.clear()
  host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  globalThis.fetch = realFetch
  ctl.resetVoiceController()
})
afterAll(async () => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = previousAct; await GlobalRegistrator.unregister() })

const tick = (ms = 30) => act(async () => { await new Promise(r => setTimeout(r, ms)) })

test('the "nothing was sent" notice goes away once the audio without sound is removed', async () => {
  const sent: string[] = []
  const act_ = async (req: { action: string; text?: string }) => {
    if (req.action === 'prompt') sent.push(req.text ?? '')
    return { ok: true, delivery: 'confirmed' as const, message: '' }
  }
  const session = {
    id: 's-ghost', title: 't', harness: 'claude', cwd: '/w', project: 'w', state: 'waiting', stateLabel: 'waiting',
    actionable: true, attached: false, conversationId: 'c-ghost',
    searchFields: { name: '', folder: '', harness: '', note: '', task: '', prompt: '' },
  } as ControlSession
  // What the owner's browser held: the record of a delivered 0:24 clip whose sound was already deleted.
  await st.createVoiceStore().put({
    id: 'ghost', origin: scratch.scratchKey(session), sessionId: session.id, startedAt: 1, mime: 'audio/webm',
    durationMs: 24_000, transcript: null, status: 'draft', heartbeat: 1,
  })
  const source = { turns: [], working: false, liveText: null, act: act_, canStop: false }
  await act(async () => {
    root.render(<MemoryRouter><SessionChat session={session} lang="pt" act={act_} source={source} /></MemoryRouter>)
  })
  await tick(80)
  expect(host.querySelector('[data-voice-missing-remove]')).not.toBeNull()

  await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Enviar"]')!.click() })
  await tick(80)
  expect(sent).toEqual([])
  expect(host.textContent).toContain('Nada foi enviado')

  await act(async () => { host.querySelector<HTMLButtonElement>('[data-voice-missing-remove]')!.click() })
  await tick(80)
  expect(host.querySelector('[data-voice-block]')).toBeNull()
  expect(host.textContent).not.toContain('Nada foi enviado')
})
