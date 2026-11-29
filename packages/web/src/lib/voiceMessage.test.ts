import { describe, expect, it } from 'bun:test'
import { audioExtension, cleanTranscript, composeVoiceMessage, nextSpeed, parseVoiceMessage, peaksOf, speedLabel, voiceFileName } from './voiceMessage'
import { splitMessage } from './messageAttachments'

const AUDIO = '/home/me/.agentistics/attachments/voz-20261129-143207-ab12cd34.weba'

describe('the voice message on the wire', () => {
  it('is the audio as an ATTACHMENT line, then the mark, then the transcription the model reads', () => {
    const msg = composeVoiceMessage(AUDIO, 7_400, '  Quero que o card\n mostre o custo. ')
    expect(msg).toBe(`${AUDIO}\n\n[voice message · 0:07 · transcribed, may contain mishearings]\nQuero que o card mostre o custo.`)
    // The chat's own attachment reader sees exactly one attachment: the audio.
    expect(splitMessage(msg).attachments).toEqual([AUDIO])
  })

  it('without a transcription it still goes, and says there is none', () => {
    expect(composeVoiceMessage(AUDIO, 3_000, null)).toBe(`${AUDIO}\n\n[voice message · 0:03 · no transcription available]`)
    expect(composeVoiceMessage(AUDIO, 3_000, '   ')).toBe(`${AUDIO}\n\n[voice message · 0:03 · no transcription available]`)
  })

  it('reads back what it wrote', () => {
    expect(parseVoiceMessage(composeVoiceMessage(AUDIO, 65_000, 'olá mundo'))).toEqual({ audioPath: AUDIO, durationSec: 65, transcript: 'olá mundo' })
    expect(parseVoiceMessage(composeVoiceMessage(AUDIO, 2_000, null))).toEqual({ audioPath: AUDIO, durationSec: 2, transcript: null })
  })

  it('is strict: no audio, a foreign path, a non-audio file or a missing mark is an ordinary message', () => {
    expect(parseVoiceMessage('[voice message · 0:07 · transcribed, may contain mishearings]\noi')).toBeNull()
    expect(parseVoiceMessage(`/tmp/x.weba\n\n[voice message · 0:07 · no transcription available]`)).toBeNull()
    expect(parseVoiceMessage(`/home/me/.agentistics/attachments/a.png\n\n[voice message · 0:07 · no transcription available]`)).toBeNull()
    expect(parseVoiceMessage(`${AUDIO}\n\nolha esse áudio`)).toBeNull()
    expect(parseVoiceMessage(`${AUDIO}\n${AUDIO}\n\n[voice message · 0:07 · no transcription available]`)).toBeNull()
  })
})

describe('file naming', () => {
  it('stores webm audio as .weba so it is served as AUDIO, not video', () => {
    expect(audioExtension('audio/webm;codecs=opus')).toBe('weba')
    expect(audioExtension('audio/ogg;codecs=opus')).toBe('ogg')
    expect(audioExtension('audio/mp4')).toBe('m4a')
    expect(audioExtension('')).toBe('weba')
    expect(voiceFileName('audio/webm', new Date(2026, 10, 29, 14, 32, 7), true)).toBe('voz-20261129-143207.weba')
    expect(voiceFileName('audio/ogg', new Date(2026, 0, 2, 3, 4, 5), false)).toBe('voice-20260102-030405.ogg')
  })
  it('cleans the transcript to one line, or null', () => {
    expect(cleanTranscript(' a\n b ')).toBe('a b')
    expect(cleanTranscript('')).toBeNull()
    expect(cleanTranscript(undefined)).toBeNull()
  })
})

describe('bubble helpers', () => {
  it('peaks: loudest per bucket, normalised, silence is a low floor (never 0)', () => {
    expect(peaksOf([0, 0.5, -1, 0.25], 2)).toEqual([0.5, 1])
    expect(peaksOf([0, 0, 0, 0], 2)).toEqual([0.1, 0.1])
    expect(peaksOf([0.01, 1], 2)).toEqual([0.1, 1])
    expect(peaksOf([1], 0)).toEqual([])
    expect(peaksOf([0.2, 0.4], 4)).toHaveLength(4)
  })
  it('speed cycles 1× → 1,5× → 2× → 1×', () => {
    expect([1, 1.5, 2].map(nextSpeed)).toEqual([1.5, 2, 1])
    expect(speedLabel(1.5, true)).toBe('1,5×')
    expect(speedLabel(1.5, false)).toBe('1.5×')
  })
})
