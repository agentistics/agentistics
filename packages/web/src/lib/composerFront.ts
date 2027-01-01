/**
 * composerFront.ts — the session composer used OUTSIDE a conversation (the Home box), and what that
 * box carries into one.
 *
 * `SessionChat` with a `front` draws ONLY its composer: the same field, paste, drop, attachments,
 * voice, mirror, `#`, `@`, `:vault` and saved draft. The front screen owns what a message MEANS (its
 * `source.act`). This module is the seam between the two, plus the one-slot handoff for content that
 * has to end up in a session's own composer — because a thing that needs a session id (a vault grant)
 * cannot be done before the session exists.
 */
import type { MutableRefObject, KeyboardEvent } from 'react'
import type { VaultSelection } from './vaultChip'

export interface ComposerHandle {
  /** Press Send. */
  send(): void
  setDraft(text: string): void
  /** Put content that left the field back into it (a dialog that was cancelled). */
  restore(text: string, attachments: readonly { name: string; path: string }[], vault?: VaultSelection): void
  focus(): void
  /** The `:vault` selection behind the chip in the field, if there is one. */
  vault(): VaultSelection | null
}

export interface ComposerFront {
  placeholder: string
  label: string
  /** What is in the field right now, so the front screen can say what Send would do. */
  onState(state: { draft: string; attachments: number; sending: boolean }): void
  /** First look at a key in the field; `true` = taken. */
  onKey(e: KeyboardEvent<HTMLTextAreaElement>): boolean
  handle: MutableRefObject<ComposerHandle | null>
}

export interface ComposerHandoff {
  text: string
  attachments: { name: string; path: string }[]
  vault?: VaultSelection
  /** Send it as soon as that session takes messages (the person already pressed Send). */
  send: boolean
}

const slots = new Map<string, ComposerHandoff>()
const listeners = new Set<() => void>()

export function handComposerOver(sessionId: string, handoff: ComposerHandoff): void {
  slots.set(sessionId, handoff)
  for (const l of listeners) l()
}

export function takeComposerHandoff(sessionId: string): ComposerHandoff | null {
  const h = slots.get(sessionId) ?? null
  slots.delete(sessionId)
  return h
}

export function onComposerHandoff(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
