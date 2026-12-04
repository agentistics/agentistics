/**
 * CHAT.AUDIO-SONS: a cue when recording starts and when the audio is sent from the recording —
 * and silence everywhere else. The player is injected into the controller.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fakeIdb } from './fakeIdb.testutil'

let ctl: typeof import('./voiceController')
let st: typeof import('./voiceStore')
let recorders: FakeRecorder[] = []
let clock = 0
class FakeRecorder {
  state = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  constructor() { recorders.push(this) }
  start() { this.state = 'recording' }
  pause() {}
  resume() {}
  stop() { this.state = 'inactive'; queueMicrotask(() => this.onstop?.()) }
  emit(s: string) { this.ondataavailable?.({ data: new Blob([s]) }) }
}
const realNow = performance.now.bind(performance)

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 800 })
  ctl = await import('./voiceController')
  st = await import('./voiceStore')
})
beforeEach(() => {
  recorders = []; clock = 1000
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
  performance.now = () => clock
  ;(globalThis as any).MediaRecorder = FakeRecorder
  ;(window as any).SpeechRecognition = undefined
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }) },
  })
})
afterAll(async () => { performance.now = realNow; await GlobalRegistrator.unregister() })

const tick = () => new Promise(r => setTimeout(r, 20))
const A = { origin: 'conv:a', sessionId: 'row-a', lang: 'pt' as const, label: 'Motor' }

async function recordingNow() {
  const cues: string[] = []
  const sent: unknown[] = []
  const controller = ctl.createVoiceController(st.createVoiceStore(fakeIdb().factory), { cue: c => { cues.push(c) } })
  controller.attach(A, () => ({ lang: 'pt', onSend: r => { sent.push(r); return true },onAdd: () => true, onNotice: () => {} }))
  controller.dispatch({ type: 'key', at: clock }, A)
  await tick()
  recorders[0]!.emit('audio')
  clock += 5000
  return { controller, cues, sent }
}

test('plays when recording starts', async () => {
  const { controller, cues } = await recordingNow()
  expect(cues).toEqual(['start'])
  controller.dispatch({ type: 'discard' })
  await tick()
})

test('plays when the audio is sent with the recording Send button', async () => {
  const { controller, cues, sent } = await recordingNow()
  controller.dispatch({ type: 'send', at: clock })
  await tick()
  expect(sent).toHaveLength(1)
  expect(cues).toEqual(['start', 'send'])
})

test('silent: "+" adds the audio to the composer, then the composer sends that audio', async () => {
  const { controller, cues } = await recordingNow()
  controller.dispatch({ type: 'add', at: clock })
  await tick()
  expect(cues).toEqual(['start'])
  const [draft] = controller.getSnapshot().drafts
  await controller.sendMany([draft!.id], async () => true)
  expect(controller.getSnapshot().drafts).toEqual([])
  expect(cues).toEqual(['start'])
})

test('silent: sending a kept draft', async () => {
  const { controller, cues } = await recordingNow()
  controller.stopToDraft('user')
  await tick()
  await controller.sendDraft(controller.getSnapshot().drafts[0]!, () => true)
  expect(cues).toEqual(['start'])
})

test('silent: cancelling / discarding the recording', async () => {
  const { controller, cues } = await recordingNow()
  controller.dispatch({ type: 'discard' })
  await tick()
  expect(cues).toEqual(['start'])
})

test('silent: dictation (a recording that becomes text) on Send', async () => {
  const { controller, cues, sent } = await recordingNow()
  controller.setMode('text')
  controller.dispatch({ type: 'send', at: clock })
  await tick()
  expect(sent).toHaveLength(1)
  expect(cues).toEqual(['start'])
})

// A text prompt and a composer message with attached audio never reach the controller: the only way
// they could make a sound is by calling the cue themselves, so nothing else may reach for it.
test('silent: prompt send and composer send — only the voice controller can play a cue', () => {
  const root = join(import.meta.dir, '..')
  const users = (readdirSync(root, { recursive: true }) as string[])
    .filter(f => /\.tsx?$/.test(f) && !/\.test\./.test(f))
    .filter(f => /voiceSounds|playVoiceCue/.test(readFileSync(join(root, f), 'utf8')))
    .map(f => relative(root, join(root, f)))
    .sort()
  expect(users).toEqual(['lib/voiceController.ts', 'lib/voiceSounds.ts'])
})
