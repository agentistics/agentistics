import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { Root } from 'react-dom/client'

let createRoot: typeof import('react-dom/client').createRoot
let mod: typeof import('./VoiceMessage')
let hook: typeof import('../../lib/useVoiceRecorder')
let host: HTMLDivElement, root: Root
let oldAct: boolean | undefined

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 800 })
  oldAct = (globalThis as any).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  createRoot = (await import('react-dom/client')).createRoot
  mod = await import('./VoiceMessage')
  hook = await import('../../lib/useVoiceRecorder')
})
beforeEach(() => {
  // No audio decoding here: the bubble falls back to its flat shape.
  ;(globalThis as any).fetch = async () => new Response(null, { status: 404 })
  host = document.createElement('div'); document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => { root.unmount() }); host.remove() })
afterAll(async () => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = oldAct; await GlobalRegistrator.unregister() })

const AUDIO = '/home/me/.agentistics/attachments/voz-1.weba'

test('the bubble: a player, collapsed transcription, and a toggle that shows and hides it', async () => {
  await act(async () => root.render(
    <mod.VoiceMessageBody message={{ audioPath: AUDIO, durationSec: 7, transcript: 'Quero o custo do dia.' }} src="/a" pt isMobile={false} stamp={{ label: '14:32', full: 'x' }} />,
  ))
  expect(host.textContent).toContain('Mensagem de voz')
  expect(host.textContent).toContain('0:07')
  expect(host.textContent).toContain('14:32')
  expect(host.querySelector('[aria-label="Tocar"]')).not.toBeNull()
  expect(host.querySelector('[role="slider"]')!.querySelectorAll('i').length).toBe(42)
  // Collapsed by default.
  expect(host.querySelector('[data-voice-transcript]')).toBeNull()
  const toggle = host.querySelector<HTMLButtonElement>('[data-voice-transcript-toggle]')!
  expect(toggle.textContent).toContain('Mostrar transcrição')
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  await act(async () => { toggle.click() })
  expect(host.querySelector('[data-voice-transcript]')!.textContent).toBe('Quero o custo do dia.')
  expect(toggle.textContent).toContain('Ocultar transcrição')
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  await act(async () => { toggle.click() })
  expect(host.querySelector('[data-voice-transcript]')).toBeNull()
})

test('the bubble says in words when there was no transcription', async () => {
  await act(async () => root.render(
    <mod.VoiceMessageBody message={{ audioPath: AUDIO, durationSec: 3, transcript: null }} src="/a" pt={false} isMobile stamp={null} />,
  ))
  expect(host.querySelector('[role="slider"]')!.querySelectorAll('i').length).toBe(30)
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-voice-transcript-toggle]')!.click() })
  expect(host.querySelector('[data-voice-transcript]')!.textContent).toMatch(/No transcription/)
})

test('speed cycles on the bubble', async () => {
  await act(async () => root.render(
    <mod.VoiceMessageBody message={{ audioPath: AUDIO, durationSec: 3, transcript: null }} src="/a" pt isMobile={false} />,
  ))
  const speed = host.querySelector<HTMLButtonElement>('[aria-label="Velocidade"]')!
  expect(speed.textContent).toBe('1×')
  await act(async () => { speed.click() })
  expect(speed.textContent).toBe('1,5×')
})

function Harness({ notices, sent }: { notices: string[]; sent: unknown[] }) {
  const voice = hook.useVoiceRecorder({ lang: 'pt', onSend: r => { sent.push(r) }, onNotice: s => { notices.push(s) } })
  return (
    <div>
      <span data-phase>{voice.state.phase}</span>
      <mod.VoiceMessageButton voice={voice} disabled={false} pt />
    </div>
  )
}

test('microphone permission denied: said in words, back to idle, nothing sent', async () => {
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
  ;(globalThis as any).MediaRecorder = class {}
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => { const e = new Error('denied'); e.name = 'NotAllowedError'; throw e } },
  })
  const notices: string[] = []
  const sent: unknown[] = []
  await act(async () => root.render(<Harness notices={notices} sent={sent} />))
  const btn = host.querySelector<HTMLButtonElement>('[data-voice-button]')!
  expect(btn.getAttribute('aria-label')).toBe('Mensagem de voz')
  // Keyboard start (Space): a hands-free recording is asked for…
  await act(async () => { btn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })) })
  await act(async () => { await new Promise(r => setTimeout(r, 10)) })
  // …the browser refuses, and the person is told why.
  expect(notices.some(n => /Libere o microfone/.test(n))).toBe(true)
  expect(host.querySelector('[data-phase]')!.textContent).toBe('idle')
  expect(sent).toEqual([])
})

test('no microphone at all (insecure page): said in words', async () => {
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false })
  const notices: string[] = []
  await act(async () => root.render(<Harness notices={notices} sent={[]} />))
  const btn = host.querySelector<HTMLButtonElement>('[data-voice-button]')!
  await act(async () => { btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  await act(async () => { await new Promise(r => setTimeout(r, 10)) })
  expect(notices.some(n => /HTTPS/.test(n))).toBe(true)
  expect(host.querySelector('[data-phase]')!.textContent).toBe('idle')
})

test('the tooltip tells the voice button apart from dictation', async () => {
  await act(async () => root.render(
    <mod.ComposerTip title="Ditado" body="Toque e fale: a fala vira texto no campo." align="start"><button type="button">m</button></mod.ComposerTip>,
  ))
  const tip = host.querySelector('[role="tooltip"]')!
  expect(tip.textContent).toContain('Ditado')
  expect(tip.getAttribute('data-align')).toBe('start')
})

test('the bubble width is FIXED: opening the transcription never resizes it (owner 30/11)', async () => {
  await act(async () => root.render(
    <mod.VoiceMessageBody message={{ audioPath: AUDIO, durationSec: 7, transcript: 'Uma transcrição longa o bastante para alargar a bolha inteira.' }} src="/a" pt isMobile />,
  ))
  const box = host.querySelector<HTMLElement>('[data-voice-message]')!
  const closed = box.style.width
  expect(closed).toBe(mod.voiceBubbleWidth(true) as string)
  // The phone width is no longer a percentage of a shrink-to-fit parent (the squeeze).
  expect(closed).not.toContain('%')
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-voice-transcript-toggle]')!.click() })
  expect(box.style.width).toBe(closed)
  expect(box.style.maxWidth).toBe('100%')
  expect(mod.voiceBubbleWidth(false)).toBe(352)
})

test('no transcription says WHY: too short, no speech, or nothing could transcribe it', async () => {
  for (const [missing, re] of [['short', /muito curto/], ['no-speech', /Nenhuma fala/], ['unavailable', /nem o navegador nem este computador/]] as const) {
    await act(async () => root.render(
      <mod.VoiceMessageBody key={missing} message={{ audioPath: AUDIO, durationSec: 2, transcript: null, missing }} src="/a" pt isMobile={false} defaultOpen />,
    ))
    expect(host.querySelector('[data-voice-transcript]')!.textContent).toMatch(re)
  }
})

function ShortcutHarness({ notices, enabled }: { notices: string[]; enabled: boolean }) {
  const ref = { current: null as HTMLDivElement | null }
  const voice = hook.useVoiceRecorder({ lang: 'pt', onSend: () => {}, onNotice: s => { notices.push(s) }, shortcut: { root: ref, enabled } })
  return <div data-chat-root ref={el => { ref.current = el }}><span data-phase>{voice.state.phase}</span><textarea /></div>
}

test('Ctrl+R inside the chat is swallowed (no reload) and starts a hands-free recording', async () => {
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false })
  const notices: string[] = []
  await act(async () => root.render(<ShortcutHarness notices={notices} enabled />))
  host.querySelector('textarea')!.focus()
  const ev = new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true, cancelable: true })
  await act(async () => { host.querySelector('textarea')!.dispatchEvent(ev) })
  await act(async () => { await new Promise(r => setTimeout(r, 10)) })
  expect(ev.defaultPrevented).toBe(true)
  // It tried to start: the insecure page is the reason it could not, said in words.
  expect(notices.some(n => /HTTPS/.test(n))).toBe(true)
})

test('Ctrl+R on a chat that cannot take messages says so instead of recording', async () => {
  const notices: string[] = []
  await act(async () => root.render(<ShortcutHarness notices={notices} enabled={false} />))
  const ev = new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true, cancelable: true })
  await act(async () => { window.dispatchEvent(ev) })
  expect(ev.defaultPrevented).toBe(true)
  expect(notices.some(n => /não está aceitando/.test(n))).toBe(true)
  expect(host.querySelector('[data-phase]')!.textContent).toBe('idle')
})

test('the focused chat owns the shortcut; with focus in no chat, the first chat does', () => {
  const a = document.createElement('div'); a.setAttribute('data-chat-root', '')
  const b = document.createElement('div'); b.setAttribute('data-chat-root', '')
  const inB = document.createElement('input'); b.appendChild(inB)
  const outside = document.createElement('input')
  document.body.append(a, b, outside)
  expect(hook.ownsShortcut(b, inB)).toBe(true)
  expect(hook.ownsShortcut(a, inB)).toBe(false)
  expect(hook.ownsShortcut(a, outside)).toBe(true)
  expect(hook.ownsShortcut(b, outside)).toBe(false)
  a.remove(); b.remove(); outside.remove()
})

test('QA r2b: a hidden chat (display:none, hidden, inert) never owns Ctrl+R; the visible one does', () => {
  const wrap = document.createElement('div'); wrap.style.display = 'none'
  const hidden = document.createElement('div'); hidden.setAttribute('data-chat-root', ''); wrap.appendChild(hidden)
  const inHidden = document.createElement('textarea'); hidden.appendChild(inHidden)
  const shown = document.createElement('div'); shown.setAttribute('data-chat-root', '')
  const outside = document.createElement('input')
  document.body.append(wrap, shown, outside)
  // The hidden chat comes FIRST in the document — it used to win with the focus outside every chat.
  expect(hook.ownsShortcut(hidden, outside)).toBe(false)
  expect(hook.ownsShortcut(shown, outside)).toBe(true)
  // Focus left inside the hidden chat does not hand it the key either.
  expect(hook.ownsShortcut(hidden, inHidden)).toBe(false)
  expect(hook.ownsShortcut(shown, inHidden)).toBe(true)
  for (const hide of [(e: HTMLElement) => e.setAttribute('hidden', ''), (e: HTMLElement) => e.setAttribute('inert', ''), (e: HTMLElement) => { e.style.visibility = 'hidden' }]) {
    const c = document.createElement('div'); c.setAttribute('data-chat-root', ''); document.body.prepend(c)
    hide(c)
    expect(hook.chatOnScreen(c)).toBe(false)
    expect(hook.ownsShortcut(c, outside)).toBe(false)
    c.remove()
  }
  wrap.remove(); shown.remove(); outside.remove()
})

test('QA r2b: a chat mounted under display:none does not swallow Ctrl+R (the reload stays)', async () => {
  const notices: string[] = []
  host.style.display = 'none'
  try {
    await act(async () => root.render(<ShortcutHarness notices={notices} enabled />))
    const ev = new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true, cancelable: true })
    await act(async () => { window.dispatchEvent(ev) })
    expect(ev.defaultPrevented).toBe(false)
    expect(host.querySelector('[data-phase]')!.textContent).toBe('idle')
    expect(notices).toEqual([])
  } finally { host.style.display = '' }
})

test('QA r2b: with no chat on the page at all, Ctrl+R is left to the browser', async () => {
  await act(async () => root.render(<div />))
  const ev = new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true, cancelable: true })
  window.dispatchEvent(ev)
  expect(ev.defaultPrevented).toBe(false)
})
