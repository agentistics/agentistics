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
