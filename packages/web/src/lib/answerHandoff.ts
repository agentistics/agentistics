/**
 * answerHandoff.ts — a write-your-own answer started on a question card OUTSIDE the chat (the Home
 * screen), carried to the session's composer.
 *
 * Inside the chat the card hands the option straight to the composer (`onWrite` → `answering`). Another
 * screen has no composer, so it leaves the SAME value here and opens the session. One slot, in memory.
 * `shape` (`approvalIdentity`) keeps it from answering a different question than the one it was picked
 * on; the option and the other ticks (`choices`) arrive exactly as the card stated them.
 */
export interface HandedAnswer {
  number: number
  label: string
  shape: string
  choices?: number[]
}

let slot: { sessionId: string; answer: HandedAnswer } | null = null

export function handAnswerOver(sessionId: string, answer: HandedAnswer): void {
  slot = { sessionId, answer }
}

/** Reads without taking, so it is safe during a render. */
export function peekHandedAnswer(sessionId: string, shape: string): HandedAnswer | null {
  return slot && slot.sessionId === sessionId && slot.answer.shape === shape ? slot.answer : null
}

export function dropHandedAnswer(sessionId: string): void {
  if (slot?.sessionId === sessionId) slot = null
}
