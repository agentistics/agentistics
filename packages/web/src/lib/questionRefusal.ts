/**
 * questionRefusal.ts — PURE: when the chat drops a "this session has a question open" refusal.
 *
 * OPENCODE.PERGUNTA-PRESA (owner, 05/12): a message sent while a question was open but not yet drawn came back
 * refused (`failure: 'prompt'`), and the chat put the server's sentence plus an "Open the question in the
 * terminal" button UNDER the composer's status row — the composer rose and left a gap below it, and the button
 * led to a terminal that a structured session (OpenCode, and every harness driven by protocol) does not have.
 * Once the question CARD is on screen, the card is where it is answered: the refusal has said all it had to say.
 */
export type DeliveryFailure = 'prompt' | 'ended' | null

/** The facts of a row that decide whether its question card can be answered from the chat. */
export interface QuestionRow {
  dialogOptions?: readonly unknown[]
  chooseBlind?: string
  dialogBlind?: string
  verbs: readonly { action: string; enabled: boolean }[]
}

/**
 * Can the card answer this question from here? The same branches `ApprovalCard` draws: option buttons unless
 * `chooseBlind`; with no options, the confirm button only where `approve` is enabled. Where it cannot, the
 * terminal is the only way out, so its button must survive the card.
 */
export function cardAnswersHere(row: QuestionRow): boolean {
  if ((row.dialogOptions?.length ?? 0) > 0) return !row.chooseBlind
  return !row.dialogBlind && row.verbs.some(v => v.action === 'approve' && v.enabled)
}

/** Does the card now on screen retire this refusal? Only a `prompt` refusal, and only a card that can answer. */
export function cardRetiresRefusal(cardAnswers: boolean, failure: DeliveryFailure): boolean {
  return cardAnswers && failure === 'prompt'
}
