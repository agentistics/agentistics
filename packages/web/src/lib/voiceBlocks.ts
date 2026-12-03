/**
 * voiceBlocks.ts — PURE: several audios in one message, and the order of the draft's audio blocks.
 *
 * On the wire the audio paths lead (like any attachment), then the other files, then one mark per
 * audio in the same order (each followed by its transcription), then what was typed:
 *
 *   /…/attachments/voz-1.weba
 *   /…/attachments/voz-2.weba
 *
 *   [voice message · 0:07 · transcribed, may contain mishearings]
 *   first transcription
 *
 *   [voice message · 0:09 · no speech detected]
 *
 *   what the person typed
 *
 * One audio alone is byte-identical to `composeVoiceMessage`.
 */

import { ATTACHMENT_DIR_MARK, splitMessage } from './messageAttachments'
import { composeVoiceMessage, isAudioPath, readVoiceMark, type NoTranscript, type VoiceMessage } from './voiceMessage'

export interface VoiceClip {
  path: string
  durationMs: number
  transcript: string | null
  missing?: NoTranscript
}

export function composeVoiceBundle(clips: readonly VoiceClip[], others: readonly string[], text: string): string {
  const paths = [...clips.map(c => c.path), ...others].join('\n')
  const marks = clips.map(c => composeVoiceMessage('', c.durationMs, c.transcript, c.missing).slice(2)).join('\n\n')
  const typed = text.trim()
  return `${paths}\n\n${marks}${typed ? `\n\n${typed}` : ''}`
}

export interface VoiceBundle {
  clips: VoiceMessage[]
  /** Attachments that are not one of the audios. */
  others: string[]
  /** What was typed with them. */
  text: string
}

/** `null` unless at least one of our audio attachments is followed by its mark. */
export function parseVoiceBundle(raw: string): VoiceBundle | null {
  const { attachments, text } = splitMessage(raw)
  const audios = attachments.filter(p => p.includes(ATTACHMENT_DIR_MARK) && isAudioPath(p))
  const lines = text.split('\n')
  const clips: VoiceMessage[] = []
  let i = 0
  while (clips.length < audios.length) {
    const mark = readVoiceMark(lines[i] ?? '')
    if (!mark) break
    i++
    const body: string[] = []
    while (i < lines.length && lines[i]!.trim() !== '' && !readVoiceMark(lines[i]!)) body.push(lines[i++]!)
    while (i < lines.length && lines[i]!.trim() === '') i++
    const transcript = mark.transcribed ? body.join(' ').replace(/\s+/g, ' ').trim() || null : null
    clips.push({ audioPath: audios[clips.length]!, durationSec: mark.durationSec, transcript, missing: transcript !== null ? null : mark.missing })
  }
  if (clips.length === 0) return null
  const used = new Set(clips.map(c => c.audioPath))
  return { clips, others: attachments.filter(p => !used.has(p)), text: lines.slice(i).join('\n').trim() }
}

/** `id` moved to position `to` (clamped); an unknown id or a move past an end changes nothing. */
export function moveItem(ids: readonly string[], id: string, to: number): string[] {
  const from = ids.indexOf(id)
  if (from < 0 || to < 0) return [...ids]
  const next = ids.filter(x => x !== id)
  next.splice(Math.min(to, next.length), 0, id)
  return next
}

/** The person's order where one was chosen, otherwise the order of recording. */
export function sortDrafts<T extends { startedAt: number; order?: number }>(drafts: readonly T[]): T[] {
  return [...drafts].sort((a, b) => (a.order ?? a.startedAt) - (b.order ?? b.startedAt))
}
