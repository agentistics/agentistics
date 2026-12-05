/**
 * ONE voice control (VOZ.UNIFICADA): the "Vira: Texto / Áudio" switch, Send vs "+", one recording at
 * a time and the strip's stop, on the page's controller with a fake microphone and recogniser.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { fakeIdb } from './fakeIdb.testutil'

let ctl: typeof import('./voiceController')
let st: typeof import('./voiceStore')

let recorders: FakeRecorder[] = []
let recogs: FakeRecognition[] = []
let clock = 0
class FakeRecorder {
  state = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  constructor() { recorders.push(this) }
  start() { this.state = 'recording' }
  pause() { this.state = 'paused' }
  resume() { this.state = 'recording' }
  stop() { this.state = 'inactive'; queueMicrotask(() => this.onstop?.()) }
  emit(s: string) { this.ondataavailable?.({ data: new Blob([s]) }) }
}
class FakeRecognition {
  starts = 0; stops = 0
  lang = ''; continuous = false; interimResults = false
  onresult: ((e: unknown) => void) | null = null
  onend: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor() { recogs.push(this) }
  start() { this.starts++ }
  stop() { this.stops++; queueMicrotask(() => this.onend?.()) }
  say(text: string, isFinal = true) { this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal })] }) }
}
const realNow = performance.now.bind(performance)

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 800 })
  ctl = await import('./voiceController')
  st = await import('./voiceStore')
})
beforeEach(() => {
  recorders = []; recogs = []; clock = 1000
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
  performance.now = () => clock
  ;(globalThis as any).MediaRecorder = FakeRecorder
  ;(window as any).SpeechRecognition = FakeRecognition
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }) },
  })
})
afterAll(async () => { performance.now = realNow; await GlobalRegistrator.unregister() })

const tick = () => new Promise(r => setTimeout(r, 20))
const A = { origin: 'conv:a', sessionId: 'row-a', lang: 'pt' as const, label: 'Motor' }
const B = { origin: 'conv:b', sessionId: 'row-b', lang: 'pt' as const, label: 'Outra' }

test('QA: answering a dialog keeps Send and + and locks the visible switch to Text', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createElement } = await import('react')
  const { VoiceRecordToolbar } = await import('../components/chat/VoiceControls')
  const voice = { mode: 'audio', active: true, paused: false, dispatch() {}, setMode() {} } as any
  const html = renderToStaticMarkup(createElement(VoiceRecordToolbar, { voice, pt: true, sending: false, textOnly: true }))
  expect(html).toContain('data-voice-add')
  expect(html).toContain('Enviar o texto')
  expect(html).toMatch(/aria-checked="true"[^>]*data-voice-mode="text"/)
  expect(html).toMatch(/disabled=""[^>]*data-voice-mode="audio"/)
  expect(html).toContain('Respostas usam texto')
})

test('dialog actions force Text before dispatch, and keyboard cannot select Audio', async () => {
  const { createRoot } = await import('react-dom/client')
  const { act, createElement } = await import('react')
  const { VoiceRecordToolbar } = await import('../components/chat/VoiceControls')
  const calls: string[] = []
  const voice = { mode: 'audio', active: true, paused: false,
    setMode(mode: string) { calls.push(mode) }, dispatch(e: { type: string }) { calls.push(e.type) } } as any
  const node = document.createElement('div')
  document.body.append(node)
  const root = createRoot(node)
  try {
    await act(async () => root.render(createElement(VoiceRecordToolbar, { voice, pt: true, sending: false, textOnly: true })))
    calls.length = 0
    node.querySelector('[role="radiogroup"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(calls).toEqual([])
    ;(node.querySelector('[data-voice-mode="audio"]') as HTMLButtonElement).click()
    expect(calls).toEqual([])
    ;(node.querySelector('[aria-label="Enviar o texto"]') as HTMLButtonElement).click()
    ;(node.querySelector('[data-voice-add]') as HTMLButtonElement).click()
    expect(calls).toEqual(['text', 'send', 'text', 'add'])
  } finally {
    await act(async () => root.unmount())
    node.remove()
  }
})

for (const mode of ['text', 'audio'] as const) for (const action of ['send', 'add'] as const) {
  test(`QA: pause stops recognition and excludes paused/late speech from ${mode} ${action}`, async () => {
    const { c, sent, added, attach } = setup()
    attach(A)
    await start(c)
    c.setMode(mode)
    const old = recogs[0]!
    old.say('antes')
    c.dispatch({ type: 'pause', at: clock }, A)
    expect(old.stops).toBe(1)
    expect(recorders[0]!.state).toBe('paused')
    old.say('privado durante pausa')
    expect(c.getSnapshot().active?.heard).toBe('antes')
    c.dispatch({ type: 'resume', at: clock }, A)
    const resumed = recogs.at(-1)!
    expect(resumed).not.toBe(old)
    expect(resumed.starts).toBe(1)
    expect(recorders[0]!.state).toBe('recording')
    old.say('resultado atrasado da pausa')
    resumed.say('depois')
    c.dispatch({ type: action, at: clock }, A)
    await tick()
    const result = action === 'send' ? sent[0] : mode === 'text' ? added[0] : c.getSnapshot().drafts[0]
    expect(result.transcript).toBe('antes depois')
  })
}

function setup() {
  const idb = fakeIdb()
  const appended: [string, string][] = []
  const c = ctl.createVoiceController(st.createVoiceStore(idb.factory), { appendText: (o, t) => { appended.push([o, t]) } })
  const sent: any[] = []
  const added: any[] = []
  const notices: string[] = []
  const attach = (t: typeof A, addAnswers = true) => c.attach(t, () => ({
    lang: 'pt' as const,
    onSend: r => { sent.push(r); return true },
    onAdd: async r => { added.push(r); return addAnswers },
    onNotice: s => { notices.push(s) },
  }))
  return { c, idb, sent, added, notices, appended, attach }
}

async function start(c: any, from = A) {
  c.dispatch({ type: 'key', at: clock }, from)
  await tick()
  recorders.at(-1)!.emit('audio')
  clock += 5000
}

test('a recording starts as audio; the switch changes it, and changes back, while it runs', async () => {
  const { c, attach } = setup()
  attach(A)
  await start(c)
  expect(c.getSnapshot().active?.mode).toBe('audio')
  c.setMode('text')
  expect(c.getSnapshot().active?.mode).toBe('text')
  c.setMode('audio')
  expect(c.getSnapshot().active?.mode).toBe('audio')
  c.dispatch({ type: 'discard' }, A)
  await tick()
})

test('the live transcription is shown while recording, settled and interim words together', async () => {
  const { c, attach } = setup()
  attach(A)
  await start(c)
  recogs[0]!.say('olha o botão')
  recogs[0]!.say('precisa', false)
  expect(recogs[0]!.interimResults).toBe(true)
  expect(c.getSnapshot().active?.heard).toBe('olha o botão precisa')
  c.dispatch({ type: 'discard' }, A)
  await tick()
})

test('Send delivers at once, with the mode chosen at that moment', async () => {
  const { c, sent, added, attach } = setup()
  attach(A)
  await start(c)
  recogs[0]!.say('oi')
  c.setMode('text')
  c.dispatch({ type: 'send', at: clock }, A)
  await tick()
  expect(sent.map(r => [r.mode, r.transcript])).toEqual([['text', 'oi']])
  expect(added).toEqual([])
  expect(c.getSnapshot().drafts).toEqual([])
})

test('"+" in audio mode keeps a block in the draft and sends nothing; several gather in order', async () => {
  const { c, sent, attach } = setup()
  attach(A)
  for (let i = 0; i < 2; i++) {
    await start(c)
    c.dispatch({ type: 'add', at: clock }, A)
    await tick()
  }
  expect(sent).toEqual([])
  expect(c.getSnapshot().drafts).toHaveLength(2)
  const [first, second] = c.getSnapshot().drafts
  await c.reorder([second!.id, first!.id])
  expect(c.getSnapshot().drafts.map(d => d.id)).toEqual([second!.id, first!.id])
})

test('"+" in text mode hands the words to the composer and keeps no audio', async () => {
  const { c, added, sent, attach, idb } = setup()
  attach(A)
  await start(c)
  recogs[0]!.say('vira texto')
  c.setMode('text')
  c.dispatch({ type: 'add', at: clock }, A)
  await tick()
  expect(added.map(r => r.transcript)).toEqual(['vira texto'])
  expect(sent).toEqual([])
  expect(c.getSnapshot().drafts).toEqual([])
  expect(idb.count('chunks')).toBe(0)
})

test('"+" in text mode keeps the audio when the composer could not turn it into text', async () => {
  const { c, attach } = setup()
  attach(A, false)
  await start(c)
  c.setMode('text')
  c.dispatch({ type: 'add', at: clock }, A)
  await tick()
  expect(c.getSnapshot().drafts).toHaveLength(1)
})

test('one recording at a time: another chat is refused and told where it is running', async () => {
  const { c, notices, attach } = setup()
  attach(A); attach(B)
  await start(c)
  c.dispatch({ type: 'key', at: clock }, B)
  await tick()
  expect(recorders).toHaveLength(1)
  expect(c.getSnapshot().active?.origin).toBe('conv:a')
  expect(notices.join(' ')).toContain('outra conversa')
  c.dispatch({ type: 'discard' }, A)
  await tick()
})

test('the snapshot says where it runs and whether its own composer is on screen', async () => {
  const { c, attach } = setup()
  const detach = attach(A)
  await start(c)
  expect(c.getSnapshot().active).toMatchObject({ label: 'Motor', shown: true })
  detach()
  expect(c.getSnapshot().active?.shown).toBe(false)
  attach(A)
  expect(c.getSnapshot().active?.shown).toBe(true)
  c.dispatch({ type: 'discard' }, A)
  await tick()
})

test('pause and stop from the strip (no composer): the audio is kept in that draft, never sent', async () => {
  const { c, sent, attach } = setup()
  attach(A)()
  await start(c)
  c.dispatch({ type: 'pause', at: clock })
  expect(c.getSnapshot().active?.state.pausedAt).not.toBeNull()
  c.dispatch({ type: 'resume', at: clock })
  c.stopToDraft('user')
  await tick()
  expect(sent).toEqual([])
  expect(c.getSnapshot().active).toBeNull()
  expect(c.getSnapshot().drafts.map(d => d.origin)).toEqual(['conv:a'])
})

test('stop from the strip in text mode puts the words in that conversation’s text draft', async () => {
  const { c, appended, attach } = setup()
  attach(A)()
  await start(c)
  recogs[0]!.say('anotar isto')
  c.setMode('text')
  c.stopToDraft('user')
  await tick()
  expect(appended).toEqual([['conv:a', 'anotar isto']])
  expect(c.getSnapshot().drafts).toEqual([])
})

test('several blocks go out together; a failed send keeps every one of them', async () => {
  const { c, attach } = setup()
  attach(A)
  for (let i = 0; i < 2; i++) { await start(c); c.dispatch({ type: 'add', at: clock }, A); await tick() }
  const ids = c.getSnapshot().drafts.map(d => d.id)
  expect(await c.sendMany(ids, async () => false)).toBe(false)
  expect(c.getSnapshot().drafts.map(d => d.id)).toEqual(ids)
  let got = 0
  expect(await c.sendMany(ids, async recs => { got = recs.length; return true })).toBe(true)
  expect(got).toBe(2)
  expect(c.getSnapshot().drafts).toEqual([])
})
