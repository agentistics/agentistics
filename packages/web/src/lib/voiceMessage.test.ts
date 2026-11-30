import { describe, expect, it } from 'bun:test'
import { audioExtension, cleanTranscript, composeVoiceMessage, nextSpeed, noTranscriptNotice, parseVoiceMessage, peaksOf, readTranscribeAnswer, serverTranscript, speedLabel, voiceFileName } from './voiceMessage'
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
    expect(parseVoiceMessage(composeVoiceMessage(AUDIO, 65_000, 'olá mundo'))).toEqual({ audioPath: AUDIO, durationSec: 65, transcript: 'olá mundo', missing: null })
    expect(parseVoiceMessage(composeVoiceMessage(AUDIO, 2_000, null))).toEqual({ audioPath: AUDIO, durationSec: 2, transcript: null, missing: 'unavailable' })
  })

  it('says WHY there is no transcription — too short, or no speech — and reads it back', () => {
    expect(composeVoiceMessage(AUDIO, 1_300, null, 'short')).toBe(`${AUDIO}\n\n[voice message · 0:01 · too short to transcribe]`)
    expect(composeVoiceMessage(AUDIO, 4_000, null, 'no-speech')).toBe(`${AUDIO}\n\n[voice message · 0:04 · no speech detected]`)
    expect(parseVoiceMessage(composeVoiceMessage(AUDIO, 1_300, null, 'short'))?.missing).toBe('short')
    expect(parseVoiceMessage(composeVoiceMessage(AUDIO, 4_000, null, 'no-speech'))?.missing).toBe('no-speech')
    // A transcription wins over any reason passed beside it.
    expect(parseVoiceMessage(composeVoiceMessage(AUDIO, 4_000, 'oi', 'short'))?.missing).toBeNull()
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

describe('the server transcription answer', () => {
  it('a usable transcription is text; anything else is a reason, never invented text', () => {
    expect(readTranscribeAnswer({ status: 'ok', text: '  oi  mundo ' })).toEqual({ text: 'oi mundo', missing: 'unavailable' })
    expect(readTranscribeAnswer({ status: 'ok', text: '   ' })).toEqual({ text: null, missing: 'no-speech' })
    expect(readTranscribeAnswer({ status: 'short' })).toEqual({ text: null, missing: 'short' })
    expect(readTranscribeAnswer({ status: 'no-speech' })).toEqual({ text: null, missing: 'no-speech' })
    expect(readTranscribeAnswer({ status: 'unavailable', reason: 'no-whisper' })).toEqual({ text: null, missing: 'unavailable' })
    expect(readTranscribeAnswer(null)).toEqual({ text: null, missing: 'unavailable' })
  })
  it('asks the server and never throws', async () => {
    const calls: string[] = []
    const ok = (async (url: string, init?: RequestInit) => { calls.push(String(url) + ' ' + String(init?.body)); return new Response(JSON.stringify({ status: 'ok', text: 'oi' })) }) as unknown as typeof fetch
    expect(await serverTranscript('/a.m4a', 2000, 'pt', ok)).toEqual({ text: 'oi', missing: 'unavailable' })
    expect(calls[0]).toBe('/api/fleet/transcribe {"path":"/a.m4a","durationMs":2000,"lang":"pt"}')
    const boom = (async () => { throw new Error('net') }) as unknown as typeof fetch
    expect(await serverTranscript('/a.m4a', 2000, 'pt', boom)).toEqual({ text: null, missing: 'unavailable' })
  })
  it('the notice names the reason', () => {
    expect(noTranscriptNotice('short', true)).toMatch(/muito curto/)
    expect(noTranscriptNotice('no-speech', true)).toMatch(/nenhuma fala/)
    expect(noTranscriptNotice('unavailable', false)).toMatch(/neither the browser nor this computer/)
  })
  it('a server refusal carries its own sentence into the notice (QA r2b)', async () => {
    const answer = { status: 'unavailable', reason: 'too-large', message: 'Áudio grande demais para transcrever aqui (máximo 10 MB).' }
    expect(readTranscribeAnswer(answer)).toEqual({ text: null, missing: 'unavailable', detail: answer.message })
    const busy = (async () => new Response(JSON.stringify({ status: 'unavailable', reason: 'busy', message: 'ocupado' }), { status: 429 })) as unknown as typeof fetch
    expect(await serverTranscript('/a.m4a', 2000, 'pt', busy)).toEqual({ text: null, missing: 'unavailable', detail: 'ocupado' })
    expect(noTranscriptNotice('unavailable', true, answer.message)).toBe(`Mensagem de voz enviada sem transcrição: ${answer.message}`)
    expect(noTranscriptNotice('short', true, 'ignored')).toMatch(/muito curto/)
    expect(readTranscribeAnswer({ status: 'unavailable', message: 42 })).toEqual({ text: null, missing: 'unavailable' })
  })
})
