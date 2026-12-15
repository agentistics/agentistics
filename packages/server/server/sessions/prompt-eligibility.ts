/**
 * PURE: may the durable outbox write a queued composer message to this row RIGHT NOW?
 *
 * - An EXTERNAL row (a process agentop did not start) is only ever written after the person's explicit
 *   "continue here" gesture: a background pass (`explicit` false) never replays it.
 * - A row that is not running is an ENDED session: it is never reopened by a drain, and it is reported as
 *   ended so the outbox stops retrying (`ended`).
 * - A dialog open (waiting approval) is never answered by a queued prompt.
 * - No row at all is "not known yet" (a snapshot still loading), not "ended".
 */
export interface EligibilityRow { state?: string; approvalLines?: readonly string[] }
export type Eligibility = boolean | { ready: boolean; ended?: boolean; conversationId?: string }

export function promptEligibility<R extends EligibilityRow>(o: {
  external: boolean
  explicit: boolean
  row: R | null | undefined
  running: (row: R) => boolean
  conversationId?: string | null
}): Eligibility {
  if (o.external) return o.explicit
  const row = o.row
  if (!row) return false
  const running = o.running(row)
  return { ready: running && row.state !== 'waiting-approval' && !row.approvalLines?.length, ended: !running,
    conversationId: o.conversationId || undefined }
}
