/**
 * CHAT.AUDIO-SONS: playVoiceCue follows the global "Sound Effects" switch and volume.
 * Real settings store and real getAudioContext; only the browser's AudioContext is faked.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'

let oscillators = 0
let masterGain = -1

class FakeAudioContext {
  state = 'running'
  currentTime = 0
  destination = {}
  private gains = 0
  resume() { return Promise.resolve() }
  createGain() {
    const first = this.gains++ % 2 === 0
    return {
      gain: { setValueAtTime: (v: number) => { if (first) masterGain = v }, exponentialRampToValueAtTime: () => {} },
      connect: () => {},
    }
  }
  createOscillator() {
    oscillators++
    return {
      type: '',
      frequency: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
      connect: () => {}, start: () => {}, stop: () => {},
    }
  }
}

let cue: typeof import('./voiceSounds')
let notif: typeof import('./sessionNotifications')

beforeAll(async () => {
  GlobalRegistrator.register({ width: 800, height: 600 })
  ;(window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext
  notif = await import('./sessionNotifications')
  cue = await import('./voiceSounds')
  original = notif.getNotificationSettings()
  // In one process (CI) an earlier file may leave its own context cached: retire it so ours is built.
  const stale = notif.getAudioContext() as unknown as object | null
  if (stale && !(stale instanceof FakeAudioContext)) Object.defineProperty(stale, 'state', { value: 'closed', configurable: true })
})
let original: ReturnType<typeof import('./sessionNotifications')['getNotificationSettings']>
// `getAudioContext` caches one context per process: close the fake so a later test file builds its own.
afterAll(() => {
  const ctx = notif.getAudioContext() as unknown as FakeAudioContext | null
  if (ctx) ctx.state = 'closed'
  notif.saveNotificationSettings(original)
  GlobalRegistrator.unregister()
})

function setSound(soundEnabled: boolean, soundVolume: number) {
  notif.saveNotificationSettings({ ...notif.getNotificationSettings(), soundEnabled, soundVolume })
}

beforeEach(() => { oscillators = 0; masterGain = -1 })

test('both cues play one oscillator each when Sound Effects is on, at the global volume', () => {
  setSound(true, 0.5)
  cue.playVoiceCue('start')
  expect(oscillators).toBe(1)
  expect(masterGain).toBe(0.5)
  cue.playVoiceCue('send')
  expect(oscillators).toBe(2)
})

test('no cue plays when Sound Effects is off', () => {
  setSound(false, 0.5)
  cue.playVoiceCue('start')
  cue.playVoiceCue('send')
  expect(oscillators).toBe(0)
})
