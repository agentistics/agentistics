/**
 * voiceRecorder.ts — PURE: the voice-message gesture, as a state machine.
 *
 * The composer's voice button (owner, 27/11 and 29/11 — flow A, placement R) works like a phone
 * messenger: PRESS AND HOLD records, RELEASE sends, DRAG UP to the padlock locks the recording so the
 * finger can let go, SLIDE LEFT cancels. A short tap does not record — it teaches the gesture. The
 * keyboard gets the hands-free path directly: Space/Enter on the focused button starts a LOCKED
 * recording, because "hold a key" is not something a keyboard user can be asked to do.
 *
 * Every decision lives here so it can be tested without a microphone; the hook around it
 * (`useVoiceRecorder`) only owns the devices and the clock and performs the EFFECT each step names.
 *
 * Two rules matter more than the rest:
 *   - NOTHING IS EVER SENT BY ACCIDENT. Losing the pointer (`pointercancel`) or the page going to the
 *     background while holding LOCKS the recording instead of sending it — the person decides.
 *   - A recording under `MIN_MS` is not a message (a press that turned into a hold by a hair); it is
 *     dropped and said so, never sent as a second of silence.
 */

/** How long a press must last before it is a recording rather than a tap. */
export const HOLD_MS = 250
/** How far UP the pointer must travel to lock. */
export const LOCK_PX = 70
/** How far LEFT the pointer must travel to cancel. */
export const CANCEL_PX = 90
/** The shortest recording that is sent. */
export const MIN_MS = 1000

export type RecPhase = 'idle' | 'arming' | 'holding' | 'locked'

export interface RecState {
  phase: RecPhase
  /** When the recording started (ms). `null` while idle or arming. */
  startedAt: number | null
  /** Recorded time banked before the current run (pauses split the recording into runs). */
  bankedMs: number
  /** Set while a locked recording is paused. */
  pausedAt: number | null
  /** Where the press began, for the drag. */
  origin: { x: number; y: number } | null
  /** The drag, relative to `origin`. Zero outside `holding`. */
  dx: number
  dy: number
}

export type RecEvent =
  | { type: 'press'; x: number; y: number }
  | { type: 'arm'; at: number }
  | { type: 'move'; x: number; y: number }
  | { type: 'release'; at: number }
  | { type: 'key'; at: number }
  | { type: 'pause'; at: number }
  | { type: 'resume'; at: number }
  | { type: 'send'; at: number }
  | { type: 'discard' }
  | { type: 'add'; at: number }
  | { type: 'interrupt'; at: number }

/**
 * What the hook must DO after a step.
 * - `start`: open the recorder (the recording began).
 * - `send`: stop and deliver what was recorded.
 * - `add`: stop and put it in the draft (the "+" button), sending nothing.
 * - `cancel`: stop and throw it away (a slide or the trash).
 * - `too-short`: stop and throw it away, and say it was too short.
 * - `hint`: a tap — say how the button is used.
 * - `pause` / `resume`: the recorder's own pause.
 */
export type RecEffect = 'none' | 'start' | 'send' | 'add' | 'cancel' | 'too-short' | 'hint' | 'pause' | 'resume'

export const IDLE: RecState = { phase: 'idle', startedAt: null, bankedMs: 0, pausedAt: null, origin: null, dx: 0, dy: 0 }

/** Recorded time so far, pauses excluded. */
export function elapsedMs(s: RecState, now: number): number {
  if (s.startedAt === null) return s.bankedMs
  const end = s.pausedAt ?? now
  return s.bankedMs + Math.max(0, end - s.startedAt)
}

/** Is a recording running (or paused) — the composer shows the recording surface. */
export function recording(s: RecState): boolean {
  return s.phase === 'holding' || s.phase === 'locked'
}

function stop(s: RecState, at: number): RecEffect {
  return elapsedMs(s, at) < MIN_MS ? 'too-short' : 'send'
}

export function reduce(s: RecState, e: RecEvent): { state: RecState; effect: RecEffect } {
  const same = { state: s, effect: 'none' as RecEffect }
  switch (e.type) {
    case 'press':
      if (s.phase !== 'idle') return same
      return { state: { ...IDLE, phase: 'arming', origin: { x: e.x, y: e.y } }, effect: 'none' }
    case 'arm':
      if (s.phase !== 'arming') return same
      return { state: { ...s, phase: 'holding', startedAt: e.at }, effect: 'start' }
    case 'move': {
      if (s.phase !== 'holding' || !s.origin) return same
      const dx = e.x - s.origin.x
      const dy = e.y - s.origin.y
      if (dy <= -LOCK_PX) return { state: { ...s, phase: 'locked', dx: 0, dy: 0 }, effect: 'none' }
      if (dx <= -CANCEL_PX) return { state: IDLE, effect: 'cancel' }
      return { state: { ...s, dx, dy }, effect: 'none' }
    }
    case 'release':
      if (s.phase === 'arming') return { state: IDLE, effect: 'hint' }
      if (s.phase === 'holding') return { state: IDLE, effect: stop(s, e.at) }
      return same
    case 'key':
      // Hands free from the start: the keyboard cannot be asked to hold.
      if (s.phase === 'idle') return { state: { ...IDLE, phase: 'locked', startedAt: e.at }, effect: 'start' }
      if (s.phase === 'locked') return { state: IDLE, effect: stop(s, e.at) }
      return same
    case 'pause':
      if (s.phase !== 'locked' || s.pausedAt !== null) return same
      return { state: { ...s, pausedAt: e.at }, effect: 'pause' }
    case 'resume':
      if (s.phase !== 'locked' || s.pausedAt === null || s.startedAt === null) return same
      return { state: { ...s, bankedMs: elapsedMs(s, e.at), startedAt: e.at, pausedAt: null }, effect: 'resume' }
    case 'send':
      if (s.phase !== 'locked') return same
      return { state: IDLE, effect: stop(s, e.at) }
    case 'add': {
      if (s.phase !== 'locked') return same
      const effect = stop(s, e.at)
      return { state: IDLE, effect: effect === 'send' ? 'add' : effect }
    }
    case 'discard':
      if (s.phase === 'idle') return same
      return { state: IDLE, effect: s.phase === 'arming' ? 'none' : 'cancel' }
    case 'interrupt':
      // The pointer was lost or the page went away mid-hold: LOCK, never send.
      if (s.phase === 'arming') return { state: IDLE, effect: 'none' }
      if (s.phase === 'holding') return { state: { ...s, phase: 'locked', dx: 0, dy: 0 }, effect: 'none' }
      return same
  }
}

/** `m:ss`, never negative. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/**
 * Why the microphone could not be opened, in words — `getUserMedia`'s error NAME mapped to what the
 * person can do about it. A recording control that fails silently reads as a broken button.
 */
export function micErrorMessage(name: string, pt: boolean): string {
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return pt
        ? 'O navegador não deu acesso ao microfone. Libere o microfone para este site e tente de novo.'
        : 'The browser did not grant the microphone. Allow the microphone for this site and try again.'
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
      return pt ? 'Nenhum microfone foi encontrado neste aparelho.' : 'No microphone was found on this device.'
    case 'NotReadableError':
    case 'TrackStartError':
      return pt ? 'O microfone está em uso por outro programa.' : 'The microphone is in use by another program.'
    case 'insecure':
      return pt
        ? 'O microfone exige HTTPS ou localhost. Esta página está em HTTP.'
        : 'The microphone needs HTTPS or localhost. This page is on plain HTTP.'
    case 'no-recorder':
      return pt ? 'Este navegador não grava áudio.' : 'This browser cannot record audio.'
    default:
      return pt ? 'Não foi possível abrir o microfone.' : 'The microphone could not be opened.'
  }
}

/**
 * CHAT.AUDIO-R2 (owner 30/11): Cmd+R on a Mac, Ctrl+R elsewhere, starts and stops a voice message
 * while a chat is open. PURE: is this keydown that shortcut? Shift (hard reload) and Alt are left to
 * the browser, and so is the OTHER modifier (Ctrl+R on a Mac is not ours). A held key REPEATS and
 * still matches: the caller must swallow every repeat (or the page reloads) and act on the first only.
 */
export function isRecordShortcut(e: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }, mac: boolean): boolean {
  if (e.key !== 'r' && e.key !== 'R') return false
  if (e.shiftKey || e.altKey) return false
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
}

/** Is this an Apple platform (where the shortcut is Cmd)? `platform`/`userAgent` passed in to stay testable. */
export function isApplePlatform(platform: string, userAgent: string): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(platform) || /Mac OS X|iPhone|iPad/i.test(userAgent)
}

/** The shortcut as the tooltip prints it. */
export function recordShortcutLabel(mac: boolean): string {
  return mac ? '⌘R' : 'Ctrl+R'
}
