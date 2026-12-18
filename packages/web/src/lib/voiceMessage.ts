/**
 * voiceMessage.ts — PURE: what a voice message IS on the wire, and how a bubble reads it back.
 *
 * The transport types text into the session (see `messageAttachments.ts`): there is no channel a
 * recording could travel down, and the model cannot hear. So a voice message is an ordinary message
 * built from two things the chat already has:
 *
 *   1. the AUDIO, uploaded to the chat's own attachment store (`/api/fleet/attach`) — no second
 *      store — and referenced by its path on the leading line, exactly like any other attachment;
 *   2. one MARK line saying it is a voice message, how long it is, and whether it was transcribed,
 *      followed by the TRANSCRIPTION — which is what the model actually reads.
 *
 *   /home/me/.agentistics/attachments/voz-1a2b.weba
 *
 *   [voice message · 0:07 · transcribed, may contain mishearings]
 *   Quero que o card mostre também o custo do dia…
 *
 * The mark is English and fixed (the model reads it; the person never does — the bubble replaces it
 * with a player and a "show transcription" toggle). "may contain mishearings" is the same courtesy
 * `dictationMark.ts` pays: a speech-to-text guess at a name should read as a mishearing.
 */

import { ATTACHMENT_DIR_MARK, splitMessage } from './messageAttachments'
import { formatClock } from './voiceRecorder'

const TRANSCRIBED = 'transcribed, may contain mishearings'
const UNTRANSCRIBED = 'no transcription available'
const TOO_SHORT = 'too short to transcribe'
const NO_SPEECH = 'no speech detected'

/** Why a voice message carries no transcription. `unavailable` = nothing could transcribe it. */
export type NoTranscript = 'unavailable' | 'short' | 'no-speech'

const MISSING_MARK: Record<NoTranscript, string> = { unavailable: UNTRANSCRIBED, short: TOO_SHORT, 'no-speech': NO_SPEECH }
const MARK = /^\[voice message · (\d+):(\d{2}) · ([^\]]+)\]$/

/** Audio file extensions a voice message may carry. */
const AUDIO_EXT = new Set(['weba', 'webm', 'ogg', 'oga', 'm4a', 'mp4', 'mp3', 'wav', 'aac'])

/** The stored file's extension for what `MediaRecorder` produced. `.weba` rather than `.webm`, so the
 *  server serves it as AUDIO (a `.webm` is filed as a video everywhere else in the product). */
export function audioExtension(mime: string): string {
  const m = mime.toLowerCase()
  if (m.includes('ogg')) return 'ogg'
  if (m.includes('mp4') || m.includes('aac') || m.includes('m4a')) return 'm4a'
  if (m.includes('mpeg')) return 'mp3'
  if (m.includes('wav')) return 'wav'
  return 'weba'
}

/** The upload's file name. `stamp` keeps names distinct and readable (`voz-20261129-143207.weba`). */
export function voiceFileName(mime: string, at: Date, pt: boolean): string {
  const p = (n: number) => String(n).padStart(2, '0')
  const stamp = `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`
  return `${pt ? 'voz' : 'voice'}-${stamp}.${audioExtension(mime)}`
}

/** Normalise what the recogniser heard: one line of trimmed text, or `null` when nothing usable. */
export function cleanTranscript(raw: string | null | undefined): string | null {
  if (raw == null) return null
  const t = raw.replace(/\s+/g, ' ').trim()
  return t === '' ? null : t
}

/** The message the session receives. */
export function composeVoiceMessage(audioPath: string, durationMs: number, transcript: string | null, missing: NoTranscript = 'unavailable'): string {
  const text = cleanTranscript(transcript)
  const mark = `[voice message · ${formatClock(durationMs)} · ${text === null ? MISSING_MARK[missing] : TRANSCRIBED}]`
  return text === null ? `${audioPath}\n\n${mark}` : `${audioPath}\n\n${mark}\n${text}`
}

export interface VoiceMessage {
  audioPath: string
  /** Seconds, as the mark states them (a `MediaRecorder` webm carries no duration of its own). */
  durationSec: number
  /** What the model received; `null` when there was no transcription. */
  transcript: string | null
  /** Why there is no transcription (`null` when there is one). */
  missing?: NoTranscript | null
}

/** One mark line read back, or `null` when the line is not a mark. */
export function readVoiceMark(line: string): { durationSec: number; transcribed: boolean; missing: NoTranscript } | null {
  const m = MARK.exec(line.trim())
  if (!m) return null
  return {
    durationSec: Number(m[1]) * 60 + Number(m[2]),
    transcribed: m[3] === TRANSCRIBED,
    missing: m[3] === TOO_SHORT ? 'short' : m[3] === NO_SPEECH ? 'no-speech' : 'unavailable',
  }
}

export function isAudioPath(path: string): boolean {
  const ext = path.split('/').pop()?.split('.').pop()?.toLowerCase() ?? ''
  return AUDIO_EXT.has(ext)
}

/**
 * Read a sent message back as a voice message, or `null` when it is not one. Strict on purpose: it
 * needs BOTH an audio attachment of ours on the leading line AND the mark right after it — a person
 * who types "[voice message · …]" without a recording, or attaches an audio file and writes text,
 * keeps an ordinary bubble.
 */
export function parseVoiceMessage(raw: string): VoiceMessage | null {
  const { attachments, text } = splitMessage(raw)
  if (attachments.length !== 1) return null
  const audioPath = attachments[0]!
  if (!audioPath.includes(ATTACHMENT_DIR_MARK) || !isAudioPath(audioPath)) return null
  const [first, ...rest] = text.split('\n')
  const m = MARK.exec((first ?? '').trim())
  if (!m) return null
  const durationSec = Number(m[1]) * 60 + Number(m[2])
  const transcribed = m[3] === TRANSCRIBED
  const body = cleanTranscript(rest.join(' '))
  const transcript = transcribed ? body : null
  const missing: NoTranscript | null = transcript !== null ? null
    : m[3] === TOO_SHORT ? 'short' : m[3] === NO_SPEECH ? 'no-speech' : 'unavailable'
  return { audioPath, durationSec, transcript, missing }
}

/**
 * `n` bar heights in 0..1 from raw samples: the loudest sample per bucket, normalised to the
 * loudest bar so a quiet recording still draws a shape. Silence gives flat low bars, never zero
 * (a bar of height 0 reads as missing).
 */
export function peaksOf(samples: ArrayLike<number>, n: number, floor = 0.1): number[] {
  if (n <= 0) return []
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * samples.length) / n)
    const b = Math.max(a + 1, Math.floor(((i + 1) * samples.length) / n))
    let m = 0
    for (let j = a; j < b && j < samples.length; j++) m = Math.max(m, Math.abs(samples[j]!))
    out.push(m)
  }
  const top = Math.max(...out)
  return out.map(v => (top > 0 ? Math.max(floor, v / top) : floor))
}

/** The next playback speed: 1× → 1,5× → 2× → 1×. */
export function nextSpeed(speed: number): number {
  return speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1
}

/** `1×`, `1,5×` (pt) / `1.5×` (en). */
export function speedLabel(speed: number, pt: boolean): string {
  return `${pt ? String(speed).replace('.', ',') : String(speed)}×`
}

/**
 * What `POST /api/fleet/transcribe` answered, read strictly — PURE. Anything that is not a usable
 * transcription is a REASON (`short`, `no-speech`, otherwise `unavailable`), never invented text.
 */
export function readTranscribeAnswer(json: unknown): { text: string | null; missing: NoTranscript; detail?: string } {
  const j = (json ?? {}) as { status?: unknown; text?: unknown; message?: unknown }
  if (j.status === 'ok') {
    const text = cleanTranscript(typeof j.text === 'string' ? j.text : null)
    return text === null ? { text: null, missing: 'no-speech' } : { text, missing: 'unavailable' }
  }
  if (j.status === 'short') return { text: null, missing: 'short' }
  if (j.status === 'no-speech') return { text: null, missing: 'no-speech' }
  // The server's refusal SENTENCE (too large, too long, not an audio file, busy…), shown as the reason.
  const detail = typeof j.message === 'string' ? j.message.replace(/\s+/g, ' ').trim().slice(0, 240) : ''
  return detail ? { text: null, missing: 'unavailable', detail } : { text: null, missing: 'unavailable' }
}

/**
 * Ask THIS computer to transcribe a stored voice message (the fallback for a browser that could not).
 * The one IO function in this module; `fetcher` is injectable for tests. Never throws.
 */
export async function serverTranscript(
  path: string, durationMs: number, lang: 'pt' | 'en', fetcher: typeof fetch = fetch,
): Promise<{ text: string | null; missing: NoTranscript; detail?: string }> {
  try {
    const res = await fetcher('/api/fleet/transcribe', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, durationMs, lang }),
    })
    return readTranscribeAnswer(await res.json())
  } catch {
    return { text: null, missing: 'unavailable' }
  }
}

/** The notice after a voice message went without a transcription. */
/**
 * Send pressed with a draft block whose sound is gone (`VoiceDraft.missingAudio`): what happened and
 * the one action that unblocks it. Nothing was sent and nothing was deleted.
 */
export function missingAudioNotice(count: number, pt: boolean): string {
  return count === 1
    ? (pt
      ? 'Nada foi enviado: um áudio do rascunho perdeu o som neste navegador (talvez já tenha sido enviado antes). Remova esse áudio e envie de novo — o resto continua aqui.'
      : 'Nothing was sent: one audio in the draft lost its sound in this browser (it may have been sent already). Remove that audio and send again — the rest is kept here.')
    : (pt
      ? `Nada foi enviado: ${count} áudios do rascunho perderam o som neste navegador (talvez já tenham sido enviados antes). Remova esses áudios e envie de novo — o resto continua aqui.`
      : `Nothing was sent: ${count} audios in the draft lost their sound in this browser (they may have been sent already). Remove them and send again — the rest is kept here.`)
}

export function noTranscriptNotice(missing: NoTranscript, pt: boolean, detail?: string): string {
  if (missing === 'unavailable' && detail) {
    return pt ? `Mensagem de voz enviada sem transcrição: ${detail}` : `Voice message sent without a transcription: ${detail}`
  }
  switch (missing) {
    case 'short': return pt
      ? 'Mensagem de voz enviada sem transcrição: áudio muito curto.'
      : 'Voice message sent without a transcription: too short.'
    case 'no-speech': return pt
      ? 'Mensagem de voz enviada sem transcrição: nenhuma fala foi detectada.'
      : 'Voice message sent without a transcription: no speech was detected.'
    default: return pt
      ? 'Mensagem de voz enviada sem transcrição: nem o navegador nem este computador conseguiram transcrever o áudio.'
      : 'Voice message sent without a transcription: neither the browser nor this computer could transcribe the audio.'
  }
}
