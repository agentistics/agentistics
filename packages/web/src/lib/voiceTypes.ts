/** Pure voice presentation contracts. Device and storage implementations depend on these types. */
import type { RecEvent, RecState } from './voiceRecorder'

export interface VoiceDraft {
  id: string
  /** `scratchKey` of the session the recording belongs to (the conversation, where it has one). */
  origin: string
  /** The row it was recorded in. */
  sessionId: string
  startedAt: number
  mime: string
  durationMs: number
  /** What the browser heard; `null` lets the server transcribe on send. */
  transcript: string | null
  status: 'recording' | 'draft'
  /** Wall clock of the last sign of life while recording. */
  heartbeat: number
  /** The session that took over, as the registry named it while the origin row still existed. */
  successorId?: string
  /** The position the person gave this block in the draft; unset = order of recording. */
  order?: number
  /**
   * COMPUTED by the controller, never stored: the record is here and its sound is not (a clip
   * half-removed by an older version after it was sent). It cannot be sent, only removed.
   */
  missingAudio?: true
}

export interface VoiceRecording {
  blob: Blob
  mime: string
  durationMs: number
  /** `null` when no transcription could be made. */
  transcript: string | null
  /** What the person chose for it with the "Vira" switch. */
  mode?: VoiceMode
  /**
   * Send was pressed WHILE recording: the message is everything in the composer plus this audio.
   * Absent for a kept draft sent on its own (no composer to take anything from).
   */
  fromRecording?: boolean
}

/** What a recording becomes: the words, or the audio itself. */
export type VoiceMode = 'text' | 'audio'

/** The session a recording belongs to. `label` is its title, said by the indicator. */
export interface VoiceTarget { origin: string; sessionId: string; label?: string }

export interface VoiceHandlers {
  lang: 'pt' | 'en'
  /** `true` once the message was delivered: only then is the audio deleted. */
  onSend: (rec: VoiceRecording) => void | boolean | Promise<boolean | void>
  /** "+" on a recording that becomes TEXT: `true` once the words are in the draft. */
  onAdd?: (rec: VoiceRecording) => void | boolean | Promise<boolean | void>
  onNotice: (sentence: string) => void
}

export interface VoiceSnapshot {
  active: (VoiceTarget & {
    id: string
    state: RecState
    mode: VoiceMode
    /** What the browser has heard so far (settled and still-changing words). */
    heard: string
    /** Its own composer is on screen; otherwise the app-wide indicator shows it. */
    shown: boolean
  }) | null
  /** A short-tap hint is showing, for this origin. */
  hint: string | null
  /** Recordings kept and not being recorded or sent right now: the draft's audio blocks, in order. */
  drafts: VoiceDraft[]
}

export interface VoiceRecorder {
  state: RecState
  /** Recorded time, refreshed while recording. */
  elapsed: number
  /** Live input levels (0..1), newest last — read by the wave on every frame. */
  levels: React.MutableRefObject<number[]>
  /** A short-tap hint is showing. */
  hint: boolean
  active: boolean
  locked: boolean
  paused: boolean
  dispatch: (e: RecEvent) => void
  /** "Vira: Texto / Áudio" for the running recording, and what has been heard so far. */
  mode: VoiceMode
  setMode: (m: VoiceMode) => void
  heard: string
  /** A recording running in ANOTHER conversation: this chat's microphone is off. */
  elsewhere: string | null
  /** This session's recordings kept and not sent: the draft's audio blocks, in order. */
  drafts: VoiceDraft[]
  sendDraft: (d: VoiceDraft) => Promise<void>
  /** `onMissing` names the blocks whose sound is gone: then nothing is sent and nothing deleted. */
  sendMany: (ids: readonly string[], send: (recs: VoiceRecording[]) => Promise<boolean>, onMissing?: (ids: string[]) => void) => Promise<boolean>
  reorder: (ids: readonly string[]) => Promise<void>
  discardDraft: (id: string) => Promise<void>
  blobOf: (d: VoiceDraft) => Promise<Blob>
}

/** Only the observation and actions used by the app-wide recording indicators. */
export interface VoiceStripController {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => VoiceSnapshot
  levels: { current: number[] }
  dispatch: (event: RecEvent) => void
  stopToDraft: (reason: 'user') => void
}

export const draftOf = (d: VoiceTarget, t: VoiceTarget): boolean => d.origin === t.origin || d.sessionId === t.sessionId
