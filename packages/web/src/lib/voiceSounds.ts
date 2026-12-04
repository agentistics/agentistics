/**
 * voiceSounds.ts — the two cues of a voice message: a short "pop" when recording starts and a
 * "whoosh" when the audio is sent from the recording. Synthesized (no audio files), through the same
 * Web Audio context as the notification sounds, and under the same "Sound Effects" switch and volume.
 * Only `voiceController.ts` plays them.
 */
import { getAudioContext, getNotificationSettings } from './sessionNotifications'
import { clampVolume } from './soundVolume'

export type VoiceCue = 'start' | 'send'

/** [from Hz, to Hz, seconds, peak gain] */
const CUES: Record<VoiceCue, readonly [number, number, number, number]> = {
  start: [520, 780, 0.08, 0.16],
  send: [380, 1400, 0.18, 0.12],
}

export function playVoiceCue(cue: VoiceCue): void {
  try {
    const settings = getNotificationSettings()
    if (!settings.soundEnabled) return
    const ctx = getAudioContext()
    if (!ctx) return
    const [from, to, seconds, peak] = CUES[cue]
    const now = ctx.currentTime
    const master = ctx.createGain()
    master.gain.setValueAtTime(clampVolume(settings.soundVolume, 0.8), now)
    master.connect(ctx.destination)
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(from, now)
    osc.frequency.exponentialRampToValueAtTime(to, now + seconds)
    gain.gain.setValueAtTime(0.001, now)
    gain.gain.exponentialRampToValueAtTime(peak, now + seconds * 0.3)
    gain.gain.exponentialRampToValueAtTime(0.001, now + seconds)
    osc.connect(gain)
    gain.connect(master)
    osc.start(now)
    osc.stop(now + seconds)
  } catch { /* a cue must never break a recording */ }
}
