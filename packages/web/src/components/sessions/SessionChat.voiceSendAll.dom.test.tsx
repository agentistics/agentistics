/**
 * CHAT.ENVIAR-GRAVANDO-TUDO (owner 04/12): Send pressed WHILE recording sends ONE message with the
 * audio, what is typed and the attachments — the same message as with the audio already attached.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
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
let host: HTMLDivElement, root: Root
let previousAct: unknown
let clock = 1000
let recorders: FakeRecorder[] = []
const realNow = performance.now.bind(performance)
const realFetch = globalThis.fetch

class FakeRecorder {
  state = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  constructor() { recorders.push(this) }
  start() { this.state = 'recording' }
  pause() {}
  resume() {}
  stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['sound']) }); queueMicrotask(() => this.onstop?.()) }
}

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 800, url: 'http://localhost/' })
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  // happy-dom rejects a cancelled animation nobody awaits; this test is not about motion.
  Object.defineProperty(window.Element.prototype, 'animate', { configurable: true, value: undefined, writable: true })
  previousAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  SessionChat = (await import('./SessionChat')).SessionChat
  ctl = await import('../../lib/voiceController')
  scratch = await import('../../lib/sessionScratch')
})
beforeEach(() => {
  clock = 1000; recorders = []
  performance.now = () => clock
  ;(globalThis as any).EventSource = undefined
  ;(globalThis as any).indexedDB = fakeIdb().factory
  ;(globalThis as any).MediaRecorder = FakeRecorder
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined, writable: true })
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
  })
  let stored = 0
  globalThis.fetch = (async (url: unknown) => {
    const u = String(url)
    if (u.includes('/api/fleet/attach')) {
      const n = ++stored
      return Response.json({ ok: true, path: `/h/.agentistics/attachments/voz-${n}.weba`, name: `voz-${n}.weba` })
    }
    if (u.includes('transcri')) return Response.json({ status: 'ok', text: 'spoken words' })
    if (u.includes('/api/fleet/chat')) return Response.json({ turns: [], live: true })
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
  performance.now = realNow
  globalThis.fetch = realFetch
  ctl.resetVoiceController()
})
afterAll(async () => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = previousAct; await GlobalRegistrator.unregister() })

const tick = (ms = 30) => act(async () => { await new Promise(r => setTimeout(r, ms)) })
const FILE = '/h/.agentistics/attachments/foto.png'

let n = 0
async function mountComposer(opts: { lang: 'pt' | 'en'; withSource: boolean; ok?: boolean; failure?: 'unconfirmed' }) {
  const id = `s-${++n}`
  const sent: string[] = []
  const act_ = async (req: { action: string; text?: string }) => {
    if (req.action === 'prompt') sent.push(req.text ?? '')
    return opts.ok === false ? { ok: false, message: 'refused by test', ...(opts.failure ? { failure: opts.failure } : {}) } : { ok: true, delivery: 'confirmed' as const, message: '' }
  }
  const session = {
    id, title: 't', harness: 'claude', cwd: '/w', project: 'w', state: 'waiting', stateLabel: 'waiting',
    actionable: true, attached: false, conversationId: `c-${id}`,
    searchFields: { name: '', folder: '', harness: '', note: '', task: '', prompt: '' },
  } as ControlSession
  const key = scratch.scratchKey(session)
  scratch.sessionScratch.writeDraft(key, 'typed words')
  scratch.sessionScratch.writeAttachments(key, [{ name: 'foto.png', path: FILE }])
  const source = opts.withSource ? { turns: [], working: false, liveText: null, act: act_, canStop: false } : undefined
  await act(async () => {
    root.render(<MemoryRouter><SessionChat session={session} lang={opts.lang} act={act_} {...(source ? { source } : {})} /></MemoryRouter>)
  })
  await tick(opts.withSource ? 30 : 1300)
  return { sent, key }
}

const button = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!
async function record() {
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-voice-button]')!.click() })
  await tick()
  clock += 5000
}
async function pickMode(mode: 'text' | 'audio') {
  await act(async () => { host.querySelector<HTMLButtonElement>(`[data-voice-mode="${mode}"]`)!.click() })
}
const field = () => host.querySelector('textarea')!
/** The composer's own Send, by keyboard (desktop). */
async function pressEnter() {
  await act(async () => { field().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }) as unknown as Event) })
  await tick(80)
}

async function enterOn(target: Element, over: Record<string, unknown> = {}) {
  await act(async () => { target.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...over }) as unknown as Event) })
  await tick(80)
}

const L = {
  en: { send: 'Send voice message', sendText: 'Send the text', add: 'Add to the draft' },
  pt: { send: 'Enviar mensagem de voz', sendText: 'Enviar o texto', add: 'Adicionar ao rascunho' },
}

describe.each(['en', 'pt'] as const)('Send while recording (%s)', lang => {
  describe.each([['source', true], ['CLI transcript', false]] as const)('%s', (_name, withSource) => {
    test('audio, typed text and attachment leave as one message; the composer is cleared', async () => {
      const { sent, key } = await mountComposer({ lang, withSource })
      await record()
      await act(async () => { button(L[lang].send).click() })
      await tick(80)
      expect(sent).toHaveLength(1)
      const msg = sent[0]!
      expect(msg).toContain('voz-1.weba')
      expect(msg).toContain(FILE)
      expect(msg).toContain('typed words')
      expect(msg.indexOf('voz-1.weba')).toBeLessThan(msg.indexOf(FILE))
      expect(field().value).toBe('')
      expect(scratch.sessionScratch.readAttachments(key)).toEqual([])
      expect(ctl.voiceController().getSnapshot().drafts).toEqual([])
    })

    test('"Text" mode: the words join the typed text, with the attachment', async () => {
      const { sent } = await mountComposer({ lang, withSource })
      await record()
      await pickMode('text')
      await act(async () => { button(L[lang].sendText).click() })
      await tick(80)
      expect(sent).toHaveLength(1)
      expect(sent[0]).toContain(FILE)
      expect(sent[0]).toContain('typed words')
      expect(sent[0]).toContain('spoken words')
      expect(sent[0]!.indexOf('typed words')).toBeLessThan(sent[0]!.indexOf('spoken words'))
      expect(field().value).toBe('')
    })
  })

  describe.each([['the page', () => document.body], ['the hidden field', () => field()], ['the mode switch', () => host.querySelector('[data-voice-mode="audio"]')!]] as const)('Enter on %s while recording', (_where, target) => {
    test('is Send: one message with audio, text and attachment', async () => {
      const { sent } = await mountComposer({ lang, withSource: true })
      await record()
      await enterOn(target())
      expect(sent).toHaveLength(1)
      expect(sent[0]).toContain('voz-1.weba')
      expect(sent[0]).toContain(FILE)
      expect(sent[0]).toContain('typed words')
      expect(field().value).toBe('')
    })
  })

  test('Shift+Enter and a composing Enter send nothing; the recording goes on', async () => {
    const { sent } = await mountComposer({ lang, withSource: true })
    await record()
    for (const target of [document.body, field()]) {
      await enterOn(target, { shiftKey: true })
      await enterOn(target, { isComposing: true })
    }
    expect(sent).toEqual([])
    expect(button(L[lang].send)).not.toBeNull()
  })

  test('Enter on "+" is that button\'s own, not Send', async () => {
    const { sent } = await mountComposer({ lang, withSource: true })
    await record()
    await enterOn(button(L[lang].add))
    expect(sent).toEqual([])
  })

  test('an audio already in the draft goes too, before the one being recorded', async () => {
    const { sent } = await mountComposer({ lang, withSource: true })
    await record()
    await act(async () => { button(L[lang].add).click() })
    await tick(80)
    // "+" is unchanged: it only attaches.
    expect(sent).toEqual([])
    expect(ctl.voiceController().getSnapshot().drafts).toHaveLength(1)
    await record()
    await act(async () => { button(L[lang].send).click() })
    await tick(80)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('voz-1.weba')
    expect(sent[0]).toContain('voz-2.weba')
    expect(sent[0]).toContain(FILE)
    expect(sent[0]).toContain('typed words')
    expect(ctl.voiceController().getSnapshot().drafts).toEqual([])
  })

  describe.each([['source', true], ['CLI transcript', false]] as const)('a refused send, %s', (_name, withSource) => {
    test('"Text" mode gives the words back to the field; resending sends words, never an audio', async () => {
      const opts = { lang, withSource, ok: false }
      const { sent, key } = await mountComposer(opts)
      await record()
      await pickMode('text')
      await act(async () => { button(L[lang].sendText).click() })
      await tick(80)
      expect(sent).toHaveLength(1)
      expect(field().value).toBe('typed words spoken words')
      expect(scratch.sessionScratch.readDraft(key)).toBe('typed words spoken words')
      expect(scratch.sessionScratch.readAttachments(key).map(a => a.path)).toEqual([FILE])
      expect(ctl.voiceController().getSnapshot().drafts).toEqual([])
      opts.ok = true
      await pressEnter()
      expect(sent).toHaveLength(2)
      expect(sent[1]).toBe(sent[0]!)
      expect(sent[1]).not.toContain('.weba')
      expect(field().value).toBe('')
    })
  })

  test('"Text" mode refused with an audio already in the draft: that audio stays, the words return', async () => {
    const { key } = await mountComposer({ lang, withSource: true, ok: false })
    await record()
    await act(async () => { button(L[lang].add).click() })
    await tick(80)
    await record()
    await pickMode('text')
    await act(async () => { button(L[lang].sendText).click() })
    await tick(80)
    expect(field().value).toBe('typed words spoken words')
    expect(scratch.sessionScratch.readAttachments(key).map(a => a.path)).toEqual([FILE])
    expect(ctl.voiceController().getSnapshot().drafts).toHaveLength(1)
  })

  test('an unconfirmed "Text" send does not hand the words back (they may already be there)', async () => {
    await mountComposer({ lang, withSource: true, ok: false, failure: 'unconfirmed' })
    await record()
    await pickMode('text')
    await act(async () => { button(L[lang].sendText).click() })
    await tick(80)
    expect(field().value).toBe('')
    expect(ctl.voiceController().getSnapshot().drafts).toHaveLength(1)
  })

  test('a refused send gives back text, attachment and audio; resending sends it as audio', async () => {
    const opts = { lang, withSource: true, ok: false }
    const { sent, key } = await mountComposer(opts)
    await record()
    await act(async () => { button(L[lang].send).click() })
    await tick(80)
    expect(sent).toHaveLength(1)
    expect(field().value).toBe('typed words')
    expect(scratch.sessionScratch.readAttachments(key).map(a => a.path)).toEqual([FILE])
    expect(ctl.voiceController().getSnapshot().drafts).toHaveLength(1)
    opts.ok = true
    await pressEnter()
    expect(sent).toHaveLength(2)
    expect(sent[1]).toContain('.weba')
    expect(sent[1]).toContain('typed words')
    expect(sent[1]).toContain(FILE)
    expect(ctl.voiceController().getSnapshot().drafts).toEqual([])
  })
})
